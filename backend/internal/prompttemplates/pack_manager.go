package prompttemplates

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/desktopnet"
)

// PackManagerOptions customizes PackManager behavior (primarily for tests).
type PackManagerOptions struct {
	AllowLoopbackHTTP bool
	HTTPTransport     http.RoundTripper // optional override for tests; defaults to desktopnet.Proxy transport
	OnPackChanged     func()
}

// PackManager manages checking, downloading (with Range 206 resume),
// verifying, extracting, atomic swapping, local zip importing, and uninstalling
// the official prompt template pack.
type PackManager struct {
	mu                sync.RWMutex
	store             *Store
	packRootDir       string
	packDir           string
	packBakDir        string
	packMetaPath      string
	downloadsDir      string
	allowLoopbackHTTP bool
	transportOverride http.RoundTripper
	onPackChanged     func()

	state            PackState
	downloadedBytes  int64
	totalBytes       int64
	speedBytesPerSec int64
	percent          float64
	extractProcessed int
	extractTotal     int
	targetVersion    string
	errorMessage     string
	latest           *ReleaseManifest
	lastCheckedAt    string

	runSeq          uint64
	cancelFunc      context.CancelFunc
	runDone         chan struct{}
	discardOnCancel bool
}

// NewPackManager constructs a PackManager backed by store and recovers any
// interrupted atomic swap left in pack.bak.
func NewPackManager(store *Store, opts PackManagerOptions) *PackManager {
	m := &PackManager{
		store:             store,
		packRootDir:       store.PackRootDir(),
		packDir:           store.PackDir(),
		packBakDir:        filepath.Join(store.PackRootDir(), "pack.bak"),
		packMetaPath:      store.PackMetaPath(),
		downloadsDir:      filepath.Join(store.PackRootDir(), "downloads"),
		allowLoopbackHTTP: opts.AllowLoopbackHTTP,
		transportOverride: opts.HTTPTransport,
		onPackChanged:     opts.OnPackChanged,
		state:             PackStateIdle,
	}
	m.recoverInterruptedSwap()
	if _, meta, err := store.LoadInstalledPack(); err == nil && meta != nil {
		m.state = PackStateInstalled
	}
	return m
}

func (m *PackManager) recoverInterruptedSwap() {
	if m.packDir == "" || m.packBakDir == "" {
		return
	}
	if _, err := os.Stat(m.packDir); errors.Is(err, os.ErrNotExist) {
		if _, bakErr := os.Stat(m.packBakDir); bakErr == nil {
			_ = os.Rename(m.packBakDir, m.packDir)
		}
	}
}

// Status returns a point-in-time snapshot of installation and active download state.
func (m *PackManager) Status() PackStatusSnapshot {
	cfg, _ := ResolveConfig("", m.allowLoopbackHTTP)
	manifest, meta, _ := m.store.LoadInstalledPack()

	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.snapshotLocked(cfg, manifest, meta)
}

func (m *PackManager) snapshotLocked(cfg ResolvedConfig, manifest *PackManifest, meta *PackMeta) PackStatusSnapshot {
	installed := manifest != nil
	state := m.state
	if !state.IsActive() && state != PackStateError && state != PackStateCancelled {
		if installed {
			state = PackStateInstalled
		} else {
			state = PackStateIdle
		}
	}

	snap := PackStatusSnapshot{
		State:              state,
		Installed:          installed,
		Configured:         cfg.Configured,
		ReleaseRepo:        cfg.ReleaseRepo,
		ManifestURL:        cfg.ManifestURL,
		DownloadedBytes:    m.downloadedBytes,
		TotalBytes:         m.totalBytes,
		SpeedBytesPerSec:   m.speedBytesPerSec,
		Percent:            m.percent,
		ExtractProcessed:   m.extractProcessed,
		ExtractTotal:       m.extractTotal,
		TargetVersion:      m.targetVersion,
		HasPartialDownload: m.hasPartialDownloadFile(),
		ErrorMessage:       m.errorMessage,
		LastCheckedAt:      m.lastCheckedAt,
	}
	if installed {
		snap.InstalledVersion = manifest.PackVersion
		snap.CaseCount = len(manifest.Items)
		if meta != nil {
			if meta.PackVersion != "" {
				snap.InstalledVersion = meta.PackVersion
			}
			snap.InstalledAt = meta.InstalledAt
			snap.InstalledSHA256 = meta.SHA256
			snap.InstalledSource = meta.Source
			if meta.CaseCount > 0 {
				snap.CaseCount = meta.CaseCount
			}
			snap.DiskBytes = meta.DiskBytes
		}
	}
	if m.latest != nil {
		cp := *m.latest
		snap.Latest = &cp
		if cp.PackVersion != "" && cp.PackVersion != snap.InstalledVersion {
			snap.HasUpdate = true
		}
	}
	return snap
}

func (m *PackManager) hasPartialDownloadFile() bool {
	if m.downloadsDir == "" {
		return false
	}
	entries, err := os.ReadDir(m.downloadsDir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".part") {
			if info, statErr := entry.Info(); statErr == nil && info.Size() > 0 {
				return true
			}
		}
	}
	return false
}

// CheckUpdate fetches prompt-templates-release.json and compares it with the installed version.
func (m *PackManager) CheckUpdate(ctx context.Context, overrideManifestURL string) (CheckUpdateResult, error) {
	cfg, err := ResolveConfig(overrideManifestURL, m.allowLoopbackHTTP)
	if err != nil {
		return CheckUpdateResult{}, err
	}

	installedVersion := ""
	if manifest, meta, loadErr := m.store.LoadInstalledPack(); loadErr == nil && manifest != nil {
		installedVersion = manifest.PackVersion
		if meta != nil && meta.PackVersion != "" {
			installedVersion = meta.PackVersion
		}
	}

	if !cfg.Configured {
		return CheckUpdateResult{
			Configured:       false,
			Latest:           nil,
			HasUpdate:        false,
			InstalledVersion: installedVersion,
		}, nil
	}

	release, err := m.fetchReleaseManifest(ctx, cfg)
	if err != nil {
		return CheckUpdateResult{}, err
	}

	now := time.Now().UTC().Format(time.RFC3339)
	m.mu.Lock()
	cp := *release
	m.latest = &cp
	m.lastCheckedAt = now
	m.mu.Unlock()

	hasUpdate := release.PackVersion != "" && release.PackVersion != installedVersion
	return CheckUpdateResult{
		Configured:       true,
		Latest:           release,
		HasUpdate:        hasUpdate,
		InstalledVersion: installedVersion,
	}, nil
}

// StartDownload starts an asynchronous Release pack download + SHA-256 verification + safe extraction.
func (m *PackManager) StartDownload(overrideManifestURL string) (PackStatusSnapshot, error) {
	cfg, err := ResolveConfig(overrideManifestURL, m.allowLoopbackHTTP)
	if err != nil {
		return PackStatusSnapshot{}, err
	}
	if !cfg.Configured {
		return PackStatusSnapshot{}, fmt.Errorf("%w: 未配置模板包发布仓库，请通过环境变量或本地导入安装", ErrNotConfigured)
	}

	m.mu.Lock()
	if m.state.IsActive() {
		m.mu.Unlock()
		return PackStatusSnapshot{}, fmt.Errorf("%w: 模板包正在下载或解压中，请稍候", ErrDownloadActive)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	m.runSeq++
	seq := m.runSeq
	m.cancelFunc = cancel
	m.runDone = done
	m.discardOnCancel = false
	m.state = PackStateChecking
	m.downloadedBytes = 0
	m.totalBytes = 0
	m.speedBytesPerSec = 0
	m.percent = 0
	m.extractProcessed = 0
	m.extractTotal = 0
	m.targetVersion = ""
	m.errorMessage = ""

	manifest, meta, _ := m.store.LoadInstalledPack()
	snap := m.snapshotLocked(cfg, manifest, meta)
	m.mu.Unlock()

	go m.runDownload(seq, ctx, done, cfg)
	return snap, nil
}

// Cancel cancels an in-flight download/extraction. By default the .part file is
// preserved for future Range 206 resume unless discardPartial is true.
func (m *PackManager) Cancel(discardPartial bool) PackStatusSnapshot {
	m.mu.Lock()
	active := m.state.IsActive()
	cancel := m.cancelFunc
	done := m.runDone
	if active {
		m.discardOnCancel = discardPartial
	}
	m.mu.Unlock()

	if active && cancel != nil {
		cancel()
		if done != nil {
			select {
			case <-done:
			case <-time.After(3 * time.Second):
			}
		}
	}

	if discardPartial {
		m.removePartialFiles()
	}

	if !active {
		m.mu.Lock()
		if m.state != PackStateInstalled {
			m.state = PackStateCancelled
		}
		m.speedBytesPerSec = 0
		m.mu.Unlock()
	}

	return m.Status()
}

// ImportLocalZipFile validates and atomically installs a local .zip pack archive.
func (m *PackManager) ImportLocalZipFile(ctx context.Context, zipPath string, expectedSHA256 string) (PackStatusSnapshot, error) {
	expected := strings.ToLower(strings.TrimSpace(expectedSHA256))
	if expected != "" && !IsValidSHA256Hex(expected) {
		return PackStatusSnapshot{}, fmt.Errorf("%w: expectedSha256 必须是 64 位十六进制 SHA-256 摘要", ErrValidation)
	}

	m.mu.Lock()
	if m.state.IsActive() {
		m.mu.Unlock()
		return PackStatusSnapshot{}, fmt.Errorf("%w: 模板包正在下载或解压中，暂无法导入", ErrDownloadActive)
	}
	m.state = PackStateVerifying
	m.downloadedBytes = 0
	m.totalBytes = 0
	m.speedBytesPerSec = 0
	m.percent = 0
	m.extractProcessed = 0
	m.extractTotal = 0
	m.targetVersion = ""
	m.errorMessage = ""
	m.mu.Unlock()

	actualHash, err := hashFileSHA256(ctx, zipPath)
	if err != nil {
		m.finishImportFailure(err)
		return PackStatusSnapshot{}, err
	}
	if expected != "" && !strings.EqualFold(actualHash, expected) {
		mismatchErr := fmt.Errorf("%w: 本地压缩包 SHA-256 不匹配（期望 %s，实际 %s）", ErrHashMismatch, expected, actualHash)
		m.finishImportFailure(mismatchErr)
		return PackStatusSnapshot{}, mismatchErr
	}

	meta, err := m.extractAndInstallZip(ctx, zipPath, actualHash, "local-import", filepath.Base(zipPath))
	if err != nil {
		m.finishImportFailure(err)
		return PackStatusSnapshot{}, err
	}

	m.mu.Lock()
	m.state = PackStateInstalled
	m.percent = 100
	m.speedBytesPerSec = 0
	m.targetVersion = meta.PackVersion
	m.errorMessage = ""
	m.mu.Unlock()

	m.notifyPackChanged()
	return m.Status(), nil
}

func (m *PackManager) finishImportFailure(err error) {
	manifest, _, _ := m.store.LoadInstalledPack()
	m.mu.Lock()
	m.speedBytesPerSec = 0
	if manifest != nil {
		// Preserve installed state metadata while surfacing the error message.
		m.state = PackStateInstalled
	} else {
		m.state = PackStateIdle
	}
	m.errorMessage = unwrapPromptTemplateMessage(err)
	m.mu.Unlock()
}

// Uninstall removes the installed official template pack and downloads cache
// while keeping user favorites and custom templates untouched.
func (m *PackManager) Uninstall() (PackStatusSnapshot, error) {
	m.mu.Lock()
	if m.state.IsActive() {
		m.mu.Unlock()
		return PackStatusSnapshot{}, fmt.Errorf("%w: 模板包正在下载或解压中，请先取消后再卸载", ErrDownloadActive)
	}
	m.mu.Unlock()

	if m.packDir != "" {
		if err := os.RemoveAll(m.packDir); err != nil {
			return PackStatusSnapshot{}, fmt.Errorf("卸载模板包失败：%w", err)
		}
	}
	if m.packBakDir != "" {
		_ = os.RemoveAll(m.packBakDir)
	}
	if m.packMetaPath != "" {
		_ = os.Remove(m.packMetaPath)
	}
	m.removePartialFiles()
	m.cleanupStaleStagingDirs()

	m.notifyPackChanged()

	m.mu.Lock()
	m.state = PackStateIdle
	m.downloadedBytes = 0
	m.totalBytes = 0
	m.speedBytesPerSec = 0
	m.percent = 0
	m.extractProcessed = 0
	m.extractTotal = 0
	m.targetVersion = ""
	m.errorMessage = ""
	m.mu.Unlock()

	return m.Status(), nil
}

func (m *PackManager) runDownload(seq uint64, ctx context.Context, done chan struct{}, cfg ResolvedConfig) {
	defer close(done)
	defer func() {
		m.mu.Lock()
		if m.runSeq == seq {
			m.cancelFunc = nil
		}
		m.mu.Unlock()
	}()

	release, err := m.fetchReleaseManifest(ctx, cfg)
	if err != nil {
		m.finishDownloadErr(seq, ctx, err, "")
		return
	}

	now := time.Now().UTC().Format(time.RFC3339)
	m.mu.Lock()
	cp := *release
	m.latest = &cp
	m.lastCheckedAt = now
	m.targetVersion = release.PackVersion
	m.totalBytes = release.SizeBytes
	m.state = PackStateDownloading
	m.mu.Unlock()

	if err := os.MkdirAll(m.downloadsDir, 0o750); err != nil {
		m.finishDownloadErr(seq, ctx, fmt.Errorf("无法创建下载目录：%w", err), "")
		return
	}
	partPath := filepath.Join(m.downloadsDir, release.ZipFileName+".part")

	// If an existing .part file already matches expected size, verify first before re-downloading.
	skipDownload := false
	if info, statErr := os.Stat(partPath); statErr == nil && !info.IsDir() {
		if release.SizeBytes > 0 && info.Size() == release.SizeBytes {
			m.mu.Lock()
			m.state = PackStateVerifying
			m.downloadedBytes = info.Size()
			m.percent = 100
			m.mu.Unlock()
			if actual, hErr := hashFileSHA256(ctx, partPath); hErr == nil && strings.EqualFold(actual, release.SHA256) {
				skipDownload = true
			} else if ctx.Err() == nil {
				// Stale complete .part file with wrong hash; wipe and re-download fresh.
				_ = os.Remove(partPath)
				m.mu.Lock()
				m.state = PackStateDownloading
				m.downloadedBytes = 0
				m.percent = 0
				m.mu.Unlock()
			}
		} else if release.SizeBytes > 0 && info.Size() > release.SizeBytes {
			_ = os.Remove(partPath)
		}
	}

	if !skipDownload {
		if err := m.downloadWithResume(ctx, cfg, release, partPath); err != nil {
			m.finishDownloadErr(seq, ctx, err, partPath)
			return
		}
	}

	m.mu.Lock()
	m.state = PackStateVerifying
	m.speedBytesPerSec = 0
	m.mu.Unlock()

	actualHash, err := hashFileSHA256(ctx, partPath)
	if err != nil {
		m.finishDownloadErr(seq, ctx, err, partPath)
		return
	}
	if !strings.EqualFold(actualHash, release.SHA256) {
		_ = os.Remove(partPath)
		m.finishDownloadErr(seq, ctx, fmt.Errorf("%w: 模板包 SHA-256 校验失败，已清理损坏下载文件", ErrHashMismatch), "")
		return
	}

	meta, err := m.extractAndInstallZip(ctx, partPath, actualHash, "release", release.ZipFileName)
	if err != nil {
		if ctx.Err() == nil {
			_ = os.Remove(partPath)
		}
		m.finishDownloadErr(seq, ctx, err, partPath)
		return
	}

	_ = os.Remove(partPath)

	m.mu.Lock()
	m.state = PackStateInstalled
	m.percent = 100
	m.speedBytesPerSec = 0
	m.targetVersion = meta.PackVersion
	m.errorMessage = ""
	m.mu.Unlock()

	m.notifyPackChanged()
}

func (m *PackManager) finishDownloadErr(seq uint64, ctx context.Context, err error, partPath string) {
	m.mu.Lock()
	discard := m.discardOnCancel
	m.speedBytesPerSec = 0
	if errors.Is(err, context.Canceled) || ctx.Err() != nil {
		m.state = PackStateCancelled
		m.errorMessage = ""
	} else {
		m.state = PackStateError
		m.errorMessage = unwrapPromptTemplateMessage(err)
	}
	m.mu.Unlock()

	if discard && partPath != "" {
		_ = os.Remove(partPath)
	}
}

func (m *PackManager) newHTTPClient(cfg ResolvedConfig, overallTimeout time.Duration) *http.Client {
	var rt http.RoundTripper
	if m.transportOverride != nil {
		rt = m.transportOverride
	} else {
		dialer := &net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
		}
		rt = &http.Transport{
			Proxy: desktopnet.Proxy,
			DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
				if desktopnet.ConfiguredProxyAddress(addr) {
					return dialer.DialContext(ctx, network, addr)
				}
				host, port, splitErr := net.SplitHostPort(addr)
				if splitErr != nil {
					return nil, splitErr
				}
				normAddr := net.JoinHostPort(strings.ToLower(strings.Trim(host, "[]")), port)
				if isLoopbackHostname(host) && (cfg.AllowAnyLoopbackHTTP || (cfg.AllowedLoopbackHost != "" && strings.EqualFold(normAddr, cfg.AllowedLoopbackHost))) {
					return dialer.DialContext(ctx, network, addr)
				}
				ips, lookupErr := net.DefaultResolver.LookupIPAddr(ctx, host)
				if lookupErr != nil {
					return nil, lookupErr
				}
				for _, ipAddr := range ips {
					if isDisallowedIP(ipAddr.IP) {
						return nil, fmt.Errorf("%w: 远端域名解析到禁止访问的内网或本机地址", ErrSSRFBlocked)
					}
				}
				var lastErr error
				for _, ipAddr := range ips {
					conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
					if dialErr == nil {
						return conn, nil
					}
					lastErr = dialErr
				}
				if lastErr != nil {
					return nil, lastErr
				}
				return nil, fmt.Errorf("%w: 无法连接远端主机", ErrUpstream)
			},
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          10,
			IdleConnTimeout:       60 * time.Second,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
		}
	}
	return &http.Client{
		Transport: rt,
		Timeout:   overallTimeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return fmt.Errorf("%w: 重定向次数过多", ErrUpstream)
			}
			if _, err := ValidateRemoteURL(req.URL.String(), cfg.AllowedLoopbackHost, cfg.AllowAnyLoopbackHTTP); err != nil {
				return err
			}
			// Preserve Range header across redirects when resuming.
			if len(via) > 0 {
				if rng := via[0].Header.Get("Range"); rng != "" && req.Header.Get("Range") == "" {
					req.Header.Set("Range", rng)
				}
			}
			return nil
		},
	}
}

func (m *PackManager) fetchReleaseManifest(ctx context.Context, cfg ResolvedConfig) (*ReleaseManifest, error) {
	if _, err := ValidateRemoteURL(cfg.ManifestURL, cfg.AllowedLoopbackHost, cfg.AllowAnyLoopbackHTTP); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cfg.ManifestURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: 无法构建清单元信息请求：%v", ErrValidation, err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "LingshuDesktop-PromptTemplates/1.0")

	client := m.newHTTPClient(cfg, 30*time.Second)
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrSSRFBlocked) || errors.Is(err, context.Canceled) {
			return nil, err
		}
		return nil, fmt.Errorf("%w: 拉取模板包元信息失败：%v", ErrUpstream, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: 模板包元信息返回 HTTP %d", ErrUpstream, resp.StatusCode)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, MaxReleaseManifestBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: 读取模板包元信息失败：%v", ErrUpstream, err)
	}
	if len(raw) > MaxReleaseManifestBytes {
		return nil, fmt.Errorf("%w: 模板包元信息体积过大", ErrUpstream)
	}

	var release ReleaseManifest
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&release); err != nil {
		return nil, fmt.Errorf("%w: 模板包元信息 JSON 格式无效", ErrUpstream)
	}
	if release.SchemaVersion != ReleaseSchemaVersion {
		return nil, fmt.Errorf("%w: 不支持的模板包元信息 schemaVersion=%d", ErrUpstream, release.SchemaVersion)
	}
	if strings.TrimSpace(release.PackVersion) == "" {
		return nil, fmt.Errorf("%w: 模板包元信息缺少 packVersion", ErrUpstream)
	}
	if !IsValidZipFileName(release.ZipFileName) {
		return nil, fmt.Errorf("%w: 模板包元信息 zipFileName 非法", ErrUpstream)
	}
	if !IsValidSHA256Hex(release.SHA256) {
		return nil, fmt.Errorf("%w: 模板包元信息缺少合法 sha256", ErrUpstream)
	}
	release.SHA256 = strings.ToLower(strings.TrimSpace(release.SHA256))
	if _, err := ValidateRemoteURL(release.DownloadURL, cfg.AllowedLoopbackHost, cfg.AllowAnyLoopbackHTTP); err != nil {
		return nil, err
	}
	return &release, nil
}

func (m *PackManager) downloadWithResume(ctx context.Context, cfg ResolvedConfig, release *ReleaseManifest, partPath string) error {
	if _, err := ValidateRemoteURL(release.DownloadURL, cfg.AllowedLoopbackHost, cfg.AllowAnyLoopbackHTTP); err != nil {
		return err
	}

	client := m.newHTTPClient(cfg, 0)
	for attempt := 0; attempt < 2; attempt++ {
		var offset int64
		if info, err := os.Stat(partPath); err == nil && !info.IsDir() && info.Size() > 0 {
			offset = info.Size()
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, release.DownloadURL, nil)
		if err != nil {
			return fmt.Errorf("%w: 无法构建下载请求：%v", ErrValidation, err)
		}
		req.Header.Set("User-Agent", "LingshuDesktop-PromptTemplates/1.0")
		if offset > 0 {
			req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
		}

		resp, err := client.Do(req)
		if err != nil {
			if errors.Is(err, ErrSSRFBlocked) || errors.Is(err, context.Canceled) {
				return err
			}
			return fmt.Errorf("%w: 模板包下载连接失败：%v", ErrUpstream, err)
		}

		if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable && offset > 0 && attempt == 0 {
			_ = resp.Body.Close()
			_ = os.Remove(partPath)
			continue
		}

		var (
			f          *os.File
			totalBytes = release.SizeBytes
		)

		switch resp.StatusCode {
		case http.StatusPartialContent:
			if offset <= 0 {
				_ = resp.Body.Close()
				return fmt.Errorf("%w: 服务端返回异常 206 响应", ErrUpstream)
			}
			if crStart, crTotal, ok := parseContentRange(resp.Header.Get("Content-Range")); ok {
				if crStart != offset {
					// Mismatched range start -> reset cleanly and retry once from 0.
					_ = resp.Body.Close()
					_ = os.Remove(partPath)
					if attempt == 0 {
						continue
					}
					return fmt.Errorf("%w: 断点续传偏移不一致", ErrUpstream)
				}
				if crTotal > 0 {
					totalBytes = crTotal
				}
			} else if resp.ContentLength > 0 {
				totalBytes = offset + resp.ContentLength
			}
			f, err = os.OpenFile(partPath, os.O_WRONLY|os.O_APPEND, 0o600)
			if err != nil {
				_ = resp.Body.Close()
				return fmt.Errorf("无法追加写入断点续传文件：%w", err)
			}

		case http.StatusOK:
			// Server ignored Range or fresh download: reset partial file from byte 0.
			offset = 0
			if resp.ContentLength > 0 {
				totalBytes = resp.ContentLength
			}
			f, err = os.OpenFile(partPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
			if err != nil {
				_ = resp.Body.Close()
				return fmt.Errorf("无法创建模板包下载文件：%w", err)
			}

		default:
			status := resp.StatusCode
			_ = resp.Body.Close()
			return fmt.Errorf("%w: 模板包下载失败（HTTP %d）", ErrUpstream, status)
		}

		if totalBytes > MaxZipUploadBytes {
			_ = f.Close()
			_ = resp.Body.Close()
			_ = os.Remove(partPath)
			return fmt.Errorf("%w: 模板包大小超过上限（最大 300 MiB）", ErrTooLarge)
		}

		streamErr := m.streamToFile(ctx, f, resp.Body, offset, totalBytes)
		syncErr := f.Sync()
		closeErr := f.Close()
		_ = resp.Body.Close()

		if streamErr != nil {
			return streamErr
		}
		if syncErr != nil {
			return fmt.Errorf("模板包落盘失败：%w", syncErr)
		}
		if closeErr != nil {
			return fmt.Errorf("关闭模板包文件失败：%w", closeErr)
		}
		return nil
	}

	return fmt.Errorf("%w: 模板包断点续传重试失败", ErrUpstream)
}

func (m *PackManager) streamToFile(ctx context.Context, dst *os.File, src io.Reader, startOffset, totalBytes int64) error {
	downloaded := startOffset
	m.updateDownloadProgress(downloaded, totalBytes, 0)

	buf := make([]byte, 32*1024)
	windowStart := time.Now()
	var windowBytes int64
	var currentSpeed int64

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, readErr := src.Read(buf)
		if n > 0 {
			if downloaded+int64(n) > MaxZipUploadBytes {
				return fmt.Errorf("%w: 模板包大小超过上限（最大 300 MiB）", ErrTooLarge)
			}
			written, writeErr := dst.Write(buf[:n])
			if writeErr != nil {
				return fmt.Errorf("写入模板包文件失败：%w", writeErr)
			}
			if written != n {
				return io.ErrShortWrite
			}
			downloaded += int64(written)
			windowBytes += int64(written)

			elapsed := time.Since(windowStart)
			if elapsed >= 250*time.Millisecond {
				currentSpeed = int64(float64(windowBytes) / elapsed.Seconds())
				windowStart = time.Now()
				windowBytes = 0
				m.updateDownloadProgress(downloaded, totalBytes, currentSpeed)
			} else {
				m.updateDownloadProgress(downloaded, totalBytes, currentSpeed)
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				if elapsed := time.Since(windowStart); elapsed > 0 && windowBytes > 0 && currentSpeed == 0 {
					currentSpeed = int64(float64(windowBytes) / elapsed.Seconds())
				}
				m.updateDownloadProgress(downloaded, totalBytes, currentSpeed)
				return nil
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("%w: 下载流中断：%v", ErrUpstream, readErr)
		}
	}
}

func (m *PackManager) updateDownloadProgress(downloaded, total, speed int64) {
	percent := 0.0
	if total > 0 {
		percent = math.Min(100, math.Round((float64(downloaded)/float64(total))*1000)/10)
	}
	m.mu.Lock()
	m.downloadedBytes = downloaded
	if total > 0 {
		m.totalBytes = total
	}
	m.speedBytesPerSec = speed
	m.percent = percent
	m.mu.Unlock()
}

func parseContentRange(header string) (start, total int64, ok bool) {
	// Format: "bytes <start>-<end>/<total>"
	trimmed := strings.TrimSpace(header)
	if !strings.HasPrefix(strings.ToLower(trimmed), "bytes ") {
		return 0, 0, false
	}
	spec := strings.TrimSpace(trimmed[6:])
	rangePart, totalPart, found := strings.Cut(spec, "/")
	if !found {
		return 0, 0, false
	}
	startStr, _, dashFound := strings.Cut(rangePart, "-")
	if !dashFound {
		return 0, 0, false
	}
	s, err := strconv.ParseInt(strings.TrimSpace(startStr), 10, 64)
	if err != nil || s < 0 {
		return 0, 0, false
	}
	var t int64
	if strings.TrimSpace(totalPart) != "*" {
		parsedTotal, tErr := strconv.ParseInt(strings.TrimSpace(totalPart), 10, 64)
		if tErr != nil || parsedTotal <= 0 {
			return 0, 0, false
		}
		t = parsedTotal
	}
	return s, t, true
}

func (m *PackManager) removePartialFiles() {
	if m.downloadsDir == "" {
		return
	}
	entries, err := os.ReadDir(m.downloadsDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".part") {
			_ = os.Remove(filepath.Join(m.downloadsDir, entry.Name()))
		}
	}
}

func (m *PackManager) cleanupStaleStagingDirs() {
	if m.downloadsDir == "" {
		return
	}
	entries, err := os.ReadDir(m.downloadsDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(entry.Name(), "stage-") {
			_ = os.RemoveAll(filepath.Join(m.downloadsDir, entry.Name()))
		}
	}
}

func (m *PackManager) notifyPackChanged() {
	if m.store != nil {
		m.store.InvalidatePackCache()
	}
	if m.onPackChanged != nil {
		m.onPackChanged()
	}
}

func unwrapPromptTemplateMessage(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	for _, sentinel := range []error{
		ErrValidation,
		ErrNotFound,
		ErrConflict,
		ErrUserStoreCorrupted,
		ErrDownloadActive,
		ErrNotConfigured,
		ErrSSRFBlocked,
		ErrUpstream,
		ErrInvalidPack,
		ErrHashMismatch,
		ErrTooLarge,
		ErrResourceUnavailable,
	} {
		prefix := sentinel.Error() + ": "
		if strings.HasPrefix(msg, prefix) {
			return strings.TrimPrefix(msg, prefix)
		}
	}
	return msg
}

// Service bundles Store and PackManager as a cohesive domain service for handlers.
type Service struct {
	Store       *Store
	PackManager *PackManager
}

// NewService constructs a ready-to-use prompt templates domain service under <dataDir>/lingshu/.
func NewService(dataDir string, opts ...PackManagerOptions) *Service {
	var opt PackManagerOptions
	if len(opts) > 0 {
		opt = opts[0]
	}
	store := NewStore(dataDir)
	mgr := NewPackManager(store, opt)
	return &Service{
		Store:       store,
		PackManager: mgr,
	}
}

// Catalog returns the combined catalog snapshot with live pack status.
func (s *Service) Catalog() (CatalogResponse, error) {
	return s.Store.Catalog(s.PackManager.Status())
}

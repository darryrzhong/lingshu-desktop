package prompttemplates

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func makeMinimalPNGBytes(t *testing.T, w, h int, fill color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, fill)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

// makeMinimalWebPBytes produces a valid 1x1 lossless VP8L WebP byte slice.
func makeMinimalWebPBytes() []byte {
	// Standard 1x1 WebP (VP8L) image payload (26 bytes).
	return []byte{
		0x52, 0x49, 0x46, 0x46, // RIFF
		0x1a, 0x00, 0x00, 0x00, // file size - 8
		0x57, 0x45, 0x42, 0x50, // WEBP
		0x56, 0x50, 0x38, 0x4c, // VP8L
		0x0d, 0x00, 0x00, 0x00, // chunk size
		0x2f, 0x00, 0x00, 0x00, // signature + 1x1 dims
		0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00,
	}
}

func buildValidTestPackZip(t *testing.T, packVersion string, caseCount int) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	webpData := makeMinimalWebPBytes()
	pngData := makeMinimalPNGBytes(t, 12, 16, color.RGBA{R: 40, G: 120, B: 220, A: 255})

	items := make([]BuiltinManifestItem, 0, caseCount)
	for i := 1; i <= caseCount; i++ {
		thumbName := fmt.Sprintf("case-%d.webp", i)
		origName := fmt.Sprintf("case-%d.png", i)
		items = append(items, BuiltinManifestItem{
			ID:            fmt.Sprintf("builtin-%d", i),
			CaseNumber:    i,
			Title:         fmt.Sprintf("测试模板 %d (%s)", i, packVersion),
			Prompt:        fmt.Sprintf("高质量电影感画面 %d，版本 %s", i, packVersion),
			Category:      "photography",
			Tags:          []string{"Portrait", "Studio"},
			Featured:      i == 1,
			ThumbFile:     thumbName,
			OriginalFile:  origName,
			ThumbWidth:    600,
			ThumbHeight:   800,
			NaturalWidth:  12,
			NaturalHeight: 16,
			AspectRatio:   "3:4",
			SourceLabel:   "@tester",
			SourceUrl:     "https://example.com/case",
		})
		writeZipStoredEntry(t, zw, "thumbs/"+thumbName, webpData)
		writeZipStoredEntry(t, zw, "originals/"+origName, pngData)
	}

	manifest := PackManifest{
		SchemaVersion: ManifestSchemaVersion,
		PackVersion:   packVersion,
		UpstreamRepo:  "freestylefly/awesome-gpt-image-2",
		UpstreamRef:   "deadbeef1234",
		GeneratedAt:   "2026-12-25T00:00:00Z",
		CaseCount:     len(items),
		Items:         items,
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	writeZipStoredEntry(t, zw, PackManifestFileName, manifestBytes)
	writeZipStoredEntry(t, zw, PackLicenseFileName, []byte("MIT License\n"))

	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	raw := buf.Bytes()
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:])
}

func writeZipStoredEntry(t *testing.T, zw *zip.Writer, name string, data []byte) {
	t.Helper()
	hdr := &zip.FileHeader{
		Name:   name,
		Method: zip.Store,
	}
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		t.Fatalf("create zip entry %s: %v", name, err)
	}
	if _, err := w.Write(data); err != nil {
		t.Fatalf("write zip entry %s: %v", name, err)
	}
}

func writeCustomZip(t *testing.T, path string, entries map[string][]byte, method uint16) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	for name, data := range entries {
		hdr := &zip.FileHeader{Name: name, Method: method}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
}

func waitForPackTerminalState(t *testing.T, mgr *PackManager, timeout time.Duration) PackStatusSnapshot {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		snap := mgr.Status()
		if !snap.State.IsActive() {
			return snap
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for pack manager terminal state; current=%+v", mgr.Status())
	return PackStatusSnapshot{}
}

func TestConfigResolutionAndSSRFGuards(t *testing.T) {
	origDefault := DefaultReleaseRepo
	t.Cleanup(func() { DefaultReleaseRepo = origDefault })

	t.Setenv(EnvManifestURL, "")
	t.Setenv(EnvReleaseRepo, "")
	DefaultReleaseRepo = ""

	// Unconfigured
	cfg, err := ResolveConfig("", false)
	if err != nil || cfg.Configured {
		t.Fatalf("expected unconfigured, got cfg=%+v err=%v", cfg, err)
	}

	// DefaultReleaseRepo fallback builds fixed tag prompt-templates-latest URL
	DefaultReleaseRepo = "myorg/lingshu-desktop"
	cfg, err = ResolveConfig("", false)
	if err != nil || !cfg.Configured || cfg.ReleaseRepo != "myorg/lingshu-desktop" {
		t.Fatalf("unexpected default repo cfg=%+v err=%v", cfg, err)
	}
	wantURL := "https://github.com/myorg/lingshu-desktop/releases/download/prompt-templates-latest/prompt-templates-release.json"
	if cfg.ManifestURL != wantURL {
		t.Fatalf("manifestURL = %q, want %q", cfg.ManifestURL, wantURL)
	}

	// EnvReleaseRepo overrides DefaultReleaseRepo
	t.Setenv(EnvReleaseRepo, "custom-user/custom-repo")
	cfg, err = ResolveConfig("", false)
	if err != nil || cfg.ReleaseRepo != "custom-user/custom-repo" {
		t.Fatalf("expected env repo override, got cfg=%+v err=%v", cfg, err)
	}

	// EnvManifestURL overrides EnvReleaseRepo
	t.Setenv(EnvManifestURL, "https://mirror.example.com/prompt-templates-release.json")
	cfg, err = ResolveConfig("", false)
	if err != nil || cfg.ManifestURL != "https://mirror.example.com/prompt-templates-release.json" {
		t.Fatalf("expected env manifest override, got cfg=%+v err=%v", cfg, err)
	}

	// Reject glanderness/BeefTV everywhere (case-insensitive)
	t.Setenv(EnvManifestURL, "")
	t.Setenv(EnvReleaseRepo, "glanderness/BeefTV")
	if _, err := ResolveConfig("", false); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected BeefTV env repo rejection, got %v", err)
	}
	t.Setenv(EnvReleaseRepo, "")
	DefaultReleaseRepo = "GLANDERNESS/beeftv"
	if _, err := ResolveConfig("", false); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected BeefTV DefaultReleaseRepo rejection, got %v", err)
	}
	DefaultReleaseRepo = ""
	if _, err := ResolveConfig("https://github.com/glanderness/BeefTV/releases/download/prompt-templates-latest/prompt-templates-release.json", false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected BeefTV URL rejection, got %v", err)
	}

	// SSRF blocked cases
	blockedURLs := []string{
		"http://example.com/release.json",
		"http://127.0.0.1:18080/release.json",
		"https://169.254.169.254/latest/meta-data/",
		"https://10.0.0.1/release.json",
		"https://127.0.0.1/release.json",
		"https://localhost/release.json",
		"file:///etc/passwd",
		"https://user:pass@example.com/release.json",
	}
	for _, raw := range blockedURLs {
		if _, err := ValidateRemoteURL(raw, "", false); !errors.Is(err, ErrSSRFBlocked) {
			t.Errorf("expected SSRF block for %q, got %v", raw, err)
		}
	}

	// Explicit loopback env manifest allows ONLY that exact loopback origin
	t.Setenv(EnvManifestURL, "http://127.0.0.1:19999/prompt-templates-release.json")
	cfg, err = ResolveConfig("", false)
	if err != nil || !cfg.Configured {
		t.Fatalf("expected loopback env manifest allowed, got cfg=%+v err=%v", cfg, err)
	}
	if _, err := ValidateRemoteURL("http://127.0.0.1:19999/pack.zip", cfg.AllowedLoopbackHost, false); err != nil {
		t.Fatalf("same loopback origin zip should be allowed: %v", err)
	}
	if _, err := ValidateRemoteURL("http://127.0.0.1:18888/other.zip", cfg.AllowedLoopbackHost, false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("different loopback port must be SSRF blocked, got %v", err)
	}
}

func TestPackManagerDownloadResumeCancelUpgradeAndRollback(t *testing.T) {
	zipV1, shaV1 := buildValidTestPackZip(t, "2026.12.25", 3)
	zipV2, shaV2 := buildValidTestPackZip(t, "2026.12.26", 4)

	var (
		activeVersion atomic.Value
		activeZip     atomic.Value
		activeSHA     atomic.Value
		ignoreRange   atomic.Bool
		rangeSeen     atomic.Bool
		slowStream    atomic.Bool
	)
	activeVersion.Store("2026.12.25")
	activeZip.Store(zipV1)
	activeSHA.Store(shaV1)

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ver := activeVersion.Load().(string)
		zipBytes := activeZip.Load().([]byte)
		sha := activeSHA.Load().(string)
		zipName := fmt.Sprintf("lingshu-prompt-templates-v%s.zip", ver)

		switch r.URL.Path {
		case "/prompt-templates-release.json":
			rel := ReleaseManifest{
				SchemaVersion: ReleaseSchemaVersion,
				PackVersion:   ver,
				UpstreamRepo:  "freestylefly/awesome-gpt-image-2",
				UpstreamRef:   "abc123",
				CaseCount:     3,
				ZipFileName:   zipName,
				DownloadURL:   srv.URL + "/" + zipName,
				SizeBytes:     int64(len(zipBytes)),
				SHA256:        sha,
				PublishedAt:   "2026-12-25T00:00:00Z",
				Notes:         "test release",
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(rel)
			return

		case "/" + zipName:
			if rng := r.Header.Get("Range"); rng != "" && !ignoreRange.Load() {
				rangeSeen.Store(true)
				if strings.HasPrefix(rng, "bytes=") {
					startStr := strings.TrimSuffix(strings.TrimPrefix(rng, "bytes="), "-")
					start, err := strconv.Atoi(startStr)
					if err == nil && start >= 0 && start < len(zipBytes) {
						part := zipBytes[start:]
						w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(zipBytes)-1, len(zipBytes)))
						w.Header().Set("Content-Length", strconv.Itoa(len(part)))
						w.WriteHeader(http.StatusPartialContent)
						_, _ = w.Write(part)
						return
					}
				}
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(zipBytes)))
			w.WriteHeader(http.StatusOK)
			if slowStream.Load() {
				flusher, _ := w.(http.Flusher)
				chunk := max(1, len(zipBytes)/20)
				for off := 0; off < len(zipBytes); off += chunk {
					end := min(len(zipBytes), off+chunk)
					if _, err := w.Write(zipBytes[off:end]); err != nil {
						return
					}
					if flusher != nil {
						flusher.Flush()
					}
					select {
					case <-r.Context().Done():
						return
					case <-time.After(30 * time.Millisecond):
					}
				}
				return
			}
			_, _ = w.Write(zipBytes)
			return

		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	manifestURL := srv.URL + "/prompt-templates-release.json"
	t.Setenv(EnvManifestURL, manifestURL)

	dataDir := t.TempDir()
	svc := NewService(dataDir)

	// 1. CheckUpdate sees v1 available
	checkRes, err := svc.PackManager.CheckUpdate(context.Background(), "")
	if err != nil {
		t.Fatalf("CheckUpdate failed: %v", err)
	}
	if !checkRes.Configured || !checkRes.HasUpdate || checkRes.Latest == nil || checkRes.Latest.PackVersion != "2026.12.25" {
		t.Fatalf("unexpected CheckUpdate result: %+v", checkRes)
	}

	// 2. Start slow download, verify singleton 409 conflict, then cancel keeping .part
	slowStream.Store(true)
	if _, err := svc.PackManager.StartDownload(""); err != nil {
		t.Fatalf("StartDownload slow failed: %v", err)
	}
	// Wait until downloading has written at least some bytes
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snap := svc.PackManager.Status()
		if snap.State == PackStateDownloading && snap.DownloadedBytes > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	// Singleton guard: second StartDownload must fail with ErrDownloadActive
	if _, err := svc.PackManager.StartDownload(""); !errors.Is(err, ErrDownloadActive) {
		t.Fatalf("expected ErrDownloadActive during active download, got %v", err)
	}

	cancelSnap := svc.PackManager.Cancel(false)
	if cancelSnap.State != PackStateCancelled {
		t.Fatalf("expected cancelled state, got %+v", cancelSnap)
	}
	if !cancelSnap.HasPartialDownload {
		t.Fatalf("expected .part file retained on Cancel(false), got %+v", cancelSnap)
	}

	// 3. Resume download using Range 206 -> completes & installs v1
	slowStream.Store(false)
	rangeSeen.Store(false)
	if _, err := svc.PackManager.StartDownload(""); err != nil {
		t.Fatalf("StartDownload resume failed: %v", err)
	}
	snap := waitForPackTerminalState(t, svc.PackManager, 5*time.Second)
	if snap.State != PackStateInstalled || !snap.Installed || snap.InstalledVersion != "2026.12.25" || snap.CaseCount != 3 {
		t.Fatalf("expected v1 installed, got %+v", snap)
	}
	if !rangeSeen.Load() {
		t.Fatalf("expected Range header to be sent for 206 resume")
	}

	// Verify catalog reflects 3 builtin items
	cat, err := svc.Catalog()
	if err != nil {
		t.Fatalf("Catalog failed: %v", err)
	}
	if cat.BuiltinCount != 3 || len(cat.Items) != 3 {
		t.Fatalf("expected 3 builtin items, got count=%d len=%d", cat.BuiltinCount, len(cat.Items))
	}

	// 4. Tampered SHA-256 on v2 must reject and preserve installed v1 intact
	activeVersion.Store("2026.12.26")
	activeZip.Store(zipV2)
	activeSHA.Store(strings.Repeat("0", 64))
	if _, err := svc.PackManager.StartDownload(""); err != nil {
		t.Fatalf("StartDownload tampered v2 failed: %v", err)
	}
	errSnap := waitForPackTerminalState(t, svc.PackManager, 5*time.Second)
	if errSnap.State != PackStateError || !errSnap.Installed || errSnap.InstalledVersion != "2026.12.25" {
		t.Fatalf("tampered SHA-256 should error while keeping v1 installed, got %+v", errSnap)
	}
	if errSnap.HasPartialDownload {
		t.Fatalf("expected corrupted .part cleaned up after SHA mismatch")
	}

	// 5. Server returning 200 OK instead of 206 resets stale .part and upgrades cleanly to v2
	activeSHA.Store(shaV2)
	ignoreRange.Store(true)
	partPath := filepath.Join(svc.Store.PackRootDir(), "downloads", "lingshu-prompt-templates-v2026.12.26.zip.part")
	if err := os.WriteFile(partPath, []byte("stale-partial-prefix"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PackManager.StartDownload(""); err != nil {
		t.Fatalf("StartDownload v2 (200 auto-reset) failed: %v", err)
	}
	v2Snap := waitForPackTerminalState(t, svc.PackManager, 5*time.Second)
	if v2Snap.State != PackStateInstalled || v2Snap.InstalledVersion != "2026.12.26" || v2Snap.CaseCount != 4 {
		t.Fatalf("expected v2 installed after 200 auto-reset, got %+v", v2Snap)
	}
	if _, err := os.Stat(filepath.Join(svc.Store.PackRootDir(), "pack.bak")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pack.bak removed after atomic swap, err=%v", err)
	}

	// 6. Cancel(true) discards partial download files
	if err := os.WriteFile(partPath, []byte("discard-me"), 0o600); err != nil {
		t.Fatal(err)
	}
	discardSnap := svc.PackManager.Cancel(true)
	if discardSnap.HasPartialDownload {
		t.Fatalf("expected Cancel(true) to remove .part files")
	}
}

func TestPackManagerZipSecurityGuardsLocalImportAndUninstall(t *testing.T) {
	dataDir := t.TempDir()
	svc := NewService(dataDir)

	// Seed user favorite + custom template before pack operations
	custom, err := svc.Store.CreateCustom(CustomTemplateInput{
		Title:    "我的保留模板",
		Prompt:   "卸载官方包后仍应保留",
		Category: "poster",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.SetFavorite("builtin-1", true); err != nil {
		t.Fatal(err)
	}

	// 1. Valid local import with matching expectedSha256
	validBytes, validSHA := buildValidTestPackZip(t, "2026.12.25", 2)
	validZipPath := filepath.Join(t.TempDir(), "valid.zip")
	if err := os.WriteFile(validZipPath, validBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	snap, err := svc.PackManager.ImportLocalZipFile(context.Background(), validZipPath, validSHA)
	if err != nil {
		t.Fatalf("ImportLocalZipFile valid failed: %v", err)
	}
	if !snap.Installed || snap.InstalledSource != "local-import" || snap.CaseCount != 2 {
		t.Fatalf("unexpected local-import snapshot: %+v", snap)
	}

	// 2. Wrong expectedSha256 rejected and existing pack preserved
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), validZipPath, strings.Repeat("a", 64)); !errors.Is(err, ErrHashMismatch) {
		t.Fatalf("expected ErrHashMismatch, got %v", err)
	}
	if got := svc.PackManager.Status(); !got.Installed || got.InstalledVersion != "2026.12.25" {
		t.Fatalf("existing pack should remain intact after hash mismatch: %+v", got)
	}

	// 3. Zip Slip rejected
	slipZip := filepath.Join(t.TempDir(), "slip.zip")
	writeCustomZip(t, slipZip, map[string][]byte{
		"../evil.txt": []byte("pwned"),
	}, zip.Store)
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), slipZip, ""); !errors.Is(err, ErrInvalidPack) {
		t.Fatalf("expected Zip Slip ErrInvalidPack, got %v", err)
	}

	// 4. Disallowed file outside allowlist rejected
	disallowedZip := filepath.Join(t.TempDir(), "disallowed.zip")
	writeCustomZip(t, disallowedZip, map[string][]byte{
		"manifest.json":    []byte(`{}`),
		"thumbs/case.png":  []byte("not-webp"),
		"random/hello.txt": []byte("nope"),
	}, zip.Store)
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), disallowedZip, ""); !errors.Is(err, ErrInvalidPack) {
		t.Fatalf("expected allowlist ErrInvalidPack, got %v", err)
	}

	// 5. Zip Bomb: entry count > 3000 rejected
	manyEntriesZip := filepath.Join(t.TempDir(), "many-entries.zip")
	entries := make(map[string][]byte, MaxZipEntryCount+2)
	for i := 0; i < MaxZipEntryCount+1; i++ {
		entries[fmt.Sprintf("thumbs/c-%d.webp", i)] = []byte("x")
	}
	writeCustomZip(t, manyEntriesZip, entries, zip.Store)
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), manyEntriesZip, ""); !errors.Is(err, ErrInvalidPack) {
		t.Fatalf("expected entry-count Zip Bomb ErrInvalidPack, got %v", err)
	}

	// 6. Zip Bomb: single file > 20 MiB (compressed zeros) rejected
	bigFileZip := filepath.Join(t.TempDir(), "big-file.zip")
	writeCustomZip(t, bigFileZip, map[string][]byte{
		"originals/bomb.png": bytes.Repeat([]byte{0}, MaxZipSingleFileBytes+1024),
	}, zip.Deflate)
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), bigFileZip, ""); !errors.Is(err, ErrInvalidPack) {
		t.Fatalf("expected single-file Zip Bomb ErrInvalidPack, got %v", err)
	}

	// 7. Zip Bomb: total uncompressed > 500 MiB (26 x 20 MiB compressed zeros) rejected
	totalBombZip := filepath.Join(t.TempDir(), "total-bomb.zip")
	chunk20 := bytes.Repeat([]byte{0}, MaxZipSingleFileBytes)
	totalEntries := make(map[string][]byte, 26)
	for i := 0; i < 26; i++ {
		totalEntries[fmt.Sprintf("originals/part-%02d.png", i)] = chunk20
	}
	writeCustomZip(t, totalBombZip, totalEntries, zip.Deflate)
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), totalBombZip, ""); !errors.Is(err, ErrInvalidPack) {
		t.Fatalf("expected total-size Zip Bomb ErrInvalidPack, got %v", err)
	}

	// Confirm original valid pack is STILL intact after all failed malicious imports!
	if got := svc.PackManager.Status(); !got.Installed || got.InstalledVersion != "2026.12.25" {
		t.Fatalf("existing pack should remain intact after rejected imports: %+v", got)
	}

	// 8. Uninstall removes pack while preserving favorites & custom templates
	uninstalled, err := svc.PackManager.Uninstall()
	if err != nil {
		t.Fatalf("Uninstall failed: %v", err)
	}
	if uninstalled.Installed || uninstalled.State != PackStateIdle || uninstalled.CaseCount != 0 {
		t.Fatalf("expected uninstalled idle status, got %+v", uninstalled)
	}
	cat, err := svc.Catalog()
	if err != nil {
		t.Fatalf("Catalog after uninstall failed: %v", err)
	}
	if cat.BuiltinCount != 0 || cat.CustomCount != 1 || len(cat.Items) != 1 || cat.Items[0].ID != custom.ID {
		t.Fatalf("expected custom template preserved after uninstall, got %+v", cat)
	}
	if len(cat.Favorites) != 1 || cat.Favorites[0] != "builtin-1" {
		t.Fatalf("expected favorites preserved after uninstall, got %+v", cat.Favorites)
	}
}

func TestPackManagerInterruptedSwapRecovery(t *testing.T) {
	dataDir := t.TempDir()
	svc := NewService(dataDir)

	validBytes, validSHA := buildValidTestPackZip(t, "2026.12.25", 1)
	zipPath := filepath.Join(t.TempDir(), "valid.zip")
	if err := os.WriteFile(zipPath, validBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), zipPath, validSHA); err != nil {
		t.Fatal(err)
	}

	// Simulate crash mid-swap: pack/ moved to pack.bak/ and pack/ missing
	bakDir := filepath.Join(svc.Store.PackRootDir(), "pack.bak")
	if err := os.Rename(svc.Store.PackDir(), bakDir); err != nil {
		t.Fatal(err)
	}

	recovered := NewService(dataDir)
	snap := recovered.PackManager.Status()
	if !snap.Installed || snap.InstalledVersion != "2026.12.25" {
		t.Fatalf("expected pack.bak automatically restored on startup, got %+v", snap)
	}
}

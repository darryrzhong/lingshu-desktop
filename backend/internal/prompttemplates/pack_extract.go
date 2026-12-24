package prompttemplates

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func (m *PackManager) extractAndInstallZip(ctx context.Context, zipPath, sha256Hex, source, zipFileName string) (*PackMeta, error) {
	if err := os.MkdirAll(m.downloadsDir, 0o750); err != nil {
		return nil, fmt.Errorf("无法创建解压临时目录：%w", err)
	}

	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return nil, fmt.Errorf("%w: 无法打开模板包压缩文件", ErrInvalidPack)
	}
	defer zr.Close()

	if len(zr.File) == 0 {
		return nil, fmt.Errorf("%w: 模板包压缩文件为空", ErrInvalidPack)
	}
	if len(zr.File) > MaxZipEntryCount {
		return nil, fmt.Errorf("%w: 模板包文件数量超过安全上限（最多 %d 项）", ErrInvalidPack, MaxZipEntryCount)
	}

	stageDir := filepath.Join(m.downloadsDir, "stage-"+randomNonceHex())
	if err := os.MkdirAll(stageDir, 0o750); err != nil {
		return nil, fmt.Errorf("无法创建解压暂存目录：%w", err)
	}
	stagePromoted := false
	defer func() {
		if !stagePromoted {
			_ = os.RemoveAll(stageDir)
		}
	}()

	m.mu.Lock()
	m.state = PackStateExtracting
	m.extractProcessed = 0
	m.extractTotal = len(zr.File)
	m.mu.Unlock()

	var totalExtracted int64
	seenFiles := make(map[string]struct{}, len(zr.File))

	for i, f := range zr.File {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("%w: 模板包禁止包含符号链接：%s", ErrInvalidPack, f.Name)
		}

		cleanName, isDir, err := validateZipEntryPath(f.Name, f.FileInfo().IsDir())
		if err != nil {
			return nil, err
		}
		if isDir {
			m.mu.Lock()
			m.extractProcessed = i + 1
			m.mu.Unlock()
			continue
		}

		if _, dup := seenFiles[cleanName]; dup {
			return nil, fmt.Errorf("%w: 模板包存在重复文件路径：%s", ErrInvalidPack, cleanName)
		}
		seenFiles[cleanName] = struct{}{}

		if f.UncompressedSize64 > MaxZipSingleFileBytes {
			return nil, fmt.Errorf("%w: 模板包单文件体积超限：%s", ErrInvalidPack, cleanName)
		}

		dstPath := filepath.Join(stageDir, filepath.FromSlash(cleanName))
		rel, relErr := filepath.Rel(stageDir, dstPath)
		if relErr != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			return nil, fmt.Errorf("%w: 检测到非法路径穿越：%s", ErrInvalidPack, f.Name)
		}
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o750); err != nil {
			return nil, fmt.Errorf("无法创建解压子目录：%w", err)
		}

		remainingTotal := MaxZipTotalBytes - totalExtracted
		entryCap := int64(MaxZipSingleFileBytes)
		if remainingTotal < entryCap {
			entryCap = remainingTotal
		}
		written, err := extractSingleZipFile(ctx, f, dstPath, entryCap, remainingTotal < int64(MaxZipSingleFileBytes))
		if err != nil {
			return nil, err
		}
		totalExtracted += written
		if totalExtracted > MaxZipTotalBytes {
			return nil, fmt.Errorf("%w: 模板包解压总大小超过安全上限（最大 500 MiB）", ErrInvalidPack)
		}

		m.mu.Lock()
		m.extractProcessed = i + 1
		m.mu.Unlock()
	}

	// Verify staging manifest & completeness of every item's thumb + original.
	manifest, err := verifyStagedPack(stageDir)
	if err != nil {
		return nil, err
	}

	diskBytes := dirSizeBytes(stageDir)
	meta := PackMeta{
		PackVersion:  strings.TrimSpace(manifest.PackVersion),
		InstalledAt:  time.Now().UTC().Format(time.RFC3339),
		SHA256:       strings.ToLower(strings.TrimSpace(sha256Hex)),
		Source:       source,
		UpstreamRepo: strings.TrimSpace(manifest.UpstreamRepo),
		UpstreamRef:  strings.TrimSpace(manifest.UpstreamRef),
		CaseCount:    len(manifest.Items),
		DiskBytes:    diskBytes,
		ZipFileName:  zipFileName,
	}

	if err := m.atomicSwapPackDir(stageDir, meta); err != nil {
		return nil, err
	}
	stagePromoted = true
	return &meta, nil
}

func (m *PackManager) atomicSwapPackDir(stageDir string, meta PackMeta) error {
	if err := os.MkdirAll(m.packRootDir, 0o750); err != nil {
		return fmt.Errorf("无法创建模板包根目录：%w", err)
	}
	_ = os.RemoveAll(m.packBakDir)

	hadOld := false
	if _, err := os.Stat(m.packDir); err == nil {
		hadOld = true
		if err := os.Rename(m.packDir, m.packBakDir); err != nil {
			return fmt.Errorf("备份旧版模板包失败：%w", err)
		}
	}

	if err := os.Rename(stageDir, m.packDir); err != nil {
		if hadOld {
			_ = os.Rename(m.packBakDir, m.packDir)
		}
		return fmt.Errorf("切换新版模板包目录失败：%w", err)
	}

	encodedMeta, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		m.rollbackSwap(hadOld)
		return fmt.Errorf("编码模板包元信息失败：%w", err)
	}
	encodedMeta = append(encodedMeta, '\n')
	if err := writeAtomicFile(m.packMetaPath, encodedMeta, 0o644, false); err != nil {
		m.rollbackSwap(hadOld)
		return fmt.Errorf("保存模板包元信息失败：%w", err)
	}

	if hadOld {
		_ = os.RemoveAll(m.packBakDir)
	}
	return nil
}

func (m *PackManager) rollbackSwap(hadOld bool) {
	_ = os.RemoveAll(m.packDir)
	if hadOld {
		_ = os.Rename(m.packBakDir, m.packDir)
	}
}

func validateZipEntryPath(rawName string, isDir bool) (string, bool, error) {
	if rawName == "" {
		return "", false, fmt.Errorf("%w: 压缩包包含空路径条目", ErrInvalidPack)
	}
	if strings.Contains(rawName, "\\") || strings.HasPrefix(rawName, "/") {
		return "", false, fmt.Errorf("%w: 检测到非法路径穿越：%s", ErrInvalidPack, rawName)
	}
	for _, seg := range strings.Split(rawName, "/") {
		if seg == ".." {
			return "", false, fmt.Errorf("%w: 检测到非法路径穿越：%s", ErrInvalidPack, rawName)
		}
	}
	if strings.Contains(rawName, ":") {
		return "", false, fmt.Errorf("%w: 检测到非法绝对路径：%s", ErrInvalidPack, rawName)
	}
	trimmed := strings.TrimSuffix(rawName, "/")
	cleaned := path.Clean(trimmed)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", false, fmt.Errorf("%w: 检测到非法路径穿越：%s", ErrInvalidPack, rawName)
	}

	if isDir || strings.HasSuffix(rawName, "/") {
		if cleaned == "thumbs" || cleaned == "originals" {
			return cleaned, true, nil
		}
		return "", false, fmt.Errorf("%w: 压缩包包含不允许的目录：%s", ErrInvalidPack, rawName)
	}

	if cleaned == PackManifestFileName || cleaned == PackLicenseFileName {
		return cleaned, false, nil
	}
	dir, base := path.Split(cleaned)
	switch dir {
	case "thumbs/":
		if IsValidThumbFilename(base) {
			return cleaned, false, nil
		}
	case "originals/":
		if IsValidMediaFilename(base) {
			return cleaned, false, nil
		}
	}
	return "", false, fmt.Errorf("%w: 压缩包包含白名单之外的文件：%s", ErrInvalidPack, rawName)
}

func extractSingleZipFile(ctx context.Context, f *zip.File, dstPath string, maxBytes int64, totalCapped bool) (int64, error) {
	rc, err := f.Open()
	if err != nil {
		return 0, fmt.Errorf("%w: 无法读取压缩包条目 %s", ErrInvalidPack, f.Name)
	}
	defer rc.Close()

	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return 0, fmt.Errorf("无法写入解压文件：%w", err)
	}
	defer func() {
		_ = out.Close()
	}()

	limited := io.LimitReader(rc, maxBytes+1)
	buf := make([]byte, 32*1024)
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return total, err
		}
		n, readErr := limited.Read(buf)
		if n > 0 {
			total += int64(n)
			if total > maxBytes {
				if totalCapped {
					return total, fmt.Errorf("%w: 模板包解压总大小超过安全上限（最大 500 MiB）", ErrInvalidPack)
				}
				return total, fmt.Errorf("%w: 模板包单文件实际解压体积超过上限（最大 20 MiB）：%s", ErrInvalidPack, f.Name)
			}
			if _, wErr := out.Write(buf[:n]); wErr != nil {
				return total, fmt.Errorf("写入解压文件失败：%w", wErr)
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return total, out.Close()
			}
			return total, fmt.Errorf("%w: 解压条目 %s 失败：%v", ErrInvalidPack, f.Name, readErr)
		}
	}
}

func verifyStagedPack(stageDir string) (*PackManifest, error) {
	manifestPath := filepath.Join(stageDir, PackManifestFileName)
	manifest, err := readPackManifestFile(manifestPath)
	if err != nil {
		return nil, err
	}

	seenIDs := make(map[string]struct{}, len(manifest.Items))
	for _, item := range manifest.Items {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			return nil, fmt.Errorf("%w: manifest 存在空模板 ID", ErrInvalidPack)
		}
		if _, dup := seenIDs[id]; dup {
			return nil, fmt.Errorf("%w: manifest 存在重复模板 ID：%s", ErrInvalidPack, id)
		}
		seenIDs[id] = struct{}{}

		if strings.TrimSpace(item.Title) == "" || strings.TrimSpace(item.Prompt) == "" {
			return nil, fmt.Errorf("%w: 模板 %s 缺少标题或提示词", ErrInvalidPack, id)
		}
		if !IsValidCategory(item.Category) {
			return nil, fmt.Errorf("%w: 模板 %s 分类无效：%s", ErrInvalidPack, id, item.Category)
		}
		if !IsValidAspectRatio(item.AspectRatio) {
			return nil, fmt.Errorf("%w: 模板 %s 比例无效：%s", ErrInvalidPack, id, item.AspectRatio)
		}
		if !IsValidThumbFilename(item.ThumbFile) {
			return nil, fmt.Errorf("%w: 模板 %s 缩略图文件名无效：%s", ErrInvalidPack, id, item.ThumbFile)
		}
		if !IsValidMediaFilename(item.OriginalFile) {
			return nil, fmt.Errorf("%w: 模板 %s 原图文件名无效：%s", ErrInvalidPack, id, item.OriginalFile)
		}
		if err := ensureNonEmptyFile(filepath.Join(stageDir, "thumbs", item.ThumbFile)); err != nil {
			return nil, fmt.Errorf("%w: 模板 %s 缺少有效缩略图 %s", ErrInvalidPack, id, item.ThumbFile)
		}
		if err := ensureNonEmptyFile(filepath.Join(stageDir, "originals", item.OriginalFile)); err != nil {
			return nil, fmt.Errorf("%w: 模板 %s 缺少有效原图 %s", ErrInvalidPack, id, item.OriginalFile)
		}
	}
	return manifest, nil
}

func ensureNonEmptyFile(p string) error {
	info, err := os.Stat(p)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 {
		return errors.New("file empty or not regular")
	}
	return nil
}

func hashFileSHA256(ctx context.Context, p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", fmt.Errorf("无法读取待校验文件：%w", err)
	}
	defer f.Close()

	h := sha256.New()
	buf := make([]byte, 64*1024)
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		n, readErr := f.Read(buf)
		if n > 0 {
			_, _ = h.Write(buf[:n])
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return "", fmt.Errorf("读取待校验文件失败：%w", readErr)
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func randomNonceHex() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b)
}

package prompttemplates

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/url"
	"os"
	"strings"

	_ "golang.org/x/image/webp"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

// MaterializeResource idempotently imports a template's local image into asset.Service
// with zero network calls:
//   - Custom templates with coverResourceId verify and reuse that existing resource.
//   - Builtin templates read local pack/originals/<originalFile> (falling back to
//     pack/thumbs/<thumbFile> if missing) and deduplicate by content SHA-256.
func (s *Store) MaterializeResource(ctx context.Context, userID, templateID string, resources *asset.Service) (MaterializeResult, error) {
	if resources == nil {
		return MaterializeResult{}, fmt.Errorf("%w: 本地资源服务尚未就绪", ErrResourceUnavailable)
	}

	builtinItem, customRec, err := s.FindTemplate(templateID)
	if err != nil {
		return MaterializeResult{}, err
	}

	// 1. Custom template: reuse existing coverResourceId without duplicating bytes.
	if customRec != nil {
		coverID := strings.TrimSpace(customRec.CoverResourceID)
		if coverID == "" {
			return MaterializeResult{}, fmt.Errorf("%w: 该自定义模板未设置封面图片，无法用作参考图", ErrValidation)
		}
		res, lookupErr := resources.ResourceContext(ctx, userID, coverID)
		if lookupErr != nil {
			var appErr *kernel.AppError
			if errors.Is(lookupErr, gorm.ErrRecordNotFound) ||
				errors.Is(lookupErr, os.ErrNotExist) ||
				(errors.As(lookupErr, &appErr) && appErr.Code == kernel.CodeNotFound) {
				return MaterializeResult{}, fmt.Errorf("%w: 自定义模板关联的封面资源不存在", ErrNotFound)
			}
			return MaterializeResult{}, lookupErr
		}
		if res == nil || res.Status != model.ResourceStatusReady {
			return MaterializeResult{}, fmt.Errorf("%w: 自定义模板关联的封面资源尚未就绪", ErrNotFound)
		}
		mimeType := strings.TrimSpace(res.MimeType)
		if mimeType == "" {
			mimeType = "image/png"
		}
		return MaterializeResult{
			ResourceID:   res.ID,
			URL:          "/api/resources/" + url.PathEscape(res.ID) + "/file",
			StorageKey:   "resource:" + res.ID,
			Width:        res.Width,
			Height:       res.Height,
			MimeType:     mimeType,
			Deduplicated: true,
		}, nil
	}

	// 2. Builtin template: resolve local originals/<originalFile> (fallback thumbs/<thumbFile>).
	filePath, mimeType, fileName, fallbackWidth, fallbackHeight, resolveErr := s.resolveBuiltinMaterializeSource(builtinItem)
	if resolveErr != nil {
		return MaterializeResult{}, resolveErr
	}

	f, err := os.Open(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return MaterializeResult{}, fmt.Errorf("%w: 本地模板图片文件缺失，请重新安装模板包", ErrNotFound)
		}
		return MaterializeResult{}, fmt.Errorf("无法读取本地模板图片：%w", err)
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		return MaterializeResult{}, fmt.Errorf("无法获取模板图片信息：%w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 {
		return MaterializeResult{}, fmt.Errorf("%w: 本地模板图片为空或不可读取", ErrNotFound)
	}

	// Stream content SHA-256 for idempotent deduplication across clicks and pack upgrades.
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return MaterializeResult{}, fmt.Errorf("计算模板图片指纹失败：%w", err)
	}
	contentSHA256 := hex.EncodeToString(h.Sum(nil))
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return MaterializeResult{}, fmt.Errorf("重置模板图片读取位置失败：%w", err)
	}

	width, height := fallbackWidth, fallbackHeight
	if cfg, _, cfgErr := image.DecodeConfig(f); cfgErr == nil && cfg.Width > 0 && cfg.Height > 0 {
		width = cfg.Width
		height = cfg.Height
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return MaterializeResult{}, fmt.Errorf("重置模板图片读取位置失败：%w", err)
	}

	uploadIdentity := "prompt-template:" + contentSHA256
	res, deduplicated, err := resources.WithContext(ctx).StoreLocalFileWithUploadKey(
		userID,
		"image",
		fileName,
		mimeType,
		info.Size(),
		width,
		height,
		0,
		f,
		uploadIdentity,
	)
	if err != nil {
		return MaterializeResult{}, err
	}
	if res.Width > 0 {
		width = res.Width
	}
	if res.Height > 0 {
		height = res.Height
	}
	if strings.TrimSpace(res.MimeType) != "" {
		mimeType = strings.TrimSpace(res.MimeType)
	}

	return MaterializeResult{
		ResourceID:   res.ID,
		URL:          "/api/resources/" + url.PathEscape(res.ID) + "/file",
		StorageKey:   "resource:" + res.ID,
		Width:        width,
		Height:       height,
		MimeType:     mimeType,
		Deduplicated: deduplicated,
	}, nil
}

func (s *Store) resolveBuiltinMaterializeSource(item *BuiltinManifestItem) (filePath, mimeType, fileName string, width, height int, err error) {
	if item == nil {
		return "", "", "", 0, 0, fmt.Errorf("%w: 模板不存在", ErrNotFound)
	}
	if strings.TrimSpace(item.OriginalFile) != "" {
		p, mime, resolveErr := s.ResolveMediaFile("original", item.OriginalFile)
		if resolveErr == nil {
			return p, mime, item.OriginalFile, item.NaturalWidth, item.NaturalHeight, nil
		}
		if !errors.Is(resolveErr, ErrNotFound) {
			return "", "", "", 0, 0, resolveErr
		}
	}
	if strings.TrimSpace(item.ThumbFile) != "" {
		p, mime, resolveErr := s.ResolveMediaFile("thumb", item.ThumbFile)
		if resolveErr == nil {
			return p, mime, item.ThumbFile, item.ThumbWidth, item.ThumbHeight, nil
		}
		return "", "", "", 0, 0, resolveErr
	}
	return "", "", "", 0, 0, fmt.Errorf("%w: 本地模板图片不存在，请重新安装模板包", ErrNotFound)
}

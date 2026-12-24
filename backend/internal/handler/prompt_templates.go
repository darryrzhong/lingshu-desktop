package handler

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/prompttemplates"
)

const (
	promptTemplateBodyCapJSON      = 128 << 10 // 128 KiB
	promptTemplateSmallBodyCapJSON = 16 << 10  // 16 KiB
	promptTemplateImportOverhead   = 4 << 20   // multipart framing overhead on top of 300 MiB zip limit
)

type promptTemplateRouteService interface {
	localWorkspaceMode
	workspaceOwners
}

// RegisterPromptTemplateRoutes exposes the 13 local prompt template library &
// offline template pack management endpoints under /api/workspace/lingshu/prompt-templates.
func RegisterPromptTemplateRoutes(
	r *gin.RouterGroup,
	svc promptTemplateRouteService,
	dataDir string,
	resources *asset.Service,
	opts ...prompttemplates.PackManagerOptions,
) *prompttemplates.Service {
	if isNilService(svc) {
		svc = nil
	}
	cleanDataDir := strings.TrimSpace(dataDir)
	if cleanDataDir == "" && svc != nil {
		if dd, ok := any(svc).(interface{ DataDir() string }); ok {
			cleanDataDir = strings.TrimSpace(dd.DataDir())
		}
	}

	var ptSvc *prompttemplates.Service
	if cleanDataDir != "" {
		ptSvc = prompttemplates.NewService(cleanDataDir, opts...)
	}

	guardLocalRead := func(c *gin.Context, action string) bool {
		if _, external := externalBusiness(c); external || strings.TrimSpace(c.GetHeader("X-Beeftv-Client")) != "" {
			fail(c, http.StatusForbidden, kernel.BadAuthRequest("外部客户端不允许"+action+"提示词模板库"))
			return false
		}
		if !isLoopbackRequest(c.Request) {
			fail(c, http.StatusForbidden, kernel.BadAuthRequest("提示词模板库仅允许本机"+action))
			return false
		}
		if _, err := workspaceForLocalRequest(c, svc); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return false
		}
		return true
	}

	guardLocalWrite := func(c *gin.Context, action string) bool {
		if !requireTrustedDesktopWritePrincipal(c, "提示词模板库"+action+"只能由当前桌面界面发起") {
			return false
		}
		return guardLocalRead(c, action)
	}

	ensureReady := func(c *gin.Context) bool {
		if ptSvc != nil {
			return true
		}
		fail(c, http.StatusServiceUnavailable, kernel.NewAppError(kernel.CodeUnavailable, "提示词模板库服务尚未就绪"))
		return false
	}

	base := r.Group("/workspace/lingshu/prompt-templates")

	// 1. GET /api/workspace/lingshu/prompt-templates
	base.GET("", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalRead(c, "访问") || !ensureReady(c) {
			return
		}
		catalog, err := ptSvc.Catalog()
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, catalog)
	})

	// 2. GET /api/workspace/lingshu/prompt-templates/pack/status
	base.GET("/pack/status", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalRead(c, "访问") || !ensureReady(c) {
			return
		}
		ok(c, ptSvc.PackManager.Status())
	})

	// 3. POST /api/workspace/lingshu/prompt-templates/pack/check-update
	base.POST("/pack/check-update", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalRead(c, "检查更新") || !ensureReady(c) {
			return
		}
		var req struct {
			ManifestURL string `json:"manifestUrl"`
		}
		if err := bindOptionalJSON(c, promptTemplateSmallBodyCapJSON, &req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("检查更新参数格式无效"))
			return
		}
		res, err := ptSvc.PackManager.CheckUpdate(c.Request.Context(), req.ManifestURL)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, res)
	})

	// 4. POST /api/workspace/lingshu/prompt-templates/pack/download
	base.POST("/pack/download", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "下载模板包") || !ensureReady(c) {
			return
		}
		var req struct {
			ManifestURL string `json:"manifestUrl"`
		}
		if err := bindOptionalJSON(c, promptTemplateSmallBodyCapJSON, &req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("下载参数格式无效"))
			return
		}
		snap, err := ptSvc.PackManager.StartDownload(req.ManifestURL)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, snap)
	})

	// 5. POST /api/workspace/lingshu/prompt-templates/pack/cancel
	base.POST("/pack/cancel", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "取消下载") || !ensureReady(c) {
			return
		}
		var req struct {
			DiscardPartial bool `json:"discardPartial"`
		}
		if err := bindOptionalJSON(c, promptTemplateSmallBodyCapJSON, &req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("取消参数格式无效"))
			return
		}
		ok(c, ptSvc.PackManager.Cancel(req.DiscardPartial))
	})

	// 6. POST /api/workspace/lingshu/prompt-templates/pack/import
	base.POST("/pack/import", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "导入模板包") || !ensureReady(c) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, prompttemplates.MaxZipUploadBytes+promptTemplateImportOverhead)
		mr, err := c.Request.MultipartReader()
		if err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				fail(c, http.StatusRequestEntityTooLarge, kernel.NewAppError(http.StatusRequestEntityTooLarge, "本地模板包体积超过上限（最大 300 MiB）"))
				return
			}
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("请通过 multipart/form-data 上传 .zip 模板包"))
			return
		}

		downloadsDir := filepath.Join(ptSvc.Store.PackRootDir(), "downloads")
		if err := os.MkdirAll(downloadsDir, 0o750); err != nil {
			failPromptTemplateError(c, err)
			return
		}

		var (
			tmpZipPath     string
			expectedSHA256 string
		)
		defer func() {
			if tmpZipPath != "" {
				_ = os.Remove(tmpZipPath)
			}
		}()

		for {
			part, partErr := mr.NextPart()
			if errors.Is(partErr, io.EOF) {
				break
			}
			if partErr != nil {
				var maxBytesErr *http.MaxBytesError
				if errors.As(partErr, &maxBytesErr) {
					fail(c, http.StatusRequestEntityTooLarge, kernel.NewAppError(http.StatusRequestEntityTooLarge, "本地模板包体积超过上限（最大 300 MiB）"))
					return
				}
				fail(c, http.StatusBadRequest, kernel.BadAuthRequest("读取上传模板包失败"))
				return
			}

			fieldName := part.FormName()
			switch fieldName {
			case "expectedSha256":
				raw, readErr := io.ReadAll(io.LimitReader(part, 256))
				_ = part.Close()
				if readErr != nil {
					fail(c, http.StatusBadRequest, kernel.BadAuthRequest("读取 expectedSha256 参数失败"))
					return
				}
				expectedSHA256 = strings.TrimSpace(string(raw))
			case "file":
				if tmpZipPath != "" {
					_ = part.Close()
					continue
				}
				tmpFile, createErr := os.CreateTemp(downloadsDir, "upload-*.zip")
				if createErr != nil {
					_ = part.Close()
					failPromptTemplateError(c, createErr)
					return
				}
				tmpZipPath = tmpFile.Name()
				written, copyErr := io.Copy(tmpFile, io.LimitReader(part, prompttemplates.MaxZipUploadBytes+1))
				closeErr := tmpFile.Close()
				_ = part.Close()
				if copyErr != nil {
					var maxBytesErr *http.MaxBytesError
					if errors.As(copyErr, &maxBytesErr) {
						fail(c, http.StatusRequestEntityTooLarge, kernel.NewAppError(http.StatusRequestEntityTooLarge, "本地模板包体积超过上限（最大 300 MiB）"))
						return
					}
					fail(c, http.StatusBadRequest, kernel.BadAuthRequest("保存上传模板包失败"))
					return
				}
				if closeErr != nil {
					failPromptTemplateError(c, closeErr)
					return
				}
				if written <= 0 {
					fail(c, http.StatusBadRequest, kernel.BadAuthRequest("上传的模板包文件为空"))
					return
				}
				if written > prompttemplates.MaxZipUploadBytes {
					fail(c, http.StatusRequestEntityTooLarge, kernel.NewAppError(http.StatusRequestEntityTooLarge, "本地模板包体积超过上限（最大 300 MiB）"))
					return
				}
			default:
				_, _ = io.Copy(io.Discard, io.LimitReader(part, 64<<10))
				_ = part.Close()
			}
		}

		if tmpZipPath == "" {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("缺少上传字段 file（.zip 模板包）"))
			return
		}

		snap, err := ptSvc.PackManager.ImportLocalZipFile(c.Request.Context(), tmpZipPath, expectedSHA256)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, snap)
	})

	// 7. DELETE /api/workspace/lingshu/prompt-templates/pack
	base.DELETE("/pack", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "卸载模板包") || !ensureReady(c) {
			return
		}
		snap, err := ptSvc.PackManager.Uninstall()
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, snap)
	})

	// 8. GET/HEAD /api/workspace/lingshu/prompt-templates/media/:variant/:filename
	serveMedia := func(c *gin.Context) {
		if !guardLocalRead(c, "访问") || !ensureReady(c) {
			return
		}
		filePath, mimeType, err := ptSvc.Store.ResolveMediaFile(c.Param("variant"), c.Param("filename"))
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		file, err := os.Open(filePath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				fail(c, http.StatusNotFound, kernel.NewAppError(kernel.CodeNotFound, "模板图片不存在"))
				return
			}
			failPromptTemplateError(c, err)
			return
		}
		defer file.Close()

		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			fail(c, http.StatusNotFound, kernel.NewAppError(kernel.CodeNotFound, "模板图片不存在"))
			return
		}

		if strings.TrimSpace(c.Query("v")) != "" {
			c.Header("Cache-Control", "private, max-age=31536000, immutable")
		} else {
			c.Header("Cache-Control", "private, max-age=300")
		}
		c.Header("Content-Disposition", "inline")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Type", mimeType)
		c.Header("Content-Length", strconv.FormatInt(info.Size(), 10))
		if c.Request.Method == http.MethodHead {
			c.Status(http.StatusOK)
			return
		}
		c.DataFromReader(http.StatusOK, info.Size(), mimeType, file, nil)
	}
	base.GET("/media/:variant/:filename", serveMedia)
	base.HEAD("/media/:variant/:filename", serveMedia)

	// 9. PUT /api/workspace/lingshu/prompt-templates/:id/favorite
	base.PUT("/:id/favorite", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "收藏") || !ensureReady(c) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, promptTemplateSmallBodyCapJSON)
		var req struct {
			Favorited *bool `json:"favorited"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || req.Favorited == nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("收藏请求格式无效（需要布尔字段 favorited）"))
			return
		}
		result, err := ptSvc.Store.SetFavorite(c.Param("id"), *req.Favorited)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, result)
	})

	// 10. POST /api/workspace/lingshu/prompt-templates/custom
	base.POST("/custom", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "新建自定义模板") || !ensureReady(c) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, promptTemplateBodyCapJSON)
		var req prompttemplates.CustomTemplateInput
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("自定义模板参数格式无效"))
			return
		}
		created, err := ptSvc.Store.CreateCustom(req)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, gin.H{"item": created})
	})

	// 11. PUT /api/workspace/lingshu/prompt-templates/custom/:id
	base.PUT("/custom/:id", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "更新自定义模板") || !ensureReady(c) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, promptTemplateBodyCapJSON)
		var req prompttemplates.CustomTemplateInput
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("自定义模板参数格式无效"))
			return
		}
		updated, err := ptSvc.Store.UpdateCustom(c.Param("id"), req)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, gin.H{"item": updated})
	})

	// 12. DELETE /api/workspace/lingshu/prompt-templates/custom/:id
	base.DELETE("/custom/:id", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "删除自定义模板") || !ensureReady(c) {
			return
		}
		result, err := ptSvc.Store.DeleteCustom(c.Param("id"))
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, result)
	})

	// 13. POST /api/workspace/lingshu/prompt-templates/:id/materialize-resource
	base.POST("/:id/materialize-resource", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocalWrite(c, "导入参考图") || !ensureReady(c) {
			return
		}
		userID := ""
		if svc != nil {
			user, err := currentUser(c, svc)
			if err != nil {
				failService(c, err)
				return
			}
			if user != nil {
				userID = strings.TrimSpace(user.ID)
			}
		} else if scope, err := CurrentWorkspace(c); err == nil {
			userID = strings.TrimSpace(scope.ID)
		}
		if userID == "" {
			fail(c, http.StatusUnauthorized, kernel.Unauthorized("无法识别当前本地工作区用户"))
			return
		}

		result, err := ptSvc.Store.MaterializeResource(c.Request.Context(), userID, c.Param("id"), resources)
		if err != nil {
			failPromptTemplateError(c, err)
			return
		}
		ok(c, result)
	})

	return ptSvc
}

func bindOptionalJSON(c *gin.Context, maxBytes int64, dst any) error {
	if c.Request == nil || c.Request.Body == nil {
		return nil
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
	raw, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	c.Request.Body = io.NopCloser(strings.NewReader(string(raw)))
	return c.ShouldBindJSON(dst)
}

func failPromptTemplateError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, prompttemplates.ErrUserStoreCorrupted),
		errors.Is(err, prompttemplates.ErrDownloadActive),
		errors.Is(err, prompttemplates.ErrConflict):
		fail(c, http.StatusConflict, kernel.NewAppError(kernel.CodeConflict, stripPromptTemplateSentinel(err)))
	case errors.Is(err, prompttemplates.ErrNotFound):
		fail(c, http.StatusNotFound, kernel.NewAppError(kernel.CodeNotFound, stripPromptTemplateSentinel(err)))
	case errors.Is(err, prompttemplates.ErrTooLarge):
		fail(c, http.StatusRequestEntityTooLarge, kernel.NewAppError(http.StatusRequestEntityTooLarge, stripPromptTemplateSentinel(err)))
	case errors.Is(err, prompttemplates.ErrValidation),
		errors.Is(err, prompttemplates.ErrNotConfigured),
		errors.Is(err, prompttemplates.ErrSSRFBlocked),
		errors.Is(err, prompttemplates.ErrInvalidPack),
		errors.Is(err, prompttemplates.ErrHashMismatch):
		fail(c, http.StatusBadRequest, kernel.BadAuthRequest(stripPromptTemplateSentinel(err)))
	case errors.Is(err, prompttemplates.ErrResourceUnavailable):
		fail(c, http.StatusServiceUnavailable, kernel.NewAppError(kernel.CodeUnavailable, stripPromptTemplateSentinel(err)))
	case errors.Is(err, prompttemplates.ErrUpstream):
		fail(c, http.StatusBadGateway, kernel.NewAppError(kernel.CodeBadGateway, stripPromptTemplateSentinel(err)))
	default:
		failService(c, err)
	}
}

func stripPromptTemplateSentinel(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	for _, sentinel := range []error{
		prompttemplates.ErrValidation,
		prompttemplates.ErrNotFound,
		prompttemplates.ErrConflict,
		prompttemplates.ErrUserStoreCorrupted,
		prompttemplates.ErrDownloadActive,
		prompttemplates.ErrNotConfigured,
		prompttemplates.ErrSSRFBlocked,
		prompttemplates.ErrUpstream,
		prompttemplates.ErrInvalidPack,
		prompttemplates.ErrHashMismatch,
		prompttemplates.ErrTooLarge,
		prompttemplates.ErrResourceUnavailable,
	} {
		prefix := sentinel.Error() + ": "
		if strings.HasPrefix(msg, prefix) {
			return strings.TrimPrefix(msg, prefix)
		}
	}
	return fmt.Sprint(msg)
}

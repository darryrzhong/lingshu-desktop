package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/desktopnet"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/lingshu"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/workspace"
	"infinite-canvas/backend/internal/workspacesettings"
)

type workspaceSettingsRouteService interface {
	localWorkspaceMode
	ownerCredentialDirs
	ReadLocalModelConfig() ([]byte, error)
	SaveLocalModelConfig([]byte) error
}

type lingshuServiceProvider interface {
	LingshuService() *lingshu.Service
}

type localResourceOpener interface {
	OpenResource(userID, id string) (*model.Resource, io.ReadCloser, error)
}

type resourceServiceProvider interface {
	ResourceService() *asset.Service
}

type workspaceSettingsController struct {
	svc          workspaceSettingsRouteService
	providerCfg  ProviderConfig
	canvasDomain *canvas.Service
	settings     *workspacesettings.Service
	lingshuSvc   *lingshu.Service
	backendOwned bool
}

func newWorkspaceSettingsController(
	svc workspaceSettingsRouteService,
	providerCfg ProviderConfig,
	canvasDomain *canvas.Service,
	settings *workspacesettings.Service,
	backendOwned bool,
) *workspaceSettingsController {
	if providerCfg == nil {
		providerCfg = svc
	}
	ctrl := &workspaceSettingsController{
		svc:          svc,
		providerCfg:  providerCfg,
		canvasDomain: canvasDomain,
		settings:     settings,
		backendOwned: backendOwned,
	}
	if p, ok := any(svc).(lingshuServiceProvider); ok && p != nil {
		ctrl.lingshuSvc = p.LingshuService()
	}
	if ctrl.lingshuSvc == nil {
		ctrl.lingshuSvc = lingshu.NewService(ctrl.dataDir(), nil)
	}
	return ctrl
}

func (c *workspaceSettingsController) dataDir() string {
	if c.settings != nil && strings.TrimSpace(c.settings.DataDir()) != "" {
		return strings.TrimSpace(c.settings.DataDir())
	}
	if c.svc != nil {
		return strings.TrimSpace(c.svc.DataDir())
	}
	return ""
}

func (c *workspaceSettingsController) lingshuService() *lingshu.Service {
	if c.svc != nil {
		if p, ok := any(c.svc).(lingshuServiceProvider); ok && p != nil {
			if ls := p.LingshuService(); ls != nil {
				return ls
			}
		}
	}
	if c.lingshuSvc == nil {
		c.lingshuSvc = lingshu.NewService(c.dataDir(), nil)
	}
	return c.lingshuSvc
}

func (c *workspaceSettingsController) readLocalResourceForReversePrompt(
	ctx *gin.Context,
	resourceID string,
) (lingshu.ImageReversePromptResource, error) {
	userID := ""
	if owners, ok := any(c.svc).(workspaceOwners); ok && owners != nil {
		user, err := currentUser(ctx, owners)
		if err != nil || user == nil || strings.TrimSpace(user.ID) == "" {
			return lingshu.ImageReversePromptResource{}, kernel.Unauthorized("无法识别当前本地工作区用户")
		}
		userID = user.ID
	} else if scope, err := CurrentWorkspace(ctx); err == nil && strings.TrimSpace(scope.ID) != "" {
		userID = scope.ID
	}

	var (
		res  *model.Resource
		body io.ReadCloser
		err  error
	)
	if opener, ok := any(c.svc).(localResourceOpener); ok && opener != nil {
		res, body, err = opener.OpenResource(userID, resourceID)
	} else if provider, ok := any(c.svc).(resourceServiceProvider); ok && provider != nil && provider.ResourceService() != nil {
		res, body, err = provider.ResourceService().Open(userID, resourceID)
	} else {
		return lingshu.ImageReversePromptResource{}, &lingshu.EngineError{
			Command:  "image reverse-prompt",
			ExitCode: 2,
			Code:     "config",
			Message:  "本地资源服务未就绪",
		}
	}
	if err != nil {
		var appErr *kernel.AppError
		if errors.Is(err, gorm.ErrRecordNotFound) ||
			errors.Is(err, os.ErrNotExist) ||
			(errors.As(err, &appErr) && appErr.Code == kernel.CodeNotFound) {
			return lingshu.ImageReversePromptResource{}, lingshu.ErrResourceNotFound
		}
		return lingshu.ImageReversePromptResource{}, err
	}
	if body == nil {
		return lingshu.ImageReversePromptResource{}, lingshu.ErrResourceNotFound
	}
	defer body.Close()

	// Read at most MaxImageReverseBytes + 1 bytes to reject oversized images safely without OOM.
	data, readErr := io.ReadAll(io.LimitReader(body, lingshu.MaxImageReverseBytes+1))
	if readErr != nil {
		return lingshu.ImageReversePromptResource{}, fmt.Errorf("读取本地图片资源失败：%w", readErr)
	}
	mimeType := ""
	if res != nil {
		mimeType = strings.TrimSpace(res.MimeType)
	}
	return lingshu.ImageReversePromptResource{
		Data:     data,
		MIMEType: mimeType,
	}, nil
}

func (c *workspaceSettingsController) readDefaultModels() workspacesettings.DefaultModelsView {
	if c.providerCfg == nil {
		return workspacesettings.DefaultModelsView{}
	}
	var cfg map[string]any
	if versioned, ok := c.providerCfg.(VersionedProviderConfig); ok {
		effective, _, err := versioned.LoadEffectiveModelConfig()
		if err == nil && effective.Config != nil {
			cfg = effective.Config
		}
	}
	if cfg == nil {
		if raw, err := c.providerCfg.ReadLocalModelConfig(); err == nil && len(raw) > 0 {
			_ = json.Unmarshal(raw, &cfg)
		}
	}
	if cfg == nil {
		return workspacesettings.DefaultModelsView{}
	}
	str := func(k string) string {
		v, _ := cfg[k].(string)
		return strings.TrimSpace(v)
	}
	return workspacesettings.DefaultModelsView{
		Available:        true,
		TextModel:        str("textModel"),
		ImageModel:       str("imageModel"),
		VideoModel:       str("videoModel"),
		AudioModel:       str("audioModel"),
		AssistantModel:   str("assistantModel"),
		MediaReviewModel: str("mediaReviewModel"),
	}
}

type preparedDefaultModelsUpdate struct {
	encoded   []byte
	revision  int64
	versioned VersionedProviderConfig
	hasVer    bool
}

func (c *workspaceSettingsController) prepareDefaultModelsUpdate(patch *workspacesettings.DefaultModelsPatch) (*preparedDefaultModelsUpdate, error) {
	if patch == nil {
		return nil, nil
	}
	if c.providerCfg == nil {
		return nil, errors.New("模型配置服务未就绪")
	}
	var (
		cfg       map[string]any
		revision  int64
		versioned VersionedProviderConfig
		hasVer    bool
	)
	if v, ok := c.providerCfg.(VersionedProviderConfig); ok {
		versioned = v
		hasVer = true
		effective, _, err := v.LoadEffectiveModelConfig()
		if err != nil {
			return nil, err
		}
		cfg = map[string]any{}
		for k, val := range effective.Config {
			cfg[k] = val
		}
		revision = effective.Revision
	} else {
		raw, err := c.providerCfg.ReadLocalModelConfig()
		if err != nil {
			return nil, err
		}
		cfg = map[string]any{}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &cfg); err != nil {
				return nil, workspace.ErrMalformedProviderConfig
			}
		}
	}
	availableModels := collectConfiguredModelKeys(cfg)
	applyField := func(key string, val *string) error {
		if val == nil {
			return nil
		}
		trimmed := strings.TrimSpace(*val)
		if trimmed != "" && len(availableModels) > 0 && !availableModels[trimmed] {
			return fmt.Errorf("%w: 未在已启用模型渠道中找到模型：%s", workspacesettings.ErrValidation, trimmed)
		}
		cfg[key] = trimmed
		return nil
	}
	if err := applyField("textModel", patch.TextModel); err != nil {
		return nil, err
	}
	if err := applyField("imageModel", patch.ImageModel); err != nil {
		return nil, err
	}
	if err := applyField("videoModel", patch.VideoModel); err != nil {
		return nil, err
	}
	if err := applyField("audioModel", patch.AudioModel); err != nil {
		return nil, err
	}
	if err := applyField("assistantModel", patch.AssistantModel); err != nil {
		return nil, err
	}
	if err := applyField("mediaReviewModel", patch.MediaReviewModel); err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(cfg)
	if err != nil {
		return nil, errors.New("无法编码默认模型配置")
	}
	return &preparedDefaultModelsUpdate{
		encoded:   encoded,
		revision:  revision,
		versioned: versioned,
		hasVer:    hasVer,
	}, nil
}

func (c *workspaceSettingsController) commitDefaultModelsUpdate(prepared *preparedDefaultModelsUpdate) error {
	if prepared == nil {
		return nil
	}
	if prepared.hasVer {
		_, err := prepared.versioned.SaveLocalModelConfigRevision(prepared.encoded, prepared.revision)
		return err
	}
	return c.providerCfg.SaveLocalModelConfig(prepared.encoded)
}

func collectConfiguredModelKeys(cfg map[string]any) map[string]bool {
	out := map[string]bool{}
	rawChannels, _ := cfg["channels"].([]any)
	for _, item := range rawChannels {
		ch, _ := item.(map[string]any)
		if ch == nil {
			continue
		}
		if enabled, ok := ch["enabled"].(bool); ok && !enabled {
			continue
		}
		channelID, _ := ch["id"].(string)
		channelID = strings.TrimSpace(channelID)
		for _, name := range workspace.ChannelModelIDs(ch["models"]) {
			out[name] = true
			if channelID != "" && !strings.Contains(name, "::") {
				out[channelID+"::"+name] = true
			}
		}
	}
	return out
}

func (c *workspaceSettingsController) lingshuStatus() *lingshu.Status {
	status := c.lingshuService().Status()
	return &status
}

func (c *workspaceSettingsController) buildFullSnapshot(ctx context.Context, restarted, restartPending bool) (workspacesettings.FullSnapshot, error) {
	if c.settings == nil {
		return workspacesettings.FullSnapshot{}, errors.New("工作区偏好服务未初始化")
	}
	base, err := c.settings.Get()
	if err != nil {
		return workspacesettings.FullSnapshot{}, err
	}
	proxyStatus := desktopnet.ConfigurationStatus()
	limitMB := canvas.EffectiveCanvasDocumentLimitMB()
	if c.canvasDomain != nil {
		limitMB = c.canvasDomain.CanvasDocumentLimitMB()
	}
	return workspacesettings.FullSnapshot{
		Revision:    base.Revision,
		Preferences: base.Preferences,
		AutoDownload: workspacesettings.AutoDownloadView{
			Enabled:          base.Preferences.AutoDownloadEnabled,
			Directory:        base.AutoDownload.Directory,
			DefaultDirectory: base.AutoDownload.DefaultDirectory,
			CustomDirectory:  base.AutoDownload.CustomDirectory,
			Available:        base.AutoDownload.Available,
			BackendManaged:   c.backendOwned,
		},
		NetworkProxy: workspacesettings.NetworkProxyView{
			Mode:                    string(proxyStatus.Preference),
			EffectiveMode:           proxyStatus.Mode,
			AutoConfigOnly:          proxyStatus.AutoConfigOnly,
			AssistantRestarted:      restarted,
			AssistantRestartPending: restartPending,
		},
		CanvasDocumentLimitMB: limitMB,
		DefaultModels:         c.readDefaultModels(),
		Lingshu:               c.lingshuStatus(),
	}, nil
}

func (c *workspaceSettingsController) GetWorkspaceSettings(ctx context.Context) (workspacesettings.FullSnapshot, error) {
	return c.buildFullSnapshot(ctx, false, false)
}

func (c *workspaceSettingsController) UpdateWorkspaceSettings(ctx context.Context, actorID string, update workspacesettings.FullUpdate) (workspacesettings.FullSnapshot, error) {
	return c.updateWorkspaceSettingsWithHostTarget(ctx, actorID, update, "", "")
}

func (c *workspaceSettingsController) updateWorkspaceSettingsWithHostTarget(
	ctx context.Context,
	actorID string,
	update workspacesettings.FullUpdate,
	opsURL string,
	launchToken string,
) (workspacesettings.FullSnapshot, error) {
	if c.settings == nil {
		return workspacesettings.FullSnapshot{}, errors.New("工作区偏好服务未初始化")
	}
	// Preflight ALL requested fields before mutating any persisted store so an
	// invalid model, limit, proxy mode, or preference never partially applies.
	var normalizedProxy desktopnet.Mode
	if update.NetworkProxyMode != nil {
		mode, ok := desktopnet.NormalizeMode(*update.NetworkProxyMode)
		if !ok {
			return workspacesettings.FullSnapshot{}, fmt.Errorf("%w: 网络代理模式只支持跟随系统（system）或直连（direct）", workspacesettings.ErrValidation)
		}
		normalizedProxy = mode
	}
	if update.CanvasDocumentLimitMB != nil {
		limit := *update.CanvasDocumentLimitMB
		if limit < 0 || limit > canvas.MaxCanvasDocumentLimitMB {
			return workspacesettings.FullSnapshot{}, fmt.Errorf("%w: 单画布容量上限必须是 0-512 MB 的整数（0 表示不限制）", workspacesettings.ErrValidation)
		}
	}
	if update.HasPreferencePatch() {
		if err := c.settings.ValidatePatch(update.PreferencePatch()); err != nil {
			return workspacesettings.FullSnapshot{}, err
		}
	}
	preparedModels, err := c.prepareDefaultModelsUpdate(update.DefaultModels)
	if err != nil {
		return workspacesettings.FullSnapshot{}, err
	}

	changedNonPref := false
	if preparedModels != nil {
		if err := c.commitDefaultModelsUpdate(preparedModels); err != nil {
			return workspacesettings.FullSnapshot{}, err
		}
		changedNonPref = true
	}
	if update.CanvasDocumentLimitMB != nil && c.canvasDomain != nil {
		if _, err := c.canvasDomain.UpdateCanvasDocumentLimitMBBy(actorID, *update.CanvasDocumentLimitMB); err != nil {
			return workspacesettings.FullSnapshot{}, err
		}
		changedNonPref = true
	}
	restarted := false
	restartPending := false
	if update.NetworkProxyMode != nil {
		r, p, proxyErr := applyNetworkProxyMode(ctx, c.dataDir(), normalizedProxy)
		if proxyErr != nil {
			return workspacesettings.FullSnapshot{}, proxyErr
		}
		restarted = r
		restartPending = p
		changedNonPref = true
	}
	if update.HasPreferencePatch() {
		if _, err := c.settings.Update(update.PreferencePatch()); err != nil {
			return workspacesettings.FullSnapshot{}, err
		}
		changedNonPref = false
	}
	if changedNonPref {
		c.settings.NotifyExternalChange()
	}
	return c.buildFullSnapshot(ctx, restarted, restartPending)
}

type lingshuProviderMutationResponse struct {
	Provider          *lingshu.ProviderSummary  `json:"provider,omitempty"`
	DeletedProviderID string                    `json:"deletedProviderId,omitempty"`
	ActiveProviderID  string                    `json:"activeProviderId"`
	Providers         []lingshu.ProviderSummary `json:"providers"`
	Status            lingshu.Status            `json:"status"`
}

// RegisterWorkspaceSettingsRoutes exposes unified local workspace settings,
// native lingshu provider management endpoints, and a real-time SSE stream.
func RegisterWorkspaceSettingsRoutes(
	r *gin.RouterGroup,
	svc workspaceSettingsRouteService,
	providerCfg ProviderConfig,
	canvasDomain *canvas.Service,
	settings *workspacesettings.Service,
	backendOwned bool,
) operations.WorkspaceSettingsHost {
	ctrl := newWorkspaceSettingsController(svc, providerCfg, canvasDomain, settings, backendOwned)

	guardLocal := func(c *gin.Context, action string) bool {
		if _, external := externalBusiness(c); external || strings.TrimSpace(c.GetHeader("X-Beeftv-Client")) != "" {
			fail(c, http.StatusForbidden, kernel.BadAuthRequest("外部客户端不允许"+action+"工作区设置"))
			return false
		}
		if !isLoopbackRequest(c.Request) {
			fail(c, http.StatusForbidden, kernel.BadAuthRequest("工作区设置仅允许本机"+action))
			return false
		}
		if _, err := workspaceForLocalRequest(c, svc); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return false
		}
		return true
	}

	r.GET("/workspace/settings", func(c *gin.Context) {
		if !guardLocal(c, "访问") {
			return
		}
		snap, err := ctrl.GetWorkspaceSettings(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, snap)
	})

	r.PATCH("/workspace/settings", func(c *gin.Context) {
		if !guardLocal(c, "修改") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req workspacesettings.FullUpdate
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("工作区设置格式无效"))
			return
		}
		actorID := "owner"
		if scope, err := CurrentWorkspace(c); err == nil && strings.TrimSpace(scope.ID) != "" {
			actorID = scope.ID
		}
		snap, err := ctrl.updateWorkspaceSettingsWithHostTarget(
			c.Request.Context(),
			actorID,
			req,
			"",
			"",
		)
		if err != nil {
			if errors.Is(err, workspacesettings.ErrValidation) {
				fail(c, http.StatusBadRequest, kernel.BadAuthRequest(strings.TrimPrefix(err.Error(), workspacesettings.ErrValidation.Error()+": ")))
				return
			}
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, snap)
	})

	r.GET("/workspace/lingshu/status", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		status := ctrl.lingshuService().Status()
		ok(c, status)
	})

	r.GET("/workspace/lingshu/providers", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		list, err := ctrl.lingshuService().Providers().List()
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, list)
	})

	r.POST("/workspace/lingshu/providers", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "修改") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req lingshu.ProviderInput
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("服务商配置格式无效"))
			return
		}
		created, list, err := ctrl.lingshuService().Providers().Create(req)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		if settings != nil {
			settings.NotifyExternalChange()
		}
		status := ctrl.lingshuService().Status()
		ok(c, lingshuProviderMutationResponse{
			Provider:         &created,
			ActiveProviderID: list.ActiveProviderID,
			Providers:        list.Providers,
			Status:           status,
		})
	})

	r.POST("/workspace/lingshu/providers/test", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "测试") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req lingshu.ProviderTestRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("服务商测试参数格式无效"))
			return
		}
		result, err := ctrl.lingshuService().TestProvider(c.Request.Context(), req)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, result)
	})

	r.PUT("/workspace/lingshu/providers/:id", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "修改") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req lingshu.ProviderUpdateInput
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("服务商配置格式无效"))
			return
		}
		updated, list, err := ctrl.lingshuService().Providers().Update(c.Param("id"), req)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		if settings != nil {
			settings.NotifyExternalChange()
		}
		status := ctrl.lingshuService().Status()
		ok(c, lingshuProviderMutationResponse{
			Provider:         &updated,
			ActiveProviderID: list.ActiveProviderID,
			Providers:        list.Providers,
			Status:           status,
		})
	})

	r.DELETE("/workspace/lingshu/providers/:id", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "删除") {
			return
		}
		targetID := strings.TrimSpace(c.Param("id"))
		list, err := ctrl.lingshuService().Providers().Delete(targetID)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		if settings != nil {
			settings.NotifyExternalChange()
		}
		status := ctrl.lingshuService().Status()
		ok(c, lingshuProviderMutationResponse{
			DeletedProviderID: targetID,
			ActiveProviderID:  list.ActiveProviderID,
			Providers:         list.Providers,
			Status:            status,
		})
	})

	r.POST("/workspace/lingshu/providers/:id/activate", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "修改") {
			return
		}
		active, list, err := ctrl.lingshuService().Providers().Activate(c.Param("id"))
		if err != nil {
			failLingshuError(c, err)
			return
		}
		if settings != nil {
			settings.NotifyExternalChange()
		}
		status := ctrl.lingshuService().Status()
		ok(c, lingshuProviderMutationResponse{
			Provider:         &active,
			ActiveProviderID: list.ActiveProviderID,
			Providers:        list.Providers,
			Status:           status,
		})
	})

	r.GET("/workspace/lingshu/providers/:id/secret", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		secret, err := ctrl.lingshuService().Providers().GetSecret(c.Param("id"))
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, secret)
	})

	r.GET("/workspace/lingshu/providers/:id/models", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		var timeout time.Duration
		if rawTimeout := strings.TrimSpace(c.Query("timeout")); rawTimeout != "" {
			parsed, err := time.ParseDuration(rawTimeout)
			if err != nil || parsed <= 0 {
				fail(c, http.StatusBadRequest, kernel.BadAuthRequest("timeout 参数必须是正数 Go duration（例如 30s）"))
				return
			}
			timeout = parsed
		}
		snap, err := ctrl.lingshuService().GetProviderModels(c.Request.Context(), c.Param("id"), timeout)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, snap)
	})

	r.PUT("/workspace/lingshu/providers/:id/models", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "修改") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10)
		var req lingshu.ProviderModelsUpdateInput
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("服务商模型配置格式无效"))
			return
		}
		updated, list, err := ctrl.lingshuService().Providers().UpdateModels(c.Param("id"), req)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		if settings != nil {
			settings.NotifyExternalChange()
		}
		status := ctrl.lingshuService().Status()
		ok(c, lingshuProviderMutationResponse{
			Provider:         &updated,
			ActiveProviderID: list.ActiveProviderID,
			Providers:        list.Providers,
			Status:           status,
		})
	})

	r.GET("/workspace/lingshu/models", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		providerID := ""
		if rawProvider := strings.TrimSpace(c.Query("providerId")); rawProvider != "" {
			v, err := lingshu.ValidateProviderID(rawProvider)
			if err != nil {
				failLingshuError(c, err)
				return
			}
			providerID = v
		}
		var timeout time.Duration
		if rawTimeout := strings.TrimSpace(c.Query("timeout")); rawTimeout != "" {
			parsed, err := time.ParseDuration(rawTimeout)
			if err != nil || parsed <= 0 {
				fail(c, http.StatusBadRequest, kernel.BadAuthRequest("timeout 参数必须是正数 Go duration（例如 30s）"))
				return
			}
			timeout = parsed
		}
		result, err := ctrl.lingshuService().ListModels(c.Request.Context(), providerID, timeout)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, result)
	})

	r.GET("/workspace/lingshu/text-models", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		providerID := ""
		if rawProvider := strings.TrimSpace(c.Query("providerId")); rawProvider != "" {
			v, err := lingshu.ValidateProviderID(rawProvider)
			if err != nil {
				failLingshuError(c, err)
				return
			}
			providerID = v
		}
		result, err := ctrl.lingshuService().ListTextModels(c.Request.Context(), providerID)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, result)
	})

	r.POST("/workspace/lingshu/text/polish", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "使用") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var req lingshu.TextPolishRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("文本润色参数格式无效"))
			return
		}
		prepared, err := ctrl.lingshuService().PrepareTextPolish(req)
		if err != nil {
			failLingshuError(c, err)
			return
		}

		c.Header("Content-Type", "text/event-stream; charset=utf-8")
		c.Header("Cache-Control", "no-cache, no-store")
		c.Header("Connection", "keep-alive")
		c.Header("X-Accel-Buffering", "no")
		c.Status(http.StatusOK)

		flusher, canFlush := c.Writer.(http.Flusher)
		if canFlush {
			flusher.Flush()
		}

		writeSSE := func(event string, payload any) {
			encoded, encErr := json.Marshal(payload)
			if encErr != nil {
				return
			}
			_, _ = fmt.Fprintf(c.Writer, "event: %s\ndata: %s\n\n", event, encoded)
			if canFlush {
				flusher.Flush()
			}
		}

		result, streamErr := ctrl.lingshuService().StreamPreparedTextPolish(c.Request.Context(), prepared, func(delta string) {
			if c.Request.Context().Err() != nil {
				return
			}
			writeSSE("delta", map[string]string{"text": delta})
		})
		if streamErr != nil {
			if c.Request.Context().Err() != nil {
				return
			}
			var polishErr *lingshu.TextPolishError
			if errors.As(streamErr, &polishErr) && polishErr != nil {
				writeSSE("error", map[string]any{
					"code":       polishErr.Code,
					"message":    polishErr.Message,
					"httpStatus": polishErr.HTTPStatus,
				})
				return
			}
			writeSSE("error", map[string]any{
				"code":       "upstream_error",
				"message":    "文本润色失败，请稍后重试",
				"httpStatus": http.StatusBadGateway,
			})
			return
		}
		writeSSE("done", result)
	})

	r.POST("/workspace/lingshu/image/reverse-prompt", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "使用") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req lingshu.ImageReversePromptRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("反推提示词参数格式无效"))
			return
		}
		prepared, err := ctrl.lingshuService().PrepareImageReversePrompt(req, func(resourceID string) (lingshu.ImageReversePromptResource, error) {
			return ctrl.readLocalResourceForReversePrompt(c, resourceID)
		})
		if err != nil {
			failLingshuError(c, err)
			return
		}

		c.Header("Content-Type", "text/event-stream; charset=utf-8")
		c.Header("Cache-Control", "no-cache, no-store")
		c.Header("Connection", "keep-alive")
		c.Header("X-Accel-Buffering", "no")
		c.Status(http.StatusOK)

		flusher, canFlush := c.Writer.(http.Flusher)
		if canFlush {
			flusher.Flush()
		}

		writeSSE := func(event string, payload any) {
			encoded, encErr := json.Marshal(payload)
			if encErr != nil {
				return
			}
			_, _ = fmt.Fprintf(c.Writer, "event: %s\ndata: %s\n\n", event, encoded)
			if canFlush {
				flusher.Flush()
			}
		}

		result, streamErr := ctrl.lingshuService().StreamPreparedImageReversePrompt(c.Request.Context(), prepared, func(delta string) {
			if c.Request.Context().Err() != nil {
				return
			}
			writeSSE("delta", map[string]string{"text": delta})
		})
		if streamErr != nil {
			if c.Request.Context().Err() != nil {
				return
			}
			var polishErr *lingshu.TextPolishError
			if errors.As(streamErr, &polishErr) && polishErr != nil {
				writeSSE("error", map[string]any{
					"code":       polishErr.Code,
					"message":    polishErr.Message,
					"httpStatus": polishErr.HTTPStatus,
				})
				return
			}
			writeSSE("error", map[string]any{
				"code":       "upstream_error",
				"message":    "图片反推提示词失败，请稍后重试",
				"httpStatus": http.StatusBadGateway,
			})
			return
		}
		writeSSE("done", result)
	})

	r.GET("/workspace/lingshu/tasks/:taskId", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "访问") {
			return
		}
		result, err := ctrl.lingshuService().ShowTask(c.Param("taskId"))
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, result)
	})

	r.POST("/workspace/lingshu/tasks/:taskId/export", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !guardLocal(c, "导出") {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
		var req struct {
			TargetDir string `json:"targetDir"`
			Index     int    `json:"index"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("导出参数格式无效"))
			return
		}
		result, err := ctrl.lingshuService().ExportTask(c.Param("taskId"), req.Index, req.TargetDir)
		if err != nil {
			failLingshuError(c, err)
			return
		}
		ok(c, result)
	})

	r.GET("/workspace/settings/events", func(c *gin.Context) {
		if !guardLocal(c, "订阅") {
			return
		}
		if settings == nil {
			fail(c, http.StatusServiceUnavailable, kernel.BadAuthRequest("工作区偏好服务未初始化"))
			return
		}
		c.Header("Content-Type", "text/event-stream")
		c.Header("Cache-Control", "no-cache")
		c.Header("Connection", "keep-alive")
		c.Header("X-Accel-Buffering", "no")
		flusher, okFlusher := c.Writer.(http.Flusher)
		if !okFlusher {
			return
		}
		events, unsub := settings.Subscribe()
		defer unsub()

		if initial, err := ctrl.GetWorkspaceSettings(c.Request.Context()); err == nil {
			if encoded, encErr := json.Marshal(initial); encErr == nil {
				_, _ = fmt.Fprintf(c.Writer, "event: ready\ndata: %s\n\n", encoded)
				flusher.Flush()
			}
		}
		heartbeat := time.NewTicker(15 * time.Second)
		defer heartbeat.Stop()
		for {
			select {
			case <-c.Request.Context().Done():
				return
			case ev, open := <-events:
				if !open {
					return
				}
				switch ev.Kind {
				case "settings.updated":
					if snap, err := ctrl.GetWorkspaceSettings(c.Request.Context()); err == nil {
						if encoded, encErr := json.Marshal(snap); encErr == nil {
							_, _ = fmt.Fprintf(c.Writer, "event: settings.updated\ndata: %s\n\n", encoded)
							flusher.Flush()
						}
					}
				case "auto_download.error":
					if encoded, encErr := json.Marshal(map[string]string{"message": ev.AutoDownloadError}); encErr == nil {
						_, _ = fmt.Fprintf(c.Writer, "event: auto_download.error\ndata: %s\n\n", encoded)
						flusher.Flush()
					}
				case "beeftv.connection_changed":
					_, _ = fmt.Fprint(c.Writer, "event: beeftv.connection_changed\ndata: {}\n\n")
					flusher.Flush()
				}
			case <-heartbeat.C:
				_, _ = fmt.Fprint(c.Writer, ": keepalive\n\n")
				flusher.Flush()
			}
		}
	})

	return ctrl
}

func failLingshuError(c *gin.Context, err error) {
	if errors.Is(err, lingshu.ErrConfigCorrupted) || errors.Is(err, lingshu.ErrProviderConflict) {
		fail(c, http.StatusConflict, kernel.NewAppError(kernel.CodeConflict, stripLingshuSentinel(err)))
		return
	}
	if errors.Is(err, lingshu.ErrProviderNotFound) || errors.Is(err, lingshu.ErrResourceNotFound) {
		fail(c, http.StatusNotFound, kernel.NewAppError(kernel.CodeNotFound, stripLingshuSentinel(err)))
		return
	}
	if errors.Is(err, lingshu.ErrValidation) {
		fail(c, http.StatusBadRequest, kernel.BadAuthRequest(stripLingshuSentinel(err)))
		return
	}
	var engErr *lingshu.EngineError
	if errors.As(err, &engErr) {
		switch {
		case engErr.Conflict:
			fail(c, http.StatusConflict, kernel.NewAppError(kernel.CodeConflict, engErr.Message))
		case engErr.NotFound:
			fail(c, http.StatusNotFound, kernel.NewAppError(kernel.CodeNotFound, engErr.Message))
		case engErr.ExitCode == 2 || engErr.Code == "input" || engErr.Code == "config" || engErr.Code == "unsupported":
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest(engErr.Message))
		case strings.Contains(strings.ToLower(engErr.Message), "not found") || strings.Contains(engErr.Message, "不存在") || strings.Contains(engErr.Message, "未找到"):
			fail(c, http.StatusNotFound, kernel.NewAppError(kernel.CodeNotFound, engErr.Message))
		default:
			fail(c, http.StatusBadGateway, kernel.NewAppError(kernel.CodeBadGateway, engErr.Message))
		}
		return
	}
	failService(c, err)
}

func stripLingshuSentinel(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	for _, sentinel := range []error{
		lingshu.ErrConfigCorrupted,
		lingshu.ErrProviderConflict,
		lingshu.ErrProviderNotFound,
		lingshu.ErrResourceNotFound,
		lingshu.ErrValidation,
	} {
		prefix := sentinel.Error() + ": "
		if strings.HasPrefix(msg, prefix) {
			return strings.TrimPrefix(msg, prefix)
		}
	}
	return msg
}

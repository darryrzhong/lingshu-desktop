package handler

import (
	"net/http"
	"reflect"
	"strings"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/appearance"
	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/diagnostics"
	"infinite-canvas/backend/internal/operations"
	localplayback "infinite-canvas/backend/internal/playback"
	localproject "infinite-canvas/backend/internal/project"
	"infinite-canvas/backend/internal/prompts"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/storagecleanup"
	"infinite-canvas/backend/internal/workspacesettings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// CanvasAPIService defines the composition-root port required to wire HTTP routes.
type CanvasAPIService interface {
	localWorkspaceMode
	serviceRuntimeSource
	supportTraces
	workspaceBootstrap
	appearanceAssets
	featureGates
	creationRouteService
	channelModelCatalogs
	customRelays
	taskRouteService
	agentOpsService
	agentUISessionService
	chunkedUploadService
	projectReads
	userDataUsage
	canvasLibraryWrites
	userDataWorkflows
	DiagnosticsDomain() *diagnostics.Service
	AppearanceDomain() *appearance.Service
	CanvasService() *canvas.Service
	Database() *gorm.DB
	PromptService() *prompts.Service
	AssetLibraryService() *asset.Library
	ResourceService() *asset.Service
	PlaybackService() *localplayback.Service
	ProjectService() *localproject.Service
}

func isNilService(value any) bool {
	if value == nil {
		return true
	}
	v := reflect.ValueOf(value)
	return v.Kind() == reflect.Pointer && v.IsNil()
}

func RegisterDesktopCanvasAPIWithDependencies(api *gin.RouterGroup, svc CanvasAPIService, dependencies RuntimeDependencies) {
	registerDesktopCanvasAPI(api, svc, dependencies)
}

// registerDesktopCanvasAPI is deliberately a separate call graph. Keeping the
// local composition root free of runtime profile branches lets the Go linker
// discard hosted handlers and their SaaS-only service methods from BeefTV.
func registerDesktopCanvasAPI(api *gin.RouterGroup, svc CanvasAPIService, dependencies RuntimeDependencies) {
	if isNilService(svc) {
		svc = nil
	}
	// A process supervisor needs an explicit Close owner. Only the composition
	// root supplies it; standalone route registration must not create a child
	// whose lifetime has no owner.
	backendManagedAutoDownload := dependencies.WorkspaceSettings != nil
	if dependencies.WorkspaceSettings == nil && svc != nil && strings.TrimSpace(svc.DataDir()) != "" {
		dependencies.WorkspaceSettings = workspacesettings.NewService(svc.DataDir())
	}
	workspaceSettingsSvc := dependencies.WorkspaceSettings
	if workspaceSettingsSvc != nil {
		if setter, ok := svc.(interface{ SetLocalWorkerConcurrencyProvider(func() int) }); ok {
			setter.SetLocalWorkerConcurrencyProvider(workspaceSettingsSvc.TaskWorkerConcurrency)
		}
	}
	api.Use(RuntimeDependenciesMiddleware(dependencies))
	api.Use(SupportTracingMiddleware(svc))
	RegisterOpenAPIRoutes(api)
	RegisterWorkspaceRoutes(api, svc)
	var notifySettingsChanged func()
	if workspaceSettingsSvc != nil {
		notifySettingsChanged = workspaceSettingsSvc.NotifyExternalChange
	}
	RegisterNetworkProxyRoutes(api, svc, func() {
		if notifySettingsChanged != nil {
			notifySettingsChanged()
		}
	})
	RegisterDesktopAppearanceRoutes(api, svc)
	RegisterDesktopFeatureAvailabilityRoutes(api, svc)
	RegisterCreationRoutes(api, svc)
	RegisterCreationConversationRoutes(api, svc, dependencies.Conversations)
	RegisterChannelModelRoutes(api, svc)
	RegisterCustomRelayRoutes(api, svc)
	RegisterTaskRoutes(api, svc, false)
	var (
		canvasDomain   *canvas.Service
		promptDomain   *prompts.Service
		assetLibrary   *asset.Library
		resourceDomain *asset.Service
		playbackDomain *localplayback.Service
		dataDir        string
	)
	if svc != nil {
		canvasDomain = svc.CanvasService()
		promptDomain = svc.PromptService()
		assetLibrary = svc.AssetLibraryService()
		resourceDomain = svc.ResourceService()
		playbackDomain = svc.PlaybackService()
		dataDir = svc.DataDir()
	}
	var workspaceSettingsHost operations.WorkspaceSettingsHost
	if svc != nil && workspaceSettingsSvc != nil {
		workspaceSettingsHost = RegisterWorkspaceSettingsRoutes(api, svc, dependencies.ProviderConfig, canvasDomain, workspaceSettingsSvc, backendManagedAutoDownload)
	}
	RegisterPromptTemplateRoutes(api, svc, dataDir, resourceDomain)
	uiBridge := operations.NewCanvasUIBridge()
	if notifier, ok := any(svc).(interface {
		SetOnCanvasChanged(func(userID, canvasID string, revision int64))
	}); ok {
		notifier.SetOnCanvasChanged(func(userID, canvasID string, revision int64) {
			uiBridge.PublishRevision(userID, canvasID, revision)
		})
	}
	RegisterDesktopUserDataRoutes(api, svc, canvasDomain, promptDomain, assetLibrary, resourceDomain, playbackDomain, svc, svc, svc, uiBridge)
	var groupTemplateDB canvasGroupTemplateDBProvider
	if dbProv, ok := any(svc).(canvasGroupTemplateDBProvider); ok {
		groupTemplateDB = dbProv
	}
	RegisterCanvasGroupTemplateRoutes(api, svc, groupTemplateDB)
	RegisterLocalMountRoutes(api, svc, dependencies.LocalMounts, resourceDomain)
	storageCleanupSvc := dependencies.StorageCleanup
	if storageCleanupSvc == nil && svc != nil && svc.Database() != nil && dataDir != "" {
		drainingCheck := func() bool {
			if drainer, ok := any(svc).(interface{ IsDraining() bool }); ok {
				return drainer.IsDraining()
			}
			return false
		}
		storageCleanupSvc = storagecleanup.New(storagecleanup.Options{
			DataDir:         dataDir,
			Repo:            repository.New(svc.Database()),
			Assets:          resourceDomain,
			Playback:        playbackDomain,
			MigrationActive: drainingCheck,
		})
	}
	RegisterStorageCleanupRoutes(api, svc, storageCleanupSvc)
	RegisterCreativeBibleRoutes(api, svc)
	clients := agentops.NewClientRegistry(dataDir)
	if svc != nil {
		if db := svc.Database(); db != nil {
			opsRegistry := RegisterAgentOpsRoutes(api, svc, agentops.NewStore(db), clients)
			if resourceDomain != nil {
				opsRegistry.SetMediaDeriver(resourceDomain)
			}
			opsRegistry.SetCanvasUIBridge(uiBridge)
			if dependencies.LocalMounts != nil {
				opsRegistry.SetLocalMountHost(dependencies.LocalMounts)
			}
			if workspaceSettingsHost != nil {
				opsRegistry.SetWorkspaceSettingsHost(workspaceSettingsHost)
			}
			if storageCleanupSvc != nil {
				opsRegistry.SetStorageCleanupHost(storageCleanupSvc)
			}
			if diag := svc.DiagnosticsDomain(); diag != nil {
				opsRegistry.SetDiagnosticsHost(diag)
			}
			if dependencies.OnAgentOpsRegistry != nil {
				dependencies.OnAgentOpsRegistry(opsRegistry)
			}
		}
	}
	uiSessions := newUISessionStore()
	RegisterAgentUISessionRoutes(api, svc, uiSessions, dependencies.DesktopTrust)
	RegisterAgentClientRoutes(api, svc, clients, dependencies.DesktopTrust)
	RegisterChunkedUploadRoutes(api, svc, false)
	RegisterDiagnosticsRoutes(api, svc)
	projectAPI := api.Group("")
	projectAPI.Use(RequireFeature(svc, app.FeatureShortDrama))
	registerShortDramaRoutes(projectAPI, svc)
}

// registerShortDramaRoutes groups the routes gated by the short-drama feature.
func registerShortDramaRoutes(r *gin.RouterGroup, svc CanvasAPIService) {
	var projectDomain *localproject.Service
	if isNilService(svc) {
		svc = nil
	} else {
		projectDomain = svc.ProjectService()
	}
	RegisterProjectRoutes(r, svc, projectDomain, svc)
}

func RegisterOpenAPIRoutes(api *gin.RouterGroup) {
	api.GET("/openapi.yaml", func(c *gin.Context) {
		c.Data(http.StatusOK, "application/yaml; charset=utf-8", openAPISpec)
	})
}

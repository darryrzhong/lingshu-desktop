package lingshu

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"infinite-canvas/backend/internal/desktopnet"

	"lingshu/pkg/domain"
	sdk "lingshu/pkg/lingshu"
)

const (
	defaultModelsTimeout = 30 * time.Second
	defaultTestTimeout   = 15 * time.Second
)

// Service is the native in-process lingshu image-generation service backed by
// <appDataDir>/lingshu-providers.json and <appDataDir>/lingshu/.
type Service struct {
	dataDir       string
	store         *ProviderStore
	httpTransport http.RoundTripper
}

// NewService constructs a Service anchored to appDataDir.
//   - Providers config: <appDataDir>/lingshu-providers.json (POSIX 0600 plaintext JSON)
//   - Offline task snapshots & outputs: <appDataDir>/lingshu/
//   - HTTP transport: defaults to a cloned DefaultTransport wired with desktopnet.Proxy
func NewService(appDataDir string, transport http.RoundTripper) *Service {
	cleanAppDir := strings.TrimSpace(appDataDir)
	dataDir := ""
	if cleanAppDir != "" {
		cleanAppDir = filepath.Clean(cleanAppDir)
		dataDir = filepath.Join(cleanAppDir, "lingshu")
	}
	if transport == nil {
		transport = defaultHTTPTransport()
	}
	return &Service{
		dataDir:       dataDir,
		store:         NewProviderStore(cleanAppDir),
		httpTransport: transport,
	}
}

func defaultHTTPTransport() *http.Transport {
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		cloned := base.Clone()
		cloned.Proxy = desktopnet.Proxy
		return cloned
	}
	return &http.Transport{Proxy: desktopnet.Proxy}
}

// DataDir returns the offline task & asset root (<appDataDir>/lingshu).
func (s *Service) DataDir() string {
	if s == nil {
		return ""
	}
	return s.dataDir
}

// Providers returns the underlying provider store.
func (s *Service) Providers() *ProviderStore {
	if s == nil {
		return nil
	}
	return s.store
}

// Status reads the latest providers configuration from disk and returns a
// secret-free readiness report.
func (s *Service) Status() Status {
	if s == nil || s.store == nil {
		return Status{
			Ready:            false,
			ActiveProviderID: "",
			Providers:        []ProviderSummary{},
			Issues: []Issue{{
				Code:     "service_uninitialized",
				Scope:    "config",
				Severity: "error",
				Message:  "灵枢服务未初始化",
			}},
		}
	}

	list, issues, ready := s.store.Inspect()
	if s.dataDir != "" {
		if info, err := os.Stat(s.dataDir); err == nil && !info.IsDir() {
			ready = false
			issues = append(issues, Issue{
				Code:     "data_dir_not_directory",
				Scope:    "dataDir",
				Severity: "error",
				Message:  fmt.Sprintf("生图数据目录路径不是有效目录：%s", s.dataDir),
			})
		}
	}

	return Status{
		Ready:            ready,
		ActiveProviderID: list.ActiveProviderID,
		Providers:        list.Providers,
		DataDir:          s.dataDir,
		Issues:           issues,
	}
}

// AutoModelInfo returns the fixed `auto` scene-router entry prepended to model lists.
func AutoModelInfo() ModelInfo {
	return ModelInfo{
		ID:           "auto",
		Label:        "Auto 自动选模",
		IsAuto:       true,
		Verification: "auto_router",
		DeclaredCapabilities: &Capability{
			Generate:     true,
			Edit:         true,
			Qualities:    []string{"auto", "low", "medium", "high", "xhigh", "max"},
			Formats:      []string{"png", "jpeg", "webp", "svg", "gif"},
			Backgrounds:  []string{"opaque"},
			Complexities: []string{"low", "medium", "high"},
			Markup:       true,
			MaxImages:    4,
			MaxInputs:    16,
			CustomSize:   true,
			Mask:         false,
		},
	}
}

// ListModels queries the active (or specified) provider's online models in-process,
// respects provider image enablement & whitelist settings, and prepends the fixed
// `auto` routing entry when image generation is enabled.
func (s *Service) ListModels(ctx context.Context, providerID string, timeout time.Duration) (ModelsResult, error) {
	if s == nil || s.store == nil {
		return ModelsResult{}, &EngineError{
			Command:  "models list",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if timeout <= 0 {
		timeout = defaultModelsTimeout
	}

	rec, err := s.store.Resolve(providerID)
	if err != nil {
		return ModelsResult{}, err
	}

	// Image generation disabled for this provider: skip upstream call and return empty list.
	if !rec.IsImageEnabled() {
		return ModelsResult{
			SchemaVersion:   ExpectedSchemaVersion,
			ProviderID:      rec.ID,
			ImageEnabled:    false,
			DefaultModel:    "auto",
			Models:          []ModelInfo{},
			TotalDiscovered: 0,
			FilteredCount:   0,
		}, nil
	}

	// Whitelist mode: preserve auto at top.
	if rec.EnabledImageModels != nil {
		whitelist := normalizeWhitelistIDs(*rec.EnabledImageModels)
		if len(whitelist) == 0 {
			return ModelsResult{
				SchemaVersion:   ExpectedSchemaVersion,
				ProviderID:      rec.ID,
				ImageEnabled:    true,
				DefaultModel:    "auto",
				Models:          []ModelInfo{AutoModelInfo()},
				TotalDiscovered: 0,
				FilteredCount:   0,
			}, nil
		}

		var upstreamByLower map[string]domain.Model
		totalDiscovered := 0
		resolvedProviderID := rec.ID

		if engine, initErr := s.newEngine(rec.ToSDKSpec()); initErr == nil {
			res := engine.Models(ctx, timeout)
			if res.Status == "succeeded" && res.Error == nil {
				if pid := strings.TrimSpace(res.ProviderID); pid != "" {
					resolvedProviderID = pid
				}
				upstreamByLower = make(map[string]domain.Model, len(res.Models))
				for _, m := range res.Models {
					id := strings.TrimSpace(m.ID)
					if id == "" || strings.EqualFold(id, "auto") {
						continue
					}
					key := strings.ToLower(id)
					if _, exists := upstreamByLower[key]; !exists {
						upstreamByLower[key] = m
						totalDiscovered++
					}
				}
			}
		}

		models := make([]ModelInfo, 0, len(whitelist)+1)
		models = append(models, AutoModelInfo())
		matchedCount := 0
		for _, id := range whitelist {
			if m, ok := upstreamByLower[strings.ToLower(id)]; ok {
				matchedCount++
				caps := convertDomainCapability(m.Capability)
				verification := "unverified"
				if isDeclaredImageCapability(caps) {
					verification = strings.TrimSpace(m.Verification)
					if verification == "" {
						verification = "not_verified"
					}
				}
				models = append(models, ModelInfo{
					ID:                   id,
					Label:                id,
					IsAuto:               false,
					Verification:         verification,
					DeclaredCapabilities: caps,
				})
			} else {
				models = append(models, ModelInfo{
					ID:           id,
					Label:        id,
					IsAuto:       false,
					Verification: "unverified",
				})
			}
		}

		filteredCount := 0
		if totalDiscovered > matchedCount {
			filteredCount = totalDiscovered - matchedCount
		}
		return ModelsResult{
			SchemaVersion:   ExpectedSchemaVersion,
			ProviderID:      resolvedProviderID,
			ImageEnabled:    true,
			DefaultModel:    "auto",
			Models:          models,
			TotalDiscovered: totalDiscovered,
			FilteredCount:   filteredCount,
		}, nil
	}

	// Auto-discovery mode.
	engine, err := s.newEngine(rec.ToSDKSpec())
	if err != nil {
		return ModelsResult{}, mapEngineInitError("models list", err, rec.APIKey)
	}

	res := engine.Models(ctx, timeout)
	if res.Status != "succeeded" || res.Error != nil {
		return ModelsResult{}, mapDomainError("models list", res.Error, rec.APIKey)
	}

	imageModels, totalDiscovered, filteredCount := filterAndSortImageModels(res.Models)
	models := make([]ModelInfo, 0, len(imageModels)+1)
	models = append(models, AutoModelInfo())
	models = append(models, imageModels...)

	resolvedProviderID := strings.TrimSpace(res.ProviderID)
	if resolvedProviderID == "" {
		resolvedProviderID = rec.ID
	}

	return ModelsResult{
		SchemaVersion:   ExpectedSchemaVersion,
		ProviderID:      resolvedProviderID,
		ImageEnabled:    true,
		DefaultModel:    "auto",
		Models:          models,
		TotalDiscovered: totalDiscovered,
		FilteredCount:   filteredCount,
	}, nil
}

// GetProviderModels returns a provider's locally saved model enablement config
// alongside remote discovered image and text models. Upstream fetch failures
// degrade gracefully into FetchOK=false with a redacted FetchError so users can
// still toggle switches or edit custom whitelists.
func (s *Service) GetProviderModels(ctx context.Context, providerID string, timeout time.Duration) (ProviderModelsSnapshot, error) {
	if s == nil || s.store == nil {
		return ProviderModelsSnapshot{}, &EngineError{
			Command:  "providers models",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if timeout <= 0 {
		timeout = defaultModelsTimeout
	}

	rec, err := s.store.GetRecord(providerID)
	if err != nil {
		return ProviderModelsSnapshot{}, err
	}

	id := strings.TrimSpace(rec.ID)
	name := strings.TrimSpace(rec.Name)
	if name == "" {
		name = id
	}
	snap := ProviderModelsSnapshot{
		ProviderID:            id,
		ProviderName:          name,
		ImageEnabled:          rec.IsImageEnabled(),
		TextEnabled:           rec.IsTextEnabled(),
		EnabledImageModels:    cloneStringSlicePtr(rec.EnabledImageModels),
		EnabledTextModels:     cloneStringSlicePtr(rec.EnabledTextModels),
		DiscoveredImageModels: []ModelInfo{},
		DiscoveredTextModels:  []TextModelInfo{},
		TotalDiscovered:       0,
		FetchOK:               false,
		FetchError:            "",
	}

	if _, err := validateProviderAPIKey(rec.APIKey); err != nil {
		snap.FetchError = redactString(unwrapStoreMessage(err), rec.APIKey)
		return snap, nil
	}
	if _, err := validateProviderBaseURL(rec.BaseURL); err != nil {
		snap.FetchError = redactString(unwrapStoreMessage(err), rec.APIKey)
		return snap, nil
	}
	if _, err := validateProviderAdapter(rec.Adapter); err != nil {
		snap.FetchError = redactString(unwrapStoreMessage(err), rec.APIKey)
		return snap, nil
	}

	engine, err := s.newEngine(rec.ToSDKSpec())
	if err != nil {
		snap.FetchError = redactString(err.Error(), rec.APIKey)
		return snap, nil
	}

	res := engine.Models(ctx, timeout)
	if res.Status != "succeeded" || res.Error != nil {
		engErr := mapDomainError("providers models", res.Error, rec.APIKey)
		msg := redactString(engErr.Message, rec.APIKey)
		if strings.TrimSpace(msg) == "" {
			msg = "获取远端模型列表失败"
		}
		snap.FetchError = msg
		return snap, nil
	}

	imageModels, totalImage, _ := filterAndSortImageModels(res.Models)
	for i := range imageModels {
		if strings.TrimSpace(imageModels[i].Label) == "" {
			imageModels[i].Label = imageModels[i].ID
		}
	}
	textModels, totalText, _ := filterAndSortTextModels(res.Models)
	totalDiscovered := totalImage
	if totalText > totalDiscovered {
		totalDiscovered = totalText
	}

	snap.DiscoveredImageModels = imageModels
	snap.DiscoveredTextModels = textModels
	snap.TotalDiscovered = totalDiscovered
	snap.FetchOK = true
	snap.FetchError = ""
	return snap, nil
}

func normalizeWhitelistIDs(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" || strings.EqualFold(trimmed, "auto") {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

// TestProvider runs an in-process connectivity and model discovery check against
// either a stored provider or an unsaved create/edit form draft.
// Input validation errors return an error (400/404/409); remote connectivity
// failures return ProviderTestResult{OK: false, ...} with zero plaintext secrets.
func (s *Service) TestProvider(ctx context.Context, req ProviderTestRequest) (ProviderTestResult, error) {
	if s == nil || s.store == nil {
		return ProviderTestResult{}, &EngineError{
			Command:  "providers test",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	if ctx == nil {
		ctx = context.Background()
	}

	timeout := defaultTestTimeout
	if rawTimeout := strings.TrimSpace(req.Timeout); rawTimeout != "" {
		parsed, err := time.ParseDuration(rawTimeout)
		if err != nil || parsed <= 0 {
			return ProviderTestResult{}, fmt.Errorf("%w: timeout 参数必须是正数 Go duration（例如 15s）", ErrValidation)
		}
		timeout = parsed
	}

	var spec sdk.ProviderSpec
	providerID := strings.TrimSpace(req.ProviderID)
	if providerID != "" {
		rec, err := s.store.GetRecord(providerID)
		if err != nil {
			return ProviderTestResult{}, err
		}
		spec = rec.ToSDKSpec()
	}
	if strings.TrimSpace(req.Adapter) != "" {
		spec.Adapter = strings.TrimSpace(req.Adapter)
	}
	if strings.TrimSpace(req.BaseURL) != "" {
		spec.BaseURL = strings.TrimSpace(req.BaseURL)
	}
	if req.APIKey != nil {
		validatedKey, err := validateProviderAPIKey(*req.APIKey)
		if err != nil {
			return ProviderTestResult{}, err
		}
		spec.APIKey = validatedKey
	}

	adapter, err := validateProviderAdapter(spec.Adapter)
	if err != nil {
		return ProviderTestResult{}, err
	}
	baseURL, err := validateProviderBaseURL(spec.BaseURL)
	if err != nil {
		return ProviderTestResult{}, err
	}
	apiKey, err := validateProviderAPIKey(spec.APIKey)
	if err != nil {
		return ProviderTestResult{}, err
	}
	spec.Adapter = adapter
	spec.BaseURL = baseURL
	spec.APIKey = apiKey

	engine, err := s.newEngine(spec)
	if err != nil {
		return ProviderTestResult{}, mapEngineInitError("providers test", err, apiKey)
	}

	started := time.Now()
	res := engine.Models(ctx, timeout)
	latencyMS := time.Since(started).Milliseconds()

	if res.Status != "succeeded" || res.Error != nil {
		fault := convertDomainFault(res.Error)
		errCode := "models_failed"
		httpStatus := 0
		exitCode := 1
		if res.Error != nil {
			exitCode = res.Error.ExitCode()
		}
		if fault != nil {
			if fault.Code != "" {
				errCode = fault.Code
			}
			httpStatus = fault.HTTPStatus
		}
		msg := sanitizeSecret(formatFaultMessage(fault, exitCode), apiKey)
		if strings.TrimSpace(msg) == "" {
			msg = "连接服务商失败，请检查接口地址与 API Key"
		}
		return ProviderTestResult{
			OK:              false,
			ProviderID:      providerID,
			BaseURL:         baseURL,
			LatencyMS:       latencyMS,
			Models:          []ModelInfo{},
			TotalDiscovered: 0,
			FilteredCount:   0,
			Error:           msg,
			ErrorCode:       errCode,
			HTTPStatus:      httpStatus,
		}, nil
	}

	imageModels, totalDiscovered, filteredCount := filterAndSortImageModels(res.Models)
	return ProviderTestResult{
		OK:              true,
		ProviderID:      providerID,
		BaseURL:         baseURL,
		LatencyMS:       latencyMS,
		Models:          imageModels,
		TotalDiscovered: totalDiscovered,
		FilteredCount:   filteredCount,
	}, nil
}

// Execute runs image generation or editing in-process via pkg/lingshu.Engine,
// forwarding all 6 real-time domain.ProgressEvent transitions directly without polling.
func (s *Service) Execute(ctx context.Context, req ExecuteRequest, onProgress func(ProgressUpdate)) (*RunOutput, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := req.NormalizeAndValidate(len(req.ReferencePaths), strings.TrimSpace(req.MarkupPath) != ""); err != nil {
		return &RunOutput{
			ExitCode:    2,
			ResolvedDir: s.DataDir(),
			Output: sdk.ExecuteOutput{
				Result: domain.Result{
					SchemaVersion: ExpectedSchemaVersion,
					Command:       req.Operation,
					Status:        "failed",
					Error:         domain.Fail("input", err.Error()),
				},
			},
		}, nil
	}
	if s == nil || s.store == nil {
		return &RunOutput{
			ExitCode: 2,
			Output: sdk.ExecuteOutput{
				Result: domain.Result{
					SchemaVersion: ExpectedSchemaVersion,
					Command:       req.Operation,
					Status:        "failed",
					Error:         domain.Fail("config", "灵枢服务未初始化"),
				},
			},
		}, nil
	}

	rec, err := s.store.Resolve("")
	if err != nil {
		return &RunOutput{
			ExitCode:    2,
			ResolvedDir: s.dataDir,
			Output: sdk.ExecuteOutput{
				Result: domain.Result{
					SchemaVersion: ExpectedSchemaVersion,
					Command:       req.Operation,
					Status:        "failed",
					Error:         domain.Fail("config", unwrapStoreMessage(err)),
				},
			},
		}, nil
	}

	sdkReq, err := req.ToSDKRequest()
	if err != nil {
		return &RunOutput{
			ExitCode:    2,
			ResolvedDir: s.dataDir,
			Output: sdk.ExecuteOutput{
				Result: domain.Result{
					SchemaVersion: ExpectedSchemaVersion,
					Command:       req.Operation,
					Status:        "failed",
					Error:         domain.Fail("input", err.Error()),
				},
			},
		}, nil
	}

	engine, err := s.newEngine(rec.ToSDKSpec())
	if err != nil {
		return &RunOutput{
			ExitCode:    2,
			ResolvedDir: s.dataDir,
			Output: sdk.ExecuteOutput{
				Result: domain.Result{
					SchemaVersion: ExpectedSchemaVersion,
					Command:       req.Operation,
					Status:        "failed",
					Error:         domain.Fail("config", sanitizeSecret(err.Error(), rec.APIKey)),
				},
			},
		}, nil
	}

	var observedTaskID string
	totalSlots := req.N
	if totalSlots <= 0 {
		totalSlots = 1
	}

	var opts []sdk.ExecuteOption
	opts = append(opts, sdk.WithProgress(func(ev domain.ProgressEvent) {
		if strings.TrimSpace(ev.TaskID) != "" {
			observedTaskID = strings.TrimSpace(ev.TaskID)
		}
		if onProgress == nil {
			return
		}
		update := mapProgressEvent(ev, totalSlots, observedTaskID)
		onProgress(update)
	}))

	execOut := engine.Execute(ctx, sdkReq, opts...)
	taskID := strings.TrimSpace(execOut.Result.TaskID)
	if taskID == "" && execOut.Task != nil {
		taskID = strings.TrimSpace(execOut.Task.ID)
	}
	if taskID == "" {
		taskID = observedTaskID
	}

	exitCode := execOut.Result.Error.ExitCode()
	if strings.EqualFold(execOut.Result.Status, "unknown") {
		exitCode = 3
	} else if exitCode == 0 && !strings.EqualFold(execOut.Result.Status, "succeeded") {
		exitCode = 1
	}
	if execOut.Task != nil && (strings.EqualFold(execOut.Task.Status, "unknown") || strings.EqualFold(execOut.Task.Status, "running")) {
		exitCode = 3
	}

	canceled := errors.Is(ctx.Err(), context.Canceled)
	timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)

	return &RunOutput{
		ExitCode:      exitCode,
		Output:        execOut,
		LingshuTaskID: taskID,
		ResolvedDir:   s.dataDir,
		Canceled:      canceled,
		TimedOut:      timedOut,
	}, nil
}

// ShowTask inspects a persisted offline task record without requiring remote credentials.
func (s *Service) ShowTask(taskID string) (TaskShowResult, error) {
	if s == nil {
		return TaskShowResult{}, &EngineError{
			Command:  "tasks show",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	safeID, err := ValidateTaskID(taskID)
	if err != nil {
		return TaskShowResult{}, &EngineError{
			Command:  "tasks show",
			ExitCode: 2,
			Code:     "input",
			Message:  err.Error(),
			Cause:    err,
		}
	}
	store, err := sdk.NewOfflineStore(s.dataDir)
	if err != nil {
		return TaskShowResult{}, &EngineError{
			Command:  "tasks show",
			ExitCode: 2,
			Code:     "config",
			Message:  err.Error(),
			Cause:    err,
		}
	}
	res := store.Show(safeID)
	if res.Status != "succeeded" || res.Error != nil {
		return TaskShowResult{}, s.mapOfflineStoreError("tasks show", safeID, res.Error)
	}
	return TaskShowResult{
		SchemaVersion: ExpectedSchemaVersion,
		Command:       "tasks show",
		Status:        res.Status,
		TaskID:        strings.TrimSpace(res.TaskID),
		Notice:        strings.TrimSpace(res.Notice),
		Outputs:       convertDomainImages(res.Outputs),
		Task:          convertDomainTask(res.Task),
	}, nil
}

// ExportTask exports original task output bytes to targetDir without overwriting
// existing files (returning a Conflict EngineError mapped to HTTP 409).
func (s *Service) ExportTask(taskID string, index int, targetDir string) (ExportResult, error) {
	if s == nil {
		return ExportResult{}, &EngineError{
			Command:  "export",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	safeID, err := ValidateTaskID(taskID)
	if err != nil {
		return ExportResult{}, &EngineError{
			Command:  "export",
			ExitCode: 2,
			Code:     "input",
			Message:  err.Error(),
			Cause:    err,
		}
	}
	cleanTarget, err := ValidatePathSetting(targetDir)
	if err != nil || cleanTarget == "" {
		msg := "导出目录 targetDir 不能为空"
		if err != nil {
			msg = "导出目录路径无效：" + err.Error()
		}
		return ExportResult{}, &EngineError{
			Command:  "export",
			ExitCode: 2,
			Code:     "input",
			Message:  msg,
			Cause:    err,
		}
	}
	if index < 0 {
		return ExportResult{}, &EngineError{
			Command:  "export",
			ExitCode: 2,
			Code:     "input",
			Message:  "导出序号 index 不能为负数（0 表示导出全部）",
		}
	}

	store, err := sdk.NewOfflineStore(s.dataDir)
	if err != nil {
		return ExportResult{}, &EngineError{
			Command:  "export",
			ExitCode: 2,
			Code:     "config",
			Message:  err.Error(),
			Cause:    err,
		}
	}
	res := store.Export(safeID, index, cleanTarget)
	if res.Status != "succeeded" || res.Error != nil {
		return ExportResult{}, s.mapOfflineStoreError("export", safeID, res.Error)
	}
	return ExportResult{
		SchemaVersion: ExpectedSchemaVersion,
		Command:       "export",
		Status:        res.Status,
		TaskID:        strings.TrimSpace(res.TaskID),
		Outputs:       convertDomainImages(res.Outputs),
	}, nil
}

func (s *Service) newEngine(spec sdk.ProviderSpec) (*sdk.Engine, error) {
	dataDir := strings.TrimSpace(s.dataDir)
	if dataDir == "" {
		dataDir = filepath.Join(os.TempDir(), "lingshu-desktop-ephemeral")
	}
	return sdk.NewEngine(sdk.EngineConfig{
		Provider:      spec,
		DataDir:       dataDir,
		HTTPTransport: s.httpTransport,
	})
}

func (s *Service) mapOfflineStoreError(command, taskID string, rawFault *domain.Fault) *EngineError {
	fault := convertDomainFault(rawFault)
	exitCode := 1
	if rawFault != nil {
		exitCode = rawFault.ExitCode()
	}
	code := "storage"
	msg := fmt.Sprintf("执行 `lingshu %s` 失败", command)
	conflict := false
	notFound := false

	if s.dataDir != "" && taskID != "" {
		taskFile := filepath.Join(s.dataDir, "tasks", taskID+".json")
		if _, statErr := os.Stat(taskFile); errors.Is(statErr, os.ErrNotExist) {
			notFound = true
			code = "not_found"
			msg = fmt.Sprintf("未找到灵枢任务记录：%s", taskID)
			return &EngineError{
				Command:  command,
				ExitCode: exitCode,
				Code:     code,
				Message:  msg,
				NotFound: true,
			}
		}
	}

	if fault != nil {
		if fault.Code != "" {
			code = fault.Code
		}
		lowerCode := strings.ToLower(fault.Code)
		lowerMsg := strings.ToLower(fault.Message)
		if command == "export" && (lowerCode == "conflict" ||
			((lowerCode == "storage" || lowerCode == "io" || lowerCode == "input") &&
				(strings.Contains(lowerMsg, "already exists") ||
					strings.Contains(lowerMsg, "without replacement") ||
					strings.Contains(lowerMsg, "nothing was replaced") ||
					strings.Contains(lowerMsg, "file exists") ||
					strings.Contains(lowerMsg, "已存在")))) {
			conflict = true
			msg = prefixChinese("导出目标文件已存在，已拒绝覆盖", fault.Message)
		} else {
			msg = formatFaultMessage(fault, exitCode)
		}
	}

	return &EngineError{
		Command:  command,
		ExitCode: exitCode,
		Code:     code,
		Message:  msg,
		Conflict: conflict,
		NotFound: notFound,
	}
}

func mapEngineInitError(command string, err error, apiKey string) *EngineError {
	code := "config"
	exitCode := 2
	var fault *domain.Fault
	if errors.As(err, &fault) && fault != nil {
		code = fault.Code
		exitCode = fault.ExitCode()
	}
	return &EngineError{
		Command:  command,
		ExitCode: exitCode,
		Code:     code,
		Message:  sanitizeSecret(err.Error(), apiKey),
		Cause:    err,
	}
}

func mapDomainError(command string, rawFault *domain.Fault, apiKey string) *EngineError {
	fault := convertDomainFault(rawFault)
	exitCode := 1
	if rawFault != nil {
		exitCode = rawFault.ExitCode()
	}
	code := "models_failed"
	msg := "获取灵枢在线模型列表失败"
	httpStatus := 0
	requestID := ""
	if fault != nil {
		if fault.Code != "" {
			code = fault.Code
		}
		msg = formatFaultMessage(fault, exitCode)
		httpStatus = fault.HTTPStatus
		requestID = fault.RequestID
	}
	return &EngineError{
		Command:    command,
		ExitCode:   exitCode,
		Code:       code,
		Message:    sanitizeSecret(msg, apiKey),
		HTTPStatus: httpStatus,
		RequestID:  sanitizeSecret(requestID, apiKey),
	}
}

func mapProgressEvent(ev domain.ProgressEvent, fallbackTotal int, fallbackTaskID string) ProgressUpdate {
	total := ev.TotalSlots
	if total <= 0 {
		total = fallbackTotal
	}
	if total <= 0 {
		total = 1
	}
	taskID := strings.TrimSpace(ev.TaskID)
	if taskID == "" {
		taskID = fallbackTaskID
	}
	completed := ev.CompletedOutputs
	if completed < 0 {
		completed = 0
	}
	if completed > total {
		completed = total
	}
	slot := ev.Slot
	if slot <= 0 {
		slot = 1
	}
	if slot > total {
		slot = total
	}

	switch ev.Kind {
	case domain.ProgressTaskCreated:
		return ProgressUpdate{
			Stage:            "已提交至灵枢生图服务",
			Progress:         10,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	case domain.ProgressSelectingModel:
		return ProgressUpdate{
			Stage:            "正在自动识别场景并选择模型",
			Progress:         15,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	case domain.ProgressModelSelected:
		stage := "已完成自动选模"
		if model := strings.TrimSpace(ev.SelectedModel); model != "" {
			stage = "已选定模型：" + model
		}
		return ProgressUpdate{
			Stage:            stage,
			Progress:         25,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	case domain.ProgressSlotStarted:
		pct := 25 + ((slot-1)*65+15)/total
		if pct > 90 {
			pct = 90
		}
		return ProgressUpdate{
			Stage:            fmt.Sprintf("正在生成第 %d/%d 张图片", slot, total),
			Progress:         pct,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	case domain.ProgressSlotCompleted:
		pct := 25 + (completed*65)/total
		if pct < 30 {
			pct = 30
		}
		if pct > 92 {
			pct = 92
		}
		stage := fmt.Sprintf("已完成第 %d/%d 张图片", completed, total)
		if completed == 0 {
			stage = fmt.Sprintf("第 %d/%d 张图片处理完成", slot, total)
		}
		return ProgressUpdate{
			Stage:            stage,
			Progress:         pct,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	case domain.ProgressFinished:
		stage := "已落盘"
		switch strings.ToLower(strings.TrimSpace(ev.Status)) {
		case "unknown":
			stage = "待人工核对（结果未知）"
		case "partial":
			stage = fmt.Sprintf("部分成功（已交付 %d/%d 张）", completed, total)
		case "failed":
			stage = "任务失败"
		}
		return ProgressUpdate{
			Stage:            stage,
			Progress:         95,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	default:
		return ProgressUpdate{
			Stage:            "正在处理灵枢生图任务",
			Progress:         20,
			CompletedOutputs: completed,
			TotalOutputs:     total,
			LingshuTaskID:    taskID,
		}
	}
}

func sanitizeSecret(value, secret string) string {
	if value == "" || secret == "" {
		return value
	}
	value = strings.ReplaceAll(value, secret, "[REDACTED]")
	if trimmed := strings.TrimSpace(secret); trimmed != "" && trimmed != secret {
		value = strings.ReplaceAll(value, trimmed, "[REDACTED]")
	}
	return value
}

func filterAndSortImageModels(raw []domain.Model) (models []ModelInfo, totalDiscovered int, filteredCount int) {
	models = make([]ModelInfo, 0, len(raw))
	seen := map[string]struct{}{"auto": {}}
	for _, m := range raw {
		id := strings.TrimSpace(m.ID)
		if id == "" || strings.EqualFold(id, "auto") {
			continue
		}
		key := strings.ToLower(id)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		totalDiscovered++

		cap := convertDomainCapability(m.Capability)
		if !isDeclaredImageCapability(cap) {
			filteredCount++
			continue
		}
		verification := strings.TrimSpace(m.Verification)
		if verification == "" {
			verification = "not_verified"
		}
		models = append(models, ModelInfo{
			ID:                   id,
			IsAuto:               false,
			Verification:         verification,
			DeclaredCapabilities: cap,
		})
	}
	if len(models) > 1 {
		sort.SliceStable(models, func(i, j int) bool {
			return imageModelSortRank(models[i].ID) < imageModelSortRank(models[j].ID)
		})
	}
	return models, totalDiscovered, filteredCount
}

// isDeclaredImageCapability reports whether a discovered model carries declared
// image generation or editing capabilities supported by lingshu.
func isDeclaredImageCapability(cap *Capability) bool {
	return cap != nil && (cap.Generate || cap.Edit)
}

func imageModelSortRank(id string) int {
	switch strings.ToLower(strings.TrimSpace(id)) {
	case "gpt-image-2.6-flare":
		return 10
	case "gpt-image-2.6-sunburst":
		return 20
	case "gpt-image-2.5-flare":
		return 30
	case "gpt-image-2.5-sunburst":
		return 40
	case "gpt-image-2":
		return 50
	default:
		return 100
	}
}

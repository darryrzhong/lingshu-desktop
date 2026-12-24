package lingshu

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"lingshu/pkg/domain"
	sdk "lingshu/pkg/lingshu"
)

// EngineError captures a structured error returned by an in-process lingshu SDK
// operation without exposing any secrets.
type EngineError struct {
	Command    string
	ExitCode   int
	Code       string
	Message    string
	HTTPStatus int
	RequestID  string
	Conflict   bool
	NotFound   bool
	Cause      error
}

func (e *EngineError) Error() string {
	if e == nil {
		return ""
	}
	if strings.TrimSpace(e.Message) != "" {
		return e.Message
	}
	if e.Cause != nil {
		return e.Cause.Error()
	}
	return fmt.Sprintf("lingshu %s 失败（退出码 %d）", e.Command, e.ExitCode)
}

func (e *EngineError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// Issue describes a structured configuration or readiness problem without
// leaking any credentials.
type Issue struct {
	Code     string `json:"code"`
	Scope    string `json:"scope"`    // "provider" | "config" | "dataDir"
	Severity string `json:"severity"` // "error" | "warning"
	Message  string `json:"message"`
}

// Status is the combined readiness report returned by /workspace/lingshu/status
// and embedded in workspace settings snapshots.
type Status struct {
	Ready            bool              `json:"ready"`
	ActiveProviderID string            `json:"activeProviderId"`
	Providers        []ProviderSummary `json:"providers"`
	DataDir          string            `json:"dataDir,omitempty"`
	Issues           []Issue           `json:"issues,omitempty"`
}

// ProviderTestRequest describes a saved-provider or form-draft connectivity test.
type ProviderTestRequest struct {
	ProviderID string  `json:"providerId,omitempty"`
	Adapter    string  `json:"adapter,omitempty"`
	BaseURL    string  `json:"baseUrl,omitempty"`
	APIKey     *string `json:"apiKey,omitempty"`
	Timeout    string  `json:"timeout,omitempty"`
}

// ProviderTestResult summarizes an inline provider connectivity check without
// ever echoing plaintext credentials.
type ProviderTestResult struct {
	OK              bool        `json:"ok"`
	ProviderID      string      `json:"providerId,omitempty"`
	BaseURL         string      `json:"baseUrl"`
	LatencyMS       int64       `json:"latencyMs"`
	Models          []ModelInfo `json:"models"`
	TotalDiscovered int         `json:"totalDiscovered"`
	FilteredCount   int         `json:"filteredCount"`
	Error           string      `json:"error,omitempty"`
	ErrorCode       string      `json:"errorCode,omitempty"`
	HTTPStatus      int         `json:"httpStatus,omitempty"`
}

// ProgressUpdate describes a live stage transition emitted directly by the
// in-process lingshu SDK during image generation or editing.
type ProgressUpdate struct {
	Stage            string
	Progress         int
	CompletedOutputs int
	TotalOutputs     int
	LingshuTaskID    string
}

// RunOutput holds the in-process SDK execution result plus execution metadata.
type RunOutput struct {
	ExitCode      int
	Output        sdk.ExecuteOutput
	LingshuTaskID string
	ResolvedDir   string
	Canceled      bool
	TimedOut      bool
}

// --- CamelCase API view types (exposed to desktop backend/frontend) ---

type Fault struct {
	Code       string `json:"code"`
	Message    string `json:"message"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	RequestID  string `json:"requestId,omitempty"`
}

type Capability struct {
	Generate     bool     `json:"generate"`
	Edit         bool     `json:"edit"`
	Qualities    []string `json:"qualities,omitempty"`
	Formats      []string `json:"formats,omitempty"`
	Backgrounds  []string `json:"backgrounds,omitempty"`
	Complexities []string `json:"complexities,omitempty"`
	Markup       bool     `json:"markup"`
	MaxImages    int      `json:"maxImages"`
	MaxInputs    int      `json:"maxInputs"`
	CustomSize   bool     `json:"customSize"`
	Mask         bool     `json:"mask"`
	Verified     []string `json:"verified,omitempty"`
}

type ModelInfo struct {
	ID                   string      `json:"id"`
	Label                string      `json:"label,omitempty"`
	IsAuto               bool        `json:"isAuto"`
	Verification         string      `json:"verification"`
	DeclaredCapabilities *Capability `json:"declaredCapabilities,omitempty"`
}

type ModelsResult struct {
	SchemaVersion   int         `json:"schemaVersion"`
	ProviderID      string      `json:"providerId,omitempty"`
	ImageEnabled    bool        `json:"imageEnabled"`
	DefaultModel    string      `json:"defaultModel"`
	Models          []ModelInfo `json:"models"`
	TotalDiscovered int         `json:"totalDiscovered,omitempty"`
	FilteredCount   int         `json:"filteredCount,omitempty"`
}

// ProviderModelsSnapshot is returned by GET /api/workspace/lingshu/providers/:id/models.
type ProviderModelsSnapshot struct {
	ProviderID            string          `json:"providerId"`
	ProviderName          string          `json:"providerName"`
	ImageEnabled          bool            `json:"imageEnabled"`
	TextEnabled           bool            `json:"textEnabled"`
	EnabledImageModels    *[]string       `json:"enabledImageModels"`
	EnabledTextModels     *[]string       `json:"enabledTextModels"`
	DiscoveredImageModels []ModelInfo     `json:"discoveredImageModels"`
	DiscoveredTextModels  []TextModelInfo `json:"discoveredTextModels"`
	TotalDiscovered       int             `json:"totalDiscovered"`
	FetchOK               bool            `json:"fetchOk"`
	FetchError            string          `json:"fetchError"`
}

type TokenDetails struct {
	ImageTokens int64 `json:"imageTokens"`
	TextTokens  int64 `json:"textTokens"`
}

type Usage struct {
	InputTokens   int64         `json:"inputTokens"`
	OutputTokens  int64         `json:"outputTokens"`
	TotalTokens   int64         `json:"totalTokens"`
	InputDetails  *TokenDetails `json:"inputTokensDetails,omitempty"`
	OutputDetails *TokenDetails `json:"outputTokensDetails,omitempty"`
}

type SVGUsage struct {
	Model           string `json:"model"`
	InputTokens     int64  `json:"inputTokens"`
	OutputTokens    int64  `json:"outputTokens"`
	ReasoningTokens int64  `json:"reasoningTokens"`
	TotalTokens     int64  `json:"totalTokens"`
}

type ToolSettings struct {
	Complexity      string    `json:"complexity,omitempty"`
	FrameCount      *int      `json:"frameCount,omitempty"`
	FrameDurationMS *int      `json:"frameDurationMs,omitempty"`
	SVGUsage        *SVGUsage `json:"svgUsage,omitempty"`
	Model           string    `json:"model,omitempty"`
	Size            string    `json:"size,omitempty"`
	Quality         string    `json:"quality,omitempty"`
	Background      string    `json:"background,omitempty"`
	OutputFormat    string    `json:"outputFormat,omitempty"`
}

type Animation struct {
	FrameCount int   `json:"frameCount"`
	DelaysMS   []int `json:"delaysMs,omitempty"`
	DurationMS int   `json:"durationMs"`
	LoopCount  int   `json:"loopCount"`
	Disposal   []int `json:"disposal,omitempty"`
}

type VectorCanvas struct {
	Width   float64   `json:"width"`
	Height  float64   `json:"height"`
	ViewBox []float64 `json:"viewBox,omitempty"`
}

type ImageInfo struct {
	Index           int           `json:"index"`
	Path            string        `json:"path"`
	SHA256          string        `json:"sha256"`
	Format          string        `json:"format"`
	Width           int           `json:"width"`
	Height          int           `json:"height"`
	OriginalName    string        `json:"originalName,omitempty"`
	ServiceSettings *ToolSettings `json:"serviceSettings,omitempty"`
	Animation       *Animation    `json:"animation,omitempty"`
	VectorCanvas    *VectorCanvas `json:"vectorCanvas,omitempty"`
}

type ItemFailure struct {
	Index         int        `json:"index"`
	Error         *Fault     `json:"error,omitempty"`
	ReceivedImage *ImageInfo `json:"receivedImage,omitempty"`
}

type Attempt struct {
	Index             int            `json:"index"`
	RequestN          int            `json:"requestN"`
	Status            string         `json:"status"`
	CompletionBasis   string         `json:"completionBasis,omitempty"`
	Diagnostics       []*Fault       `json:"diagnostics,omitempty"`
	RequestID         string         `json:"requestId,omitempty"`
	ResponseModel     string         `json:"responseModel,omitempty"`
	MainResponseModel string         `json:"mainResponseModel,omitempty"`
	UpstreamID        string         `json:"upstreamId,omitempty"`
	RevisedPrompts    []string       `json:"revisedPrompts,omitempty"`
	Usage             *Usage         `json:"usage,omitempty"`
	ImageToolUsage    *Usage         `json:"imageToolUsage,omitempty"`
	ToolSettings      []ToolSettings `json:"toolSettings,omitempty"`
	Error             *Fault         `json:"error,omitempty"`
}

type ModelSelection struct {
	Status        string `json:"status"`
	Scene         string `json:"scene,omitempty"`
	Model         string `json:"model,omitempty"`
	MainModel     string `json:"mainModel,omitempty"`
	ResponseModel string `json:"responseModel,omitempty"`
	RequestID     string `json:"requestId,omitempty"`
	UpstreamID    string `json:"upstreamId,omitempty"`
	Usage         *Usage `json:"usage,omitempty"`
	Error         *Fault `json:"error,omitempty"`
}

type ProviderSnapshot struct {
	BaseURL string `json:"baseUrl"`
	Adapter string `json:"adapter"`
}

type TaskParams struct {
	APIMode         string `json:"apiMode,omitempty"`
	MainModel       string `json:"mainModel,omitempty"`
	Model           string `json:"model,omitempty"`
	PromptMode      string `json:"promptMode,omitempty"`
	AspectRatio     string `json:"aspectRatio,omitempty"`
	Orientation     string `json:"orientation,omitempty"`
	Resolution      string `json:"resolution,omitempty"`
	Size            string `json:"size,omitempty"`
	Quality         string `json:"quality,omitempty"`
	N               int    `json:"n,omitempty"`
	OutputFormat    string `json:"outputFormat,omitempty"`
	Background      string `json:"background,omitempty"`
	Moderation      string `json:"moderation,omitempty"`
	Complexity      string `json:"complexity,omitempty"`
	FrameCount      *int   `json:"frameCount,omitempty"`
	FrameDurationMS *int   `json:"frameDurationMs,omitempty"`
	Timeout         string `json:"timeout,omitempty"`
}

type TaskDetail struct {
	SchemaVersion     int               `json:"schemaVersion"`
	TaskID            string            `json:"taskId"`
	CreatedAt         string            `json:"createdAt,omitempty"`
	UpdatedAt         string            `json:"updatedAt,omitempty"`
	Operation         string            `json:"operation"`
	Status            string            `json:"status"`
	ProviderID        string            `json:"providerId,omitempty"`
	Provider          ProviderSnapshot  `json:"provider"`
	RequestModel      string            `json:"requestModel,omitempty"`
	ResponseModel     string            `json:"responseModel,omitempty"`
	MainResponseModel string            `json:"mainResponseModel,omitempty"`
	Prompt            string            `json:"prompt"`
	SubmittedPrompt   string            `json:"submittedPrompt,omitempty"`
	Instructions      string            `json:"instructions,omitempty"`
	ExplicitParams    map[string]string `json:"explicitParameters,omitempty"`
	Parameters        TaskParams        `json:"parameters"`
	ModelSelection    *ModelSelection   `json:"modelSelection,omitempty"`
	Inputs            []ImageInfo       `json:"inputs"`
	Markup            *ImageInfo        `json:"markup,omitempty"`
	Outputs           []ImageInfo       `json:"outputs"`
	ParentTask        string            `json:"parentTask,omitempty"`
	RequestID         string            `json:"requestId,omitempty"`
	UpstreamID        string            `json:"upstreamId,omitempty"`
	Usage             *Usage            `json:"usage,omitempty"`
	ImageToolUsage    *Usage            `json:"imageToolUsage,omitempty"`
	Attempts          []Attempt         `json:"attempts,omitempty"`
	Failures          []ItemFailure     `json:"failures,omitempty"`
	Error             *Fault            `json:"error,omitempty"`
	Notice            string            `json:"notice,omitempty"`
}

type TaskShowResult struct {
	SchemaVersion int         `json:"schemaVersion"`
	Command       string      `json:"command"`
	Status        string      `json:"status"`
	TaskID        string      `json:"taskId"`
	Notice        string      `json:"notice,omitempty"`
	Outputs       []ImageInfo `json:"outputs"`
	Task          *TaskDetail `json:"task,omitempty"`
}

type ExportResult struct {
	SchemaVersion int         `json:"schemaVersion"`
	Command       string      `json:"command"`
	Status        string      `json:"status"`
	TaskID        string      `json:"taskId"`
	Outputs       []ImageInfo `json:"outputs"`
}

// ValidatePathSetting validates a user-supplied filesystem path (e.g. export targetDir).
func ValidatePathSetting(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsAny(trimmed, "\x00\r\n") {
		return "", errors.New("路径不能包含换行或非法控制字符")
	}
	return filepath.Clean(trimmed), nil
}

// ValidateTaskID verifies a lingshu task ID is safe and cannot escape the data directory.
func ValidateTaskID(raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return "", errors.New("taskId 不能为空")
	}
	if strings.HasPrefix(id, "-") {
		return "", errors.New("taskId 格式无效")
	}
	if strings.ContainsAny(id, "/\\\x00\r\n\t ") || strings.Contains(id, "..") || !sdk.ValidTaskID(id) {
		return "", errors.New("taskId 包含非法字符")
	}
	return id, nil
}

// --- Converters from lingshu/pkg/domain ---

func convertDomainFault(in *domain.Fault) *Fault {
	if in == nil {
		return nil
	}
	return &Fault{
		Code:       strings.TrimSpace(in.Code),
		Message:    strings.TrimSpace(in.Message),
		HTTPStatus: in.HTTPStatus,
		RequestID:  strings.TrimSpace(in.RequestID),
	}
}

func convertDomainCapability(in *domain.Capability) *Capability {
	if in == nil {
		return nil
	}
	return &Capability{
		Generate:     in.Generate,
		Edit:         in.Edit,
		Qualities:    cloneStrings(in.Qualities),
		Formats:      cloneStrings(in.Formats),
		Backgrounds:  cloneStrings(in.Backgrounds),
		Complexities: cloneStrings(in.Complexities),
		Markup:       in.Markup,
		MaxImages:    in.MaxImages,
		MaxInputs:    in.MaxInputs,
		CustomSize:   in.CustomSize,
		Mask:         in.Mask,
		Verified:     cloneStrings(in.Verified),
	}
}

func convertDomainUsage(in *domain.Usage) *Usage {
	if in == nil {
		return nil
	}
	out := &Usage{
		InputTokens:  in.InputTokens,
		OutputTokens: in.OutputTokens,
		TotalTokens:  in.TotalTokens,
	}
	if in.InputDetails != nil {
		out.InputDetails = &TokenDetails{
			ImageTokens: in.InputDetails.ImageTokens,
			TextTokens:  in.InputDetails.TextTokens,
		}
	}
	if in.OutputDetails != nil {
		out.OutputDetails = &TokenDetails{
			ImageTokens: in.OutputDetails.ImageTokens,
			TextTokens:  in.OutputDetails.TextTokens,
		}
	}
	return out
}

func convertDomainToolSettings(in *domain.ToolSettings) *ToolSettings {
	if in == nil {
		return nil
	}
	out := &ToolSettings{
		Complexity:      in.Complexity,
		FrameCount:      cloneIntPtr(in.FrameCount),
		FrameDurationMS: cloneIntPtr(in.FrameDurationMS),
		Model:           in.Model,
		Size:            in.Size,
		Quality:         in.Quality,
		Background:      in.Background,
		OutputFormat:    in.OutputFormat,
	}
	if in.SVGUsage != nil {
		out.SVGUsage = &SVGUsage{
			Model:           in.SVGUsage.Model,
			InputTokens:     in.SVGUsage.InputTokens,
			OutputTokens:    in.SVGUsage.OutputTokens,
			ReasoningTokens: in.SVGUsage.ReasoningTokens,
			TotalTokens:     in.SVGUsage.TotalTokens,
		}
	}
	return out
}

func convertDomainImage(in domain.Image) ImageInfo {
	out := ImageInfo{
		Index:           in.Index,
		Path:            in.Path,
		SHA256:          in.SHA256,
		Format:          in.Format,
		Width:           in.Width,
		Height:          in.Height,
		OriginalName:    in.OriginalName,
		ServiceSettings: convertDomainToolSettings(in.ServiceSettings),
	}
	if in.Animation != nil {
		out.Animation = &Animation{
			FrameCount: in.Animation.FrameCount,
			DelaysMS:   cloneInts(in.Animation.DelaysMS),
			DurationMS: in.Animation.DurationMS,
			LoopCount:  in.Animation.LoopCount,
			Disposal:   cloneInts(in.Animation.Disposal),
		}
	}
	if in.VectorCanvas != nil {
		vb := make([]float64, len(in.VectorCanvas.ViewBox))
		copy(vb, in.VectorCanvas.ViewBox)
		out.VectorCanvas = &VectorCanvas{
			Width:   in.VectorCanvas.Width,
			Height:  in.VectorCanvas.Height,
			ViewBox: vb,
		}
	}
	return out
}

func convertDomainImages(in []domain.Image) []ImageInfo {
	if len(in) == 0 {
		return []ImageInfo{}
	}
	out := make([]ImageInfo, len(in))
	for i, img := range in {
		out[i] = convertDomainImage(img)
	}
	return out
}

func convertDomainFailures(in []domain.ItemFailure) []ItemFailure {
	if len(in) == 0 {
		return []ItemFailure{}
	}
	out := make([]ItemFailure, len(in))
	for i, item := range in {
		f := ItemFailure{
			Index: item.Index,
			Error: convertDomainFault(item.Error),
		}
		if item.ReceivedImage != nil {
			img := convertDomainImage(*item.ReceivedImage)
			f.ReceivedImage = &img
		}
		out[i] = f
	}
	return out
}

func convertDomainAttempts(in []domain.Attempt) []Attempt {
	if len(in) == 0 {
		return nil
	}
	out := make([]Attempt, len(in))
	for i, a := range in {
		var diags []*Fault
		for _, d := range a.Diagnostics {
			if converted := convertDomainFault(d); converted != nil {
				diags = append(diags, converted)
			}
		}
		var settings []ToolSettings
		for j := range a.ToolSettings {
			if converted := convertDomainToolSettings(&a.ToolSettings[j]); converted != nil {
				settings = append(settings, *converted)
			}
		}
		out[i] = Attempt{
			Index:             a.Index,
			RequestN:          a.RequestN,
			Status:            a.Status,
			CompletionBasis:   a.CompletionBasis,
			Diagnostics:       diags,
			RequestID:         a.RequestID,
			ResponseModel:     a.ResponseModel,
			MainResponseModel: a.MainResponseModel,
			UpstreamID:        a.UpstreamID,
			RevisedPrompts:    cloneStrings(a.RevisedPrompts),
			Usage:             convertDomainUsage(a.Usage),
			ImageToolUsage:    convertDomainUsage(a.ImageToolUsage),
			ToolSettings:      settings,
			Error:             convertDomainFault(a.Error),
		}
	}
	return out
}

func convertDomainModelSelection(in *domain.ModelSelection) *ModelSelection {
	if in == nil {
		return nil
	}
	return &ModelSelection{
		Status:        in.Status,
		Scene:         in.Scene,
		Model:         in.Model,
		MainModel:     in.MainModel,
		ResponseModel: in.ResponseModel,
		RequestID:     in.RequestID,
		UpstreamID:    in.UpstreamID,
		Usage:         convertDomainUsage(in.Usage),
		Error:         convertDomainFault(in.Error),
	}
}

func convertDomainTask(in *domain.Task) *TaskDetail {
	if in == nil {
		return nil
	}
	var explicit map[string]string
	if len(in.Explicit) > 0 {
		explicit = make(map[string]string, len(in.Explicit))
		for k, v := range in.Explicit {
			explicit[k] = v
		}
	}
	createdAt := ""
	if !in.CreatedAt.IsZero() {
		createdAt = in.CreatedAt.UTC().Format(time.RFC3339Nano)
	}
	updatedAt := ""
	if !in.UpdatedAt.IsZero() {
		updatedAt = in.UpdatedAt.UTC().Format(time.RFC3339Nano)
	}
	out := &TaskDetail{
		SchemaVersion:     in.SchemaVersion,
		TaskID:            in.ID,
		CreatedAt:         createdAt,
		UpdatedAt:         updatedAt,
		Operation:         in.Operation,
		Status:            in.Status,
		ProviderID:        in.ProviderID,
		Provider:          ProviderSnapshot{BaseURL: in.Provider.BaseURL, Adapter: in.Provider.Adapter},
		RequestModel:      in.RequestModel,
		ResponseModel:     in.ResponseModel,
		MainResponseModel: in.MainResponseModel,
		Prompt:            in.Prompt,
		SubmittedPrompt:   in.SubmittedPrompt,
		Instructions:      in.Instructions,
		ExplicitParams:    explicit,
		Parameters: TaskParams{
			APIMode:         in.Params.APIMode,
			MainModel:       in.Params.MainModel,
			Model:           in.Params.Model,
			PromptMode:      in.Params.PromptMode,
			AspectRatio:     in.Params.AspectRatio,
			Orientation:     in.Params.Orientation,
			Resolution:      in.Params.Resolution,
			Size:            in.Params.Size,
			Quality:         in.Params.Quality,
			N:               in.Params.N,
			OutputFormat:    in.Params.OutputFormat,
			Background:      in.Params.Background,
			Moderation:      in.Params.Moderation,
			Complexity:      in.Params.Complexity,
			FrameCount:      cloneIntPtr(in.Params.FrameCount),
			FrameDurationMS: cloneIntPtr(in.Params.FrameDurationMS),
			Timeout:         in.Params.Timeout,
		},
		ModelSelection: convertDomainModelSelection(in.ModelSelection),
		Inputs:         convertDomainImages(in.Inputs),
		Outputs:        convertDomainImages(in.Outputs),
		ParentTask:     in.ParentTask,
		RequestID:      in.RequestID,
		UpstreamID:     in.UpstreamID,
		Usage:          convertDomainUsage(in.Usage),
		ImageToolUsage: convertDomainUsage(in.ImageToolUsage),
		Attempts:       convertDomainAttempts(in.Attempts),
		Failures:       convertDomainFailures(in.Failures),
		Error:          convertDomainFault(in.Error),
		Notice:         in.Notice,
	}
	if in.Markup != nil {
		m := convertDomainImage(*in.Markup)
		out.Markup = &m
	}
	return out
}

func cloneStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func cloneInts(in []int) []int {
	if len(in) == 0 {
		return nil
	}
	out := make([]int, len(in))
	copy(out, in)
	return out
}

func cloneIntPtr(in *int) *int {
	if in == nil {
		return nil
	}
	v := *in
	return &v
}

package lingshu

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const (
	OutcomeSucceeded       = "succeeded"
	OutcomePartial         = "partial"
	OutcomeFailed          = "failed"
	OutcomePreflightFailed = "preflight_failed"
	OutcomeUnknown         = "unknown"

	UnknownManualReviewMessage = "远端请求可能已处理，但本地无法确认结果；严禁自动重试，请查看灵枢任务记录人工核对。"
)

// StoredAsset represents a raw-byte asset persisted into internal/asset/.
type StoredAsset struct {
	ResourceID string
	StorageKey string
	URL        string
	MimeType   string
	Size       int64
	Width      int
	Height     int
}

// AssetIngestFunc copies or hardlinks raw bytes from a lingshu output file into
// the desktop local asset store without resizing, cropping, or transcoding.
type AssetIngestFunc func(ctx context.Context, srcPath string, fileName string, mimeType string, width int, height int) (StoredAsset, error)

// MappedImage is an individual generated image entry written into task.resultJson.
type MappedImage struct {
	Index           int           `json:"index"`
	ResourceID      string        `json:"resourceId"`
	StorageKey      string        `json:"storageKey"`
	URL             string        `json:"url"`
	MimeType        string        `json:"mimeType"`
	Format          string        `json:"format"`
	Width           int           `json:"width"`
	Height          int           `json:"height"`
	Bytes           int64         `json:"bytes"`
	SHA256          string        `json:"sha256,omitempty"`
	LingshuTaskID   string        `json:"lingshuTaskId,omitempty"`
	ServiceSettings *ToolSettings `json:"serviceSettings,omitempty"`
	Animation       *Animation    `json:"animation,omitempty"`
	VectorCanvas    *VectorCanvas `json:"vectorCanvas,omitempty"`
}

// MappedOutcome is the normalized backend interpretation of an in-process
// lingshu SDK run, strictly honoring exit semantics 0 / 1 / 2 / 3.
type MappedOutcome struct {
	Kind          string
	ExitCode      int
	NoAutoRetry   bool
	LingshuTaskID string
	RequestModel  string
	Stage         string
	ErrorCode     string
	ErrorMessage  string
	ResultMap     map[string]any
	StoredImages  []MappedImage
	Failures      []ItemFailure
}

// MapExecutionResult maps a RunOutput (holding pkg/lingshu.ExecuteOutput) into
// the desktop task outcome & resultJson structure, ingesting any produced
// raw-byte outputs into internal/asset/.
func MapExecutionResult(ctx context.Context, run *RunOutput, req ExecuteRequest, ingest AssetIngestFunc) (*MappedOutcome, error) {
	if run == nil {
		return nil, errors.New("lingshu 执行结果为空")
	}

	res := run.Output.Result
	taskDetail := convertDomainTask(run.Output.Task)

	taskID := strings.TrimSpace(run.LingshuTaskID)
	if taskID == "" {
		taskID = strings.TrimSpace(res.TaskID)
	}
	if taskID == "" && taskDetail != nil {
		taskID = strings.TrimSpace(taskDetail.TaskID)
	}

	// Collect outputs (preferring Result.Outputs because paths are absolute).
	var rawOutputs []ImageInfo
	if len(res.Outputs) > 0 {
		rawOutputs = convertDomainImages(res.Outputs)
		for i := range rawOutputs {
			if !filepath.IsAbs(rawOutputs[i].Path) && strings.TrimSpace(run.ResolvedDir) != "" {
				rawOutputs[i].Path = filepath.Join(run.ResolvedDir, filepath.FromSlash(rawOutputs[i].Path))
			}
		}
	} else if taskDetail != nil && len(taskDetail.Outputs) > 0 {
		rawOutputs = make([]ImageInfo, len(taskDetail.Outputs))
		for i, img := range taskDetail.Outputs {
			if !filepath.IsAbs(img.Path) && strings.TrimSpace(run.ResolvedDir) != "" {
				img.Path = filepath.Join(run.ResolvedDir, filepath.FromSlash(img.Path))
			}
			rawOutputs[i] = img
		}
	}

	var failures []ItemFailure
	if taskDetail != nil && len(taskDetail.Failures) > 0 {
		failures = taskDetail.Failures
	} else if len(res.Failures) > 0 {
		failures = convertDomainFailures(res.Failures)
	} else {
		failures = []ItemFailure{}
	}

	var primaryFault *Fault
	if res.Error != nil {
		primaryFault = convertDomainFault(res.Error)
	} else if taskDetail != nil && taskDetail.Error != nil {
		primaryFault = taskDetail.Error
	}

	requestModel := req.Model
	responseModel := ""
	mainResponseModel := ""
	providerID := ""
	operation := req.Operation
	notice := ""
	var modelSelection *ModelSelection
	var usage *Usage
	var imageToolUsage *Usage
	var attempts []Attempt

	if strings.TrimSpace(res.RequestModel) != "" {
		requestModel = strings.TrimSpace(res.RequestModel)
	}
	if strings.TrimSpace(res.ResponseModel) != "" {
		responseModel = strings.TrimSpace(res.ResponseModel)
	}
	if strings.TrimSpace(res.ProviderID) != "" {
		providerID = strings.TrimSpace(res.ProviderID)
	}
	if strings.TrimSpace(res.Notice) != "" {
		notice = strings.TrimSpace(res.Notice)
	}
	if taskDetail != nil {
		if strings.TrimSpace(taskDetail.RequestModel) != "" {
			requestModel = strings.TrimSpace(taskDetail.RequestModel)
		}
		if strings.TrimSpace(taskDetail.ResponseModel) != "" {
			responseModel = strings.TrimSpace(taskDetail.ResponseModel)
		}
		if strings.TrimSpace(taskDetail.MainResponseModel) != "" {
			mainResponseModel = strings.TrimSpace(taskDetail.MainResponseModel)
		}
		if strings.TrimSpace(taskDetail.ProviderID) != "" {
			providerID = strings.TrimSpace(taskDetail.ProviderID)
		}
		if strings.TrimSpace(taskDetail.Operation) != "" {
			operation = strings.TrimSpace(taskDetail.Operation)
		}
		if strings.TrimSpace(taskDetail.Notice) != "" {
			notice = strings.TrimSpace(taskDetail.Notice)
		}
		modelSelection = taskDetail.ModelSelection
		usage = taskDetail.Usage
		imageToolUsage = taskDetail.ImageToolUsage
		attempts = taskDetail.Attempts
	}

	revisedPrompts := collectRevisedPrompts(attempts)

	// Ingest any produced raw-byte outputs into local internal/asset store
	// without resize, crop, or transcode. Runs for exit 0, exit 1 partial,
	// and even exit 3 unknown (if earlier slots in a batch already succeeded).
	var storedImages []MappedImage
	if len(rawOutputs) > 0 {
		if ingest == nil {
			return nil, errors.New("asset ingest function is required when outputs are present")
		}
		storedImages = make([]MappedImage, 0, len(rawOutputs))
		for _, img := range rawOutputs {
			mimeType, ext := formatToMimeAndExt(img.Format, img.Path)
			fileName := fmt.Sprintf("lingshu-%02d%s", img.Index, ext)
			stored, err := ingest(ctx, img.Path, fileName, mimeType, img.Width, img.Height)
			if err != nil {
				return nil, fmt.Errorf("落盘第 %d 张原字节图片失败：%w", img.Index, err)
			}
			w := img.Width
			if w <= 0 {
				w = stored.Width
			}
			h := img.Height
			if h <= 0 {
				h = stored.Height
			}
			storedImages = append(storedImages, MappedImage{
				Index:           img.Index,
				ResourceID:      stored.ResourceID,
				StorageKey:      stored.StorageKey,
				URL:             stored.URL,
				MimeType:        mimeType,
				Format:          normalizeFormatName(img.Format, ext),
				Width:           w,
				Height:          h,
				Bytes:           stored.Size,
				SHA256:          img.SHA256,
				LingshuTaskID:   taskID,
				ServiceSettings: img.ServiceSettings,
				Animation:       img.Animation,
				VectorCanvas:    img.VectorCanvas,
			})
		}
	}

	buildResultMap := func(lingshuStatus string, noAutoRetry bool) map[string]any {
		m := map[string]any{
			"provider":      "lingshu",
			"lingshuStatus": lingshuStatus,
			"lingshuTaskId": taskID,
			"providerId":    providerID,
			"operation":     operation,
			"requestModel":  requestModel,
			"failures":      failures,
			"noAutoRetry":   noAutoRetry,
		}
		if responseModel != "" {
			m["responseModel"] = responseModel
		}
		if mainResponseModel != "" {
			m["mainResponseModel"] = mainResponseModel
		}
		if modelSelection != nil {
			m["modelSelection"] = modelSelection
		}
		if len(revisedPrompts) > 0 {
			m["revisedPrompts"] = revisedPrompts
		}
		if usage != nil {
			m["usage"] = usage
		}
		if imageToolUsage != nil {
			m["imageToolUsage"] = imageToolUsage
		}
		if len(attempts) > 0 {
			m["attempts"] = attempts
		}
		if notice != "" {
			m["notice"] = notice
		}
		if primaryFault != nil {
			m["error"] = primaryFault
		}
		if len(storedImages) > 0 {
			m["images"] = storedImages
		} else {
			m["images"] = []MappedImage{}
		}
		return m
	}

	// Strict exit-code mapping:
	// - exit 3 (or status == "unknown"): manual-review protection, noAutoRetry=true
	if run.ExitCode == 3 || strings.EqualFold(res.Status, "unknown") {
		msg := UnknownManualReviewMessage
		if primaryFault != nil && strings.TrimSpace(primaryFault.Message) != "" {
			msg = fmt.Sprintf("%s（%s）", UnknownManualReviewMessage, strings.TrimSpace(primaryFault.Message))
		}
		return &MappedOutcome{
			Kind:          OutcomeUnknown,
			ExitCode:      3,
			NoAutoRetry:   true,
			LingshuTaskID: taskID,
			RequestModel:  requestModel,
			Stage:         "待人工核对（结果未知）",
			ErrorCode:     "lingshu_unknown",
			ErrorMessage:  msg,
			ResultMap:     buildResultMap("unknown", true),
			StoredImages:  storedImages,
			Failures:      failures,
		}, nil
	}

	// - exit 2: preflight validation failure, non-retryable without fixing params/config
	if run.ExitCode == 2 {
		msg := formatFaultMessage(primaryFault, 2)
		if msg == "" {
			msg = "灵枢预检失败，请检查参数或服务商配置"
		}
		return &MappedOutcome{
			Kind:          OutcomePreflightFailed,
			ExitCode:      2,
			NoAutoRetry:   true,
			LingshuTaskID: taskID,
			RequestModel:  requestModel,
			Stage:         "请求尚未提交",
			ErrorCode:     "lingshu_preflight",
			ErrorMessage:  msg,
			ResultMap:     buildResultMap("failed", true),
			StoredImages:  storedImages,
			Failures:      failures,
		}, nil
	}

	// - exit 0: complete success
	if run.ExitCode == 0 && strings.EqualFold(res.Status, "succeeded") {
		if len(storedImages) == 0 {
			return &MappedOutcome{
				Kind:          OutcomeFailed,
				ExitCode:      1,
				NoAutoRetry:   false,
				LingshuTaskID: taskID,
				RequestModel:  requestModel,
				Stage:         "任务失败",
				ErrorCode:     "lingshu_empty_outputs",
				ErrorMessage:  "灵枢返回成功但未包含有效输出图片",
				ResultMap:     buildResultMap("failed", false),
				Failures:      failures,
			}, nil
		}
		return &MappedOutcome{
			Kind:          OutcomeSucceeded,
			ExitCode:      0,
			NoAutoRetry:   false,
			LingshuTaskID: taskID,
			RequestModel:  requestModel,
			Stage:         "已落盘",
			ResultMap:     buildResultMap("succeeded", false),
			StoredImages:  storedImages,
			Failures:      failures,
		}, nil
	}

	// - exit 1: partial success if outputs non-empty; otherwise full failure
	if len(storedImages) > 0 {
		totalN := req.N
		if taskDetail != nil && taskDetail.Parameters.N > 0 {
			totalN = taskDetail.Parameters.N
		}
		if totalN < len(storedImages) {
			totalN = len(storedImages)
		}
		summary := formatPartialFailureMessage(len(storedImages), totalN, primaryFault, failures)
		return &MappedOutcome{
			Kind:          OutcomePartial,
			ExitCode:      1,
			NoAutoRetry:   false,
			LingshuTaskID: taskID,
			RequestModel:  requestModel,
			Stage:         fmt.Sprintf("部分成功（已交付 %d/%d 张）", len(storedImages), totalN),
			ErrorCode:     "lingshu_partial",
			ErrorMessage:  summary,
			ResultMap:     buildResultMap("partial", false),
			StoredImages:  storedImages,
			Failures:      failures,
		}, nil
	}

	errCode := "lingshu_failed"
	if primaryFault != nil && strings.TrimSpace(primaryFault.Code) != "" {
		errCode = "lingshu_" + strings.ToLower(strings.TrimSpace(primaryFault.Code))
	}
	msg := formatFaultMessage(primaryFault, 1)
	if msg == "" {
		msg = "灵枢图片生成失败"
	}
	return &MappedOutcome{
		Kind:          OutcomeFailed,
		ExitCode:      1,
		NoAutoRetry:   false,
		LingshuTaskID: taskID,
		RequestModel:  requestModel,
		Stage:         "任务失败",
		ErrorCode:     errCode,
		ErrorMessage:  msg,
		ResultMap:     buildResultMap("failed", false),
		StoredImages:  storedImages,
		Failures:      failures,
	}, nil
}

// LinkOrCopyRawFile preserves exact raw bytes from srcPath to dstPath by trying
// a zero-copy hardlink first and falling back to an atomic temp-file copy when
// crossing filesystems.
func LinkOrCopyRawFile(srcPath, dstPath string) error {
	if err := os.MkdirAll(filepath.Dir(dstPath), 0o750); err != nil {
		return err
	}
	if err := os.Link(srcPath, dstPath); err == nil {
		return nil
	}
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dstPath), ".lingshu-raw-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	success := false
	defer func() {
		if !success {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0o640); err != nil {
		return err
	}
	if _, err := io.Copy(tmp, src); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return err
	}
	success = true
	return nil
}

func collectRevisedPrompts(attempts []Attempt) []string {
	var out []string
	for _, a := range attempts {
		for _, p := range a.RevisedPrompts {
			if trimmed := strings.TrimSpace(p); trimmed != "" {
				out = append(out, trimmed)
			}
		}
	}
	return out
}

func formatToMimeAndExt(format, srcPath string) (mimeType string, ext string) {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "jpeg", "jpg":
		return "image/jpeg", ".jpg"
	case "png":
		return "image/png", ".png"
	case "webp":
		return "image/webp", ".webp"
	case "gif":
		return "image/gif", ".gif"
	case "svg":
		return "image/svg+xml", ".svg"
	}
	switch strings.ToLower(filepath.Ext(strings.TrimSpace(srcPath))) {
	case ".jpg", ".jpeg":
		return "image/jpeg", ".jpg"
	case ".png":
		return "image/png", ".png"
	case ".webp":
		return "image/webp", ".webp"
	case ".gif":
		return "image/gif", ".gif"
	case ".svg":
		return "image/svg+xml", ".svg"
	default:
		return "application/octet-stream", ".bin"
	}
}

func normalizeFormatName(format, ext string) string {
	f := strings.ToLower(strings.TrimSpace(format))
	if f == "jpg" {
		return "jpeg"
	}
	if f != "" {
		return f
	}
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg":
		return "jpeg"
	case ".png":
		return "png"
	case ".webp":
		return "webp"
	case ".gif":
		return "gif"
	case ".svg":
		return "svg"
	default:
		return "bin"
	}
}

func formatFaultMessage(fault *Fault, exitCode int) string {
	if fault == nil {
		if exitCode == 2 {
			return "灵枢参数或服务商配置预检失败，请检查后重试"
		}
		if exitCode == 3 {
			return UnknownManualReviewMessage
		}
		return ""
	}
	rawMsg := strings.TrimSpace(fault.Message)
	switch strings.ToLower(strings.TrimSpace(fault.Code)) {
	case "config":
		return prefixChinese("配置预检失败", rawMsg)
	case "input":
		return prefixChinese("参数校验失败", rawMsg)
	case "unsupported":
		return prefixChinese("当前模型或模式不支持该参数", rawMsg)
	case "authentication":
		return prefixChinese("远端服务鉴权失败，请检查服务商 API Key 是否有效", rawMsg)
	case "rate_limit":
		return prefixChinese("远端服务触发限流，请稍后再试", rawMsg)
	case "service_rejected":
		return prefixChinese("远端服务拒绝了该请求", rawMsg)
	case "aspect_ratio_mismatch":
		return prefixChinese("返回图片比例与目标画幅不符（原图已留存于 rejected/ 目录）", rawMsg)
	case "animation_mismatch":
		return prefixChinese("返回 GIF 动画帧数或帧时长与请求不符", rawMsg)
	case "response_invalid":
		return prefixChinese("远端返回了无效的图片响应", rawMsg)
	case "unknown":
		return prefixChinese(UnknownManualReviewMessage, rawMsg)
	default:
		if exitCode == 2 {
			return prefixChinese("预检失败", rawMsg)
		}
		if rawMsg != "" {
			return rawMsg
		}
		return fmt.Sprintf("灵枢执行失败（%s）", fault.Code)
	}
}

func formatPartialFailureMessage(succeeded, total int, primaryFault *Fault, failures []ItemFailure) string {
	detail := formatFaultMessage(primaryFault, 1)
	if detail == "" {
		for _, f := range failures {
			if f.Error != nil && f.Error.Code != "batch_stopped" {
				detail = formatFaultMessage(f.Error, 1)
				break
			}
		}
	}
	if detail != "" {
		return fmt.Sprintf("部分成功：已交付 %d/%d 张图片，其余槽位已停止（%s）", succeeded, total, detail)
	}
	return fmt.Sprintf("部分成功：已交付 %d/%d 张图片，其余槽位已停止", succeeded, total)
}

func prefixChinese(prefix, detail string) string {
	if detail == "" {
		return prefix
	}
	if strings.Contains(detail, prefix) {
		return detail
	}
	return prefix + "：" + detail
}

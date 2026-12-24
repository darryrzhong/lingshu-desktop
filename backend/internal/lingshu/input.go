package lingshu

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/assets"

	sdk "lingshu/pkg/lingshu"
)

// ExecuteRequest describes a validated generate/edit invocation against the
// in-process lingshu SDK. Pixel width/height and --size are deliberately absent.
type ExecuteRequest struct {
	Operation       string   `json:"operation,omitempty"` // "generate" | "edit"
	Prompt          string   `json:"prompt"`
	ReferencePaths  []string `json:"referencePaths,omitempty"`
	MarkupPath      string   `json:"markupPath,omitempty"`
	ParentTaskID    string   `json:"parentTaskId,omitempty"`
	APIMode         string   `json:"apiMode,omitempty"`
	MainModel       string   `json:"mainModel,omitempty"`
	Model           string   `json:"model,omitempty"`
	PromptMode      string   `json:"promptMode,omitempty"`
	AspectRatio     string   `json:"aspectRatio,omitempty"`
	Resolution      string   `json:"resolution,omitempty"`
	Quality         string   `json:"quality,omitempty"`
	N               int      `json:"n,omitempty"`
	OutputFormat    string   `json:"outputFormat,omitempty"`
	Complexity      string   `json:"complexity,omitempty"`
	FrameCount      *int     `json:"frameCount,omitempty"`
	FrameDurationMS *int     `json:"frameDurationMs,omitempty"`
	Moderation      string   `json:"moderation,omitempty"`
	Timeout         string   `json:"timeout,omitempty"`
}

// Supported preset aspect ratios from lingshu/docs/contracts.md.
var validAspectRatios = map[string]struct{}{
	"1:1":  {},
	"4:5":  {},
	"5:4":  {},
	"3:4":  {},
	"4:3":  {},
	"2:3":  {},
	"3:2":  {},
	"9:16": {},
	"16:9": {},
	"9:21": {},
	"21:9": {},
}

var validResolutions = map[string]string{
	"1k":   "1K",
	"2k":   "2K",
	"4k":   "4K",
	"auto": "auto",
}

var validAPIModes = map[string]struct{}{
	"responses": {},
	"images":    {},
}

var validPromptModes = map[string]struct{}{
	"original": {},
	"faithful": {},
	"creative": {},
}

var validQualities = map[string]struct{}{
	"auto":   {},
	"low":    {},
	"medium": {},
	"high":   {},
	"xhigh":  {},
	"max":    {},
}

var validOutputFormats = map[string]struct{}{
	"jpeg": {},
	"png":  {},
	"webp": {},
	"gif":  {},
	"svg":  {},
}

var validComplexities = map[string]struct{}{
	"low":    {},
	"medium": {},
	"high":   {},
}

var validModerations = map[string]struct{}{
	"auto": {},
	"low":  {},
}

// ParsedTaskInput is the validated result of parsing a POST /tasks payload for
// provider="lingshu". ReferenceResourceIDs and MarkupResourceID are resolved to
// local asset file paths before execution.
type ParsedTaskInput struct {
	Request              ExecuteRequest
	ReferenceResourceIDs []string
	MarkupResourceID     string
}

// ParseTaskInput extracts and strictly validates a lingshu image task payload
// from a POST /tasks input map. Pixel width/height and --size are strictly
// rejected.
func ParseTaskInput(prompt string, rawInput map[string]any) (ParsedTaskInput, error) {
	if rawInput == nil {
		rawInput = map[string]any{}
	}

	paramsMap, _ := rawInput["lingshu"].(map[string]any)
	// Strictly reject any pixel size / width / height input in lingshu params.
	if paramsMap != nil {
		for _, forbidden := range []string{"size", "width", "height", "pixelWidth", "pixelHeight"} {
			if rawVal, exists := paramsMap[forbidden]; exists && !isZeroValue(rawVal) {
				return ParsedTaskInput{}, fmt.Errorf("灵枢不支持像素尺寸参数 %q，请使用预设比例（aspectRatio）与分辨率档位（resolution）", forbidden)
			}
		}
	}
	for _, forbidden := range []string{"size", "width", "height"} {
		if rawVal, exists := rawInput[forbidden]; exists && !isZeroValue(rawVal) {
			if s, ok := rawVal.(string); ok {
				if isPixelSizeLiteral(s) {
					return ParsedTaskInput{}, fmt.Errorf("灵枢不支持像素尺寸 %q，请使用预设比例（aspectRatio）与分辨率档位（resolution）", s)
				}
			} else {
				return ParsedTaskInput{}, fmt.Errorf("灵枢不支持像素尺寸参数 %q，请使用预设比例（aspectRatio）与分辨率档位（resolution）", forbidden)
			}
		}
	}

	readString := func(keys ...string) string {
		for _, key := range keys {
			if paramsMap != nil {
				if v, ok := paramsMap[key].(string); ok && strings.TrimSpace(v) != "" {
					return strings.TrimSpace(v)
				}
			}
			if v, ok := rawInput[key].(string); ok && strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
		return ""
	}
	readInt := func(keys ...string) (int, bool, error) {
		for _, key := range keys {
			if paramsMap != nil {
				if rawVal, ok := paramsMap[key]; ok && rawVal != nil {
					v, err := parseStrictInt(rawVal)
					return v, true, err
				}
			}
			if rawVal, ok := rawInput[key]; ok && rawVal != nil {
				v, err := parseStrictInt(rawVal)
				return v, true, err
			}
		}
		return 0, false, nil
	}

	effectivePrompt := strings.TrimSpace(prompt)
	if effectivePrompt == "" {
		effectivePrompt = readString("prompt")
	}

	refIDs, err := extractReferenceResourceIDs(rawInput["referenceImages"])
	if err != nil {
		return ParsedTaskInput{}, err
	}
	if len(refIDs) > 16 {
		return ParsedTaskInput{}, fmt.Errorf("参考图数量超过上限（最多 16 张，当前 %d 张）", len(refIDs))
	}

	markupResID := readString("markupResourceId")
	if markupResID == "" {
		if markupObj, ok := rawInput["markup"].(map[string]any); ok && markupObj != nil {
			markupResID = extractSingleResourceID(markupObj)
		}
	}

	parentTaskID := readString("parentTaskId", "parentTask")
	if parentTaskID == "" {
		if metadata, ok := rawInput["metadata"].(map[string]any); ok && metadata != nil {
			if v, ok := metadata["parentTaskId"].(string); ok && strings.TrimSpace(v) != "" {
				parentTaskID = strings.TrimSpace(v)
			} else if v, ok := metadata["lingshuParentTaskId"].(string); ok && strings.TrimSpace(v) != "" {
				parentTaskID = strings.TrimSpace(v)
			}
		}
	}

	operation := "generate"
	if len(refIDs) > 0 {
		operation = "edit"
	} else if explicitOp := strings.ToLower(readString("operation")); explicitOp == "edit" {
		return ParsedTaskInput{}, errors.New("编辑模式（edit）至少需要 1 张参考图")
	}

	req := ExecuteRequest{
		Operation:    operation,
		Prompt:       effectivePrompt,
		ParentTaskID: parentTaskID,
		APIMode:      strings.ToLower(readString("apiMode")),
		MainModel:    readString("mainModel"),
		Model:        readString("model"),
		PromptMode:   strings.ToLower(readString("promptMode")),
		AspectRatio:  readString("aspectRatio"),
		Resolution:   readString("resolution"),
		Quality:      strings.ToLower(readString("quality")),
		OutputFormat: strings.ToLower(readString("outputFormat")),
		Complexity:   strings.ToLower(readString("complexity")),
		Moderation:   strings.ToLower(readString("moderation")),
		Timeout:      readString("timeout"),
	}

	if nVal, hasN, nErr := readInt("n", "count"); nErr != nil {
		return ParsedTaskInput{}, errors.New("生成张数 n 必须为 1--4 的整数")
	} else if hasN {
		req.N = nVal
	}

	if fcVal, hasFC, fcErr := readInt("frameCount"); fcErr != nil {
		return ParsedTaskInput{}, errors.New("GIF 帧数 frameCount 必须为整数")
	} else if hasFC {
		req.FrameCount = &fcVal
	}

	if fdVal, hasFD, fdErr := readInt("frameDurationMs"); fdErr != nil {
		return ParsedTaskInput{}, errors.New("GIF 帧时长 frameDurationMs 必须为整数")
	} else if hasFD {
		req.FrameDurationMS = &fdVal
	}

	if err := req.NormalizeAndValidate(len(refIDs), markupResID != ""); err != nil {
		return ParsedTaskInput{}, err
	}

	return ParsedTaskInput{
		Request:              req,
		ReferenceResourceIDs: refIDs,
		MarkupResourceID:     markupResID,
	}, nil
}

// NormalizeAndValidate fills lingshu defaults and performs strict preflight
// validation aligned with lingshu/docs/contracts.md.
func (r *ExecuteRequest) NormalizeAndValidate(refCount int, hasMarkup bool) error {
	if r == nil {
		return errors.New("灵枢请求参数不能为空")
	}
	if !utf8.ValidString(r.Prompt) || strings.TrimSpace(r.Prompt) == "" || utf8.RuneCountInString(r.Prompt) > 32000 {
		return errors.New("提示词必须为 1--32000 个有效 UTF-8 字符")
	}

	if refCount > 16 {
		return fmt.Errorf("参考图数量不能超过 16 张（当前 %d 张）", refCount)
	}
	if refCount > 0 {
		r.Operation = "edit"
	} else {
		r.Operation = "generate"
	}

	if r.APIMode == "" {
		r.APIMode = "responses"
	}
	if _, ok := validAPIModes[r.APIMode]; !ok {
		return fmt.Errorf("不支持的接口模式 apiMode=%q（仅支持 responses 或 images）", r.APIMode)
	}

	if r.Model == "" {
		r.Model = "auto"
	}

	if r.PromptMode == "" {
		r.PromptMode = "original"
	}
	if _, ok := validPromptModes[r.PromptMode]; !ok {
		return fmt.Errorf("不支持的提示词模式 promptMode=%q（仅支持 original / faithful / creative）", r.PromptMode)
	}

	if r.AspectRatio == "" {
		r.AspectRatio = "9:16"
	}
	if _, ok := validAspectRatios[r.AspectRatio]; !ok {
		return fmt.Errorf("不支持的画幅比例 aspectRatio=%q（仅支持 11 组预设比例）", r.AspectRatio)
	}

	if r.OutputFormat == "" {
		r.OutputFormat = "jpeg"
	}
	if _, ok := validOutputFormats[r.OutputFormat]; !ok {
		return fmt.Errorf("不支持的输出格式 outputFormat=%q（仅支持 jpeg / png / webp / gif / svg）", r.OutputFormat)
	}

	if r.Resolution == "" {
		if r.OutputFormat == "gif" {
			r.Resolution = "auto"
		} else {
			r.Resolution = "2K"
		}
	}
	normalizedRes, ok := validResolutions[strings.ToLower(strings.TrimSpace(r.Resolution))]
	if !ok {
		return fmt.Errorf("不支持的分辨率档位 resolution=%q（仅支持 1K / 2K / 4K，GIF 仅支持 auto）", r.Resolution)
	}
	r.Resolution = normalizedRes

	if r.OutputFormat == "gif" {
		if r.Operation != "generate" || r.APIMode != "images" {
			return errors.New("GIF 动图仅支持在 Images 模式的文生图（generate）中生成")
		}
		if r.Resolution != "auto" {
			return errors.New("GIF 动图的分辨率档位必须锁定为 auto")
		}
		if r.FrameCount != nil {
			if *r.FrameCount < 2 || *r.FrameCount > 16 {
				return errors.New("GIF 帧数 frameCount 必须在 2--16 之间")
			}
		}
		if r.FrameDurationMS != nil {
			if *r.FrameDurationMS < 20 || *r.FrameDurationMS > 2000 || *r.FrameDurationMS%10 != 0 {
				return errors.New("GIF 帧时长 frameDurationMs 必须在 20--2000 毫秒之间且为 10 毫秒步长")
			}
		}
	} else {
		if r.Resolution == "auto" {
			return errors.New("非 GIF 格式不支持 resolution=auto，请选择 1K / 2K / 4K")
		}
		if r.FrameCount != nil || r.FrameDurationMS != nil {
			return errors.New("frameCount 与 frameDurationMs 仅在 outputFormat=gif 时可用")
		}
	}

	if r.OutputFormat == "svg" {
		if r.Operation != "generate" || r.APIMode != "images" {
			return errors.New("SVG 矢量图仅支持在 Images 模式的文生图（generate）中生成")
		}
	}

	if r.Quality == "" {
		r.Quality = "high"
	}
	if _, ok := validQualities[r.Quality]; !ok {
		return fmt.Errorf("不支持的质量档位 quality=%q", r.Quality)
	}

	if r.N == 0 {
		r.N = 1
	}
	if r.N < 1 || r.N > 4 {
		return fmt.Errorf("生成张数 n 必须在 1--4 之间（当前 %d）", r.N)
	}

	if r.Complexity != "" {
		if _, ok := validComplexities[r.Complexity]; !ok {
			return fmt.Errorf("不支持的复杂度 complexity=%q（仅支持 low / medium / high）", r.Complexity)
		}
	}

	if r.Moderation == "" {
		r.Moderation = "auto"
	}
	if _, ok := validModerations[r.Moderation]; !ok {
		return fmt.Errorf("不支持的审核模式 moderation=%q（仅支持 auto 或 low）", r.Moderation)
	}

	if r.Timeout == "" {
		r.Timeout = "10m"
	}
	dur, err := time.ParseDuration(r.Timeout)
	if err != nil || dur <= 0 {
		return fmt.Errorf("超时参数 timeout=%q 无效，必须为正数 Go duration（例如 10m）", r.Timeout)
	}

	if hasMarkup {
		if r.Operation != "edit" || r.APIMode != "images" {
			return errors.New("透明标注层（markup）仅支持 Images 模式的参考图编辑（edit）")
		}
	}

	if r.ParentTaskID != "" {
		if r.Operation != "edit" {
			return errors.New("parentTaskId 仅在参考图编辑（edit）模式下有效")
		}
		validParent, err := ValidateTaskID(r.ParentTaskID)
		if err != nil {
			return fmt.Errorf("parentTaskId 无效：%w", err)
		}
		r.ParentTaskID = validParent
	}

	return nil
}

// ToSDKRequest converts a normalized ExecuteRequest into a pkg/lingshu.ExecuteRequest
// with resolved canvas preset dimensions and explicit parameter tracking.
func (r ExecuteRequest) ToSDKRequest() (sdk.ExecuteRequest, error) {
	params := sdk.DefaultParams()
	params.Size = ""
	params.Orientation = ""
	params.APIMode = r.APIMode
	if trimmed := strings.TrimSpace(r.MainModel); trimmed != "" {
		params.MainModel = trimmed
	}
	params.Model = r.Model
	params.PromptMode = r.PromptMode
	params.AspectRatio = r.AspectRatio
	params.Resolution = r.Resolution
	params.Quality = r.Quality
	params.N = r.N
	params.OutputFormat = r.OutputFormat
	params.Background = "opaque"
	params.Moderation = r.Moderation
	params.Timeout = r.Timeout
	params.Complexity = strings.TrimSpace(r.Complexity)
	if r.OutputFormat == "gif" {
		params.FrameCount = cloneIntPtr(r.FrameCount)
		params.FrameDurationMS = cloneIntPtr(r.FrameDurationMS)
	} else {
		params.FrameCount = nil
		params.FrameDurationMS = nil
	}

	if fault := sdk.ResolveCanvas(&params); fault != nil {
		return sdk.ExecuteRequest{}, fault
	}

	explicit := map[string]string{
		"api_mode":      params.APIMode,
		"model":         params.Model,
		"prompt_mode":   params.PromptMode,
		"aspect_ratio":  params.AspectRatio,
		"resolution":    params.Resolution,
		"quality":       params.Quality,
		"n":             strconv.Itoa(params.N),
		"output_format": params.OutputFormat,
		"background":    params.Background,
		"moderation":    params.Moderation,
		"timeout":       params.Timeout,
	}
	if trimmed := strings.TrimSpace(r.MainModel); trimmed != "" {
		explicit["main_model"] = trimmed
	}
	if params.Complexity != "" {
		explicit["complexity"] = params.Complexity
	}
	if r.OutputFormat == "gif" {
		if r.FrameCount != nil {
			explicit["frame_count"] = strconv.Itoa(*r.FrameCount)
		}
		if r.FrameDurationMS != nil {
			explicit["frame_duration_ms"] = strconv.Itoa(*r.FrameDurationMS)
		}
	}

	var imagePaths []string
	var markupPath string
	var parentTaskID string
	if r.Operation == "edit" {
		for _, refPath := range r.ReferencePaths {
			if trimmed := strings.TrimSpace(refPath); trimmed != "" {
				imagePaths = append(imagePaths, trimmed)
			}
		}
		markupPath = strings.TrimSpace(r.MarkupPath)
		parentTaskID = strings.TrimSpace(r.ParentTaskID)
	}

	return sdk.ExecuteRequest{
		Operation:    r.Operation,
		Prompt:       r.Prompt,
		Params:       params,
		ImagePaths:   imagePaths,
		MarkupPath:   markupPath,
		ParentTaskID: parentTaskID,
		Explicit:     explicit,
	}, nil
}

func extractReferenceResourceIDs(raw any) ([]string, error) {
	if raw == nil {
		return nil, nil
	}
	items, ok := raw.([]any)
	if !ok {
		return nil, errors.New("referenceImages 格式无效，必须为数组")
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		switch v := item.(type) {
		case string:
			id := assets.ResourceID(v)
			if id == "" {
				id = assets.ValidID(v)
			}
			if id == "" {
				return nil, fmt.Errorf("参考图缺少有效的本地 resourceId：%q", v)
			}
			out = append(out, id)
		case map[string]any:
			id := extractSingleResourceID(v)
			if id == "" {
				return nil, errors.New("参考图条目缺少有效的本地 resourceId")
			}
			out = append(out, id)
		default:
			return nil, errors.New("参考图条目格式无效")
		}
	}
	return out, nil
}

func extractSingleResourceID(m map[string]any) string {
	for _, key := range []string{"resourceId", "storageKey", "url"} {
		raw, ok := m[key].(string)
		if !ok || strings.TrimSpace(raw) == "" {
			continue
		}
		if id := assets.ResourceID(raw); id != "" {
			return id
		}
		if key == "resourceId" {
			if id := assets.ValidID(raw); id != "" {
				return id
			}
		}
	}
	return ""
}

func parseStrictInt(v any) (int, error) {
	switch n := v.(type) {
	case float64:
		if n != float64(int(n)) {
			return 0, errors.New("not an integer")
		}
		return int(n), nil
	case int:
		return n, nil
	case int64:
		return int(n), nil
	default:
		return 0, errors.New("not an integer")
	}
}

func isZeroValue(v any) bool {
	if v == nil {
		return true
	}
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x) == ""
	case float64:
		return x == 0
	case int:
		return x == 0
	case int64:
		return x == 0
	default:
		return false
	}
}

func isPixelSizeLiteral(s string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(s))
	parts := strings.Split(trimmed, "x")
	if len(parts) != 2 {
		return false
	}
	for _, p := range parts {
		if p == "" {
			return false
		}
		for _, ch := range p {
			if ch < '0' || ch > '9' {
				return false
			}
		}
	}
	return true
}

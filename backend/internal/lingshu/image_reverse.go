package lingshu

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	// MaxImageReverseBytes caps the image payload read for vision reverse-prompting (20 MiB).
	MaxImageReverseBytes = 20 << 20

	maxImageReverseInstructLen   = 4000
	maxImageReverseResourceIDLen = 128

	ImageReverseLanguageZH = "zh"
	ImageReverseLanguageEN = "en"

	imageReverseSystemPromptZH = "你是专业的 AI 绘画提示词反推专家。请仔细观察用户提供的图片，反推出一段高质量、可直接用于文生图模型的中文提示词正文。提示词应完整涵盖主体特征与动作表情、服饰与道具细节、场景环境、构图与景别镜头、光影氛围、色彩风格以及画面材质质感。只输出最终提示词正文，不要输出开场白、解释说明、标题、编号列表或 Markdown 代码块包裹。"
	imageReverseSystemPromptEN = "You are an expert AI image-generation prompt engineer. Carefully inspect the user's image and reverse-engineer a single, high-quality, ready-to-use English image generation prompt. Cover the main subject, pose/expression, clothing/details, environment/background, composition/camera framing, lighting/atmosphere, color palette, and art style/texture. Output only the final prompt text with no preamble, explanation, headings, bullet lists, or Markdown code fences."

	imageReverseDefaultUserPromptZH = "请观察这张图片，反推出一段高质量的中文 AI 绘画提示词。"
	imageReverseDefaultUserPromptEN = "Inspect this image and write a high-quality English AI image generation prompt that recreates it."

	visionNotSupportedMessage = "当前所选模型可能不支持识图，请切换支持视觉理解的模型后重试"
)

// ErrResourceNotFound indicates the requested local resource ID could not be found
// for the current user workspace.
var ErrResourceNotFound = errors.New("未找到对应的本地图片资源")

var allowedReverseImageMIMEs = map[string]string{
	"image/png":  "image/png",
	"image/jpeg": "image/jpeg",
	"image/jpg":  "image/jpeg",
	"image/webp": "image/webp",
	"image/gif":  "image/gif",
}

var base64DataURLPattern = regexp.MustCompile(`data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{32,}`)

// ImageReversePromptRequest is the JSON payload for POST /api/workspace/lingshu/image/reverse-prompt.
type ImageReversePromptRequest struct {
	ProviderID  string `json:"providerId,omitempty"`
	Model       string `json:"model"`
	ResourceID  string `json:"resourceId"`
	Language    string `json:"language,omitempty"`
	Instruction string `json:"instruction,omitempty"`
}

// ImageReversePromptResource holds raw bytes loaded from the controlled local resource store.
type ImageReversePromptResource struct {
	Data     []byte
	MIMEType string
}

// ImageReversePromptResourceLoader reads a workspace-owned local resource by ID.
// Callers must enforce user ownership and never resolve arbitrary paths or external URLs.
type ImageReversePromptResourceLoader func(resourceID string) (ImageReversePromptResource, error)

// PreparedImageReversePrompt holds validated request inputs, the resolved provider,
// and the base64 data URL so HTTP handlers can return JSON 400/404/409 before opening SSE.
type PreparedImageReversePrompt struct {
	Provider     ProviderRecord
	EndpointURL  string
	Model        string
	ResourceID   string
	Language     string
	Instruction  string
	MIMEType     string
	ImageDataURL string
}

func validateReverseResourceID(raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return "", fmt.Errorf("%w: 缺少本地图片资源 ID", ErrValidation)
	}
	if utf8.RuneCountInString(id) > maxImageReverseResourceIDLen {
		return "", fmt.Errorf("%w: 图片资源 ID 长度无效", ErrValidation)
	}
	lower := strings.ToLower(id)
	if strings.Contains(lower, "://") ||
		strings.HasPrefix(lower, "data:") ||
		strings.Contains(id, "/") ||
		strings.Contains(id, "\\") ||
		strings.Contains(id, "..") ||
		strings.ContainsAny(id, " \t\r\n\x00") {
		return "", fmt.Errorf("%w: 仅支持本地资源 ID，不允许外部链接或文件路径", ErrValidation)
	}
	return id, nil
}

func detectAllowedImageMIME(data []byte, hint string) (string, error) {
	if len(data) == 0 {
		return "", fmt.Errorf("%w: 图片文件内容为空", ErrValidation)
	}
	if len(data) > MaxImageReverseBytes {
		return "", fmt.Errorf("%w: 图片文件超过 20 MB 上限，无法执行识图反推", ErrValidation)
	}
	detected := strings.ToLower(strings.TrimSpace(strings.Split(http.DetectContentType(data), ";")[0]))
	if normalized, ok := allowedReverseImageMIMEs[detected]; ok {
		return normalized, nil
	}
	// http.DetectContentType handles PNG/JPEG/GIF/WEBP (RIFF....WEBP); reject non-image payloads even if hint claims image/*.
	_ = hint
	return "", fmt.Errorf("%w: 不支持的图片格式（仅支持 PNG、JPEG、WebP、GIF）", ErrValidation)
}

// PrepareImageReversePrompt validates parameters, resolves the provider and loads/validates
// the local image bytes without issuing any upstream network request.
func (s *Service) PrepareImageReversePrompt(
	req ImageReversePromptRequest,
	loadResource ImageReversePromptResourceLoader,
) (PreparedImageReversePrompt, error) {
	if s == nil || s.store == nil {
		return PreparedImageReversePrompt{}, &EngineError{
			Command:  "image reverse-prompt",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	if loadResource == nil {
		return PreparedImageReversePrompt{}, &EngineError{
			Command:  "image reverse-prompt",
			ExitCode: 2,
			Code:     "config",
			Message:  "本地图片资源读取器未初始化",
		}
	}

	providerID, err := ValidateProviderID(req.ProviderID)
	if err != nil {
		return PreparedImageReversePrompt{}, err
	}

	model := strings.TrimSpace(req.Model)
	if model == "" {
		return PreparedImageReversePrompt{}, fmt.Errorf("%w: 请先选择用于反推提示词的模型", ErrValidation)
	}
	if strings.ContainsAny(model, "\x00\r\n") || utf8.RuneCountInString(model) > maxTextPolishModelLen {
		return PreparedImageReversePrompt{}, fmt.Errorf("%w: 模型 ID 格式无效", ErrValidation)
	}

	resourceID, err := validateReverseResourceID(req.ResourceID)
	if err != nil {
		return PreparedImageReversePrompt{}, err
	}

	language := strings.ToLower(strings.TrimSpace(req.Language))
	switch language {
	case "", ImageReverseLanguageZH:
		language = ImageReverseLanguageZH
	case ImageReverseLanguageEN:
		language = ImageReverseLanguageEN
	default:
		return PreparedImageReversePrompt{}, fmt.Errorf("%w: 不支持的反推语言 %q（仅支持 zh 或 en）", ErrValidation, req.Language)
	}

	instruction := strings.TrimSpace(req.Instruction)
	if utf8.RuneCountInString(instruction) > maxImageReverseInstructLen {
		return PreparedImageReversePrompt{}, fmt.Errorf("%w: 附加指令长度不能超过 %d 个字符", ErrValidation, maxImageReverseInstructLen)
	}

	rec, err := s.store.Resolve(providerID)
	if err != nil {
		return PreparedImageReversePrompt{}, err
	}
	if !rec.IsTextEnabled() {
		name := strings.TrimSpace(rec.Name)
		if name == "" {
			name = strings.TrimSpace(rec.ID)
		}
		return PreparedImageReversePrompt{}, fmt.Errorf("%w: 服务商「%s」已关闭文本模型，请先在服务商设置中启用", ErrValidation, name)
	}

	endpointURL, err := normalizeChatCompletionsURL(rec.BaseURL)
	if err != nil {
		return PreparedImageReversePrompt{}, fmt.Errorf("%w: 服务商接口地址无效：%v", ErrValidation, err)
	}

	res, err := loadResource(resourceID)
	if err != nil {
		return PreparedImageReversePrompt{}, err
	}
	mimeType, err := detectAllowedImageMIME(res.Data, res.MIMEType)
	if err != nil {
		return PreparedImageReversePrompt{}, err
	}

	encoded := base64.StdEncoding.EncodeToString(res.Data)
	dataURL := "data:" + mimeType + ";base64," + encoded

	return PreparedImageReversePrompt{
		Provider:     rec,
		EndpointURL:  endpointURL,
		Model:        model,
		ResourceID:   resourceID,
		Language:     language,
		Instruction:  instruction,
		MIMEType:     mimeType,
		ImageDataURL: dataURL,
	}, nil
}

// StreamImageReversePrompt validates inputs, loads the local image resource, and
// streams an OpenAI Vision chat completion back via onDelta.
func (s *Service) StreamImageReversePrompt(
	ctx context.Context,
	req ImageReversePromptRequest,
	loadResource ImageReversePromptResourceLoader,
	onDelta func(text string),
) (TextPolishResult, error) {
	prepared, err := s.PrepareImageReversePrompt(req, loadResource)
	if err != nil {
		return TextPolishResult{}, err
	}
	return s.StreamPreparedImageReversePrompt(ctx, prepared, onDelta)
}

// StreamPreparedImageReversePrompt executes a pre-validated multimodal reverse-prompt
// request over Service.httpTransport with a 90s timeout and immediate cancellation.
func (s *Service) StreamPreparedImageReversePrompt(
	ctx context.Context,
	prepared PreparedImageReversePrompt,
	onDelta func(text string),
) (TextPolishResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	runCtx, cancel := context.WithTimeout(ctx, defaultTextPolishTimeout)
	defer cancel()

	messages := buildImageReverseMessages(prepared.Language, prepared.Instruction, prepared.ImageDataURL)
	reqPayload := map[string]any{
		"model":    prepared.Model,
		"messages": messages,
		"stream":   true,
	}
	encodedBody, err := json.Marshal(reqPayload)
	if err != nil {
		return TextPolishResult{}, &TextPolishError{
			Code:       "request_encode_failed",
			Message:    "构造识图反推请求失败",
			HTTPStatus: http.StatusInternalServerError,
			Cause:      err,
		}
	}

	httpReq, err := http.NewRequestWithContext(runCtx, http.MethodPost, prepared.EndpointURL, bytes.NewReader(encodedBody))
	if err != nil {
		return TextPolishResult{}, &TextPolishError{
			Code:       "request_build_failed",
			Message:    redactImageReverseMessage(err.Error(), prepared.Provider.APIKey),
			HTTPStatus: http.StatusBadRequest,
			Cause:      err,
		}
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream, application/json")
	httpReq.Header.Set("Authorization", "Bearer "+prepared.Provider.APIKey)

	transport := s.httpTransport
	if transport == nil {
		transport = defaultHTTPTransport()
	}
	client := &http.Client{Transport: transport}

	resp, err := client.Do(httpReq)
	if err != nil {
		mapped := mapTextPolishTransportError(ctx, runCtx, err, prepared.Provider.APIKey)
		if mapped.Code == "canceled" {
			mapped.Message = "已取消反推提示词"
		}
		mapped.Message = redactImageReverseMessage(mapped.Message, prepared.Provider.APIKey)
		return TextPolishResult{}, mapped
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErrBody, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
		parsedErr := parseUpstreamHTTPError(resp.StatusCode, rawErrBody, prepared.Provider.APIKey)
		parsedErr.Message = redactImageReverseMessage(parsedErr.Message, prepared.Provider.APIKey)
		return TextPolishResult{}, translateVisionUpstreamError(parsedErr)
	}

	compatPrepared := PreparedTextPolish{
		Provider: prepared.Provider,
		Model:    prepared.Model,
	}

	contentType := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if strings.Contains(contentType, "application/json") {
		rawBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxNonStreamBodyBytes))
		if readErr != nil {
			mapped := mapTextPolishTransportError(ctx, runCtx, readErr, prepared.Provider.APIKey)
			mapped.Message = redactImageReverseMessage(mapped.Message, prepared.Provider.APIKey)
			return TextPolishResult{}, mapped
		}
		res, parseErr := parseNonStreamChatCompletion(rawBody, compatPrepared, onDelta)
		return res, finalizeVisionStreamError(parseErr, prepared.Provider.APIKey)
	}

	res, streamErr := parseSSEChatCompletion(ctx, runCtx, resp.Body, compatPrepared, onDelta)
	return res, finalizeVisionStreamError(streamErr, prepared.Provider.APIKey)
}

func buildImageReverseMessages(language, instruction, imageDataURL string) []map[string]any {
	systemPrompt := imageReverseSystemPromptZH
	userPrompt := imageReverseDefaultUserPromptZH
	if language == ImageReverseLanguageEN {
		systemPrompt = imageReverseSystemPromptEN
		userPrompt = imageReverseDefaultUserPromptEN
	}
	if clean := strings.TrimSpace(instruction); clean != "" {
		if language == ImageReverseLanguageEN {
			userPrompt = userPrompt + "\nAdditional focus:\n" + clean
		} else {
			userPrompt = userPrompt + "\n附加反推侧重点：\n" + clean
		}
	}
	return []map[string]any{
		{
			"role":    "system",
			"content": systemPrompt,
		},
		{
			"role": "user",
			"content": []map[string]any{
				{
					"type": "text",
					"text": userPrompt,
				},
				{
					"type": "image_url",
					"image_url": map[string]string{
						"url": imageDataURL,
					},
				},
			},
		},
	}
}

func redactImageReverseMessage(value, apiKey string) string {
	redacted := redactString(value, apiKey)
	return base64DataURLPattern.ReplaceAllString(redacted, "[IMAGE_DATA_REDACTED]")
}

func finalizeVisionStreamError(err error, apiKey string) error {
	if err == nil {
		return nil
	}
	var polishErr *TextPolishError
	if errors.As(err, &polishErr) && polishErr != nil {
		if polishErr.Code == "canceled" {
			polishErr.Message = "已取消反推提示词"
		}
		polishErr.Message = redactImageReverseMessage(polishErr.Message, apiKey)
		return translateVisionUpstreamError(polishErr)
	}
	return err
}

func translateVisionUpstreamError(err *TextPolishError) *TextPolishError {
	if err == nil {
		return nil
	}
	if err.HTTPStatus != http.StatusBadRequest &&
		err.HTTPStatus != http.StatusUnprocessableEntity &&
		err.Code != "upstream_invalid_request" {
		return err
	}
	lower := strings.ToLower(err.Message)
	visionKeywords := []string{
		"image_url",
		"vision",
		"multimodal",
		"image input",
		"image inputs",
		"does not support image",
		"doesn't support image",
		"not support image",
		"not supported",
		"unsupported content type",
		"invalid content type",
		"expected a string",
		"content must be a string",
		"unsupported message content",
	}
	for _, kw := range visionKeywords {
		if strings.Contains(lower, kw) {
			return &TextPolishError{
				Code:       "vision_not_supported",
				Message:    visionNotSupportedMessage,
				HTTPStatus: err.HTTPStatus,
				Cause:      err.Cause,
			}
		}
	}
	return err
}

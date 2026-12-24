package lingshu

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	defaultTextPolishTimeout = 90 * time.Second
	maxTextPolishCurrentLen  = 32000
	maxTextPolishInstructLen = 8000
	maxTextPolishModelLen    = 256
	maxNonStreamBodyBytes    = 4 << 20 // 4 MiB safety cap for JSON fallback responses
	maxErrorBodyBytes        = 16 << 10

	TextPolishModeGenerate = "generate"
	TextPolishModePolish   = "polish"

	textPolishGenerateSystemPrompt = "你是专业的 AI 绘画提示词工程师。请根据用户的创作主题与要求，直接输出高质量、可直接用于文生图的提示词正文。不要输出开场白、解释说明、编号列表或 Markdown 代码块包裹。"
	textPolishPolishSystemPrompt   = "你是专业的 AI 绘画提示词润色专家。请基于用户提供的原始提示词，严格按照润色要求进行改写、翻译、补充细节或精简提炼，保持核心主体意图不变。只输出最终可直接用于生图的提示词正文，不要输出开场白、解释说明或 Markdown 代码块包裹。"
)

// TextPolishRequest is the JSON payload for POST /api/workspace/lingshu/text/polish.
type TextPolishRequest struct {
	ProviderID  string `json:"providerId,omitempty"`
	Model       string `json:"model"`
	Mode        string `json:"mode,omitempty"`
	CurrentText string `json:"currentText,omitempty"`
	Instruction string `json:"instruction"`
}

// TextPolishUsage captures token usage reported by the upstream chat completion.
type TextPolishUsage struct {
	PromptTokens     int64 `json:"promptTokens"`
	CompletionTokens int64 `json:"completionTokens"`
	TotalTokens      int64 `json:"totalTokens"`
}

// TextPolishResult is the final payload emitted in the SSE `done` event.
type TextPolishResult struct {
	Text       string           `json:"text"`
	Model      string           `json:"model"`
	ProviderID string           `json:"providerId"`
	Usage      *TextPolishUsage `json:"usage,omitempty"`
}

// TextPolishError is a secret-redacted streaming or upstream failure returned
// to callers and emitted in the SSE `error` event.
type TextPolishError struct {
	Code       string `json:"code"`
	Message    string `json:"message"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	Cause      error  `json:"-"`
}

func (e *TextPolishError) Error() string {
	if e == nil {
		return ""
	}
	if strings.TrimSpace(e.Message) != "" {
		return e.Message
	}
	if e.Cause != nil {
		return e.Cause.Error()
	}
	return "文本润色请求失败"
}

func (e *TextPolishError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// PreparedTextPolish holds validated request inputs and the resolved provider
// record so HTTP handlers can return JSON 400/404/409 before opening an SSE stream.
type PreparedTextPolish struct {
	Provider    ProviderRecord
	EndpointURL string
	Model       string
	Mode        string
	CurrentText string
	Instruction string
}

// PrepareTextPolish validates input constraints and resolves the target provider
// from ProviderStore without making any network calls.
func (s *Service) PrepareTextPolish(req TextPolishRequest) (PreparedTextPolish, error) {
	if s == nil || s.store == nil {
		return PreparedTextPolish{}, &EngineError{
			Command:  "text polish",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}

	providerID, err := ValidateProviderID(req.ProviderID)
	if err != nil {
		return PreparedTextPolish{}, err
	}

	model := strings.TrimSpace(req.Model)
	if model == "" {
		return PreparedTextPolish{}, fmt.Errorf("%w: 请先选择文本模型", ErrValidation)
	}
	if strings.ContainsAny(model, "\x00\r\n") || utf8.RuneCountInString(model) > maxTextPolishModelLen {
		return PreparedTextPolish{}, fmt.Errorf("%w: 文本模型 ID 格式无效", ErrValidation)
	}

	instruction := strings.TrimSpace(req.Instruction)
	if instruction == "" {
		return PreparedTextPolish{}, fmt.Errorf("%w: 请输入生成主题或润色指令", ErrValidation)
	}
	if utf8.RuneCountInString(instruction) > maxTextPolishInstructLen {
		return PreparedTextPolish{}, fmt.Errorf("%w: 润色指令长度不能超过 %d 个字符", ErrValidation, maxTextPolishInstructLen)
	}

	currentText := strings.TrimSpace(req.CurrentText)
	if utf8.RuneCountInString(currentText) > maxTextPolishCurrentLen {
		return PreparedTextPolish{}, fmt.Errorf("%w: 原文长度不能超过 %d 个字符", ErrValidation, maxTextPolishCurrentLen)
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	switch mode {
	case "":
		if currentText == "" {
			mode = TextPolishModeGenerate
		} else {
			mode = TextPolishModePolish
		}
	case TextPolishModeGenerate:
		// explicit generate mode
	case TextPolishModePolish:
		if currentText == "" {
			mode = TextPolishModeGenerate
		}
	default:
		return PreparedTextPolish{}, fmt.Errorf("%w: 不支持的润色模式 %q（仅支持 generate 或 polish）", ErrValidation, req.Mode)
	}

	rec, err := s.store.Resolve(providerID)
	if err != nil {
		return PreparedTextPolish{}, err
	}
	if !rec.IsTextEnabled() {
		name := strings.TrimSpace(rec.Name)
		if name == "" {
			name = strings.TrimSpace(rec.ID)
		}
		return PreparedTextPolish{}, fmt.Errorf("%w: 服务商「%s」已关闭文本模型，请先在服务商设置中启用", ErrValidation, name)
	}

	endpointURL, err := normalizeChatCompletionsURL(rec.BaseURL)
	if err != nil {
		return PreparedTextPolish{}, fmt.Errorf("%w: 服务商接口地址无效：%v", ErrValidation, err)
	}

	return PreparedTextPolish{
		Provider:    rec,
		EndpointURL: endpointURL,
		Model:       model,
		Mode:        mode,
		CurrentText: currentText,
		Instruction: instruction,
	}, nil
}

// StreamTextPolish validates the request, resolves the provider, and streams
// prompt generation or polishing directly from the provider's OpenAI-compatible
// /chat/completions endpoint.
func (s *Service) StreamTextPolish(
	ctx context.Context,
	req TextPolishRequest,
	onDelta func(text string),
) (TextPolishResult, error) {
	prepared, err := s.PrepareTextPolish(req)
	if err != nil {
		return TextPolishResult{}, err
	}
	return s.StreamPreparedTextPolish(ctx, prepared, onDelta)
}

// StreamPreparedTextPolish executes a pre-validated text polish request over
// Service.httpTransport with a 90s default timeout and immediate cancellation on ctx.Done().
func (s *Service) StreamPreparedTextPolish(
	ctx context.Context,
	prepared PreparedTextPolish,
	onDelta func(text string),
) (TextPolishResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	runCtx, cancel := context.WithTimeout(ctx, defaultTextPolishTimeout)
	defer cancel()

	messages := buildTextPolishMessages(prepared.Mode, prepared.CurrentText, prepared.Instruction)
	reqPayload := map[string]any{
		"model":    prepared.Model,
		"messages": messages,
		"stream":   true,
	}
	encodedBody, err := json.Marshal(reqPayload)
	if err != nil {
		return TextPolishResult{}, &TextPolishError{
			Code:       "request_encode_failed",
			Message:    "构造文本润色请求失败",
			HTTPStatus: http.StatusInternalServerError,
			Cause:      err,
		}
	}

	httpReq, err := http.NewRequestWithContext(runCtx, http.MethodPost, prepared.EndpointURL, bytes.NewReader(encodedBody))
	if err != nil {
		return TextPolishResult{}, &TextPolishError{
			Code:       "request_build_failed",
			Message:    redactString(err.Error(), prepared.Provider.APIKey),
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
		return TextPolishResult{}, mapTextPolishTransportError(ctx, runCtx, err, prepared.Provider.APIKey)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErrBody, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
		return TextPolishResult{}, parseUpstreamHTTPError(resp.StatusCode, rawErrBody, prepared.Provider.APIKey)
	}

	contentType := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if strings.Contains(contentType, "application/json") {
		rawBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxNonStreamBodyBytes))
		if readErr != nil {
			return TextPolishResult{}, mapTextPolishTransportError(ctx, runCtx, readErr, prepared.Provider.APIKey)
		}
		return parseNonStreamChatCompletion(rawBody, prepared, onDelta)
	}

	return parseSSEChatCompletion(ctx, runCtx, resp.Body, prepared, onDelta)
}

func buildTextPolishMessages(mode, currentText, instruction string) []map[string]string {
	if mode == TextPolishModePolish && strings.TrimSpace(currentText) != "" {
		userContent := fmt.Sprintf("原始提示词：\n%s\n\n润色要求：\n%s", currentText, instruction)
		return []map[string]string{
			{"role": "system", "content": textPolishPolishSystemPrompt},
			{"role": "user", "content": userContent},
		}
	}
	return []map[string]string{
		{"role": "system", "content": textPolishGenerateSystemPrompt},
		{"role": "user", "content": instruction},
	}
}

// normalizeChatCompletionsURL normalizes a provider BaseURL to an OpenAI-compatible
// /chat/completions endpoint, handling trailing slashes and optional /v1 suffix.
func normalizeChatCompletionsURL(baseURL string) (string, error) {
	trimmed := strings.TrimSpace(baseURL)
	if trimmed == "" {
		return "", errors.New("baseUrl 不能为空")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", errors.New("baseUrl 格式无效")
	}
	cleaned := strings.TrimRight(trimmed, "/")
	lower := strings.ToLower(cleaned)
	if strings.HasSuffix(lower, "/chat/completions") {
		return cleaned, nil
	}
	if strings.HasSuffix(lower, "/v1") {
		return cleaned + "/chat/completions", nil
	}
	pathTrimmed := strings.TrimRight(parsed.Path, "/")
	if pathTrimmed == "" {
		return cleaned + "/v1/chat/completions", nil
	}
	return cleaned + "/chat/completions", nil
}

// redactString removes any occurrence of secret (raw, trimmed, or URL-escaped)
// from value so upstream errors never leak API keys.
func redactString(value, secret string) string {
	if value == "" || secret == "" {
		return value
	}
	out := sanitizeSecret(value, secret)
	if trimmed := strings.TrimSpace(secret); trimmed != "" {
		if escaped := url.QueryEscape(trimmed); escaped != "" && escaped != trimmed {
			out = strings.ReplaceAll(out, escaped, "[REDACTED]")
		}
	}
	return out
}

func mapTextPolishTransportError(parentCtx, runCtx context.Context, err error, apiKey string) *TextPolishError {
	if errors.Is(parentCtx.Err(), context.Canceled) {
		return &TextPolishError{
			Code:    "canceled",
			Message: "已取消文本润色",
			Cause:   parentCtx.Err(),
		}
	}
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return &TextPolishError{
			Code:       "timeout",
			Message:    "文本模型响应超时，请稍后重试",
			HTTPStatus: http.StatusGatewayTimeout,
			Cause:      err,
		}
	}
	msg := redactString(err.Error(), apiKey)
	if strings.TrimSpace(msg) == "" {
		msg = "连接文本模型服务失败"
	}
	return &TextPolishError{
		Code:       "upstream_network_error",
		Message:    msg,
		HTTPStatus: http.StatusBadGateway,
		Cause:      err,
	}
}

func parseUpstreamHTTPError(statusCode int, body []byte, apiKey string) *TextPolishError {
	code := "upstream_error"
	switch statusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		code = "upstream_auth_error"
	case http.StatusTooManyRequests:
		code = "upstream_rate_limited"
	case http.StatusBadRequest, http.StatusNotFound, http.StatusUnprocessableEntity:
		code = "upstream_invalid_request"
	case http.StatusGatewayTimeout, http.StatusRequestTimeout:
		code = "timeout"
	}

	msg := ""
	var envelope struct {
		Error struct {
			Message string `json:"message"`
			Code    any    `json:"code"`
			Type    string `json:"type"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if len(bytes.TrimSpace(body)) > 0 && json.Unmarshal(body, &envelope) == nil {
		if strings.TrimSpace(envelope.Error.Message) != "" {
			msg = strings.TrimSpace(envelope.Error.Message)
		} else if strings.TrimSpace(envelope.Message) != "" {
			msg = strings.TrimSpace(envelope.Message)
		}
	}
	if msg == "" {
		raw := strings.TrimSpace(string(body))
		if len(raw) > 512 {
			raw = raw[:512] + "..."
		}
		if raw != "" {
			msg = fmt.Sprintf("上游返回 HTTP %d：%s", statusCode, raw)
		} else {
			msg = fmt.Sprintf("上游返回 HTTP %d", statusCode)
		}
	}
	return &TextPolishError{
		Code:       code,
		Message:    redactString(msg, apiKey),
		HTTPStatus: statusCode,
	}
}

type chatCompletionChunk struct {
	Model   string `json:"model"`
	Choices []struct {
		Delta struct {
			Content json.RawMessage `json:"content"`
		} `json:"delta"`
		Message struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int64 `json:"prompt_tokens"`
		CompletionTokens int64 `json:"completion_tokens"`
		TotalTokens      int64 `json:"total_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
		Code    any    `json:"code"`
	} `json:"error"`
}

func extractContentText(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	var asString string
	if err := json.Unmarshal(trimmed, &asString); err == nil {
		return asString
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(trimmed, &parts); err == nil && len(parts) > 0 {
		var b strings.Builder
		for _, p := range parts {
			if p.Text != "" {
				b.WriteString(p.Text)
			}
		}
		return b.String()
	}
	return ""
}

func convertChatUsage(u *struct {
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
}) *TextPolishUsage {
	if u == nil {
		return nil
	}
	if u.PromptTokens == 0 && u.CompletionTokens == 0 && u.TotalTokens == 0 {
		return nil
	}
	return &TextPolishUsage{
		PromptTokens:     u.PromptTokens,
		CompletionTokens: u.CompletionTokens,
		TotalTokens:      u.TotalTokens,
	}
}

func parseNonStreamChatCompletion(
	rawBody []byte,
	prepared PreparedTextPolish,
	onDelta func(text string),
) (TextPolishResult, error) {
	var parsed chatCompletionChunk
	if err := json.Unmarshal(rawBody, &parsed); err != nil {
		return TextPolishResult{}, &TextPolishError{
			Code:       "upstream_parse_error",
			Message:    "无法解析上游模型返回的 JSON 响应",
			HTTPStatus: http.StatusBadGateway,
			Cause:      err,
		}
	}
	if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
		return TextPolishResult{}, &TextPolishError{
			Code:       "upstream_error",
			Message:    redactString(parsed.Error.Message, prepared.Provider.APIKey),
			HTTPStatus: http.StatusBadGateway,
		}
	}

	var text string
	if len(parsed.Choices) > 0 {
		text = extractContentText(parsed.Choices[0].Message.Content)
		if text == "" {
			text = extractContentText(parsed.Choices[0].Delta.Content)
		}
	}
	if text == "" {
		return TextPolishResult{}, &TextPolishError{
			Code:       "empty_response",
			Message:    "模型未返回有效文本内容",
			HTTPStatus: http.StatusBadGateway,
		}
	}

	if onDelta != nil {
		onDelta(text)
	}
	respModel := strings.TrimSpace(parsed.Model)
	if respModel == "" {
		respModel = prepared.Model
	}
	return TextPolishResult{
		Text:       text,
		Model:      respModel,
		ProviderID: prepared.Provider.ID,
		Usage:      convertChatUsage(parsed.Usage),
	}, nil
}

func parseSSEChatCompletion(
	parentCtx context.Context,
	runCtx context.Context,
	body io.Reader,
	prepared PreparedTextPolish,
	onDelta func(text string),
) (TextPolishResult, error) {
	reader := bufio.NewReaderSize(body, 32*1024)
	var (
		fullText      strings.Builder
		responseModel = prepared.Model
		usage         *TextPolishUsage
		dataLines     []string
		sawAnyEvent   bool
	)

	flushEvent := func() (done bool, err error) {
		if len(dataLines) == 0 {
			return false, nil
		}
		payload := strings.TrimSpace(strings.Join(dataLines, "\n"))
		dataLines = dataLines[:0]
		if payload == "" {
			return false, nil
		}
		if payload == "[DONE]" {
			return true, nil
		}

		var chunk chatCompletionChunk
		if unmarshalErr := json.Unmarshal([]byte(payload), &chunk); unmarshalErr != nil {
			// Skip non-JSON keepalive or comment payloads gracefully.
			return false, nil
		}
		if chunk.Error != nil && strings.TrimSpace(chunk.Error.Message) != "" {
			return false, &TextPolishError{
				Code:       "upstream_error",
				Message:    redactString(chunk.Error.Message, prepared.Provider.APIKey),
				HTTPStatus: http.StatusBadGateway,
			}
		}
		if m := strings.TrimSpace(chunk.Model); m != "" {
			responseModel = m
		}
		if u := convertChatUsage(chunk.Usage); u != nil {
			usage = u
		}
		if len(chunk.Choices) > 0 {
			delta := extractContentText(chunk.Choices[0].Delta.Content)
			if delta == "" {
				delta = extractContentText(chunk.Choices[0].Message.Content)
			}
			if delta != "" {
				fullText.WriteString(delta)
				if onDelta != nil {
					onDelta(delta)
				}
			}
		}
		return false, nil
	}

	for {
		line, readErr := reader.ReadString('\n')
		trimmedLine := strings.TrimRight(line, "\r\n")

		// Fallback: if the very first non-empty line is raw JSON instead of SSE
		// framing, read the rest and parse as a non-streaming chat completion.
		if !sawAnyEvent && len(dataLines) == 0 {
			trimmedSpace := strings.TrimSpace(trimmedLine)
			if trimmedSpace != "" && strings.HasPrefix(trimmedSpace, "{") {
				rest, restErr := io.ReadAll(io.LimitReader(reader, maxNonStreamBodyBytes))
				if restErr != nil && !errors.Is(restErr, io.EOF) {
					return TextPolishResult{}, mapTextPolishTransportError(parentCtx, runCtx, restErr, prepared.Provider.APIKey)
				}
				combined := make([]byte, 0, len(line)+len(rest))
				combined = append(combined, line...)
				combined = append(combined, rest...)
				return parseNonStreamChatCompletion(combined, prepared, onDelta)
			}
		}

		if trimmedLine == "" {
			done, flushErr := flushEvent()
			if flushErr != nil {
				return TextPolishResult{}, flushErr
			}
			if done {
				break
			}
		} else if strings.HasPrefix(trimmedLine, "data:") {
			sawAnyEvent = true
			val := strings.TrimPrefix(trimmedLine, "data:")
			val = strings.TrimPrefix(val, " ")
			dataLines = append(dataLines, val)
		} else if strings.HasPrefix(trimmedLine, "event:") || strings.HasPrefix(trimmedLine, ":") || strings.HasPrefix(trimmedLine, "id:") || strings.HasPrefix(trimmedLine, "retry:") {
			sawAnyEvent = true
		}

		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				if _, flushErr := flushEvent(); flushErr != nil {
					return TextPolishResult{}, flushErr
				}
				break
			}
			return TextPolishResult{}, mapTextPolishTransportError(parentCtx, runCtx, readErr, prepared.Provider.APIKey)
		}
	}

	if parentCtx.Err() != nil {
		return TextPolishResult{}, mapTextPolishTransportError(parentCtx, runCtx, parentCtx.Err(), prepared.Provider.APIKey)
	}
	if runCtx.Err() != nil {
		return TextPolishResult{}, mapTextPolishTransportError(parentCtx, runCtx, runCtx.Err(), prepared.Provider.APIKey)
	}

	finalText := fullText.String()
	if finalText == "" {
		return TextPolishResult{}, &TextPolishError{
			Code:       "empty_response",
			Message:    "模型未返回有效文本内容",
			HTTPStatus: http.StatusBadGateway,
		}
	}
	return TextPolishResult{
		Text:       finalText,
		Model:      responseModel,
		ProviderID: prepared.Provider.ID,
		Usage:      usage,
	}, nil
}

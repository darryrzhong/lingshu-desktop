package lingshu

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func makeTinyTestPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for y := 0; y < 4; y++ {
		for x := 0; x < 4; x++ {
			img.Set(x, y, color.RGBA{R: 220, G: 120, B: 40, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode tiny png: %v", err)
	}
	return buf.Bytes()
}

func TestStreamImageReversePromptSSEAndVisionPayload(t *testing.T) {
	const secretKey = "sk-reverse-secret-9999-test"
	pngBytes := makeTinyTestPNG(t)
	expectedDataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)

	var capturedBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+secretKey {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if err := json.NewDecoder(r.Body).Decode(&capturedBody); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		flusher, _ := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-6.2-sol\",\"choices\":[{\"delta\":{\"content\":\"温暖橙色\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-6.2-sol\",\"choices\":[{\"delta\":{\"content\":\"极简几何色块，柔和漫反射光\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-6.2-sol\",\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":18,\"total_tokens\":118}}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	svc := NewService(t.TempDir(), server.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "vision-prov",
		Name:       "Vision Prov",
		BaseURL:    server.URL + "/v1",
		APIKey:     secretKey,
	}); err != nil {
		t.Fatal(err)
	}

	var deltas []string
	res, err := svc.StreamImageReversePrompt(
		context.Background(),
		ImageReversePromptRequest{
			ProviderID:  "vision-prov",
			Model:       "gpt-6.2-sol",
			ResourceID:  "res_01abc",
			Language:    "zh",
			Instruction: "侧重光影与镜头语言",
		},
		func(resourceID string) (ImageReversePromptResource, error) {
			if resourceID != "res_01abc" {
				return ImageReversePromptResource{}, ErrResourceNotFound
			}
			return ImageReversePromptResource{Data: pngBytes, MIMEType: "image/png"}, nil
		},
		func(delta string) {
			deltas = append(deltas, delta)
		},
	)
	if err != nil {
		t.Fatalf("StreamImageReversePrompt failed: %v", err)
	}
	if res.Text != "温暖橙色极简几何色块，柔和漫反射光" {
		t.Fatalf("unexpected text: %q", res.Text)
	}
	if len(deltas) != 2 {
		t.Fatalf("expected 2 deltas, got %d (%v)", len(deltas), deltas)
	}
	if res.Usage == nil || res.Usage.TotalTokens != 118 {
		t.Fatalf("unexpected usage: %+v", res.Usage)
	}

	// Verify OpenAI Vision image_url structure
	messages, ok := capturedBody["messages"].([]any)
	if !ok || len(messages) != 2 {
		t.Fatalf("expected 2 messages, got %#v", capturedBody["messages"])
	}
	userMsg, _ := messages[1].(map[string]any)
	parts, ok := userMsg["content"].([]any)
	if !ok || len(parts) != 2 {
		t.Fatalf("expected 2 user content parts, got %#v", userMsg["content"])
	}
	textPart, _ := parts[0].(map[string]any)
	if !strings.Contains(fmt.Sprint(textPart["text"]), "侧重光影与镜头语言") {
		t.Fatalf("expected custom instruction in user text part, got %#v", textPart)
	}
	imgPart, _ := parts[1].(map[string]any)
	imgURLObj, _ := imgPart["image_url"].(map[string]any)
	if imgURLObj["url"] != expectedDataURL {
		t.Fatalf("expected data URL %q, got %#v", expectedDataURL, imgURLObj["url"])
	}
}

func TestStreamImageReversePromptJSONFallbackAndVisionErrorTranslation(t *testing.T) {
	const secretKey = "sk-vision-err-secret-7777"
	pngBytes := makeTinyTestPNG(t)
	mode := "json"

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch mode {
		case "json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "gpt-6.2-sol",
				"choices": []map[string]any{
					{"message": map[string]any{"content": "Minimal orange block in studio light"}},
				},
			})
		case "no-vision":
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"message": "Invalid content type: image_url is not supported by this model for key " + secretKey,
				},
			})
		case "auth-echo":
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"message": "bad key " + secretKey + " with payload data:image/png;base64," + strings.Repeat("AAAA", 20),
				},
			})
		}
	}))
	defer server.Close()

	svc := NewService(t.TempDir(), server.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "p1",
		Name:       "P1",
		BaseURL:    server.URL + "/v1",
		APIKey:     secretKey,
	}); err != nil {
		t.Fatal(err)
	}

	loader := func(resourceID string) (ImageReversePromptResource, error) {
		return ImageReversePromptResource{Data: pngBytes, MIMEType: "image/png"}, nil
	}

	// 1. Non-stream JSON fallback
	res, err := svc.StreamImageReversePrompt(context.Background(), ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_1",
		Language:   "en",
	}, loader, nil)
	if err != nil {
		t.Fatalf("expected json fallback success, got %v", err)
	}
	if res.Text != "Minimal orange block in studio light" {
		t.Fatalf("unexpected fallback text: %q", res.Text)
	}

	// 2. Vision not supported 400 -> friendly Chinese guidance, zero secret leak
	mode = "no-vision"
	_, err = svc.StreamImageReversePrompt(context.Background(), ImageReversePromptRequest{
		Model:      "deepseek-reasoner",
		ResourceID: "res_1",
	}, loader, nil)
	var polishErr *TextPolishError
	if !errors.As(err, &polishErr) {
		t.Fatalf("expected *TextPolishError, got %T %v", err, err)
	}
	if polishErr.Code != "vision_not_supported" {
		t.Fatalf("expected code vision_not_supported, got %q", polishErr.Code)
	}
	if !strings.Contains(polishErr.Message, "不支持识图") {
		t.Fatalf("expected Chinese vision hint, got %q", polishErr.Message)
	}
	if strings.Contains(polishErr.Message, secretKey) {
		t.Fatalf("secret leaked in error message: %q", polishErr.Message)
	}

	// 3. Auth error echoing secret and base64 -> both redacted
	mode = "auth-echo"
	_, err = svc.StreamImageReversePrompt(context.Background(), ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_1",
	}, loader, nil)
	if !errors.As(err, &polishErr) {
		t.Fatalf("expected *TextPolishError, got %v", err)
	}
	if strings.Contains(polishErr.Message, secretKey) {
		t.Fatalf("secret leaked: %q", polishErr.Message)
	}
	if strings.Contains(polishErr.Message, "AAAAAAAAAAAAAAAA") {
		t.Fatalf("base64 payload leaked: %q", polishErr.Message)
	}
}

func TestPrepareImageReversePromptValidationAndSafety(t *testing.T) {
	pngBytes := makeTinyTestPNG(t)
	svc := NewService(t.TempDir(), nil)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "p1",
		Name:       "P1",
		BaseURL:    "https://example.com/v1",
		APIKey:     "sk-val-1234",
	}); err != nil {
		t.Fatal(err)
	}

	okLoader := func(resourceID string) (ImageReversePromptResource, error) {
		if resourceID == "missing" {
			return ImageReversePromptResource{}, ErrResourceNotFound
		}
		return ImageReversePromptResource{Data: pngBytes, MIMEType: "image/png"}, nil
	}

	// SSRF / path traversal rejections
	for _, badID := range []string{"", "https://evil.com/a.png", "http://127.0.0.1/x", "../secret.png", "/etc/passwd", "data:image/png;base64,abc"} {
		if _, err := svc.PrepareImageReversePrompt(ImageReversePromptRequest{
			Model:      "gpt-6.2-sol",
			ResourceID: badID,
		}, okLoader); !errors.Is(err, ErrValidation) {
			t.Fatalf("expected ErrValidation for bad resourceId %q, got %v", badID, err)
		}
	}

	// Missing resource -> ErrResourceNotFound
	if _, err := svc.PrepareImageReversePrompt(ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "missing",
	}, okLoader); !errors.Is(err, ErrResourceNotFound) {
		t.Fatalf("expected ErrResourceNotFound, got %v", err)
	}

	// Non-image content spoofed as image/png -> ErrValidation
	if _, err := svc.PrepareImageReversePrompt(ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_txt",
	}, func(string) (ImageReversePromptResource, error) {
		return ImageReversePromptResource{Data: []byte("<html>not an image</html>"), MIMEType: "image/png"}, nil
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for non-image bytes, got %v", err)
	}

	// Oversized image (>20 MiB) -> ErrValidation
	oversized := make([]byte, MaxImageReverseBytes+1)
	copy(oversized, pngBytes)
	if _, err := svc.PrepareImageReversePrompt(ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_big",
	}, func(string) (ImageReversePromptResource, error) {
		return ImageReversePromptResource{Data: oversized, MIMEType: "image/png"}, nil
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for oversized image, got %v", err)
	}

	// Unsupported language -> ErrValidation
	if _, err := svc.PrepareImageReversePrompt(ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_ok",
		Language:   "jp",
	}, okLoader); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for unsupported language, got %v", err)
	}

	// Provider text disabled -> ErrValidation
	imgEnabled := true
	textDisabled := false
	if _, _, err := svc.Providers().UpdateModels("p1", ProviderModelsUpdateInput{
		ImageEnabled: &imgEnabled,
		TextEnabled:  &textDisabled,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PrepareImageReversePrompt(ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_ok",
	}, okLoader); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation when text disabled, got %v", err)
	}
}

func TestStreamImageReversePromptCancel(t *testing.T) {
	pngBytes := makeTinyTestPNG(t)
	started := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		close(started)
		<-r.Context().Done()
	}))
	defer server.Close()

	svc := NewService(t.TempDir(), server.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "p1",
		Name:       "P1",
		BaseURL:    server.URL + "/v1",
		APIKey:     "sk-cancel-1234",
	}); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		select {
		case <-started:
			cancel()
		case <-time.After(3 * time.Second):
			cancel()
		}
	}()

	_, err := svc.StreamImageReversePrompt(ctx, ImageReversePromptRequest{
		Model:      "gpt-6.2-sol",
		ResourceID: "res_ok",
	}, func(string) (ImageReversePromptResource, error) {
		return ImageReversePromptResource{Data: pngBytes, MIMEType: "image/png"}, nil
	}, nil)
	var polishErr *TextPolishError
	if !errors.As(err, &polishErr) || polishErr.Code != "canceled" {
		t.Fatalf("expected canceled TextPolishError, got %v", err)
	}
}

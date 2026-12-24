package lingshu

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"lingshu/pkg/domain"
)

func TestFilterAndSortTextModels(t *testing.T) {
	raw := []domain.Model{
		{ID: "auto"},
		{ID: "zeta-custom"},
		{ID: "qwen-max"},
		{ID: "deepseek-chat"},
		{ID: "claude-3.7-sonnet"},
		{ID: "gemini-3-pro"},
		{ID: "gemini-2.5-flash"},
		{ID: "o4-mini"},
		{ID: "o3-mini"},
		{ID: "gpt-4.1-mini"},
		{ID: "gpt-5.4"},
		{ID: "GPT-5.4"}, // case-insensitive duplicate
		{ID: "alpha-custom"},
		// Image-only & non-chat models that MUST be excluded:
		{ID: "dall-e-3"},
		{ID: "gpt-image-2"},
		{ID: "gpt-image-2.6-flare", Capability: &domain.Capability{Generate: true, Edit: true}},
		{ID: "imagen-3.0-generate"},
		{ID: "flux-pro-1.1"},
		{ID: "seedream-3.0"},
		{ID: "wanx-v1"},
		{ID: "kolors-v1"},
		{ID: "midjourney-v6"},
		{ID: "ideogram-v2"},
		{ID: "recraft-v3"},
		{ID: "sdxl-turbo"},
		{ID: "stable-diffusion-3.5"},
		{ID: "gemini-2.5-flash-image"},
		{ID: "custom-image-only", Capability: &domain.Capability{Generate: true}},
		{ID: "text-embedding-3-large"},
		{ID: "bge-reranker-large"},
		{ID: "whisper-1"},
		{ID: "tts-1-hd"},
		{ID: "omni-moderation-latest"},
		{ID: "sora-1"},
		{ID: "veo-2"},
		{ID: "kling-v1.6"},
		{ID: "vidu-q1"},
		{ID: "seedance-1.0"},
		{ID: "minimax-video-01"},
	}

	models, total, filtered := filterAndSortTextModels(raw)

	wantOrder := []string{
		"gpt-5.4",
		"gpt-4.1-mini",
		"o3-mini",
		"o4-mini",
		"gemini-2.5-flash",
		"gemini-3-pro",
		"claude-3.7-sonnet",
		"deepseek-chat",
		"qwen-max",
		"alpha-custom",
		"zeta-custom",
	}

	if len(models) != len(wantOrder) {
		t.Fatalf("got %d models (%+v), want %d (%+v)", len(models), models, len(wantOrder), wantOrder)
	}
	for i, wantID := range wantOrder {
		if models[i].ID != wantID || models[i].Label != wantID {
			t.Fatalf("models[%d] = %+v, want ID/Label=%q", i, models[i], wantID)
		}
	}
	if total != len(wantOrder)+filtered {
		t.Fatalf("totalDiscovered=%d != len(models)=%d + filteredCount=%d", total, len(models), filtered)
	}
	if filtered != 26 {
		t.Fatalf("filteredCount=%d, want 26", filtered)
	}
}

func TestNormalizeChatCompletionsURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://api.openai.com", "https://api.openai.com/v1/chat/completions"},
		{"https://api.openai.com/", "https://api.openai.com/v1/chat/completions"},
		{"https://api.openai.com/v1", "https://api.openai.com/v1/chat/completions"},
		{"https://api.openai.com/v1/", "https://api.openai.com/v1/chat/completions"},
		{"https://relay.example.com/openai/v1/", "https://relay.example.com/openai/v1/chat/completions"},
		{"https://relay.example.com/v1/chat/completions", "https://relay.example.com/v1/chat/completions"},
	}
	for _, tc := range cases {
		got, err := normalizeChatCompletionsURL(tc.in)
		if err != nil {
			t.Fatalf("normalizeChatCompletionsURL(%q) unexpected err: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("normalizeChatCompletionsURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestListTextModelsMultiProviderAndPartialDegradation(t *testing.T) {
	const (
		secretOK   = "sk-text-models-ok-secret-1111"
		secretSlow = "sk-text-models-slow-secret-2222"
		secretFail = "sk-text-models-fail-secret-3333"
	)

	origTimeout := textModelsProviderTimeout
	textModelsProviderTimeout = 150 * time.Millisecond
	t.Cleanup(func() { textModelsProviderTimeout = origTimeout })

	okServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "qwen-max"},
				{"id": "gpt-4.1-mini"},
				{"id": "gpt-image-2"},
				{"id": "text-embedding-3-small"},
			},
		})
	}))
	defer okServer.Close()

	slowServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			return
		case <-time.After(2 * time.Second):
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer slowServer.Close()

	failServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error": map[string]any{
				"message": "invalid api key: " + r.Header.Get("Authorization"),
			},
		})
	}))
	defer failServer.Close()

	appDir := t.TempDir()
	svc := NewService(appDir, http.DefaultTransport)

	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "prov-slow",
		Name:       "Slow Relay",
		BaseURL:    slowServer.URL + "/v1",
		APIKey:     secretSlow,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "prov-ok",
		Name:       "Primary OK",
		BaseURL:    okServer.URL + "/v1",
		APIKey:     secretOK,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "prov-fail",
		Name:       "Auth Fail",
		BaseURL:    failServer.URL + "/v1",
		APIKey:     secretFail,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Providers().Activate("prov-ok"); err != nil {
		t.Fatal(err)
	}

	res, err := svc.ListTextModels(context.Background(), "")
	if err != nil {
		t.Fatalf("ListTextModels failed: %v", err)
	}
	if res.ActiveProviderID != "prov-ok" {
		t.Fatalf("ActiveProviderID=%q, want prov-ok", res.ActiveProviderID)
	}
	if len(res.Groups) != 3 {
		t.Fatalf("got %d groups, want 3: %+v", len(res.Groups), res.Groups)
	}
	// Active provider should be ordered first.
	if res.Groups[0].ProviderID != "prov-ok" || !res.Groups[0].IsActive || !res.Groups[0].OK {
		t.Fatalf("expected groups[0] to be active prov-ok OK, got %+v", res.Groups[0])
	}
	if len(res.Groups[0].Models) != 2 || res.Groups[0].Models[0].ID != "gpt-4.1-mini" || res.Groups[0].Models[1].ID != "qwen-max" {
		t.Fatalf("unexpected sorted models for prov-ok: %+v", res.Groups[0].Models)
	}
	if res.Groups[0].TotalDiscovered != 4 || res.Groups[0].FilteredCount != 2 {
		t.Fatalf("unexpected counts for prov-ok: total=%d filtered=%d", res.Groups[0].TotalDiscovered, res.Groups[0].FilteredCount)
	}

	// Slow provider degrades to timeout without blocking others.
	if res.Groups[1].ProviderID != "prov-slow" || res.Groups[1].OK || res.Groups[1].Error == "" {
		t.Fatalf("expected groups[1] prov-slow failure, got %+v", res.Groups[1])
	}

	// Auth-failing provider degrades cleanly and MUST NOT leak secretFail.
	if res.Groups[2].ProviderID != "prov-fail" || res.Groups[2].OK || res.Groups[2].Error == "" {
		t.Fatalf("expected groups[2] prov-fail failure, got %+v", res.Groups[2])
	}
	rawJSON, _ := json.Marshal(res)
	for _, secret := range []string{secretOK, secretSlow, secretFail} {
		if strings.Contains(string(rawJSON), secret) {
			t.Fatalf("secret %q leaked in ListTextModels response: %s", secret, string(rawJSON))
		}
	}

	// Explicit single providerId returns only that group.
	single, err := svc.ListTextModels(context.Background(), "prov-ok")
	if err != nil {
		t.Fatalf("ListTextModels(prov-ok) failed: %v", err)
	}
	if len(single.Groups) != 1 || single.Groups[0].ProviderID != "prov-ok" {
		t.Fatalf("unexpected single group result: %+v", single)
	}

	// Unknown providerId returns ErrProviderNotFound.
	if _, err := svc.ListTextModels(context.Background(), "missing-provider"); !errors.Is(err, ErrProviderNotFound) {
		t.Fatalf("expected ErrProviderNotFound, got %v", err)
	}

	// Corrupted config returns ErrConfigCorrupted.
	if err := os.WriteFile(filepath.Join(appDir, ProvidersFileName), []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ListTextModels(context.Background(), ""); !errors.Is(err, ErrConfigCorrupted) {
		t.Fatalf("expected ErrConfigCorrupted, got %v", err)
	}
}

func TestStreamTextPolishSSEGenerateAndPolish(t *testing.T) {
	const secret = "sk-polish-sse-secret-9999"

	var capturedPayloads []map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		capturedPayloads = append(capturedPayloads, body)

		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		flusher, _ := w.(http.Flusher)
		chunks := []string{
			`{"id":"chatcmpl-1","model":"gpt-4.1-mini","choices":[{"index":0,"delta":{"content":"A warm "}}]}`,
			`{"id":"chatcmpl-1","model":"gpt-4.1-mini","choices":[{"index":0,"delta":{"content":"golden sunset"}}]}`,
			`{"id":"chatcmpl-1","model":"gpt-4.1-mini","choices":[],"usage":{"prompt_tokens":18,"completion_tokens":6,"total_tokens":24}}`,
		}
		for _, ch := range chunks {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", ch)
			if flusher != nil {
				flusher.Flush()
			}
		}
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		if flusher != nil {
			flusher.Flush()
		}
	}))
	defer upstream.Close()

	svc := NewService(t.TempDir(), upstream.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "text-prov",
		Name:       "Text Provider",
		BaseURL:    upstream.URL, // without /v1 to test normalization
		APIKey:     secret,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Generate mode (empty currentText)
	var deltas []string
	res, err := svc.StreamTextPolish(context.Background(), TextPolishRequest{
		Model:       "gpt-4.1-mini",
		Instruction: "一只橘猫在窗台晒太阳",
	}, func(delta string) {
		deltas = append(deltas, delta)
	})
	if err != nil {
		t.Fatalf("StreamTextPolish generate failed: %v", err)
	}
	if strings.Join(deltas, "") != "A warm golden sunset" || res.Text != "A warm golden sunset" {
		t.Fatalf("unexpected streamed text: deltas=%v res=%+v", deltas, res)
	}
	if res.ProviderID != "text-prov" || res.Model != "gpt-4.1-mini" {
		t.Fatalf("unexpected result metadata: %+v", res)
	}
	if res.Usage == nil || res.Usage.PromptTokens != 18 || res.Usage.CompletionTokens != 6 || res.Usage.TotalTokens != 24 {
		t.Fatalf("unexpected usage: %+v", res.Usage)
	}

	// Verify generate system prompt was used
	msgs0 := capturedPayloads[0]["messages"].([]any)
	sys0 := msgs0[0].(map[string]any)["content"].(string)
	if sys0 != textPolishGenerateSystemPrompt {
		t.Fatalf("expected generate system prompt, got %q", sys0)
	}

	// 2. Polish mode (non-empty currentText)
	deltas = nil
	res2, err := svc.StreamTextPolish(context.Background(), TextPolishRequest{
		ProviderID:  "text-prov",
		Model:       "gpt-4.1-mini",
		CurrentText: "一只橘猫在窗台晒太阳",
		Instruction: "转英文提示词",
	}, func(delta string) {
		deltas = append(deltas, delta)
	})
	if err != nil {
		t.Fatalf("StreamTextPolish polish failed: %v", err)
	}
	if res2.Text != "A warm golden sunset" {
		t.Fatalf("unexpected polish text: %+v", res2)
	}
	msgs1 := capturedPayloads[1]["messages"].([]any)
	sys1 := msgs1[0].(map[string]any)["content"].(string)
	user1 := msgs1[1].(map[string]any)["content"].(string)
	if sys1 != textPolishPolishSystemPrompt {
		t.Fatalf("expected polish system prompt, got %q", sys1)
	}
	if !strings.Contains(user1, "一只橘猫在窗台晒太阳") || !strings.Contains(user1, "转英文提示词") {
		t.Fatalf("expected original text and instruction in user message, got %q", user1)
	}
}

func TestStreamTextPolishNonStreamJSONFallback(t *testing.T) {
	const secret = "sk-fallback-json-secret-5555"

	mode := "json-header"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mode == "json-header" {
			w.Header().Set("Content-Type", "application/json")
		} else {
			// Relay lies about Content-Type and sends raw JSON without SSE framing
			w.Header().Set("Content-Type", "text/event-stream")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4.1-mini",
			"choices": []map[string]any{
				{"index": 0, "message": map[string]any{"role": "assistant", "content": "Cinematic orange tabby cat on sunlit windowsill"}},
			},
			"usage": map[string]any{
				"prompt_tokens":     10,
				"completion_tokens": 9,
				"total_tokens":      19,
			},
		})
	}))
	defer upstream.Close()

	svc := NewService(t.TempDir(), upstream.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "relay",
		Name:       "Relay",
		BaseURL:    upstream.URL + "/v1/",
		APIKey:     secret,
	}); err != nil {
		t.Fatal(err)
	}

	for _, testMode := range []string{"json-header", "sse-header-raw-json"} {
		mode = testMode
		var gotDelta string
		res, err := svc.StreamTextPolish(context.Background(), TextPolishRequest{
			Model:       "gpt-4.1-mini",
			Instruction: "cat prompt",
		}, func(delta string) {
			gotDelta += delta
		})
		if err != nil {
			t.Fatalf("[%s] StreamTextPolish failed: %v", testMode, err)
		}
		want := "Cinematic orange tabby cat on sunlit windowsill"
		if gotDelta != want || res.Text != want {
			t.Fatalf("[%s] got delta=%q text=%q, want %q", testMode, gotDelta, res.Text, want)
		}
		if res.Usage == nil || res.Usage.TotalTokens != 19 {
			t.Fatalf("[%s] unexpected usage: %+v", testMode, res.Usage)
		}
	}
}

func TestStreamTextPolishErrorRedactionAndCancel(t *testing.T) {
	const secret = "sk-must-never-leak-7777"

	mode := "error"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mode == "error" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"message": "rejected auth header: " + r.Header.Get("Authorization"),
				},
			})
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		<-r.Context().Done()
	}))
	defer upstream.Close()

	svc := NewService(t.TempDir(), upstream.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "sec-prov",
		Name:       "Sec Prov",
		BaseURL:    upstream.URL + "/v1",
		APIKey:     secret,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Upstream 401 echoing secret MUST be redacted
	_, err := svc.StreamTextPolish(context.Background(), TextPolishRequest{
		Model:       "gpt-4.1-mini",
		Instruction: "test",
	}, nil)
	var polishErr *TextPolishError
	if !errors.As(err, &polishErr) {
		t.Fatalf("expected *TextPolishError, got %T: %v", err, err)
	}
	if polishErr.HTTPStatus != http.StatusUnauthorized {
		t.Fatalf("expected httpStatus 401, got %d", polishErr.HTTPStatus)
	}
	if strings.Contains(polishErr.Message, secret) || !strings.Contains(polishErr.Message, "[REDACTED]") {
		t.Fatalf("secret was not properly redacted in error message: %q", polishErr.Message)
	}

	// 2. Context cancellation mid-stream
	mode = "cancel"
	ctx, cancel := context.WithCancel(context.Background())
	_, cancelErr := svc.StreamTextPolish(ctx, TextPolishRequest{
		Model:       "gpt-4.1-mini",
		Instruction: "test",
	}, func(delta string) {
		if delta == "partial" {
			cancel()
		}
	})
	if !errors.As(cancelErr, &polishErr) || polishErr.Code != "canceled" {
		t.Fatalf("expected canceled TextPolishError, got %v", cancelErr)
	}

	// 3. Validation errors
	if _, err := svc.PrepareTextPolish(TextPolishRequest{Instruction: "hi"}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for missing model, got %v", err)
	}
	if _, err := svc.PrepareTextPolish(TextPolishRequest{Model: "gpt-4.1-mini"}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for missing instruction, got %v", err)
	}
	if _, err := svc.PrepareTextPolish(TextPolishRequest{
		Model:       "gpt-4.1-mini",
		Instruction: strings.Repeat("a", maxTextPolishInstructLen+1),
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for oversized instruction, got %v", err)
	}
	if _, err := svc.PrepareTextPolish(TextPolishRequest{
		Model:       "gpt-4.1-mini",
		Instruction: "polish",
		CurrentText: strings.Repeat("猫", maxTextPolishCurrentLen+1),
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for oversized currentText, got %v", err)
	}
}

func TestListTextModelsEnablementAndWhitelist(t *testing.T) {
	var disabledHits atomic.Int32
	disabledSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		disabledHits.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer disabledSrv.Close()

	var whitelistHits atomic.Int32
	whitelistSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		whitelistHits.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer whitelistSrv.Close()

	var autoHits atomic.Int32
	autoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		autoHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "gpt-4.1-mini"},
				{"id": "gpt-image-2"},
			},
		})
	}))
	defer autoSrv.Close()

	svc := NewService(t.TempDir(), http.DefaultTransport)
	_, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "prov-disabled",
		Name:       "Disabled Text",
		BaseURL:    disabledSrv.URL + "/v1",
		APIKey:     "sk-disabled-1111",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = svc.Providers().Create(ProviderInput{
		ProviderID: "prov-whitelist",
		Name:       "Whitelist Text",
		BaseURL:    whitelistSrv.URL + "/v1",
		APIKey:     "sk-whitelist-2222",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = svc.Providers().Create(ProviderInput{
		ProviderID: "prov-auto",
		Name:       "Auto Text",
		BaseURL:    autoSrv.URL + "/v1",
		APIKey:     "sk-auto-3333",
	})
	if err != nil {
		t.Fatal(err)
	}

	falseVal := false
	trueVal := true
	wl := []string{"deepseek-chat", "gpt-4.1-mini"}
	if _, _, err := svc.Providers().UpdateModels("prov-disabled", ProviderModelsUpdateInput{
		TextEnabled: &falseVal,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Providers().UpdateModels("prov-whitelist", ProviderModelsUpdateInput{
		TextEnabled:       &trueVal,
		EnabledTextModels: &wl,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. All providers: disabled skipped (0 hits), whitelist local 0ms (0 hits), auto fetches upstream (1 hit).
	res, err := svc.ListTextModels(context.Background(), "")
	if err != nil {
		t.Fatalf("ListTextModels all err = %v", err)
	}
	if len(res.Groups) != 2 {
		t.Fatalf("expected 2 enabled groups, got %d: %+v", len(res.Groups), res.Groups)
	}
	if disabledHits.Load() != 0 {
		t.Fatalf("disabled provider should not receive upstream calls, got %d", disabledHits.Load())
	}
	if whitelistHits.Load() != 0 {
		t.Fatalf("whitelist provider should not receive upstream calls, got %d", whitelistHits.Load())
	}
	if autoHits.Load() != 1 {
		t.Fatalf("auto provider expected 1 upstream call, got %d", autoHits.Load())
	}

	var wlGroup, autoGroup TextModelGroup
	for _, g := range res.Groups {
		if g.ProviderID == "prov-whitelist" {
			wlGroup = g
		} else if g.ProviderID == "prov-auto" {
			autoGroup = g
		}
	}
	if !wlGroup.OK || !wlGroup.TextEnabled || len(wlGroup.Models) != 2 || wlGroup.Models[0].ID != "deepseek-chat" || wlGroup.Models[1].ID != "gpt-4.1-mini" {
		t.Fatalf("unexpected whitelist group: %+v", wlGroup)
	}
	if !autoGroup.OK || !autoGroup.TextEnabled || len(autoGroup.Models) != 1 || autoGroup.Models[0].ID != "gpt-4.1-mini" {
		t.Fatalf("unexpected auto group: %+v", autoGroup)
	}

	// 2. Explicit disabled providerId returns ok=true, models=[], textEnabled=false without calling upstream.
	singleDisabled, err := svc.ListTextModels(context.Background(), "prov-disabled")
	if err != nil {
		t.Fatalf("ListTextModels(prov-disabled) err = %v", err)
	}
	if len(singleDisabled.Groups) != 1 || !singleDisabled.Groups[0].OK || singleDisabled.Groups[0].TextEnabled || len(singleDisabled.Groups[0].Models) != 0 {
		t.Fatalf("unexpected disabled single group: %+v", singleDisabled)
	}
	if disabledHits.Load() != 0 {
		t.Fatalf("explicit disabled provider should not call upstream, got %d", disabledHits.Load())
	}

	// 3. PrepareTextPolish rejects disabled text provider with clear Chinese error.
	_, polishErr := svc.PrepareTextPolish(TextPolishRequest{
		ProviderID:  "prov-disabled",
		Model:       "gpt-4.1-mini",
		Instruction: "test",
	})
	if !errors.Is(polishErr, ErrValidation) || !strings.Contains(polishErr.Error(), "服务商「Disabled Text」已关闭文本模型，请先在服务商设置中启用") {
		t.Fatalf("expected disabled text provider validation error, got %v", polishErr)
	}
}

func TestListModelsEnablementWhitelistAndDegradation(t *testing.T) {
	var hits atomic.Int32
	var shouldFail atomic.Bool

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if shouldFail.Load() {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream down"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "gpt-image-2"},
				{"id": "gpt-image-2.6-flare"},
				{"id": "flux-2-custom-upstream"},
				{"id": "gpt-5.4"},
			},
		})
	}))
	defer upstream.Close()

	svc := NewService(t.TempDir(), upstream.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "img-prov",
		Name:       "Image Prov",
		BaseURL:    upstream.URL + "/v1",
		APIKey:     "sk-img-secret-1234",
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Auto-discovery mode: ImageEnabled=true + auto + discovered image models.
	autoRes, err := svc.ListModels(context.Background(), "img-prov", 5*time.Second)
	if err != nil {
		t.Fatalf("ListModels auto err = %v", err)
	}
	if !autoRes.ImageEnabled || len(autoRes.Models) != 3 || autoRes.Models[0].ID != "auto" {
		t.Fatalf("unexpected auto ListModels: %+v", autoRes)
	}

	// 2. ImageEnabled=false: returns ImageEnabled=false, empty models, 0 upstream hits.
	hits.Store(0)
	falseVal := false
	if _, _, err := svc.Providers().UpdateModels("img-prov", ProviderModelsUpdateInput{
		ImageEnabled: &falseVal,
	}); err != nil {
		t.Fatal(err)
	}
	offRes, err := svc.ListModels(context.Background(), "img-prov", 5*time.Second)
	if err != nil {
		t.Fatalf("ListModels disabled err = %v", err)
	}
	if offRes.ImageEnabled || len(offRes.Models) != 0 || hits.Load() != 0 {
		t.Fatalf("expected disabled empty models with 0 hits, got %+v hits=%d", offRes, hits.Load())
	}

	// 3. Empty whitelist []: returns [auto] with ImageEnabled=true and 0 upstream hits.
	trueVal := true
	emptyWL := []string{}
	if _, _, err := svc.Providers().UpdateModels("img-prov", ProviderModelsUpdateInput{
		ImageEnabled:       &trueVal,
		EnabledImageModels: &emptyWL,
	}); err != nil {
		t.Fatal(err)
	}
	emptyRes, err := svc.ListModels(context.Background(), "img-prov", 5*time.Second)
	if err != nil {
		t.Fatalf("ListModels empty whitelist err = %v", err)
	}
	if !emptyRes.ImageEnabled || len(emptyRes.Models) != 1 || emptyRes.Models[0].ID != "auto" || hits.Load() != 0 {
		t.Fatalf("expected [auto] with 0 hits, got %+v hits=%d", emptyRes, hits.Load())
	}

	// 4. Non-empty whitelist with upstream success: preserves auto + order, enriches known model,
	//    marks both missing custom models and upstream models lacking declared image capabilities as unverified.
	wl := []string{"custom-img-model", "flux-2-custom-upstream", "gpt-image-2"}
	if _, _, err := svc.Providers().UpdateModels("img-prov", ProviderModelsUpdateInput{
		ImageEnabled:       &trueVal,
		EnabledImageModels: &wl,
	}); err != nil {
		t.Fatal(err)
	}
	wlRes, err := svc.ListModels(context.Background(), "img-prov", 5*time.Second)
	if err != nil {
		t.Fatalf("ListModels whitelist err = %v", err)
	}
	if !wlRes.ImageEnabled || len(wlRes.Models) != 4 {
		t.Fatalf("expected 4 models ([auto, custom, flux-2-custom-upstream, gpt-image-2]), got %+v", wlRes)
	}
	if wlRes.Models[0].ID != "auto" ||
		wlRes.Models[1].ID != "custom-img-model" || wlRes.Models[1].Verification != "unverified" ||
		wlRes.Models[2].ID != "flux-2-custom-upstream" || wlRes.Models[2].Verification != "unverified" || wlRes.Models[2].DeclaredCapabilities != nil ||
		wlRes.Models[3].ID != "gpt-image-2" || wlRes.Models[3].DeclaredCapabilities == nil {
		t.Fatalf("unexpected whitelist model details: %+v", wlRes.Models)
	}

	// 5. Non-empty whitelist with upstream failure: degrades to local whitelist construction.
	shouldFail.Store(true)
	degradedRes, err := svc.ListModels(context.Background(), "img-prov", 5*time.Second)
	if err != nil {
		t.Fatalf("ListModels whitelist degraded err = %v", err)
	}
	if !degradedRes.ImageEnabled || len(degradedRes.Models) != 4 || degradedRes.Models[0].ID != "auto" || degradedRes.Models[1].ID != "custom-img-model" || degradedRes.Models[2].ID != "flux-2-custom-upstream" || degradedRes.Models[3].ID != "gpt-image-2" || degradedRes.Models[3].Verification != "unverified" {
		t.Fatalf("unexpected degraded whitelist result: %+v", degradedRes)
	}
}

func TestGetProviderModelsSuccessAndUpstreamFailure(t *testing.T) {
	const secret = "sk-provider-models-secret-8888"
	var failUpstream atomic.Bool

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failUpstream.Load() {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{"message": "bad auth: " + r.Header.Get("Authorization")},
			})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "gpt-image-2"},
				{"id": "gpt-4.1-mini"},
				{"id": "text-embedding-3-small"},
			},
		})
	}))
	defer upstream.Close()

	appDir := t.TempDir()
	svc := NewService(appDir, upstream.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "prov-a",
		Name:       "Provider A",
		BaseURL:    upstream.URL + "/v1",
		APIKey:     secret,
	}); err != nil {
		t.Fatal(err)
	}
	imgWL := []string{"gpt-image-2"}
	if _, _, err := svc.Providers().UpdateModels("prov-a", ProviderModelsUpdateInput{
		EnabledImageModels: &imgWL,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Success snapshot.
	snap, err := svc.GetProviderModels(context.Background(), "prov-a", 5*time.Second)
	if err != nil {
		t.Fatalf("GetProviderModels err = %v", err)
	}
	if !snap.FetchOK || snap.FetchError != "" || snap.ProviderID != "prov-a" || snap.ProviderName != "Provider A" || !snap.ImageEnabled || !snap.TextEnabled {
		t.Fatalf("unexpected snapshot metadata: %+v", snap)
	}
	if snap.EnabledImageModels == nil || len(*snap.EnabledImageModels) != 1 || (*snap.EnabledImageModels)[0] != "gpt-image-2" || snap.EnabledTextModels != nil {
		t.Fatalf("unexpected saved whitelists in snapshot: img=%v txt=%v", snap.EnabledImageModels, snap.EnabledTextModels)
	}
	if len(snap.DiscoveredImageModels) != 1 || snap.DiscoveredImageModels[0].ID != "gpt-image-2" || snap.DiscoveredImageModels[0].Label != "gpt-image-2" {
		t.Fatalf("unexpected discovered image models: %+v", snap.DiscoveredImageModels)
	}
	if len(snap.DiscoveredTextModels) != 1 || snap.DiscoveredTextModels[0].ID != "gpt-4.1-mini" {
		t.Fatalf("unexpected discovered text models: %+v", snap.DiscoveredTextModels)
	}
	if snap.TotalDiscovered != 3 {
		t.Fatalf("expected TotalDiscovered=3, got %d", snap.TotalDiscovered)
	}

	// 2. Upstream failure still returns nil error with FetchOK=false, redacted FetchError, and local config intact.
	failUpstream.Store(true)
	failSnap, err := svc.GetProviderModels(context.Background(), "prov-a", 5*time.Second)
	if err != nil {
		t.Fatalf("GetProviderModels should degrade on upstream error, got err=%v", err)
	}
	if failSnap.FetchOK || failSnap.FetchError == "" {
		t.Fatalf("expected FetchOK=false with error, got %+v", failSnap)
	}
	if strings.Contains(failSnap.FetchError, secret) {
		t.Fatalf("secret leaked in FetchError: %q", failSnap.FetchError)
	}
	if failSnap.EnabledImageModels == nil || len(*failSnap.EnabledImageModels) != 1 {
		t.Fatalf("expected local whitelist preserved on upstream failure: %+v", failSnap)
	}

	// 3. Not found & corrupted config errors.
	if _, err := svc.GetProviderModels(context.Background(), "missing", 5*time.Second); !errors.Is(err, ErrProviderNotFound) {
		t.Fatalf("expected ErrProviderNotFound, got %v", err)
	}
	if err := os.WriteFile(filepath.Join(appDir, ProvidersFileName), []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.GetProviderModels(context.Background(), "prov-a", 5*time.Second); !errors.Is(err, ErrConfigCorrupted) {
		t.Fatalf("expected ErrConfigCorrupted, got %v", err)
	}
}

package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/lingshu"
	"infinite-canvas/backend/internal/workspace"
	"infinite-canvas/backend/internal/workspacesettings"
)

type parsedSSEEvent struct {
	Event string
	Data  string
}

func parseSSEBody(raw string) []parsedSSEEvent {
	var events []parsedSSEEvent
	blocks := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n\n")
	for _, block := range blocks {
		block = strings.TrimSpace(block)
		if block == "" {
			continue
		}
		var ev parsedSSEEvent
		var dataLines []string
		for _, line := range strings.Split(block, "\n") {
			if strings.HasPrefix(line, "event:") {
				ev.Event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
		ev.Data = strings.Join(dataLines, "\n")
		if ev.Event != "" || ev.Data != "" {
			events = append(events, ev)
		}
	}
	return events
}

func TestWorkspaceLingshuTextModelsAndPolishEndpoints(t *testing.T) {
	const (
		secretA = "sk-handler-text-secret-aaaa-1111"
		secretB = "sk-handler-text-secret-bbbb-2222"
	)

	polishMode := "sse"
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("Authorization") == "Bearer "+secretA {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"object": "list",
					"data": []map[string]any{
						{"id": "gpt-4.1-mini"},
						{"id": "gpt-image-2"},
						{"id": "whisper-1"},
					},
				})
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{"message": "bad token " + r.Header.Get("Authorization")},
			})
			return

		case "/v1/chat/completions":
			switch polishMode {
			case "sse":
				w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
				flusher, _ := w.(http.Flusher)
				_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-4.1-mini\",\"choices\":[{\"delta\":{\"content\":\"Cinematic \"}}]}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-4.1-mini\",\"choices\":[{\"delta\":{\"content\":\"orange cat\"}}]}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-4.1-mini\",\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":4,\"total_tokens\":16}}\n\n")
				_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
				if flusher != nil {
					flusher.Flush()
				}
			case "json-fallback":
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"model": "gpt-4.1-mini",
					"choices": []map[string]any{
						{"message": map[string]any{"content": "Fallback polished prompt"}},
					},
				})
			case "error":
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"error": map[string]any{"message": "unauthorized key: " + r.Header.Get("Authorization")},
				})
			}
			return
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockUpstream.Close()

	env := newAssistantTestEnv(t, nil)
	lsSvc := lingshu.NewService(env.service.DataDir(), mockUpstream.Client().Transport)
	env.service.SetLingshuService(lsSvc)
	env.router.Use(WorkspaceMiddleware(workspace.Context{ID: "local", DataDir: env.service.DataDir()}))
	wsSvc := workspacesettings.NewService(env.service.DataDir())

	api := env.router.Group("/api")
	api.Use(SupportTracingMiddleware(env.service))
	RegisterWorkspaceSettingsRoutes(
		api,
		env.service,
		env.service,
		env.service.CanvasService(),
		wsSvc,
		true,
	)

	// Seed two providers (A succeeds, B fails with 401 echoing secretB)
	if _, _, err := lsSvc.Providers().Create(lingshu.ProviderInput{
		ProviderID: "prov-a",
		Name:       "Provider A",
		BaseURL:    mockUpstream.URL + "/v1",
		APIKey:     secretA,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := lsSvc.Providers().Create(lingshu.ProviderInput{
		ProviderID: "prov-b",
		Name:       "Provider B",
		BaseURL:    mockUpstream.URL + "/v1",
		APIKey:     secretB,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. GET /workspace/lingshu/text-models -> multi-provider grouped response, zero secret leakage
	tmRec := env.call(t, http.MethodGet, "/workspace/lingshu/text-models", "")
	if tmRec.Code != http.StatusOK {
		t.Fatalf("GET /text-models status=%d body=%s", tmRec.Code, tmRec.Body.String())
	}
	if tmRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("expected Cache-Control private, no-store, got %q", tmRec.Header().Get("Cache-Control"))
	}
	if strings.Contains(tmRec.Body.String(), secretA) || strings.Contains(tmRec.Body.String(), secretB) {
		t.Fatalf("secret leaked in GET /text-models: %s", tmRec.Body.String())
	}
	tmData := decodeEnvelope(t, tmRec)
	if tmData["activeProviderId"] != "prov-a" {
		t.Fatalf("unexpected activeProviderId: %#v", tmData)
	}
	groups := tmData["groups"].([]any)
	if len(groups) != 2 {
		t.Fatalf("expected 2 groups, got %d: %#v", len(groups), groups)
	}
	g0 := groups[0].(map[string]any)
	g1 := groups[1].(map[string]any)
	if g0["providerId"] != "prov-a" || g0["ok"] != true || g0["totalDiscovered"] != float64(3) || g0["filteredCount"] != float64(2) {
		t.Fatalf("unexpected group 0: %#v", g0)
	}
	if g1["providerId"] != "prov-b" || g1["ok"] != false || g1["error"] == "" {
		t.Fatalf("unexpected group 1: %#v", g1)
	}

	// 2. External client blocked with 403 on new routes
	extReq := httptest.NewRequest(http.MethodGet, "/api/workspace/lingshu/text-models", nil)
	extReq.RemoteAddr = "127.0.0.1:43210"
	extReq.Header.Set("X-Beeftv-Client", "external-agent")
	extRec := httptest.NewRecorder()
	env.router.ServeHTTP(extRec, extReq)
	if extRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for external client on /text-models, got %d", extRec.Code)
	}

	// 3. POST /workspace/lingshu/text/polish -> SSE delta + done with usage
	polishBody, _ := json.Marshal(map[string]any{
		"providerId":  "prov-a",
		"model":       "gpt-4.1-mini",
		"mode":        "polish",
		"currentText": "一只橘猫",
		"instruction": "转英文",
	})
	sseRec := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", string(polishBody))
	if sseRec.Code != http.StatusOK {
		t.Fatalf("POST /text/polish status=%d body=%s", sseRec.Code, sseRec.Body.String())
	}
	if !strings.HasPrefix(sseRec.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("expected text/event-stream, got %q", sseRec.Header().Get("Content-Type"))
	}
	if sseRec.Header().Get("Cache-Control") != "no-cache, no-store" {
		t.Fatalf("expected Cache-Control no-cache, no-store, got %q", sseRec.Header().Get("Cache-Control"))
	}
	events := parseSSEBody(sseRec.Body.String())
	if len(events) != 3 || events[0].Event != "delta" || events[1].Event != "delta" || events[2].Event != "done" {
		t.Fatalf("unexpected SSE events: %+v (raw=%s)", events, sseRec.Body.String())
	}
	var donePayload map[string]any
	if err := json.Unmarshal([]byte(events[2].Data), &donePayload); err != nil {
		t.Fatalf("invalid done JSON: %v", err)
	}
	if donePayload["text"] != "Cinematic orange cat" || donePayload["providerId"] != "prov-a" || donePayload["model"] != "gpt-4.1-mini" {
		t.Fatalf("unexpected done payload: %#v", donePayload)
	}
	usageMap := donePayload["usage"].(map[string]any)
	if usageMap["totalTokens"] != float64(16) {
		t.Fatalf("unexpected usage in done event: %#v", usageMap)
	}

	// 4. Non-stream JSON fallback through SSE endpoint
	polishMode = "json-fallback"
	fbRec := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", string(polishBody))
	if fbRec.Code != http.StatusOK {
		t.Fatalf("POST /text/polish fallback status=%d body=%s", fbRec.Code, fbRec.Body.String())
	}
	fbEvents := parseSSEBody(fbRec.Body.String())
	if len(fbEvents) != 2 || fbEvents[0].Event != "delta" || fbEvents[1].Event != "done" {
		t.Fatalf("unexpected fallback SSE events: %+v", fbEvents)
	}

	// 5. Upstream error emits redacted SSE `error` event with zero secret leakage
	polishMode = "error"
	errRec := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", string(polishBody))
	if errRec.Code != http.StatusOK {
		t.Fatalf("expected SSE 200 with error event, got %d body=%s", errRec.Code, errRec.Body.String())
	}
	if strings.Contains(errRec.Body.String(), secretA) {
		t.Fatalf("secretA leaked in SSE error event: %s", errRec.Body.String())
	}
	errEvents := parseSSEBody(errRec.Body.String())
	if len(errEvents) != 1 || errEvents[0].Event != "error" || !strings.Contains(errEvents[0].Data, "[REDACTED]") {
		t.Fatalf("expected single redacted error event, got %+v", errEvents)
	}

	// 6. Pre-stream JSON error responses: 400 (missing model / instruction / too long), 404 (unknown provider)
	bad400MissingModel := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", `{"instruction":"hi"}`)
	if bad400MissingModel.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for missing model, got %d %s", bad400MissingModel.Code, bad400MissingModel.Body.String())
	}
	bad400MissingInst := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", `{"model":"gpt-4.1-mini"}`)
	if bad400MissingInst.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for missing instruction, got %d %s", bad400MissingInst.Code, bad400MissingInst.Body.String())
	}
	notFound404 := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", `{"providerId":"does-not-exist","model":"gpt-4.1-mini","instruction":"hi"}`)
	if notFound404.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown providerId, got %d %s", notFound404.Code, notFound404.Body.String())
	}

	// 7. SupportTracingMiddleware MUST NOT record events for /text-models or /text/polish
	if env.service.SupportTrace() != nil {
		snap, err := env.service.SupportTrace().Snapshot("local", time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
		if err == nil && len(snap.Events) > 0 {
			t.Fatalf("expected 0 support trace events for lingshu text routes, got %d: %+v", len(snap.Events), snap.Events)
		}
	}

	// 8. Corrupted lingshu-providers.json -> 409 Conflict for both endpoints
	cfgFile := filepath.Join(env.service.DataDir(), lingshu.ProvidersFileName)
	if err := os.WriteFile(cfgFile, []byte("{ broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	corruptModels := env.call(t, http.MethodGet, "/workspace/lingshu/text-models", "")
	if corruptModels.Code != http.StatusConflict {
		t.Fatalf("expected 409 for GET /text-models on corrupted JSON, got %d %s", corruptModels.Code, corruptModels.Body.String())
	}
	corruptPolish := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", string(polishBody))
	if corruptPolish.Code != http.StatusConflict {
		t.Fatalf("expected 409 for POST /text/polish on corrupted JSON, got %d %s", corruptPolish.Code, corruptPolish.Body.String())
	}
}

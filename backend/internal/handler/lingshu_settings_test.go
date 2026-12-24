package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/lingshu"
	"infinite-canvas/backend/internal/workspace"
	"infinite-canvas/backend/internal/workspacesettings"
)

func TestWorkspaceLingshuProviderCRUDTestSecretAndSecurityGuards(t *testing.T) {
	const secret1 = "sk-handler-test-secret-0600-aaaa"
	const secret2 = "sk-handler-second-secret-bbbb"

	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		auth := r.Header.Get("Authorization")
		if auth != "Bearer "+secret1 && auth != "Bearer "+secret2 {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{"message": "bad key: " + auth},
			})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "gpt-5.4"},
				{"id": "gpt-image-2.6-flare"},
				{"id": "gpt-image-2"},
			},
		})
	}))
	defer mockUpstream.Close()

	env := newAssistantTestEnv(t, nil)
	env.service.SetLingshuService(lingshu.NewService(env.service.DataDir(), mockUpstream.Client().Transport))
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

	// 0. Deprecated POST /workspace/lingshu/check MUST be removed (404).
	checkRec := env.call(t, http.MethodPost, "/workspace/lingshu/check", `{}`)
	if checkRec.Code != http.StatusNotFound {
		t.Fatalf("expected removed /workspace/lingshu/check to return 404, got %d", checkRec.Code)
	}

	// 1. Fresh status returns ready=false, empty providers, private no-store header.
	statusRec := env.call(t, http.MethodGet, "/workspace/lingshu/status", "")
	if statusRec.Code != http.StatusOK {
		t.Fatalf("GET /workspace/lingshu/status status=%d body=%s", statusRec.Code, statusRec.Body.String())
	}
	if statusRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("expected Cache-Control: private, no-store, got %q", statusRec.Header().Get("Cache-Control"))
	}
	statusData := decodeEnvelope(t, statusRec)
	if statusData["ready"] != false || statusData["activeProviderId"] != "" {
		t.Fatalf("unexpected initial status: %#v", statusData)
	}

	// 2. Test unsaved draft BEFORE saving -> returns ok=true with filtered image models and zero secret.
	draftBody, _ := json.Marshal(map[string]any{
		"baseUrl": mockUpstream.URL + "/v1",
		"apiKey":  secret1,
	})
	testDraftRec := env.call(t, http.MethodPost, "/workspace/lingshu/providers/test", string(draftBody))
	if testDraftRec.Code != http.StatusOK {
		t.Fatalf("POST /providers/test draft status=%d body=%s", testDraftRec.Code, testDraftRec.Body.String())
	}
	if strings.Contains(testDraftRec.Body.String(), secret1) {
		t.Fatalf("secret leaked in draft test response: %s", testDraftRec.Body.String())
	}
	draftRes := decodeEnvelope(t, testDraftRec)
	if draftRes["ok"] != true || draftRes["totalDiscovered"] != float64(3) || draftRes["filteredCount"] != float64(1) {
		t.Fatalf("unexpected draft test result: %#v", draftRes)
	}
	if models, ok := draftRes["models"].([]any); !ok || len(models) != 2 {
		t.Fatalf("expected 2 discovered image models, got %#v", draftRes["models"])
	}

	// 3. Create first provider -> auto-activates, emits settings.updated SSE, writes 0600 file, zero secret in response.
	events, unsub := wsSvc.Subscribe()
	defer unsub()

	create1Body, _ := json.Marshal(map[string]any{
		"name":    "Maitang Primary",
		"adapter": "openai",
		"baseUrl": mockUpstream.URL + "/v1",
		"apiKey":  secret1,
	})
	create1Rec := env.call(t, http.MethodPost, "/workspace/lingshu/providers", string(create1Body))
	if create1Rec.Code != http.StatusOK {
		t.Fatalf("POST /providers status=%d body=%s", create1Rec.Code, create1Rec.Body.String())
	}
	if create1Rec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("missing no-store header on POST /providers")
	}
	if strings.Contains(create1Rec.Body.String(), secret1) {
		t.Fatalf("secret leaked in POST /providers response: %s", create1Rec.Body.String())
	}
	create1Data := decodeEnvelope(t, create1Rec)
	if create1Data["activeProviderId"] != "maitang-primary" {
		t.Fatalf("expected auto-activated maitang-primary, got %#v", create1Data)
	}
	select {
	case ev := <-events:
		if ev.Kind != "settings.updated" {
			t.Fatalf("expected settings.updated SSE, got %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for settings.updated after POST /providers")
	}

	if runtime.GOOS != "windows" {
		cfgFile := filepath.Join(env.service.DataDir(), lingshu.ProvidersFileName)
		info, err := os.Stat(cfgFile)
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("expected %s mode 0600, got info=%v err=%v", cfgFile, info, err)
		}
	}

	// 4. GET /workspace/settings embeds ready lingshu status with zero plaintext key.
	wsRec := env.call(t, http.MethodGet, "/workspace/settings", "")
	if wsRec.Code != http.StatusOK || strings.Contains(wsRec.Body.String(), secret1) {
		t.Fatalf("GET /workspace/settings failed or leaked secret: code=%d body=%s", wsRec.Code, wsRec.Body.String())
	}
	wsData := decodeEnvelope(t, wsRec)
	lingshuSnap := wsData["lingshu"].(map[string]any)
	if lingshuSnap["ready"] != true || lingshuSnap["activeProviderId"] != "maitang-primary" {
		t.Fatalf("unexpected settings.lingshu snapshot: %#v", lingshuSnap)
	}

	// 5. GET /workspace/lingshu/providers/:id/secret reveals plaintext ONLY on loopback owner request + no-store.
	secRec := env.call(t, http.MethodGet, "/workspace/lingshu/providers/maitang-primary/secret", "")
	if secRec.Code != http.StatusOK {
		t.Fatalf("GET /secret status=%d body=%s", secRec.Code, secRec.Body.String())
	}
	if secRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("missing no-store header on GET /secret")
	}
	secData := decodeEnvelope(t, secRec)
	if secData["providerId"] != "maitang-primary" || secData["apiKey"] != secret1 {
		t.Fatalf("unexpected secret payload: %#v", secData)
	}

	// External client header MUST be blocked on /secret and /providers with 403.
	extReq := httptest.NewRequest(http.MethodGet, "/api/workspace/lingshu/providers/maitang-primary/secret", nil)
	extReq.RemoteAddr = "127.0.0.1:43210"
	extReq.Header.Set("X-Beeftv-Client", "external-agent")
	extRec := httptest.NewRecorder()
	env.router.ServeHTTP(extRec, extReq)
	if extRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for external client on /secret, got %d", extRec.Code)
	}

	// Non-loopback remote address MUST be blocked with 403.
	remoteReq := httptest.NewRequest(http.MethodGet, "/api/workspace/lingshu/providers/maitang-primary/secret", nil)
	remoteReq.RemoteAddr = "192.168.1.99:43210"
	remoteRec := httptest.NewRecorder()
	env.router.ServeHTTP(remoteRec, remoteReq)
	if remoteRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-loopback on /secret, got %d", remoteRec.Code)
	}

	// 6. Test edit-mode draft reusing saved key when apiKey omitted.
	reuseTestBody, _ := json.Marshal(map[string]any{
		"providerId": "maitang-primary",
		"baseUrl":    mockUpstream.URL + "/v1",
	})
	reuseTestRec := env.call(t, http.MethodPost, "/workspace/lingshu/providers/test", string(reuseTestBody))
	if reuseTestRec.Code != http.StatusOK || decodeEnvelope(t, reuseTestRec)["ok"] != true {
		t.Fatalf("edit-mode test reusing saved key failed: code=%d body=%s", reuseTestRec.Code, reuseTestRec.Body.String())
	}

	// 7. Update without apiKey preserves stored secret; create second & activate & delete.
	updBody, _ := json.Marshal(map[string]any{
		"name":    "Maitang Renamed",
		"adapter": "openai",
		"baseUrl": mockUpstream.URL + "/v1",
	})
	updRec := env.call(t, http.MethodPut, "/workspace/lingshu/providers/maitang-primary", string(updBody))
	if updRec.Code != http.StatusOK || strings.Contains(updRec.Body.String(), secret1) {
		t.Fatalf("PUT /providers/:id failed or leaked: code=%d body=%s", updRec.Code, updRec.Body.String())
	}
	if gotSec := decodeEnvelope(t, env.call(t, http.MethodGet, "/workspace/lingshu/providers/maitang-primary/secret", ""))["apiKey"]; gotSec != secret1 {
		t.Fatalf("expected secret1 preserved after PUT without apiKey, got %v", gotSec)
	}

	create2Body, _ := json.Marshal(map[string]any{
		"providerId": "backup",
		"name":       "Backup",
		"baseUrl":    mockUpstream.URL + "/v1",
		"apiKey":     secret2,
	})
	if c2 := env.call(t, http.MethodPost, "/workspace/lingshu/providers", string(create2Body)); c2.Code != http.StatusOK {
		t.Fatalf("POST /providers(2) failed: %d %s", c2.Code, c2.Body.String())
	}
	actRec := env.call(t, http.MethodPost, "/workspace/lingshu/providers/backup/activate", "")
	if actRec.Code != http.StatusOK || decodeEnvelope(t, actRec)["activeProviderId"] != "backup" {
		t.Fatalf("POST /activate failed: %d %s", actRec.Code, actRec.Body.String())
	}
	delRec := env.call(t, http.MethodDelete, "/workspace/lingshu/providers/backup", "")
	if delRec.Code != http.StatusOK || decodeEnvelope(t, delRec)["activeProviderId"] != "maitang-primary" {
		t.Fatalf("DELETE active provider failed fallback: %d %s", delRec.Code, delRec.Body.String())
	}

	// 8. Verify SupportTracingMiddleware recorded ZERO traces for /workspace/lingshu/providers*.
	if env.service.SupportTrace() != nil {
		snap, err := env.service.SupportTrace().Snapshot("local", time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
		if err == nil && len(snap.Events) > 0 {
			for _, ev := range snap.Events {
				rawEv, _ := json.Marshal(ev)
				if strings.Contains(string(rawEv), secret1) || strings.Contains(string(rawEv), secret2) {
					t.Fatalf("secret found in support trace: %s", string(rawEv))
				}
			}
			t.Fatalf("expected 0 support trace events for skipped /workspace/lingshu/providers routes, got %d: %+v", len(snap.Events), snap.Events)
		}
	}

	// 9. Corrupted config file -> status returns 200 ready=false; writes return 409 Conflict without overwriting.
	cfgFile := filepath.Join(env.service.DataDir(), lingshu.ProvidersFileName)
	if err := os.WriteFile(cfgFile, []byte("{ broken json"), 0o600); err != nil {
		t.Fatal(err)
	}
	corruptStatus := env.call(t, http.MethodGet, "/workspace/lingshu/status", "")
	if corruptStatus.Code != http.StatusOK || decodeEnvelope(t, corruptStatus)["ready"] != false {
		t.Fatalf("expected 200 ready=false for broken JSON, got %d %s", corruptStatus.Code, corruptStatus.Body.String())
	}
	corruptWrite := env.call(t, http.MethodPost, "/workspace/lingshu/providers", string(create1Body))
	if corruptWrite.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict writing over corrupted JSON, got %d %s", corruptWrite.Code, corruptWrite.Body.String())
	}
}

func TestWorkspaceLingshuProviderModelsRoutes(t *testing.T) {
	const secret = "sk-provider-models-handler-secret-9999"
	var failUpstream atomic.Bool

	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		if failUpstream.Load() {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{"message": "bad key: " + r.Header.Get("Authorization")},
			})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "gpt-image-2"},
				{"id": "gpt-image-2.6-flare"},
				{"id": "gpt-4.1-mini"},
				{"id": "deepseek-chat"},
			},
		})
	}))
	defer mockUpstream.Close()

	env := newAssistantTestEnv(t, nil)
	env.service.SetLingshuService(lingshu.NewService(env.service.DataDir(), mockUpstream.Client().Transport))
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

	createBody, _ := json.Marshal(map[string]any{
		"providerId": "maitang",
		"name":       "麦糖中转",
		"adapter":    "openai",
		"baseUrl":    mockUpstream.URL + "/v1",
		"apiKey":     secret,
	})
	if rec := env.call(t, http.MethodPost, "/workspace/lingshu/providers", string(createBody)); rec.Code != http.StatusOK {
		t.Fatalf("create provider failed: %d %s", rec.Code, rec.Body.String())
	}

	// 1. GET /workspace/lingshu/providers/:id/models returns discovered models + local defaults + no-store + zero secret.
	getRec := env.call(t, http.MethodGet, "/workspace/lingshu/providers/maitang/models", "")
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /models status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	if getRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("missing no-store header on GET /providers/:id/models: %q", getRec.Header().Get("Cache-Control"))
	}
	if strings.Contains(getRec.Body.String(), secret) {
		t.Fatalf("secret leaked in GET /providers/:id/models: %s", getRec.Body.String())
	}
	snap := decodeEnvelope(t, getRec)
	if snap["providerId"] != "maitang" || snap["fetchOk"] != true || snap["imageEnabled"] != true || snap["textEnabled"] != true {
		t.Fatalf("unexpected GET /providers/:id/models payload: %#v", snap)
	}
	if snap["enabledImageModels"] != nil || snap["enabledTextModels"] != nil {
		t.Fatalf("expected nil whitelists initially, got img=%#v txt=%#v", snap["enabledImageModels"], snap["enabledTextModels"])
	}

	// 2. Security guards: external client & non-loopback blocked with 403 on both GET and PUT.
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		extReq := httptest.NewRequest(method, "/api/workspace/lingshu/providers/maitang/models", strings.NewReader(`{}`))
		extReq.RemoteAddr = "127.0.0.1:43210"
		extReq.Header.Set("X-Beeftv-Client", "external-agent")
		extRec := httptest.NewRecorder()
		env.router.ServeHTTP(extRec, extReq)
		if extRec.Code != http.StatusForbidden {
			t.Fatalf("%s external client expected 403, got %d", method, extRec.Code)
		}

		remReq := httptest.NewRequest(method, "/api/workspace/lingshu/providers/maitang/models", strings.NewReader(`{}`))
		remReq.RemoteAddr = "10.0.0.5:43210"
		remRec := httptest.NewRecorder()
		env.router.ServeHTTP(remRec, remReq)
		if remRec.Code != http.StatusForbidden {
			t.Fatalf("%s non-loopback expected 403, got %d", method, remRec.Code)
		}
	}

	// 3. PUT /workspace/lingshu/providers/:id/models saves config, emits settings.updated SSE, zero secret, no-store.
	events, unsub := wsSvc.Subscribe()
	defer unsub()

	putBody := `{"imageEnabled":true,"textEnabled":false,"enabledImageModels":["gpt-image-2","custom-img"],"enabledTextModels":["deepseek-chat"]}`
	putRec := env.call(t, http.MethodPut, "/workspace/lingshu/providers/maitang/models", putBody)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /providers/:id/models status=%d body=%s", putRec.Code, putRec.Body.String())
	}
	if putRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("missing no-store header on PUT /providers/:id/models")
	}
	if strings.Contains(putRec.Body.String(), secret) {
		t.Fatalf("secret leaked in PUT /providers/:id/models: %s", putRec.Body.String())
	}
	putData := decodeEnvelope(t, putRec)
	prov := putData["provider"].(map[string]any)
	if prov["imageEnabled"] != true || prov["textEnabled"] != false {
		t.Fatalf("unexpected provider summary after PUT: %#v", prov)
	}
	select {
	case ev := <-events:
		if ev.Kind != "settings.updated" {
			t.Fatalf("expected settings.updated SSE, got %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for settings.updated after PUT /providers/:id/models")
	}

	// 4. Downstream consumers reflect the saved switches & whitelists:
	//    - GET /workspace/lingshu/models returns auto + whitelist
	modelsRec := env.call(t, http.MethodGet, "/workspace/lingshu/models?providerId=maitang", "")
	if modelsRec.Code != http.StatusOK {
		t.Fatalf("GET /workspace/lingshu/models status=%d body=%s", modelsRec.Code, modelsRec.Body.String())
	}
	modelsData := decodeEnvelope(t, modelsRec)
	if modelsData["imageEnabled"] != true {
		t.Fatalf("expected imageEnabled=true, got %#v", modelsData)
	}
	if items, ok := modelsData["models"].([]any); !ok || len(items) != 3 {
		t.Fatalf("expected 3 models ([auto, gpt-image-2, custom-img]), got %#v", modelsData["models"])
	}

	//    - GET /workspace/lingshu/text-models skips disabled provider when no providerId specified
	textAllRec := env.call(t, http.MethodGet, "/workspace/lingshu/text-models", "")
	if textAllRec.Code != http.StatusOK {
		t.Fatalf("GET /workspace/lingshu/text-models status=%d body=%s", textAllRec.Code, textAllRec.Body.String())
	}
	if groups, ok := decodeEnvelope(t, textAllRec)["groups"].([]any); !ok || len(groups) != 0 {
		t.Fatalf("expected disabled text provider skipped in all groups, got %#v", groups)
	}

	//    - POST /workspace/lingshu/text/polish returns 400 with Chinese message when text disabled
	polishRec := env.call(t, http.MethodPost, "/workspace/lingshu/text/polish", `{"providerId":"maitang","model":"deepseek-chat","instruction":"画一只猫"}`)
	if polishRec.Code != http.StatusBadRequest || !strings.Contains(polishRec.Body.String(), "服务商「麦糖中转」已关闭文本模型，请先在服务商设置中启用") {
		t.Fatalf("expected 400 disabled text provider error, got %d %s", polishRec.Code, polishRec.Body.String())
	}

	// 5. Validation error on PUT (reserved word auto) -> 400; missing provider -> 404.
	if badPut := env.call(t, http.MethodPut, "/workspace/lingshu/providers/maitang/models", `{"enabledImageModels":["auto"]}`); badPut.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for reserved auto model, got %d %s", badPut.Code, badPut.Body.String())
	}
	if notFoundGet := env.call(t, http.MethodGet, "/workspace/lingshu/providers/missing/models", ""); notFoundGet.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing provider GET, got %d %s", notFoundGet.Code, notFoundGet.Body.String())
	}
	if notFoundPut := env.call(t, http.MethodPut, "/workspace/lingshu/providers/missing/models", `{}`); notFoundPut.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing provider PUT, got %d %s", notFoundPut.Code, notFoundPut.Body.String())
	}

	// 6. Upstream failure on GET /providers/:id/models still returns 200 with fetchOk=false and redacted error.
	failUpstream.Store(true)
	failGet := env.call(t, http.MethodGet, "/workspace/lingshu/providers/maitang/models", "")
	if failGet.Code != http.StatusOK {
		t.Fatalf("expected 200 on upstream failure, got %d %s", failGet.Code, failGet.Body.String())
	}
	if strings.Contains(failGet.Body.String(), secret) {
		t.Fatalf("secret leaked in upstream failure response: %s", failGet.Body.String())
	}
	failSnap := decodeEnvelope(t, failGet)
	if failSnap["fetchOk"] != false || strings.TrimSpace(failSnap["fetchError"].(string)) == "" {
		t.Fatalf("expected fetchOk=false with non-empty fetchError, got %#v", failSnap)
	}

	// 7. SupportTracingMiddleware recorded ZERO traces for /workspace/lingshu/providers/:id/models.
	if env.service.SupportTrace() != nil {
		traceSnap, err := env.service.SupportTrace().Snapshot("local", time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
		if err == nil && len(traceSnap.Events) > 0 {
			t.Fatalf("expected 0 support trace events, got %d: %+v", len(traceSnap.Events), traceSnap.Events)
		}
	}

	// 8. Corrupted config -> 409 Conflict on GET & PUT.
	cfgFile := filepath.Join(env.service.DataDir(), lingshu.ProvidersFileName)
	if err := os.WriteFile(cfgFile, []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	if rec := env.call(t, http.MethodGet, "/workspace/lingshu/providers/maitang/models", ""); rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 on corrupted config GET, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := env.call(t, http.MethodPut, "/workspace/lingshu/providers/maitang/models", `{}`); rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 on corrupted config PUT, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestWorkspaceLingshuImageReversePromptEndpoint(t *testing.T) {
	const secret = "sk-handler-reverse-secret-8888"

	mode := "sse"
	var sawImageURL atomic.Bool
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if raw, err := json.Marshal(body); err == nil && strings.Contains(string(raw), "data:image/png;base64,") {
			sawImageURL.Store(true)
		}
		switch mode {
		case "sse":
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			flusher, _ := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-6.2-sol\",\"choices\":[{\"delta\":{\"content\":\"清澈蓝天下的\"}}]}\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			_, _ = fmt.Fprint(w, "data: {\"model\":\"gpt-6.2-sol\",\"choices\":[{\"delta\":{\"content\":\"极简建筑摄影\"}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		case "vision-unsupported":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"message": "image_url not supported for model using " + r.Header.Get("Authorization"),
				},
			})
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

	if _, _, err := lsSvc.Providers().Create(lingshu.ProviderInput{
		ProviderID: "vision-prov",
		Name:       "Vision Provider",
		BaseURL:    mockUpstream.URL + "/v1",
		APIKey:     secret,
	}); err != nil {
		t.Fatal(err)
	}

	// Store a real PNG resource in local workspace
	owner, err := env.service.WorkspaceOwner("local")
	if err != nil {
		t.Fatalf("WorkspaceOwner: %v", err)
	}
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			img.Set(x, y, color.RGBA{R: 40, G: 140, B: 230, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	res, _, err := env.service.ResourceService().Store(
		owner.ID,
		"image",
		"sample.png",
		"image/png",
		int64(pngBuf.Len()),
		8,
		8,
		0,
		bytes.NewReader(pngBuf.Bytes()),
		nil,
	)
	if err != nil {
		t.Fatalf("store test png resource: %v", err)
	}

	// 1. Success SSE stream
	payload := fmt.Sprintf(`{"providerId":"vision-prov","model":"gpt-6.2-sol","resourceId":%q,"language":"zh"}`, res.ID)
	sseRec := env.call(t, http.MethodPost, "/workspace/lingshu/image/reverse-prompt", payload)
	if sseRec.Code != http.StatusOK {
		t.Fatalf("expected 200 SSE, got %d: %s", sseRec.Code, sseRec.Body.String())
	}
	if !sawImageURL.Load() {
		t.Fatal("expected upstream request to contain data:image/png;base64 payload")
	}
	events := parseSSEBody(sseRec.Body.String())
	var sawDone bool
	for _, ev := range events {
		if ev.Event == "done" {
			sawDone = true
			if !strings.Contains(ev.Data, "清澈蓝天下的极简建筑摄影") {
				t.Fatalf("unexpected done payload: %s", ev.Data)
			}
		}
	}
	if !sawDone {
		t.Fatalf("expected SSE done event, got %+v", events)
	}

	// 2. Vision unsupported upstream 400 -> SSE error event with Chinese hint & zero secret leak
	mode = "vision-unsupported"
	errRec := env.call(t, http.MethodPost, "/workspace/lingshu/image/reverse-prompt", payload)
	if errRec.Code != http.StatusOK {
		t.Fatalf("expected 200 SSE envelope for upstream error, got %d: %s", errRec.Code, errRec.Body.String())
	}
	if strings.Contains(errRec.Body.String(), secret) {
		t.Fatalf("secret leaked in SSE error body: %s", errRec.Body.String())
	}
	errEvents := parseSSEBody(errRec.Body.String())
	var sawVisionErr bool
	for _, ev := range errEvents {
		if ev.Event == "error" && strings.Contains(ev.Data, "vision_not_supported") && strings.Contains(ev.Data, "不支持识图") {
			sawVisionErr = true
		}
	}
	if !sawVisionErr {
		t.Fatalf("expected vision_not_supported SSE error event, got %+v", errEvents)
	}

	// 3. Preflight validation & error codes: 400 / 404 / 409
	if rec := env.call(t, http.MethodPost, "/workspace/lingshu/image/reverse-prompt", `{"model":"gpt-6.2-sol","resourceId":"https://evil.example/a.png"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for external URL resourceId, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := env.call(t, http.MethodPost, "/workspace/lingshu/image/reverse-prompt", `{"model":"gpt-6.2-sol","resourceId":"res_does_not_exist"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing resourceId, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := env.call(t, http.MethodPost, "/workspace/lingshu/image/reverse-prompt", fmt.Sprintf(`{"providerId":"missing-prov","model":"gpt-6.2-sol","resourceId":%q}`, res.ID)); rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing providerId, got %d %s", rec.Code, rec.Body.String())
	}

	// 4. SupportTracingMiddleware recorded ZERO traces
	if env.service.SupportTrace() != nil {
		traceSnap, err := env.service.SupportTrace().Snapshot("local", time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
		if err == nil && len(traceSnap.Events) > 0 {
			t.Fatalf("expected 0 support trace events, got %d: %+v", len(traceSnap.Events), traceSnap.Events)
		}
	}

	// 5. Corrupted providers config -> 409 Conflict
	cfgFile := filepath.Join(env.service.DataDir(), lingshu.ProvidersFileName)
	if err := os.WriteFile(cfgFile, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if rec := env.call(t, http.MethodPost, "/workspace/lingshu/image/reverse-prompt", payload); rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 for corrupted config, got %d %s", rec.Code, rec.Body.String())
	}
}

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
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func makeTestPNG(t *testing.T, w, h int, c color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestTransparentPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 0, G: 0, B: 0, A: 0})
		}
	}
	img.SetNRGBA(1, 1, color.NRGBA{R: 255, G: 0, B: 0, A: 200})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func testRoutingJSON(t *testing.T, scene string) []byte {
	t.Helper()
	sceneText, _ := json.Marshal(map[string]string{"scene": scene})
	raw, _ := json.Marshal(map[string]any{
		"id":     "resp_route_1",
		"status": "completed",
		"model":  "gpt-6.1-sol-2026",
		"usage":  map[string]any{"input_tokens": 50, "output_tokens": 10, "total_tokens": 60},
		"output": []any{
			map[string]any{
				"type": "message",
				"role": "assistant",
				"content": []any{
					map[string]any{"type": "output_text", "text": string(sceneText)},
				},
			},
		},
	})
	return raw
}

func testSSEResponse(t *testing.T, imgBytes []byte, model, respID, format string) string {
	t.Helper()
	b64 := base64.StdEncoding.EncodeToString(imgBytes)
	itemEvent, _ := json.Marshal(map[string]any{
		"type": "response.output_item.done",
		"item": map[string]any{
			"id":             "ig_1",
			"type":           "image_generation_call",
			"status":         "completed",
			"model":          model,
			"result":         b64,
			"revised_prompt": "revised prompt 1",
			"quality":        "high",
			"output_format":  format,
		},
	})
	doneEvent, _ := json.Marshal(map[string]any{
		"type": "response.completed",
		"response": map[string]any{
			"id":     respID,
			"status": "completed",
			"model":  "gpt-6.1-sol-2026",
			"usage":  map[string]any{"input_tokens": 120, "output_tokens": 30, "total_tokens": 150},
			"tool_usage": map[string]any{
				"image_gen": map[string]any{"input_tokens": 40, "output_tokens": 80, "total_tokens": 120},
			},
			"output": []any{
				map[string]any{
					"id":            "ig_1",
					"type":          "image_generation_call",
					"status":        "completed",
					"model":         model,
					"result":        b64,
					"quality":       "high",
					"output_format": format,
				},
			},
		},
	})
	return fmt.Sprintf("event: response.output_item.done\ndata: %s\n\nevent: response.completed\ndata: %s\n\n", itemEvent, doneEvent)
}

func newTestServiceWithMockServer(t *testing.T, handler http.HandlerFunc, apiKey string) (*Service, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)

	appDataDir := t.TempDir()
	svc := NewService(appDataDir, srv.Client().Transport)
	if _, _, err := svc.Providers().Create(ProviderInput{
		ProviderID: "maitang",
		Name:       "Maitang Mock",
		Adapter:    "openai",
		BaseURL:    srv.URL + "/v1",
		APIKey:     apiKey,
	}); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	return svc, srv
}

func TestListModelsFiltersNonImageModelsAndSortsPriority(t *testing.T) {
	const secret = "sk-mock-secret-never-leak-9999"
	svc, _ := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		if gotAuth := r.Header.Get("Authorization"); gotAuth != "Bearer "+secret {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data": []map[string]any{
				{"id": "codex-auto-review"},
				{"id": "gpt-5.4"},
				{"id": "gpt-image-2"},
				{"id": "gpt-image-2.6-sunburst"},
				{"id": "gpt-image-2.6-flare"},
				{"id": "gpt-4o-audio-preview"},
			},
		})
	}, secret)

	res, err := svc.ListModels(context.Background(), "", 10*time.Second)
	if err != nil {
		t.Fatalf("ListModels() error = %v", err)
	}
	if res.SchemaVersion != 1 || res.DefaultModel != "auto" || res.ProviderID != "maitang" {
		t.Fatalf("unexpected header: %+v", res)
	}
	if res.TotalDiscovered != 6 || res.FilteredCount != 3 {
		t.Fatalf("expected totalDiscovered=6 filteredCount=3, got total=%d filtered=%d", res.TotalDiscovered, res.FilteredCount)
	}
	if len(res.Models) != 4 {
		t.Fatalf("expected 4 models (auto + 3 declared image models), got %d: %+v", len(res.Models), res.Models)
	}
	// Verify auto first, followed by imageModelSortRank order: 2.6-flare -> 2.6-sunburst -> image-2.
	wantOrder := []string{"auto", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gpt-image-2"}
	for i, wantID := range wantOrder {
		if res.Models[i].ID != wantID {
			t.Fatalf("model[%d] = %q, want %q (all=%+v)", i, res.Models[i].ID, wantID, res.Models)
		}
	}
	if !res.Models[0].IsAuto {
		t.Fatalf("expected auto entry IsAuto=true")
	}
	flare := res.Models[1]
	if flare.DeclaredCapabilities == nil || !flare.DeclaredCapabilities.Markup || flare.DeclaredCapabilities.MaxImages != 4 || flare.DeclaredCapabilities.MaxInputs != 16 {
		t.Fatalf("unexpected flare capabilities: %+v", flare)
	}
	encoded, _ := json.Marshal(res)
	if strings.Contains(string(encoded), secret) {
		t.Fatalf("secret leaked in ListModels output")
	}

	// TestProvider must reuse the same filtering & sorting (excluding auto) and never leak secret.
	testRes, err := svc.TestProvider(context.Background(), ProviderTestRequest{ProviderID: "maitang"})
	if err != nil {
		t.Fatalf("TestProvider() error = %v", err)
	}
	if !testRes.OK || testRes.TotalDiscovered != 6 || testRes.FilteredCount != 3 || len(testRes.Models) != 3 {
		t.Fatalf("unexpected TestProvider result: %+v", testRes)
	}
	if testRes.Models[0].ID != "gpt-image-2.6-flare" || testRes.Models[1].ID != "gpt-image-2.6-sunburst" || testRes.Models[2].ID != "gpt-image-2" {
		t.Fatalf("unexpected TestProvider model order: %+v", testRes.Models)
	}
}

func TestTestProviderRedactsSecretOnUpstreamFailure(t *testing.T) {
	const secret = "sk-echoed-upstream-secret-4321"
	svc, srv := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error": map[string]any{
				"message": "Invalid bearer token: " + secret,
			},
		})
	}, secret)

	draftKey := secret
	res, err := svc.TestProvider(context.Background(), ProviderTestRequest{
		BaseURL: srv.URL + "/v1",
		APIKey:  &draftKey,
	})
	if err != nil {
		t.Fatalf("TestProvider() expected structured failure result, got err=%v", err)
	}
	if res.OK || res.Error == "" {
		t.Fatalf("expected OK=false with error message, got %+v", res)
	}
	if strings.Contains(res.Error, secret) {
		t.Fatalf("secret leaked in TestProvider error: %s", res.Error)
	}
}

func TestParseTaskInputRejectsPixelSizeAndEnforcesContracts(t *testing.T) {
	cases := []struct {
		name   string
		prompt string
		input  map[string]any
		want   string
	}{
		{
			name:   "reject pixel size in lingshu",
			prompt: "a cat",
			input:  map[string]any{"lingshu": map[string]any{"size": "1024x1024"}},
			want:   "不支持像素尺寸",
		},
		{
			name:   "reject width in lingshu",
			prompt: "a cat",
			input:  map[string]any{"lingshu": map[string]any{"width": 1024}},
			want:   "不支持像素尺寸",
		},
		{
			name:   "reject GIF in responses mode",
			prompt: "a cat",
			input:  map[string]any{"lingshu": map[string]any{"apiMode": "responses", "outputFormat": "gif", "resolution": "auto"}},
			want:   "GIF 动图仅支持",
		},
		{
			name:   "reject GIF with 2K resolution",
			prompt: "a cat",
			input:  map[string]any{"lingshu": map[string]any{"apiMode": "images", "outputFormat": "gif", "resolution": "2K"}},
			want:   "必须锁定为 auto",
		},
		{
			name:   "reject GIF frame duration not step 10",
			prompt: "a cat",
			input:  map[string]any{"lingshu": map[string]any{"apiMode": "images", "outputFormat": "gif", "resolution": "auto", "frameDurationMs": 125}},
			want:   "10 毫秒步长",
		},
		{
			name:   "reject non-GIF frameCount",
			prompt: "a cat",
			input:  map[string]any{"lingshu": map[string]any{"apiMode": "images", "outputFormat": "jpeg", "frameCount": 9}},
			want:   "仅在 outputFormat=gif",
		},
		{
			name:   "reject SVG in responses mode",
			prompt: "icon",
			input:  map[string]any{"lingshu": map[string]any{"apiMode": "responses", "outputFormat": "svg", "resolution": "2K"}},
			want:   "SVG 矢量图仅支持",
		},
		{
			name:   "reject markup in responses edit",
			prompt: "edit",
			input: map[string]any{
				"lingshu":         map[string]any{"apiMode": "responses", "markupResourceId": "res-markup"},
				"referenceImages": []any{map[string]any{"resourceId": "res-1"}},
			},
			want: "透明标注层",
		},
		{
			name:   "reject more than 16 references",
			prompt: "edit",
			input: map[string]any{
				"referenceImages": func() []any {
					out := make([]any, 17)
					for i := range out {
						out[i] = map[string]any{"resourceId": "res-id"}
					}
					return out
				}(),
			},
			want: "最多 16 张",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseTaskInput(tc.prompt, tc.input)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("ParseTaskInput() err = %v, want substring %q", err, tc.want)
			}
		})
	}
}

func TestExecuteAutoSelectionBatchN3RealTimeProgressAndRawBytes(t *testing.T) {
	pngBytes := makeTestPNG(t, 16, 16, color.NRGBA{R: 40, G: 120, B: 220, A: 255})
	var imageCalls atomic.Int32

	svc, _ := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/responses" {
			http.NotFound(w, r)
			return
		}
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"stream":true`) {
			// Auto scene classifier call
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(testRoutingJSON(t, "text_to_image"))
			return
		}
		n := imageCalls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(testSSEResponse(t, pngBytes, "gpt-image-2.6-flare", fmt.Sprintf("resp_%d", n), "png")))
	}, "sk-batch-test-secret-0001")

	var (
		mu      sync.Mutex
		updates []ProgressUpdate
	)
	req := ExecuteRequest{
		Prompt:       "three scenic illustrations",
		APIMode:      "responses",
		Model:        "auto",
		AspectRatio:  "1:1",
		Resolution:   "2K",
		Quality:      "high",
		N:            3,
		OutputFormat: "png",
	}
	runOut, err := svc.Execute(context.Background(), req, func(u ProgressUpdate) {
		mu.Lock()
		updates = append(updates, u)
		mu.Unlock()
	})
	if err != nil {
		t.Fatalf("Execute() err = %v", err)
	}
	if runOut.ExitCode != 0 || runOut.LingshuTaskID == "" || len(runOut.Output.Result.Outputs) != 3 {
		t.Fatalf("unexpected runOut: exit=%d taskId=%q outputs=%d err=%+v", runOut.ExitCode, runOut.LingshuTaskID, len(runOut.Output.Result.Outputs), runOut.Output.Result.Error)
	}

	var stages []string
	for _, u := range updates {
		stages = append(stages, u.Stage)
	}
	joined := strings.Join(stages, " | ")
	for _, want := range []string{
		"已提交至灵枢生图服务",
		"正在自动识别场景并选择模型",
		"已选定模型：",
		"正在生成第 1/3 张图片",
		"正在生成第 2/3 张图片",
		"正在生成第 3/3 张图片",
		"已落盘",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected stage %q in real-time updates: %s", want, joined)
		}
	}

	// Verify MapExecutionResult preserves exact raw PNG bytes & full traceability metadata.
	assetDir := t.TempDir()
	mapped, err := MapExecutionResult(context.Background(), runOut, req, func(_ context.Context, srcPath, fileName, mimeType string, w, h int) (StoredAsset, error) {
		dst := filepath.Join(assetDir, fileName)
		if err := LinkOrCopyRawFile(srcPath, dst); err != nil {
			return StoredAsset{}, err
		}
		got, err := os.ReadFile(dst)
		if err != nil || !bytes.Equal(got, pngBytes) {
			t.Fatalf("raw bytes mismatch on %s", fileName)
		}
		return StoredAsset{
			ResourceID: "res-" + fileName,
			StorageKey: "resource:res-" + fileName,
			URL:        "/api/resources/res-" + fileName + "/file",
			MimeType:   mimeType,
			Size:       int64(len(got)),
			Width:      w,
			Height:     h,
		}, nil
	})
	if err != nil {
		t.Fatalf("MapExecutionResult() err = %v", err)
	}
	if mapped.Kind != OutcomeSucceeded || mapped.NoAutoRetry || len(mapped.StoredImages) != 3 {
		t.Fatalf("unexpected mapped outcome: %+v", mapped)
	}
	if mapped.ResultMap["modelSelection"] == nil || mapped.ResultMap["usage"] == nil {
		t.Fatalf("expected modelSelection and usage in ResultMap: %#v", mapped.ResultMap)
	}
}

func TestExecuteMultiRefEditWithTransparentMarkup(t *testing.T) {
	ref1Bytes := makeTestPNG(t, 16, 16, color.NRGBA{R: 100, G: 100, B: 100, A: 255})
	ref2Bytes := makeTestPNG(t, 16, 16, color.NRGBA{R: 20, G: 200, B: 60, A: 255})
	markupBytes := makeTestTransparentPNG(t, 16, 16)
	outPNG := makeTestPNG(t, 16, 16, color.NRGBA{R: 255, G: 200, B: 40, A: 255})

	tmp := t.TempDir()
	ref1 := filepath.Join(tmp, "ref1.png")
	ref2 := filepath.Join(tmp, "ref2.png")
	markup := filepath.Join(tmp, "markup.png")
	_ = os.WriteFile(ref1, ref1Bytes, 0o600)
	_ = os.WriteFile(ref2, ref2Bytes, 0o600)
	_ = os.WriteFile(markup, markupBytes, 0o600)

	var sawEditMultipart bool
	svc, _ := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/images/edits" {
			http.NotFound(w, r)
			return
		}
		if err := r.ParseMultipartForm(16 << 20); err == nil {
			if len(r.MultipartForm.File["image[]"]) == 2 && len(r.MultipartForm.File["markup"]) == 1 {
				sawEditMultipart = true
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"created": time.Now().Unix(),
			"data": []map[string]any{
				{"b64_json": base64.StdEncoding.EncodeToString(outPNG)},
			},
		})
	}, "sk-edit-markup-secret-2222")

	req := ExecuteRequest{
		Prompt:         "change red marked region to gold",
		ReferencePaths: []string{ref1, ref2},
		MarkupPath:     markup,
		APIMode:        "images",
		Model:          "gpt-image-2.6-flare",
		AspectRatio:    "1:1",
		Resolution:     "2K",
		Quality:        "high",
		N:              1,
		OutputFormat:   "png",
	}
	runOut, err := svc.Execute(context.Background(), req, nil)
	if err != nil {
		t.Fatalf("Execute(edit+markup) err = %v", err)
	}
	if runOut.ExitCode != 0 || !sawEditMultipart {
		t.Fatalf("expected exit 0 & multipart edit with 2 images + markup, got exit=%d saw=%v err=%+v", runOut.ExitCode, sawEditMultipart, runOut.Output.Result.Error)
	}
}

func TestExecutePartialUnknownAndOfflineShowExportConflict(t *testing.T) {
	t.Run("partial stops remaining slots and retains first output", func(t *testing.T) {
		goodPNG := makeTestPNG(t, 16, 16, color.NRGBA{R: 10, G: 20, B: 30, A: 255})
		badRatioPNG := makeTestPNG(t, 8, 32, color.NRGBA{R: 255, G: 0, B: 0, A: 255})
		var calls atomic.Int32

		svc, _ := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/images/generations" {
				http.NotFound(w, r)
				return
			}
			c := calls.Add(1)
			img := goodPNG
			if c == 2 {
				img = badRatioPNG
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"created": time.Now().Unix(),
				"data":    []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString(img)}},
			})
		}, "sk-partial-secret-3333")

		req := ExecuteRequest{
			Prompt:       "partial batch",
			APIMode:      "images",
			Model:        "gpt-image-2.6-flare",
			AspectRatio:  "1:1",
			Resolution:   "2K",
			N:            3,
			OutputFormat: "png",
		}
		runOut, err := svc.Execute(context.Background(), req, nil)
		if err != nil {
			t.Fatalf("Execute() err = %v", err)
		}
		if runOut.ExitCode != 1 || calls.Load() != 2 {
			t.Fatalf("expected exit 1 and 2 calls (stopped before 3rd), got exit=%d calls=%d", runOut.ExitCode, calls.Load())
		}
		mapped, err := MapExecutionResult(context.Background(), runOut, req, func(_ context.Context, srcPath, fileName, mimeType string, w, h int) (StoredAsset, error) {
			return StoredAsset{ResourceID: "res-p1", StorageKey: "resource:res-p1", URL: "/api/resources/res-p1/file", MimeType: mimeType, Size: int64(len(goodPNG)), Width: w, Height: h}, nil
		})
		if err != nil {
			t.Fatalf("MapExecutionResult() err = %v", err)
		}
		if mapped.Kind != OutcomePartial || mapped.ErrorCode != "lingshu_partial" || len(mapped.StoredImages) != 1 {
			t.Fatalf("unexpected partial mapping: %+v", mapped)
		}

		// Offline ShowTask & ExportTask + conflict 409 check on the real persisted task!
		shown, err := svc.ShowTask(runOut.LingshuTaskID)
		if err != nil || shown.TaskID != runOut.LingshuTaskID || len(shown.Outputs) != 1 {
			t.Fatalf("ShowTask() got %+v err=%v", shown, err)
		}
		exportDir := filepath.Join(t.TempDir(), "exports")
		exported, err := svc.ExportTask(runOut.LingshuTaskID, 1, exportDir)
		if err != nil || len(exported.Outputs) != 1 {
			t.Fatalf("first ExportTask() got %+v err=%v", exported, err)
		}
		existingPath := exported.Outputs[0].Path
		if err := os.WriteFile(existingPath, []byte("DO_NOT_OVERWRITE"), 0o600); err != nil {
			t.Fatal(err)
		}
		_, conflictErr := svc.ExportTask(runOut.LingshuTaskID, 1, exportDir)
		var engErr *EngineError
		if !errors.As(conflictErr, &engErr) || !engErr.Conflict {
			t.Fatalf("expected EngineError Conflict=true, got %v", conflictErr)
		}
		preserved, _ := os.ReadFile(existingPath)
		if string(preserved) != "DO_NOT_OVERWRITE" {
			t.Fatalf("existing export file was overwritten: %q", string(preserved))
		}
	})

	t.Run("mid-stream disconnect maps to exit 3 unknown with noAutoRetry", func(t *testing.T) {
		const secret = "sk-unknown-stream-secret-4444"
		svc, _ := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/images/generations" {
				http.NotFound(w, r)
				return
			}
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "no hijack", http.StatusInternalServerError)
				return
			}
			conn, _, err := hj.Hijack()
			if err != nil {
				return
			}
			_ = conn.Close()
		}, secret)

		req := ExecuteRequest{
			Prompt:       "dropped connection after send",
			APIMode:      "images",
			Model:        "gpt-image-2.6-flare",
			AspectRatio:  "1:1",
			Resolution:   "2K",
			N:            1,
			OutputFormat: "png",
		}
		runOut, err := svc.Execute(context.Background(), req, nil)
		if err != nil {
			t.Fatalf("Execute() err = %v", err)
		}
		if runOut.ExitCode != 3 {
			t.Fatalf("expected exit 3 unknown on connection drop after send, got exit=%d status=%s err=%+v", runOut.ExitCode, runOut.Output.Result.Status, runOut.Output.Result.Error)
		}
		mapped, err := MapExecutionResult(context.Background(), runOut, req, nil)
		if err != nil {
			t.Fatalf("MapExecutionResult() err = %v", err)
		}
		if mapped.Kind != OutcomeUnknown || !mapped.NoAutoRetry || mapped.ErrorCode != "lingshu_unknown" || mapped.ResultMap["noAutoRetry"] != true {
			t.Fatalf("unexpected unknown mapping: %+v", mapped)
		}
		rawJSON, _ := json.Marshal(mapped.ResultMap)
		if strings.Contains(string(rawJSON), secret) {
			t.Fatalf("secret leaked in unknown resultJson: %s", string(rawJSON))
		}
	})

	t.Run("preflight validation failure maps to exit 2 with noAutoRetry", func(t *testing.T) {
		svc, _ := newTestServiceWithMockServer(t, func(w http.ResponseWriter, r *http.Request) {
			t.Fatalf("preflight failure must not hit upstream HTTP server")
		}, "sk-preflight-secret-5555")

		req := ExecuteRequest{
			Prompt:       "unsupported quality for gpt-image-2",
			APIMode:      "images",
			Model:        "gpt-image-2",
			AspectRatio:  "1:1",
			Resolution:   "2K",
			Quality:      "max",
			N:            1,
			OutputFormat: "png",
		}
		runOut, err := svc.Execute(context.Background(), req, nil)
		if err != nil {
			t.Fatalf("Execute() err = %v", err)
		}
		if runOut.ExitCode != 2 {
			t.Fatalf("expected exit 2 preflight, got %d (%+v)", runOut.ExitCode, runOut.Output.Result.Error)
		}
		mapped, err := MapExecutionResult(context.Background(), runOut, req, nil)
		if err != nil {
			t.Fatalf("MapExecutionResult() err = %v", err)
		}
		if mapped.Kind != OutcomePreflightFailed || !mapped.NoAutoRetry || mapped.ErrorCode != "lingshu_preflight" {
			t.Fatalf("unexpected preflight mapping: %+v", mapped)
		}
	})
}

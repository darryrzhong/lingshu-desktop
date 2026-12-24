package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/lingshu"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/workspace"
	"infinite-canvas/backend/internal/workspacesettings"
)

func makeStage1TestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 50, G: 150, B: 240, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestWorkspaceLingshuStage1RoutesAndUnknownRetryBlock(t *testing.T) {
	pngBytes := makeStage1TestPNG(t, 16, 16)
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/models":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"object": "list",
				"data": []map[string]any{
					{"id": "gpt-5.4"},
					{"id": "gpt-image-2.6-flare"},
				},
			})
		case "/v1/images/generations":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"created": time.Now().Unix(),
				"data":    []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString(pngBytes)}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockUpstream.Close()

	env := newAssistantTestEnv(t, nil)
	lsSvc := lingshu.NewService(env.service.DataDir(), mockUpstream.Client().Transport)
	if _, _, err := lsSvc.Providers().Create(lingshu.ProviderInput{
		ProviderID: "maitang",
		Name:       "Maitang",
		Adapter:    "openai",
		BaseURL:    mockUpstream.URL + "/v1",
		APIKey:     "sk-http-test-secret",
	}); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	env.service.SetLingshuService(lsSvc)
	env.router.Use(WorkspaceMiddleware(workspace.Context{ID: "local", DataDir: env.service.DataDir()}))
	wsSvc := workspacesettings.NewService(env.service.DataDir())

	api := env.router.Group("/api")
	RegisterWorkspaceSettingsRoutes(
		api,
		env.service,
		env.service,
		env.service.CanvasService(),
		wsSvc,
		true,
	)
	RegisterTaskRoutes(api, env.service, false)

	// 1. GET /api/workspace/lingshu/models (auto + filtered declared image model)
	modelsRec := env.call(t, http.MethodGet, "/workspace/lingshu/models", "")
	if modelsRec.Code != http.StatusOK {
		t.Fatalf("GET /workspace/lingshu/models status=%d body=%s", modelsRec.Code, modelsRec.Body.String())
	}
	modelsData := decodeEnvelope(t, modelsRec)
	modelsList := modelsData["models"].([]any)
	if len(modelsList) != 2 {
		t.Fatalf("expected 2 models (auto + flare), got %d", len(modelsList))
	}
	if modelsData["totalDiscovered"] != float64(2) || modelsData["filteredCount"] != float64(1) {
		t.Fatalf("expected totalDiscovered=2 filteredCount=1, got %#v", modelsData)
	}
	firstModel := modelsList[0].(map[string]any)
	if firstModel["id"] != "auto" || firstModel["isAuto"] != true {
		t.Fatalf("expected auto first, got %#v", firstModel)
	}

	// Execute one real in-process SDK task so OfflineStore has an authentic persisted task file.
	runOut, err := lsSvc.Execute(context.Background(), lingshu.ExecuteRequest{
		Prompt:       "stage1 http offline test",
		APIMode:      "images",
		Model:        "gpt-image-2.6-flare",
		AspectRatio:  "1:1",
		Resolution:   "2K",
		N:            1,
		OutputFormat: "png",
	}, nil)
	if err != nil || runOut.ExitCode != 0 || runOut.LingshuTaskID == "" {
		t.Fatalf("seed task via SDK failed: err=%v runOut=%+v", err, runOut)
	}
	taskID := runOut.LingshuTaskID

	// 2. GET /api/workspace/lingshu/tasks/:taskId
	showRec := env.call(t, http.MethodGet, "/workspace/lingshu/tasks/"+taskID, "")
	if showRec.Code != http.StatusOK {
		t.Fatalf("GET /workspace/lingshu/tasks/:taskId status=%d body=%s", showRec.Code, showRec.Body.String())
	}
	showData := decodeEnvelope(t, showRec)
	if showData["taskId"] != taskID {
		t.Fatalf("unexpected show payload: %#v", showData)
	}

	// Non-existent valid-format task returns 404; invalid-format task ID returns 400.
	missingRec := env.call(t, http.MethodGet, "/workspace/lingshu/tasks/task-0123456789abcdef0123456789abcdef", "")
	if missingRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing valid-format taskId, got %d body=%s", missingRec.Code, missingRec.Body.String())
	}
	invalidTaskRec := env.call(t, http.MethodGet, "/workspace/lingshu/tasks/task-invalid-id", "")
	if invalidTaskRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid taskId format, got %d body=%s", invalidTaskRec.Code, invalidTaskRec.Body.String())
	}

	// 3. POST /api/workspace/lingshu/tasks/:taskId/export (success -> 200, second call conflict -> 409)
	exportDir := filepath.Join(t.TempDir(), "exports")
	exportPayload, _ := json.Marshal(map[string]any{"targetDir": exportDir, "index": 1})
	exp1 := env.call(t, http.MethodPost, "/workspace/lingshu/tasks/"+taskID+"/export", string(exportPayload))
	if exp1.Code != http.StatusOK {
		t.Fatalf("first export status=%d body=%s", exp1.Code, exp1.Body.String())
	}
	exp2 := env.call(t, http.MethodPost, "/workspace/lingshu/tasks/"+taskID+"/export", string(exportPayload))
	if exp2.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict on duplicate export, got %d body=%s", exp2.Code, exp2.Body.String())
	}

	// 4. POST /api/tasks rejects pixel size on lingshu
	badTaskPayload, _ := json.Marshal(map[string]any{
		"type":     "canvas_image",
		"provider": "lingshu",
		"prompt":   "reject size",
		"input":    map[string]any{"lingshu": map[string]any{"size": "1024x1024"}},
	})
	badRec := env.call(t, http.MethodPost, "/tasks", string(badTaskPayload))
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for pixel size, got %d body=%s", badRec.Code, badRec.Body.String())
	}

	// 5. POST /api/tasks/:id/retry and /recover return 409 Conflict for status == "unknown"
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "retry-unknown.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Workspace{ID: "local", Name: "本地工作区"}).Error; err != nil {
		t.Fatal(err)
	}
	retrySvc := app.NewLocal(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = retrySvc.Close() })
	owner, err := retrySvc.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	unkTask := &model.Task{
		ID:                "task-unknown-http-block",
		UserID:            owner.ID,
		Type:              "canvas_image",
		Provider:          "lingshu",
		Status:            model.TaskStatusUnknown,
		Stage:             "待人工核对（结果未知）",
		ErrorCode:         "lingshu_unknown",
		ProviderRequestID: taskID,
		Prompt:            "do not retry",
		ResultJSON:        `{"provider":"lingshu","lingshuStatus":"unknown","noAutoRetry":true}`,
	}
	if err := db.Create(unkTask).Error; err != nil {
		t.Fatal(err)
	}
	retryRouter := gin.New()
	retryRouter.Use(RuntimeDependenciesMiddleware(defaultRuntimeDependencies(retrySvc)))
	RegisterTaskRoutes(retryRouter.Group("/api"), retrySvc, false)

	callRetryRouter := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api"+path, bytes.NewReader(nil))
		req.RemoteAddr = "127.0.0.1:43210"
		rec := httptest.NewRecorder()
		retryRouter.ServeHTTP(rec, req)
		return rec
	}

	retryRec := callRetryRouter("/tasks/" + unkTask.ID + "/retry")
	if retryRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 on retry of unknown task, got %d body=%s", retryRec.Code, retryRec.Body.String())
	}
	recoverRec := callRetryRouter("/tasks/" + unkTask.ID + "/recover")
	if recoverRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 on recover of unknown task, got %d body=%s", recoverRec.Code, recoverRec.Body.String())
	}
}

package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/lingshu"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	localtask "infinite-canvas/backend/internal/task"
)

func makeAppTestPNG(t *testing.T, w, h int, c color.NRGBA) []byte {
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

func makeAppTestGIF(t *testing.T, frames int, delayCentis int) []byte {
	t.Helper()
	pal := color.Palette{color.RGBA{R: 20, G: 30, B: 40, A: 255}, color.RGBA{R: 220, G: 180, B: 50, A: 255}}
	g := &gif.GIF{}
	for i := 0; i < frames; i++ {
		img := image.NewPaletted(image.Rect(0, 0, 16, 16), pal)
		img.SetColorIndex(i%16, i%16, 1)
		g.Image = append(g.Image, img)
		g.Delay = append(g.Delay, delayCentis)
		g.Disposal = append(g.Disposal, gif.DisposalBackground)
	}
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, g); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func setupLingshuAppTest(t *testing.T, handler http.HandlerFunc) (*Service, *gorm.DB, string, string) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "lingshu-app.db")),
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
	appDataDir := t.TempDir()
	svc := NewLocal(repository.New(db), appDataDir)
	t.Cleanup(func() { _ = svc.Close() })
	owner, err := svc.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	project := &model.Project{
		ID:     "proj-lingshu-1",
		UserID: owner.ID,
		Name:   "灵枢测试项目",
		Status: model.ProjectStatusActive,
	}
	if err := db.Create(project).Error; err != nil {
		t.Fatal(err)
	}

	lsSvc := lingshu.NewService(appDataDir, srv.Client().Transport)
	if _, _, err := lsSvc.Providers().Create(lingshu.ProviderInput{
		ProviderID: "maitang",
		Name:       "Maitang",
		Adapter:    "openai",
		BaseURL:    srv.URL + "/v1",
		APIKey:     "sk-app-test-secret",
	}); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	svc.SetLingshuService(lsSvc)
	return svc, db, owner.ID, project.ID
}

func TestLingshuDefaultCanvasImageRoutingAndExit0Success(t *testing.T) {
	rawGIF := makeAppTestGIF(t, 9, 20) // 9 frames x 200ms
	svc, _, userID, projectID := setupLingshuAppTest(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/images/generations" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"created": time.Now().Unix(),
			"data":    []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString(rawGIF)}},
		})
	})

	// Omit provider & legacy channels completely: canvas_image must default to lingshu!
	created, err := svc.CreateTask(userID, CreateTaskRequest{
		ProjectID: projectID,
		Type:      "canvas_image",
		Prompt:    "animated paper bird",
		Input: map[string]any{
			"lingshu": map[string]any{
				"apiMode":         "images",
				"model":           "gpt-image-2.6-flare",
				"aspectRatio":     "1:1",
				"outputFormat":    "gif",
				"resolution":      "auto",
				"frameCount":      9,
				"frameDurationMs": 200,
			},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() error = %v", err)
	}
	if created.Provider != localtask.LingshuProviderName {
		t.Fatalf("expected default provider=lingshu, got %q", created.Provider)
	}

	if err := svc.taskWorker().processNextTask(); err != nil {
		t.Fatalf("processNextTask() error = %v", err)
	}

	done, err := svc.Task(userID, created.ID)
	if err != nil {
		t.Fatalf("Task() error = %v", err)
	}
	if done.Status != model.TaskStatusSucceeded || done.ProviderRequestID == "" || done.Model != "gpt-image-2.6-flare" {
		t.Fatalf("unexpected completed task: status=%s providerReq=%s model=%s err=%s", done.Status, done.ProviderRequestID, done.Model, done.Error)
	}
	if done.NoAutoRetry {
		t.Fatalf("expected NoAutoRetry=false on succeeded task")
	}

	var resultPayload struct {
		LingshuTaskID string `json:"lingshuTaskId"`
		LingshuStatus string `json:"lingshuStatus"`
		Images        []struct {
			ResourceID string `json:"resourceId"`
			MimeType   string `json:"mimeType"`
			Format     string `json:"format"`
		} `json:"images"`
	}
	if err := json.Unmarshal([]byte(done.ResultJSON), &resultPayload); err != nil {
		t.Fatalf("unmarshal resultJson: %v", err)
	}
	if resultPayload.LingshuTaskID != done.ProviderRequestID || resultPayload.LingshuStatus != "succeeded" || len(resultPayload.Images) != 1 {
		t.Fatalf("unexpected resultJson: %+v", resultPayload)
	}
	if resultPayload.Images[0].MimeType != "image/gif" || resultPayload.Images[0].Format != "gif" {
		t.Fatalf("expected image/gif, got %+v", resultPayload.Images[0])
	}
	res, localPath, err := svc.resourceDomain().LocalFilePath(userID, resultPayload.Images[0].ResourceID)
	if err != nil {
		t.Fatalf("LocalFilePath() error = %v", err)
	}
	if !strings.HasSuffix(res.ObjectKey, ".gif") {
		t.Fatalf("expected .gif objectKey, got %s", res.ObjectKey)
	}
	storedBytes, err := os.ReadFile(localPath)
	if err != nil || !bytes.Equal(storedBytes, rawGIF) {
		t.Fatalf("raw bytes mismatch: err=%v len=%d want=%d", err, len(storedBytes), len(rawGIF))
	}
}

func TestLingshuExit3UnknownBlocksRetryRecoverAndRestartReclaim(t *testing.T) {
	svc, db, userID, projectID := setupLingshuAppTest(t, func(w http.ResponseWriter, r *http.Request) {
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
	})

	created, err := svc.CreateTask(userID, CreateTaskRequest{
		ProjectID: projectID,
		Type:      "canvas_image",
		Provider:  "lingshu",
		Prompt:    "unknown test",
		Input: map[string]any{
			"lingshu": map[string]any{"apiMode": "images", "model": "gpt-image-2.6-flare", "aspectRatio": "1:1", "outputFormat": "png"},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() error = %v", err)
	}
	_ = svc.taskWorker().processNextTask()

	got, err := svc.Task(userID, created.ID)
	if err != nil {
		t.Fatalf("Task() error = %v", err)
	}
	if got.Status != model.TaskStatusUnknown || !got.NoAutoRetry || got.ErrorCode != localtask.LingshuErrorCodeUnknown {
		t.Fatalf("expected unknown + noAutoRetry=true, got status=%s noAutoRetry=%v errorCode=%s", got.Status, got.NoAutoRetry, got.ErrorCode)
	}
	if got.Outcome == nil || got.Outcome.Regenerate != "blocked" || got.Outcome.Reason != "unknown_manual_review" {
		t.Fatalf("unexpected unknown outcome: %+v", got.Outcome)
	}

	_, retryErr := svc.RetryTask(userID, created.ID)
	var appErr *kernel.AppError
	if !errors.As(retryErr, &appErr) || appErr.Code != kernel.CodeConflict {
		t.Fatalf("expected Conflict on RetryTask for unknown task, got %v", retryErr)
	}

	_, recoverErr := svc.TaskService().RecoverTask(localtask.WithManualRecovery(context.Background()), userID, created.ID)
	if !errors.As(recoverErr, &appErr) || appErr.Code != kernel.CodeConflict {
		t.Fatalf("expected Conflict on RecoverTask for unknown task, got %v", recoverErr)
	}

	claimed, err := svc.repo.ClaimNextTask("worker-check", 60)
	if err != nil || claimed != nil {
		t.Fatalf("expected no task claimed for unknown row, got claimed=%+v err=%v", claimed, err)
	}

	runningRow := &model.Task{
		ID:       "task-crashed-lingshu",
		UserID:   userID,
		Type:     "canvas_image",
		Provider: "lingshu",
		Status:   model.TaskStatusRunning,
		Prompt:   "in flight",
	}
	if err := db.Create(runningRow).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.MarkInterruptedLingshuTasksUnknownAfterRestart(context.Background()); err != nil {
		t.Fatalf("MarkInterruptedLingshuTasksUnknownAfterRestart() error = %v", err)
	}
	reloaded, err := svc.repo.Task(runningRow.ID)
	if err != nil || reloaded.Status != model.TaskStatusUnknown || reloaded.ErrorCode != "lingshu_unknown" {
		t.Fatalf("expected crashed running lingshu task marked unknown, got %+v err=%v", reloaded, err)
	}
}

func TestLingshuExit1PartialDeliversSucceededOutputsAndKeepsFailures(t *testing.T) {
	goodPNG := makeAppTestPNG(t, 16, 16, color.NRGBA{R: 10, G: 20, B: 30, A: 255})
	badRatioPNG := makeAppTestPNG(t, 8, 32, color.NRGBA{R: 255, G: 0, B: 0, A: 255})
	var calls atomic.Int32

	svc, _, userID, projectID := setupLingshuAppTest(t, func(w http.ResponseWriter, r *http.Request) {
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
	})

	created, err := svc.CreateTask(userID, CreateTaskRequest{
		ProjectID: projectID,
		Type:      "canvas_image",
		Provider:  "lingshu",
		Prompt:    "partial batch",
		Input: map[string]any{
			"lingshu": map[string]any{"apiMode": "images", "model": "gpt-image-2.6-flare", "aspectRatio": "1:1", "n": 2, "outputFormat": "png"},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() error = %v", err)
	}
	if err := svc.taskWorker().processNextTask(); err != nil {
		t.Fatalf("processNextTask() error = %v", err)
	}
	got, err := svc.Task(userID, created.ID)
	if err != nil {
		t.Fatalf("Task() error = %v", err)
	}
	if got.Status != model.TaskStatusSucceeded || got.ErrorCode != localtask.LingshuErrorCodePartial {
		t.Fatalf("expected succeeded+lingshu_partial, got status=%s errorCode=%s stage=%s", got.Status, got.ErrorCode, got.Stage)
	}
	if got.Outcome == nil || got.Outcome.Reason != "partial_ready" {
		t.Fatalf("expected outcome.reason=partial_ready, got %+v", got.Outcome)
	}
	if !strings.Contains(got.ResultJSON, "rejected/") {
		t.Fatalf("expected rejected/ path in resultJson, got %s", got.ResultJSON)
	}
}

func TestLingshuAdmissionBlocksWhenUnconfigured(t *testing.T) {
	svc, _, userID, projectID := setupLingshuAppTest(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	// Remove the seeded provider so LingshuService().Status().Ready == false.
	if _, err := svc.LingshuService().Providers().Delete("maitang"); err != nil {
		t.Fatal(err)
	}
	_, err := svc.CreateTask(userID, CreateTaskRequest{
		ProjectID: projectID,
		Type:      "canvas_image",
		Provider:  "lingshu",
		Prompt:    "should fail precheck",
	})
	if err == nil || !strings.Contains(err.Error(), "服务商") {
		t.Fatalf("expected unconfigured provider error on admission, got %v", err)
	}
}

func TestLingshuExit1FailedWithProviderRequestIDOutcomeAndRecoverBlock(t *testing.T) {
	svc, _, userID, projectID := setupLingshuAppTest(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("x-request-id", "req-401")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error": map[string]any{"message": "HTTP 401 unauthorized"},
		})
	})

	created, err := svc.CreateTask(userID, CreateTaskRequest{
		ProjectID: projectID,
		Type:      "canvas_image",
		Provider:  "lingshu",
		Prompt:    "exit 1 with task id",
		Input: map[string]any{
			"lingshu": map[string]any{"apiMode": "images", "model": "gpt-image-2.6-flare", "aspectRatio": "1:1", "outputFormat": "png"},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() error = %v", err)
	}
	_ = svc.taskWorker().processNextTask()

	got, err := svc.Task(userID, created.ID)
	if err != nil {
		t.Fatalf("Task() error = %v", err)
	}
	if got.Status != model.TaskStatusFailed || got.ProviderRequestID == "" || got.ErrorCode != "lingshu_authentication" || got.NoAutoRetry {
		t.Fatalf("unexpected failed task: status=%s providerReq=%s errorCode=%s noAutoRetry=%v", got.Status, got.ProviderRequestID, got.ErrorCode, got.NoAutoRetry)
	}
	if got.Outcome == nil || got.Outcome.Phase != "failed" || got.Outcome.Regenerate != "confirm" || got.Outcome.Reason != "task_failed" {
		t.Fatalf("expected outcome failed/confirm/task_failed, got %+v", got.Outcome)
	}

	_, recoverErr := svc.TaskService().RecoverTask(localtask.WithManualRecovery(context.Background()), userID, created.ID)
	var appErr *kernel.AppError
	if !errors.As(recoverErr, &appErr) || appErr.Code != kernel.CodeInvalidArgument {
		t.Fatalf("expected InvalidArgument on RecoverTask for Lingshu failed task, got %v", recoverErr)
	}
}

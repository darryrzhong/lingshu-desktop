package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

type assistantTestEnv struct {
	router   *gin.Engine
	service  *app.Service
	clients  *agentops.ClientRegistry
	uiToken  string
	canvasID string
	hostHits map[string]int
}

func newAssistantTestEnv(t *testing.T, _ func(env *assistantTestEnv) http.Handler) *assistantTestEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "workspace.db")),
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
	dataDir := t.TempDir()
	service := app.NewLocal(repository.New(db), dataDir)
	owner, err := service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	canvasID := "assistant-canvas"
	doc := map[string]any{
		"id": canvasID, "title": "工作区回归", "revision": 0,
		"nodes":       []any{map[string]any{"id": "n1", "type": "text", "title": "起点", "position": map[string]any{"x": 0, "y": 0}}},
		"connections": []any{},
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpsertUserCanvasProject(owner.ID, encoded); err != nil {
		t.Fatal(err)
	}
	ui := newUISessionStore()
	router := gin.New()
	router.Use(RuntimeDependenciesMiddleware(defaultRuntimeDependencies(service)))
	api := router.Group("/api")
	clients := agentops.NewClientRegistry(dataDir)
	RegisterAgentOpsRoutes(api, service, agentops.NewStore(db), clients)
	return &assistantTestEnv{
		router:   router,
		service:  service,
		clients:  clients,
		uiToken:  ui.issue(owner.ID).Token,
		canvasID: canvasID,
		hostHits: map[string]int{},
	}
}

func (e *assistantTestEnv) opsRaw(op, opID, turnID, params string) (int, string) {
	body := `{"opId":` + strconv.Quote(opID) + `,"params":` + params + `}`
	request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18090/api/ops/"+op, strings.NewReader(body))
	request.Host = "127.0.0.1:18090"
	request.RemoteAddr = "127.0.0.1:12345"
	request.Header.Set("Content-Type", "application/json")
	if turnID != "" {
		request.Header.Set("X-Beeftv-Agent-Turn", turnID)
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, request)
	return rec.Code, rec.Body.String()
}

func (e *assistantTestEnv) call(t *testing.T, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	return e.callWithHeaders(t, method, path, body, map[string]string{"X-Beeftv-Ui-Session": e.uiToken})
}

func (e *assistantTestEnv) callWithTimeout(t *testing.T, timeout time.Duration, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	return e.callWithHeadersTimeout(t, timeout, method, path, body, map[string]string{"X-Beeftv-Ui-Session": e.uiToken})
}

func (e *assistantTestEnv) callWithHeaders(t *testing.T, method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	return e.callWithHeadersTimeout(t, 0, method, path, body, headers)
}

func (e *assistantTestEnv) callWithHeadersTimeout(t *testing.T, timeout time.Duration, method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, "http://127.0.0.1:18090/api"+path, strings.NewReader(body))
	if timeout > 0 {
		ctx, cancel := context.WithTimeout(request.Context(), timeout)
		defer cancel()
		request = request.WithContext(ctx)
	}
	request.Host = "127.0.0.1:18090"
	request.RemoteAddr = "127.0.0.1:12345"
	request.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		if value == "" {
			request.Header.Del(key)
			continue
		}
		request.Header.Set(key, value)
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, request)
	return rec
}

func decodeEnvelope(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var env struct {
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode envelope: %v (%s)", err, rec.Body.String())
	}
	return env.Data
}

package handler

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/prompttemplates"
	"infinite-canvas/backend/internal/workspace"
)

func buildHandlerTestPackZip(t *testing.T, version string) ([]byte, string, []byte, []byte) {
	t.Helper()
	// Valid 1x1 VP8L WebP
	thumbBytes := []byte{
		0x52, 0x49, 0x46, 0x46,
		0x1a, 0x00, 0x00, 0x00,
		0x57, 0x45, 0x42, 0x50,
		0x56, 0x50, 0x38, 0x4c,
		0x0d, 0x00, 0x00, 0x00,
		0x2f, 0x00, 0x00, 0x00,
		0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00,
	}
	img := image.NewRGBA(image.Rect(0, 0, 16, 20))
	for y := 0; y < 20; y++ {
		for x := 0; x < 16; x++ {
			img.SetRGBA(x, y, color.RGBA{R: 12, G: 180, B: 240, A: 255})
		}
	}
	var origBuf bytes.Buffer
	if err := png.Encode(&origBuf, img); err != nil {
		t.Fatal(err)
	}
	origBytes := origBuf.Bytes()

	manifest := prompttemplates.PackManifest{
		SchemaVersion: prompttemplates.ManifestSchemaVersion,
		PackVersion:   version,
		UpstreamRepo:  "freestylefly/awesome-gpt-image-2",
		UpstreamRef:   "cafebabe",
		GeneratedAt:   "2026-12-25T00:00:00Z",
		CaseCount:     1,
		Items: []prompttemplates.BuiltinManifestItem{
			{
				ID:            "builtin-101",
				CaseNumber:    101,
				Title:         "赛博霓虹人像 " + version,
				Prompt:        "Cyberpunk neon portrait, sharp details",
				Category:      "photography",
				Tags:          []string{"Cyberpunk", "Portrait"},
				Featured:      true,
				ThumbFile:     "case-101.webp",
				OriginalFile:  "case-101.png",
				ThumbWidth:    600,
				ThumbHeight:   750,
				NaturalWidth:  16,
				NaturalHeight: 20,
				AspectRatio:   "3:4",
				SourceLabel:   "@demo",
			},
		},
	}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	addEntry := func(name string, data []byte) {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	addEntry("manifest.json", manifestBytes)
	addEntry("LICENSE.txt", []byte("MIT"))
	addEntry("thumbs/case-101.webp", thumbBytes)
	addEntry("originals/case-101.png", origBytes)
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	raw := buf.Bytes()
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:]), thumbBytes, origBytes
}

func makeMultipartZipRequest(t *testing.T, targetURL string, zipBytes []byte, expectedSHA string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if expectedSHA != "" {
		if err := mw.WriteField("expectedSha256", expectedSHA); err != nil {
			t.Fatal(err)
		}
	}
	fw, err := mw.CreateFormFile("file", "pack.zip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fw.Write(zipBytes); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, targetURL, &body)
	req.Host = "127.0.0.1:18090"
	req.RemoteAddr = "127.0.0.1:12345"
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req
}

func TestPromptTemplateRoutesEndToEndAndSecurity(t *testing.T) {
	zipBytes, zipSHA, thumbBytes, origBytes := buildHandlerTestPackZip(t, "2026.12.25")
	zipName := "lingshu-prompt-templates-v2026.12.25.zip"

	var mockSrv *httptest.Server
	mockSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/prompt-templates-release.json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(prompttemplates.ReleaseManifest{
				SchemaVersion: 1,
				PackVersion:   "2026.12.25",
				UpstreamRepo:  "freestylefly/awesome-gpt-image-2",
				UpstreamRef:   "cafebabe",
				CaseCount:     1,
				ZipFileName:   zipName,
				DownloadURL:   mockSrv.URL + "/" + zipName,
				SizeBytes:     int64(len(zipBytes)),
				SHA256:        zipSHA,
				PublishedAt:   "2026-12-25T00:00:00Z",
				Notes:         "e2e test pack",
			})
		case "/" + zipName:
			w.Header().Set("Content-Length", strconv.Itoa(len(zipBytes)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(zipBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockSrv.Close()

	t.Setenv(prompttemplates.EnvManifestURL, mockSrv.URL+"/prompt-templates-release.json")

	trusted := true
	env := newAssistantTestEnv(t, nil)
	env.router = gin.New()
	env.router.Use(WorkspaceMiddleware(workspace.Context{ID: "local", DataDir: env.service.DataDir()}))
	deps := defaultRuntimeDependencies(env.service)
	deps.DesktopTrust = func(r *http.Request) bool { return trusted }
	RegisterDesktopCanvasAPIWithDependencies(env.router.Group("/api"), env.service, deps)

	// 1. Untrusted desktop write principal must get 403 on ALL write routes
	trusted = false
	writeChecks := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/workspace/lingshu/prompt-templates/pack/download", `{}`},
		{http.MethodPost, "/workspace/lingshu/prompt-templates/pack/cancel", `{}`},
		{http.MethodDelete, "/workspace/lingshu/prompt-templates/pack", ""},
		{http.MethodPut, "/workspace/lingshu/prompt-templates/builtin-101/favorite", `{"favorited":true}`},
		{http.MethodPost, "/workspace/lingshu/prompt-templates/custom", `{"title":"x","prompt":"y","category":"scene"}`},
		{http.MethodPut, "/workspace/lingshu/prompt-templates/custom/custom-1", `{"title":"x","prompt":"y","category":"scene"}`},
		{http.MethodDelete, "/workspace/lingshu/prompt-templates/custom/custom-1", ""},
		{http.MethodPost, "/workspace/lingshu/prompt-templates/builtin-101/materialize-resource", ""},
	}
	for _, wc := range writeChecks {
		rec := env.call(t, wc.method, wc.path, wc.body)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("untrusted write %s %s expected 403, got %d body=%s", wc.method, wc.path, rec.Code, rec.Body.String())
		}
	}
	// Multipart import also requires trusted desktop write principal
	untrustedImportRec := httptest.NewRecorder()
	env.router.ServeHTTP(untrustedImportRec, makeMultipartZipRequest(t, "http://127.0.0.1:18090/api/workspace/lingshu/prompt-templates/pack/import", zipBytes, zipSHA))
	if untrustedImportRec.Code != http.StatusForbidden {
		t.Fatalf("untrusted POST /pack/import expected 403, got %d", untrustedImportRec.Code)
	}
	trusted = true

	// External client header rejected on read routes too
	extRec := env.callWithHeaders(t, http.MethodGet, "/workspace/lingshu/prompt-templates", "", map[string]string{
		"X-Beeftv-Client": "external-mcp",
	})
	if extRec.Code != http.StatusForbidden {
		t.Fatalf("external client read expected 403, got %d", extRec.Code)
	}

	// 2. Uninstalled state: builtinCount=0, custom templates work immediately
	initRec := env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates", "")
	if initRec.Code != http.StatusOK {
		t.Fatalf("GET catalog failed: %d %s", initRec.Code, initRec.Body.String())
	}
	initData := decodeEnvelope(t, initRec)
	if initData["builtinCount"] != float64(0) || initData["customCount"] != float64(0) {
		t.Fatalf("expected 0 builtin/custom initially, got %+v", initData)
	}

	createRec := env.call(t, http.MethodPost, "/workspace/lingshu/prompt-templates/custom", `{"title":"我的自定义模板","prompt":"golden hour portrait","category":"photography","tags":["Portrait"],"aspectRatio":"3:4"}`)
	if createRec.Code != http.StatusOK {
		t.Fatalf("POST /custom failed: %d %s", createRec.Code, createRec.Body.String())
	}
	createdItem := decodeEnvelope(t, createRec)["item"].(map[string]any)
	customID := createdItem["id"].(string)

	// Update custom template (verifies PUT /custom/:id routes cleanly without conflicting with PUT /:id/favorite)
	updateRec := env.call(t, http.MethodPut, "/workspace/lingshu/prompt-templates/custom/"+customID, `{"title":"更新自定义模板","prompt":"golden hour portrait v2","category":"poster","tags":["Poster"],"aspectRatio":"4:3"}`)
	if updateRec.Code != http.StatusOK {
		t.Fatalf("PUT /custom/:id failed: %d %s", updateRec.Code, updateRec.Body.String())
	}
	if decodeEnvelope(t, updateRec)["item"].(map[string]any)["title"] != "更新自定义模板" {
		t.Fatalf("expected updated custom title")
	}

	// Favorite toggle
	favRec := env.call(t, http.MethodPut, "/workspace/lingshu/prompt-templates/builtin-101/favorite", `{"favorited":true}`)
	if favRec.Code != http.StatusOK {
		t.Fatalf("PUT /:id/favorite failed: %d %s", favRec.Code, favRec.Body.String())
	}

	// 3. Check update & async download from mock Release server
	checkRec := env.call(t, http.MethodPost, "/workspace/lingshu/prompt-templates/pack/check-update", `{}`)
	if checkRec.Code != http.StatusOK {
		t.Fatalf("POST /pack/check-update failed: %d %s", checkRec.Code, checkRec.Body.String())
	}
	checkData := decodeEnvelope(t, checkRec)
	if checkData["configured"] != true || checkData["hasUpdate"] != true {
		t.Fatalf("unexpected check-update response: %+v", checkData)
	}

	dlRec := env.call(t, http.MethodPost, "/workspace/lingshu/prompt-templates/pack/download", `{}`)
	if dlRec.Code != http.StatusOK {
		t.Fatalf("POST /pack/download failed: %d %s", dlRec.Code, dlRec.Body.String())
	}

	// Poll /pack/status until installed
	deadline := time.Now().Add(5 * time.Second)
	installed := false
	for time.Now().Before(deadline) {
		stRec := env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates/pack/status", "")
		if stRec.Code != http.StatusOK {
			t.Fatalf("GET /pack/status failed: %d %s", stRec.Code, stRec.Body.String())
		}
		stData := decodeEnvelope(t, stRec)
		if stData["state"] == "installed" && stData["installed"] == true {
			installed = true
			break
		}
		if stData["state"] == "error" {
			t.Fatalf("download entered error state: %+v", stData)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !installed {
		t.Fatalf("timed out waiting for download to finish")
	}

	// 4. Media endpoint: thumb & original + cache headers + nosniff + traversal rejection
	thumbRec := env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates/media/thumb/case-101.webp?v=2026.12.25", "")
	if thumbRec.Code != http.StatusOK {
		t.Fatalf("GET thumb failed: %d %s", thumbRec.Code, thumbRec.Body.String())
	}
	if thumbRec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff header")
	}
	if !strings.Contains(thumbRec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable cache header when ?v= present, got %q", thumbRec.Header().Get("Cache-Control"))
	}
	if !bytes.Equal(thumbRec.Body.Bytes(), thumbBytes) {
		t.Fatalf("thumb bytes mismatch")
	}

	origRec := env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates/media/original/case-101.png", "")
	if origRec.Code != http.StatusOK || origRec.Header().Get("Content-Type") != "image/png" || !bytes.Equal(origRec.Body.Bytes(), origBytes) {
		t.Fatalf("GET original failed: status=%d ct=%q len=%d", origRec.Code, origRec.Header().Get("Content-Type"), origRec.Body.Len())
	}
	if strings.Contains(origRec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("non-versioned media should not be immutable, got %q", origRec.Header().Get("Cache-Control"))
	}

	// Traversal & invalid extension rejection
	for _, badPath := range []string{
		"/workspace/lingshu/prompt-templates/media/bad/case-101.webp",
		"/workspace/lingshu/prompt-templates/media/thumb/case-101.svg",
		"/workspace/lingshu/prompt-templates/media/thumb/case..101.webp",
		"/workspace/lingshu/prompt-templates/media/original/.secret.png",
	} {
		rec := env.call(t, http.MethodGet, badPath, "")
		if rec.Code != http.StatusBadRequest {
			t.Errorf("bad media path %s expected 400, got %d body=%s", badPath, rec.Code, rec.Body.String())
		}
	}
	traversalRec := env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates/media/thumb/..%2Fmanifest.json", "")
	if traversalRec.Code != http.StatusBadRequest && traversalRec.Code != http.StatusNotFound {
		t.Fatalf("encoded traversal expected 400 or 404, got %d", traversalRec.Code)
	}

	// 5. Materialize builtin original -> idempotent resourceId + serves from /api/resources/:id/file
	mat1Rec := env.call(t, http.MethodPost, "/workspace/lingshu/prompt-templates/builtin-101/materialize-resource", "")
	if mat1Rec.Code != http.StatusOK {
		t.Fatalf("POST materialize #1 failed: %d %s", mat1Rec.Code, mat1Rec.Body.String())
	}
	mat1 := decodeEnvelope(t, mat1Rec)
	resID := mat1["resourceId"].(string)
	if resID == "" || mat1["storageKey"] != "resource:"+resID || mat1["url"] != "/api/resources/"+resID+"/file" {
		t.Fatalf("unexpected materialize #1 response: %+v", mat1)
	}
	mat2Rec := env.call(t, http.MethodPost, "/workspace/lingshu/prompt-templates/builtin-101/materialize-resource", "")
	if mat2Rec.Code != http.StatusOK {
		t.Fatalf("POST materialize #2 failed: %d %s", mat2Rec.Code, mat2Rec.Body.String())
	}
	mat2 := decodeEnvelope(t, mat2Rec)
	if mat2["resourceId"] != resID || mat2["deduplicated"] != true {
		t.Fatalf("expected idempotent materialize dedupe, got %+v", mat2)
	}
	fileRec := env.call(t, http.MethodGet, "/resources/"+resID+"/file", "")
	if fileRec.Code != http.StatusOK {
		t.Fatalf("GET materialized resource file failed: %d", fileRec.Code)
	}
	servedBytes, _ := io.ReadAll(fileRec.Body)
	if !bytes.Equal(servedBytes, origBytes) {
		t.Fatalf("materialized resource bytes do not match local original")
	}

	// 6. Uninstall official pack preserves custom template & favorites
	delPackRec := env.call(t, http.MethodDelete, "/workspace/lingshu/prompt-templates/pack", "")
	if delPackRec.Code != http.StatusOK {
		t.Fatalf("DELETE /pack failed: %d %s", delPackRec.Code, delPackRec.Body.String())
	}
	afterUninstall := decodeEnvelope(t, env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates", ""))
	if afterUninstall["builtinCount"] != float64(0) || afterUninstall["customCount"] != float64(1) {
		t.Fatalf("expected builtinCount=0 customCount=1 after uninstall, got %+v", afterUninstall)
	}

	// 7. Local .zip import via multipart endpoint + wrong SHA rejected
	badImportRec := httptest.NewRecorder()
	env.router.ServeHTTP(badImportRec, makeMultipartZipRequest(t, "http://127.0.0.1:18090/api/workspace/lingshu/prompt-templates/pack/import", zipBytes, strings.Repeat("f", 64)))
	if badImportRec.Code != http.StatusBadRequest {
		t.Fatalf("wrong expectedSha256 import expected 400, got %d body=%s", badImportRec.Code, badImportRec.Body.String())
	}

	goodImportRec := httptest.NewRecorder()
	env.router.ServeHTTP(goodImportRec, makeMultipartZipRequest(t, "http://127.0.0.1:18090/api/workspace/lingshu/prompt-templates/pack/import", zipBytes, zipSHA))
	if goodImportRec.Code != http.StatusOK {
		t.Fatalf("valid POST /pack/import failed: %d %s", goodImportRec.Code, goodImportRec.Body.String())
	}
	impData := decodeEnvelope(t, goodImportRec)
	if impData["installed"] != true || impData["installedSource"] != "local-import" {
		t.Fatalf("unexpected import response: %+v", impData)
	}

	// 8. Delete custom template
	delCustomRec := env.call(t, http.MethodDelete, "/workspace/lingshu/prompt-templates/custom/"+customID, "")
	if delCustomRec.Code != http.StatusOK {
		t.Fatalf("DELETE /custom/:id failed: %d %s", delCustomRec.Code, delCustomRec.Body.String())
	}

	// 9. Corrupt user JSON returns HTTP 409 and creates .corrupt backup
	userFile := filepath.Join(env.service.DataDir(), "lingshu", prompttemplates.UserStoreFileName)
	if err := os.WriteFile(userFile, []byte("{corrupt-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	corruptRec := env.call(t, http.MethodGet, "/workspace/lingshu/prompt-templates", "")
	if corruptRec.Code != http.StatusConflict {
		t.Fatalf("corrupt user json expected 409, got %d body=%s", corruptRec.Code, corruptRec.Body.String())
	}
	if _, err := os.Stat(userFile + ".corrupt"); err != nil {
		t.Fatalf("expected .corrupt backup on 409, err=%v", err)
	}

	// 10. Verify POST /pack/cancel route works when idle
	cancelRec := env.call(t, http.MethodPost, "/workspace/lingshu/prompt-templates/pack/cancel", `{"discardPartial":true}`)
	if cancelRec.Code != http.StatusOK {
		t.Fatalf("POST /pack/cancel failed: %d %s", cancelRec.Code, cancelRec.Body.String())
	}
}

func TestPromptTemplateRoutesRejectNonLoopback(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	env.router = gin.New()
	env.router.Use(WorkspaceMiddleware(workspace.Context{ID: "local", DataDir: env.service.DataDir()}))
	RegisterPromptTemplateRoutes(env.router.Group("/api"), env.service, env.service.DataDir(), env.service.ResourceService())

	req := httptest.NewRequest(http.MethodGet, "http://192.168.1.50:18090/api/workspace/lingshu/prompt-templates", nil)
	req.Host = "192.168.1.50:18090"
	req.RemoteAddr = "192.168.1.50:55555"
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-loopback host, got %d body=%s", rec.Code, rec.Body.String())
	}
	_ = fmt.Sprintf("verified non-loopback rejection")
}

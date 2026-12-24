package prompttemplates

import (
	"bytes"
	"context"
	"errors"
	"image/color"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/repository"
)

func newTestAssetService(t *testing.T, dataDir string) *asset.Service {
	t.Helper()
	db, err := database.Open(database.Config{Driver: "sqlite", DataDir: dataDir})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := database.ConfigurePool(db); err != nil {
		t.Fatalf("configure pool: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("migrate schema: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, sqlErr := db.DB(); sqlErr == nil {
			_ = sqlDB.Close()
		}
	})
	repo := repository.New(db)
	blobs := asset.NewFileStore(dataDir)
	return asset.NewService(asset.Dependencies{
		Repository:   repo,
		Blobs:        blobs,
		LocalStorage: true,
		DataDir:      dataDir,
	})
}

func TestStoreFavoritesCustomCRUDAndPermissions(t *testing.T) {
	dataDir := t.TempDir()
	store := NewStore(dataDir)

	// 1. Idempotent favorite toggles
	res, err := store.SetFavorite("builtin-10", true)
	if err != nil {
		t.Fatalf("SetFavorite true failed: %v", err)
	}
	if !res.Favorited || len(res.Favorites) != 1 || res.Favorites[0] != "builtin-10" {
		t.Fatalf("unexpected favorite result: %+v", res)
	}
	// Second true stays idempotent
	res, err = store.SetFavorite("builtin-10", true)
	if err != nil || len(res.Favorites) != 1 {
		t.Fatalf("favorite should be idempotent, got %+v err=%v", res, err)
	}

	// Verify POSIX 0600 permissions on non-Windows
	if runtime.GOOS != "windows" {
		info, statErr := os.Stat(store.UserFilePath())
		if statErr != nil {
			t.Fatalf("stat user file: %v", statErr)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("user file perm = %o, want 0600", perm)
		}
	}

	// 2. Create custom template + validation checks
	if _, err := store.CreateCustom(CustomTemplateInput{
		Title:    "",
		Prompt:   "ok",
		Category: "photography",
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected empty title validation error, got %v", err)
	}
	if _, err := store.CreateCustom(CustomTemplateInput{
		Title:    strings.Repeat("字", MaxTitleRunes+1),
		Prompt:   "ok",
		Category: "photography",
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected long title validation error, got %v", err)
	}
	if _, err := store.CreateCustom(CustomTemplateInput{
		Title:    "ok",
		Prompt:   strings.Repeat("a", MaxPromptRunes+1),
		Category: "photography",
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected long prompt validation error, got %v", err)
	}
	if _, err := store.CreateCustom(CustomTemplateInput{
		Title:    "ok",
		Prompt:   "ok",
		Category: "invalid-cat",
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected invalid category error, got %v", err)
	}
	if _, err := store.CreateCustom(CustomTemplateInput{
		Title:    "ok",
		Prompt:   "ok",
		Category: "photography",
		Tags:     []string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"},
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected too many tags error, got %v", err)
	}

	created, err := store.CreateCustom(CustomTemplateInput{
		Title:       "胶片肖像模板",
		Prompt:      "35mm film portrait, soft window light",
		Category:    "photography",
		Tags:        []string{"Film", "film", "Portrait"},
		AspectRatio: "3:4",
	})
	if err != nil {
		t.Fatalf("CreateCustom failed: %v", err)
	}
	if !strings.HasPrefix(created.ID, "custom-") || created.Source != "custom" || len(created.Tags) != 2 {
		t.Fatalf("unexpected created custom template: %+v", created)
	}

	// Favorite the custom template too
	if _, err := store.SetFavorite(created.ID, true); err != nil {
		t.Fatal(err)
	}

	// Update custom template
	updated, err := store.UpdateCustom(created.ID, CustomTemplateInput{
		Title:           "更新后的胶片肖像",
		Prompt:          "Updated prompt text",
		Category:        "poster",
		Tags:            []string{"Editorial"},
		AspectRatio:     "4:3",
		CoverResourceID: "res-cover-1",
	})
	if err != nil {
		t.Fatalf("UpdateCustom failed: %v", err)
	}
	if updated.Title != "更新后的胶片肖像" || updated.Category != "poster" || updated.ThumbURL != "/api/resources/res-cover-1/file" || !updated.Favorited {
		t.Fatalf("unexpected updated item: %+v", updated)
	}

	// Delete custom template removes it AND removes it from favorites
	delRes, err := store.DeleteCustom(created.ID)
	if err != nil {
		t.Fatalf("DeleteCustom failed: %v", err)
	}
	if delRes.DeletedID != created.ID || len(delRes.Favorites) != 1 || delRes.Favorites[0] != "builtin-10" {
		t.Fatalf("DeleteCustom should remove favorite for deleted custom id, got %+v", delRes)
	}
	if _, err := store.DeleteCustom(created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting already deleted template, got %v", err)
	}
}

func TestStoreCorruptFileBackupAndReject(t *testing.T) {
	dataDir := t.TempDir()
	store := NewStore(dataDir)

	if err := os.MkdirAll(filepath.Dir(store.UserFilePath()), 0o750); err != nil {
		t.Fatal(err)
	}
	corruptContent := []byte(`{"schemaVersion": 1, "favorites": [BROKEN`)
	if err := os.WriteFile(store.UserFilePath(), corruptContent, 0o600); err != nil {
		t.Fatal(err)
	}

	// Catalog must fail with ErrUserStoreCorrupted and create .corrupt backup without clobbering original
	if _, err := store.Catalog(PackStatusSnapshot{}); !errors.Is(err, ErrUserStoreCorrupted) {
		t.Fatalf("expected ErrUserStoreCorrupted on Catalog, got %v", err)
	}
	backupPath := store.UserFilePath() + ".corrupt"
	backupBytes, err := os.ReadFile(backupPath)
	if err != nil {
		t.Fatalf("expected .corrupt backup file to exist: %v", err)
	}
	if !bytes.Equal(backupBytes, corruptContent) {
		t.Fatalf(".corrupt backup content mismatch: got %q", string(backupBytes))
	}

	// Writes must ALSO refuse to silently overwrite corrupt file
	if _, err := store.CreateCustom(CustomTemplateInput{
		Title:    "Should Fail",
		Prompt:   "Should not overwrite corrupt file",
		Category: "scene",
	}); !errors.Is(err, ErrUserStoreCorrupted) {
		t.Fatalf("expected ErrUserStoreCorrupted on CreateCustom, got %v", err)
	}
	origStillCorrupt, err := os.ReadFile(store.UserFilePath())
	if err != nil || !bytes.Equal(origStillCorrupt, corruptContent) {
		t.Fatalf("original corrupt file must not be overwritten")
	}
}

func TestStoreResolveMediaSecurity(t *testing.T) {
	dataDir := t.TempDir()
	svc := NewService(dataDir)
	validBytes, validSHA := buildValidTestPackZip(t, "2026.12.25", 1)
	zipPath := filepath.Join(t.TempDir(), "pack.zip")
	if err := os.WriteFile(zipPath, validBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), zipPath, validSHA); err != nil {
		t.Fatal(err)
	}

	if _, mime, err := svc.Store.ResolveMediaFile("thumb", "case-1.webp"); err != nil || mime != "image/webp" {
		t.Fatalf("expected valid thumb image/webp, got mime=%q err=%v", mime, err)
	}
	if _, mime, err := svc.Store.ResolveMediaFile("original", "case-1.png"); err != nil || mime != "image/png" {
		t.Fatalf("expected valid original image/png, got mime=%q err=%v", mime, err)
	}

	invalidCases := [][2]string{
		{"badvariant", "case-1.webp"},
		{"../thumbs", "case-1.webp"},
		{"thumb", "../manifest.json"},
		{"thumb", "sub/case-1.webp"},
		{"thumb", ".hidden.webp"},
		{"thumb", "case-1.svg"},
		{"original", "case-1.html"},
		{"original", "case..1.png"},
	}
	for _, tc := range invalidCases {
		if _, _, err := svc.Store.ResolveMediaFile(tc[0], tc[1]); !errors.Is(err, ErrValidation) {
			t.Errorf("ResolveMediaFile(%q, %q) expected ErrValidation, got %v", tc[0], tc[1], err)
		}
	}
}

func TestMaterializeResourceIdempotentAndFallback(t *testing.T) {
	dataDir := t.TempDir()
	resSvc := newTestAssetService(t, dataDir)
	svc := NewService(dataDir)

	validBytes, validSHA := buildValidTestPackZip(t, "2026.12.25", 2)
	zipPath := filepath.Join(t.TempDir(), "pack.zip")
	if err := os.WriteFile(zipPath, validBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PackManager.ImportLocalZipFile(context.Background(), zipPath, validSHA); err != nil {
		t.Fatal(err)
	}

	const userID = "u-local-1"

	// 1. First materialize of builtin-1 imports local originals/case-1.png (0 network calls)
	first, err := svc.Store.MaterializeResource(context.Background(), userID, "builtin-1", resSvc)
	if err != nil {
		t.Fatalf("MaterializeResource #1 failed: %v", err)
	}
	if first.ResourceID == "" || first.StorageKey != "resource:"+first.ResourceID || first.URL != "/api/resources/"+first.ResourceID+"/file" {
		t.Fatalf("unexpected materialize result #1: %+v", first)
	}
	if first.Width != 12 || first.Height != 16 || first.MimeType != "image/png" || first.Deduplicated {
		t.Fatalf("unexpected metadata on #1: %+v", first)
	}

	// 2. Second materialize of builtin-1 is idempotent by content SHA-256
	second, err := svc.Store.MaterializeResource(context.Background(), userID, "builtin-1", resSvc)
	if err != nil {
		t.Fatalf("MaterializeResource #2 failed: %v", err)
	}
	if second.ResourceID != first.ResourceID || !second.Deduplicated {
		t.Fatalf("expected idempotent dedupe returning same resourceId, got #1=%+v #2=%+v", first, second)
	}

	// 3. Missing original falls back to local thumbs/<thumbFile>
	orig2Path := filepath.Join(svc.Store.PackDir(), "originals", "case-2.png")
	if err := os.Remove(orig2Path); err != nil {
		t.Fatal(err)
	}
	fallback, err := svc.Store.MaterializeResource(context.Background(), userID, "builtin-2", resSvc)
	if err != nil {
		t.Fatalf("MaterializeResource thumb fallback failed: %v", err)
	}
	if fallback.ResourceID == "" || fallback.MimeType != "image/webp" {
		t.Fatalf("expected thumb webp fallback, got %+v", fallback)
	}

	// 4. Custom template with coverResourceId reuses existing resource without re-importing
	coverBytes := makeMinimalPNGBytes(t, 20, 20, color.RGBA{R: 200, G: 50, B: 80, A: 255})
	coverRes, _, err := resSvc.StoreLocalFileWithUploadKey(
		userID, "image", "cover.png", "image/png", int64(len(coverBytes)), 20, 20, 0,
		bytes.NewReader(coverBytes), "custom-cover-key",
	)
	if err != nil {
		t.Fatalf("seed custom cover resource: %v", err)
	}
	customWithCover, err := svc.Store.CreateCustom(CustomTemplateInput{
		Title:           "带封面的自定义模板",
		Prompt:          "custom prompt",
		Category:        "illustration",
		CoverResourceID: coverRes.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	reused, err := svc.Store.MaterializeResource(context.Background(), userID, customWithCover.ID, resSvc)
	if err != nil {
		t.Fatalf("MaterializeResource custom cover failed: %v", err)
	}
	if reused.ResourceID != coverRes.ID || !reused.Deduplicated {
		t.Fatalf("expected reuse of coverResourceId=%s, got %+v", coverRes.ID, reused)
	}

	// 5. Custom template without coverResourceId returns ErrValidation
	customNoCover, err := svc.Store.CreateCustom(CustomTemplateInput{
		Title:    "纯文本模板",
		Prompt:   "text only prompt",
		Category: "scene",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.MaterializeResource(context.Background(), userID, customNoCover.ID, resSvc); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for custom template without cover, got %v", err)
	}
}

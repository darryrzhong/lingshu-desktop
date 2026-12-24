package lingshu

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"lingshu/pkg/domain"
)

func TestMaskAPIKey(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"   ", ""},
		{"short", "••••••••"},
		{"12345678", "••••••••"},
		{"sk-1234567890abcd", "sk-••••abcd"},
		{"  sk-abcdef9876  ", "sk-••••9876"},
	}
	for _, tc := range cases {
		if got := MaskAPIKey(tc.in); got != tc.want {
			t.Fatalf("MaskAPIKey(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestProviderStoreEmptyNeverReadsSiblingRepo(t *testing.T) {
	// Even when LINGSHU_CONFIG points to a valid sibling providers.local.json
	// and a sibling lingshu/config/providers.local.json exists, ProviderStore
	// MUST ignore it and report an empty unconfigured state.
	root := t.TempDir()
	siblingCfg := filepath.Join(root, "lingshu", "config", "providers.local.json")
	if err := os.MkdirAll(filepath.Dir(siblingCfg), 0o755); err != nil {
		t.Fatal(err)
	}
	siblingBody := `{"schema_version":1,"default_provider":"sibling","providers":[{"provider_id":"sibling","name":"Sibling","adapter":"openai","base_url":"https://sibling.example/v1","api_key":"sk-sibling-never-read"}]}`
	if err := os.WriteFile(siblingCfg, []byte(siblingBody), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("LINGSHU_CONFIG", siblingCfg)

	appDataDir := filepath.Join(root, "desktop-data")
	svc := NewService(appDataDir, nil)
	status := svc.Status()
	if status.Ready {
		t.Fatalf("expected Ready=false for fresh appDataDir, got %+v", status)
	}
	if status.ActiveProviderID != "" || len(status.Providers) != 0 {
		t.Fatalf("expected empty providers, got active=%q providers=%+v", status.ActiveProviderID, status.Providers)
	}
	if len(status.Issues) == 0 || status.Issues[0].Code != "provider_not_configured" {
		t.Fatalf("expected provider_not_configured issue, got %+v", status.Issues)
	}
	if _, err := svc.Providers().Resolve(""); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation when resolving empty store, got %v", err)
	}
}

func TestProviderStoreCRUDPermissionsAndActivationFallback(t *testing.T) {
	appDataDir := t.TempDir()
	store := NewProviderStore(appDataDir)

	// 1. Create first provider: auto-slug ID + auto-activate + 0600 file perms.
	const key1 = "sk-first-provider-secret-1111"
	p1, list1, err := store.Create(ProviderInput{
		Name:    "Maitang XX",
		BaseURL: "https://api.example.com/v1",
		APIKey:  key1,
	})
	if err != nil {
		t.Fatalf("Create(1) err = %v", err)
	}
	if p1.ProviderID != "maitang-xx" || !p1.IsActive || !p1.HasAPIKey || p1.APIKeyMasked != "sk-••••1111" {
		t.Fatalf("unexpected created provider 1: %+v", p1)
	}
	if list1.ActiveProviderID != "maitang-xx" || len(list1.Providers) != 1 {
		t.Fatalf("unexpected list1: %+v", list1)
	}

	if runtime.GOOS != "windows" {
		info, statErr := os.Stat(store.FilePath())
		if statErr != nil {
			t.Fatalf("stat providers file: %v", statErr)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("expected 0600 permissions, got %04o", info.Mode().Perm())
		}
	}

	// Verify file on disk is human-readable plaintext JSON.
	rawDisk, err := os.ReadFile(store.FilePath())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawDisk), key1) || !strings.Contains(string(rawDisk), `"schema_version": 1`) {
		t.Fatalf("expected readable plaintext JSON on disk, got:\n%s", string(rawDisk))
	}

	// 2. Duplicate explicit providerId is rejected with ErrProviderConflict.
	if _, _, err := store.Create(ProviderInput{
		ProviderID: "maitang-xx",
		Name:       "Dup",
		BaseURL:    "https://dup.example.com/v1",
		APIKey:     "sk-dup-1234567890",
	}); !errors.Is(err, ErrProviderConflict) {
		t.Fatalf("expected ErrProviderConflict, got %v", err)
	}

	// 3. Create second provider with same name -> auto-suffixed unique slug, keeps first active.
	const key2 = "sk-second-provider-secret-2222"
	p2, list2, err := store.Create(ProviderInput{
		Name:    "Maitang XX",
		BaseURL: "https://backup.example.com/v1",
		APIKey:  key2,
	})
	if err != nil {
		t.Fatalf("Create(2) err = %v", err)
	}
	if p2.ProviderID != "maitang-xx-2" || p2.IsActive {
		t.Fatalf("unexpected provider 2: %+v", p2)
	}
	if list2.ActiveProviderID != "maitang-xx" || len(list2.Providers) != 2 {
		t.Fatalf("unexpected list2: %+v", list2)
	}

	// 4. Update with APIKey == nil preserves existing secret.
	updated1, _, err := store.Update(p1.ProviderID, ProviderUpdateInput{
		Name:    "Maitang Primary",
		Adapter: "openai",
		BaseURL: "https://primary.example.com/v1",
		APIKey:  nil,
	})
	if err != nil {
		t.Fatalf("Update(nil key) err = %v", err)
	}
	if updated1.Name != "Maitang Primary" || updated1.APIKeyMasked != "sk-••••1111" {
		t.Fatalf("unexpected updated1: %+v", updated1)
	}
	sec1, err := store.GetSecret(p1.ProviderID)
	if err != nil || sec1.APIKey != key1 {
		t.Fatalf("expected preserved key1, got sec=%+v err=%v", sec1, err)
	}

	// Empty non-nil APIKey on update must be rejected.
	emptyKey := "   "
	if _, _, err := store.Update(p1.ProviderID, ProviderUpdateInput{
		Name:    "Maitang Primary",
		BaseURL: "https://primary.example.com/v1",
		APIKey:  &emptyKey,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for blank non-nil apiKey, got %v", err)
	}

	// Update with new non-empty APIKey replaces stored secret.
	newKey1 := "sk-rotated-primary-9999"
	updated1b, _, err := store.Update(p1.ProviderID, ProviderUpdateInput{
		Name:    "Maitang Primary",
		BaseURL: "https://primary.example.com/v1",
		APIKey:  &newKey1,
	})
	if err != nil || updated1b.APIKeyMasked != "sk-••••9999" {
		t.Fatalf("Update(new key) got %+v err=%v", updated1b, err)
	}

	// 5. Activate second provider.
	act2, listAct, err := store.Activate(p2.ProviderID)
	if err != nil || !act2.IsActive || listAct.ActiveProviderID != p2.ProviderID {
		t.Fatalf("Activate(p2) got act=%+v list=%+v err=%v", act2, listAct, err)
	}

	// 6. Delete active provider -> falls back to remaining first provider.
	afterDel2, err := store.Delete(p2.ProviderID)
	if err != nil {
		t.Fatalf("Delete(p2) err = %v", err)
	}
	if afterDel2.ActiveProviderID != p1.ProviderID || len(afterDel2.Providers) != 1 || !afterDel2.Providers[0].IsActive {
		t.Fatalf("expected fallback to p1, got %+v", afterDel2)
	}

	// 7. Delete last provider -> active cleared and status unready.
	afterDel1, err := store.Delete(p1.ProviderID)
	if err != nil {
		t.Fatalf("Delete(p1) err = %v", err)
	}
	if afterDel1.ActiveProviderID != "" || len(afterDel1.Providers) != 0 {
		t.Fatalf("expected empty store, got %+v", afterDel1)
	}
	_, _, ready := store.Inspect()
	if ready {
		t.Fatal("expected ready=false after deleting last provider")
	}
}

func TestProviderStoreManualEditImmediateEffectAndCorruptedJSONProtection(t *testing.T) {
	appDataDir := t.TempDir()
	store := NewProviderStore(appDataDir)

	if _, _, err := store.Create(ProviderInput{
		ProviderID: "manual-1",
		Name:       "Initial",
		BaseURL:    "https://init.example.com/v1",
		APIKey:     "sk-init-secret-1234",
	}); err != nil {
		t.Fatalf("Create err = %v", err)
	}

	// Simulate user editing <appDataDir>/lingshu-providers.json in an external editor.
	editedJSON := `{
  "schema_version": 1,
  "active_provider_id": "manual-edited",
  "providers": [
    {
      "provider_id": "manual-edited",
      "name": "Hand Edited Provider",
      "adapter": "openai",
      "base_url": "https://hand-edited.example.com/v1",
      "api_key": "sk-hand-edited-5678"
    }
  ]
}
`
	if err := os.WriteFile(store.FilePath(), []byte(editedJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	list, issues, ready := store.Inspect()
	if !ready || len(issues) != 0 {
		t.Fatalf("expected ready=true after hand edit, got ready=%v issues=%+v", ready, issues)
	}
	if list.ActiveProviderID != "manual-edited" || len(list.Providers) != 1 || list.Providers[0].Name != "Hand Edited Provider" || list.Providers[0].APIKeyMasked != "sk-••••5678" {
		t.Fatalf("external hand edit did not take effect immediately: %+v", list)
	}

	// Corrupt the JSON manually -> Inspect degrades gracefully and writes REFUSE to overwrite.
	corrupted := "{ invalid json hand edit"
	if err := os.WriteFile(store.FilePath(), []byte(corrupted), 0o600); err != nil {
		t.Fatal(err)
	}
	badList, badIssues, badReady := store.Inspect()
	if badReady || len(badList.Providers) != 0 || len(badIssues) == 0 || badIssues[0].Code != "config_invalid_json" {
		t.Fatalf("expected graceful degradation on corrupted JSON, got ready=%v list=%+v issues=%+v", badReady, badList, badIssues)
	}

	if _, _, err := store.Create(ProviderInput{
		Name:    "Should Not Overwrite",
		BaseURL: "https://new.example.com/v1",
		APIKey:  "sk-new-secret-9999",
	}); !errors.Is(err, ErrConfigCorrupted) {
		t.Fatalf("expected ErrConfigCorrupted on Create over broken JSON, got %v", err)
	}
	if _, _, err := store.Activate("manual-edited"); !errors.Is(err, ErrConfigCorrupted) {
		t.Fatalf("expected ErrConfigCorrupted on Activate over broken JSON, got %v", err)
	}
	if _, err := store.Delete("manual-edited"); !errors.Is(err, ErrConfigCorrupted) {
		t.Fatalf("expected ErrConfigCorrupted on Delete over broken JSON, got %v", err)
	}

	// Verify the user's broken file was untouched byte-for-byte.
	preserved, err := os.ReadFile(store.FilePath())
	if err != nil || string(preserved) != corrupted {
		t.Fatalf("corrupted user file was modified! err=%v got=%q", err, string(preserved))
	}
}

func TestProviderStoreValidationRejectsInvalidInputs(t *testing.T) {
	store := NewProviderStore(t.TempDir())
	badCases := []ProviderInput{
		{Name: "", BaseURL: "https://api.example.com/v1", APIKey: "sk-valid-key"},
		{Name: "Bad Adapter", Adapter: "anthropic", BaseURL: "https://api.example.com/v1", APIKey: "sk-valid-key"},
		{Name: "Bad URL Scheme", BaseURL: "ftp://api.example.com/v1", APIKey: "sk-valid-key"},
		{Name: "URL With Creds", BaseURL: "https://user:pass@api.example.com/v1", APIKey: "sk-valid-key"},
		{Name: "URL With Query", BaseURL: "https://api.example.com/v1?foo=bar", APIKey: "sk-valid-key"},
		{Name: "Missing Key", BaseURL: "https://api.example.com/v1", APIKey: ""},
		{Name: "Key With Newline", BaseURL: "https://api.example.com/v1", APIKey: "sk-line1\nline2"},
		{ProviderID: "bad id with spaces", Name: "Bad ID", BaseURL: "https://api.example.com/v1", APIKey: "sk-valid-key"},
	}
	for _, in := range badCases {
		if _, _, err := store.Create(in); !errors.Is(err, ErrValidation) {
			t.Fatalf("Create(%+v) expected ErrValidation, got %v", in, err)
		}
	}
}

func TestProviderStoreUpdateModelsAndPreserveOnUpdate(t *testing.T) {
	store := NewProviderStore(t.TempDir())

	created, _, err := store.Create(ProviderInput{
		ProviderID: "main",
		Name:       "Main Provider",
		BaseURL:    "https://api.example.com/v1",
		APIKey:     "sk-main-secret-1234",
	})
	if err != nil {
		t.Fatalf("Create err = %v", err)
	}
	if !created.ImageEnabled || !created.TextEnabled || created.EnabledImageModels != nil || created.EnabledTextModels != nil {
		t.Fatalf("expected default enabled=true and nil whitelists, got %+v", created)
	}

	// Inject custom SDK capability overrides into on-disk JSON to verify Update & UpdateModels preserve them.
	raw, err := os.ReadFile(store.FilePath())
	if err != nil {
		t.Fatal(err)
	}
	var cfg providersFile
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Providers[0].Models = map[string]domain.Capability{
		"custom-img": {Generate: true, Edit: true},
	}
	encoded, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(store.FilePath(), encoded, 0o600); err != nil {
		t.Fatal(err)
	}

	// 1. UpdateModels trims, deduplicates case-insensitively preserving order and first spelling.
	imgList := []string{"  gpt-image-2  ", "GPT-IMAGE-2", "gemini-2.5-flash-image"}
	txtList := []string{"gpt-4.1-mini", "GPT-4.1-MINI", "  deepseek-chat "}
	imgEnabled := true
	txtEnabled := false
	updated, list, err := store.UpdateModels("main", ProviderModelsUpdateInput{
		ImageEnabled:       &imgEnabled,
		TextEnabled:        &txtEnabled,
		EnabledImageModels: &imgList,
		EnabledTextModels:  &txtList,
	})
	if err != nil {
		t.Fatalf("UpdateModels err = %v", err)
	}
	if !updated.ImageEnabled || updated.TextEnabled {
		t.Fatalf("unexpected switches: %+v", updated)
	}
	if updated.EnabledImageModels == nil || len(*updated.EnabledImageModels) != 2 || (*updated.EnabledImageModels)[0] != "gpt-image-2" || (*updated.EnabledImageModels)[1] != "gemini-2.5-flash-image" {
		t.Fatalf("unexpected image whitelist: %+v", updated.EnabledImageModels)
	}
	if updated.EnabledTextModels == nil || len(*updated.EnabledTextModels) != 2 || (*updated.EnabledTextModels)[0] != "gpt-4.1-mini" || (*updated.EnabledTextModels)[1] != "deepseek-chat" {
		t.Fatalf("unexpected text whitelist: %+v", updated.EnabledTextModels)
	}
	if len(list.Providers) != 1 || list.Providers[0].TextEnabled {
		t.Fatalf("unexpected list after UpdateModels: %+v", list)
	}

	// 2. Basic ProviderStore.Update MUST preserve ImageEnabled, TextEnabled, EnabledImageModels, EnabledTextModels, and Models.
	afterBasicUpdate, _, err := store.Update("main", ProviderUpdateInput{
		Name:    "Main Renamed",
		Adapter: "openai",
		BaseURL: "https://renamed.example.com/v1",
	})
	if err != nil {
		t.Fatalf("Update err = %v", err)
	}
	if !afterBasicUpdate.ImageEnabled || afterBasicUpdate.TextEnabled ||
		afterBasicUpdate.EnabledImageModels == nil || len(*afterBasicUpdate.EnabledImageModels) != 2 ||
		afterBasicUpdate.EnabledTextModels == nil || len(*afterBasicUpdate.EnabledTextModels) != 2 {
		t.Fatalf("basic Update lost model enablement config: %+v", afterBasicUpdate)
	}
	rec, err := store.GetRecord("main")
	if err != nil {
		t.Fatal(err)
	}
	if rec.Models == nil || !rec.Models["custom-img"].Generate {
		t.Fatalf("basic Update lost SDK Models map: %+v", rec.Models)
	}

	// 3. Empty non-nil whitelist is preserved distinctly from nil; nil switches keep existing values; nil whitelist resets to auto-discovery.
	emptyList := []string{}
	afterEmpty, _, err := store.UpdateModels("main", ProviderModelsUpdateInput{
		EnabledImageModels: &emptyList,
		EnabledTextModels:  nil,
	})
	if err != nil {
		t.Fatalf("UpdateModels(empty/nil) err = %v", err)
	}
	if !afterEmpty.ImageEnabled || afterEmpty.TextEnabled {
		t.Fatalf("nil switch should preserve previous switch values, got %+v", afterEmpty)
	}
	if afterEmpty.EnabledImageModels == nil || len(*afterEmpty.EnabledImageModels) != 0 {
		t.Fatalf("expected non-nil empty image whitelist, got %+v", afterEmpty.EnabledImageModels)
	}
	if afterEmpty.EnabledTextModels != nil {
		t.Fatalf("expected nil text whitelist (auto-discovery), got %+v", afterEmpty.EnabledTextModels)
	}

	// 4. Validation errors.
	tooMany := make([]string, maxEnabledModelsPerCategory+1)
	for i := range tooMany {
		tooMany[i] = "model-" + string(rune('a'+(i%26))) + "-" + strings.Repeat("x", i%5+1) + string(rune('0'+(i/26)))
	}
	badLists := [][]string{
		{""},
		{"   "},
		{"auto"},
		{"AUTO"},
		{"  Auto "},
		{"gpt-4\nnewline"},
		{"gpt-4\x00null"},
		{"gpt-4\ttab"},
		{strings.Repeat("m", maxModelIDRuneLength+1)},
		tooMany,
	}
	for _, bad := range badLists {
		listCopy := bad
		if _, _, err := store.UpdateModels("main", ProviderModelsUpdateInput{EnabledImageModels: &listCopy}); !errors.Is(err, ErrValidation) {
			t.Fatalf("UpdateModels(image=%q) expected ErrValidation, got %v", bad[0], err)
		}
		if _, _, err := store.UpdateModels("main", ProviderModelsUpdateInput{EnabledTextModels: &listCopy}); !errors.Is(err, ErrValidation) {
			t.Fatalf("UpdateModels(text=%q) expected ErrValidation, got %v", bad[0], err)
		}
	}

	if _, _, err := store.UpdateModels("", ProviderModelsUpdateInput{}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for empty provider id, got %v", err)
	}
	if _, _, err := store.UpdateModels("missing", ProviderModelsUpdateInput{}); !errors.Is(err, ErrProviderNotFound) {
		t.Fatalf("expected ErrProviderNotFound, got %v", err)
	}

	// 5. Corrupted config returns ErrConfigCorrupted.
	if err := os.WriteFile(store.FilePath(), []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.UpdateModels("main", ProviderModelsUpdateInput{}); !errors.Is(err, ErrConfigCorrupted) {
		t.Fatalf("expected ErrConfigCorrupted, got %v", err)
	}
}

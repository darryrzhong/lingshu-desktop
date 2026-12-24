package lingshu

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"infinite-canvas/backend/internal/securefile"

	"lingshu/pkg/domain"
	sdk "lingshu/pkg/lingshu"
)

const (
	ProvidersFileName           = "lingshu-providers.json"
	ExpectedSchemaVersion       = domain.SchemaVersion
	maxEnabledModelsPerCategory = 200
	maxModelIDRuneLength        = 200
)

var (
	// ErrConfigCorrupted indicates <appDataDir>/lingshu-providers.json is not valid JSON
	// or has an unsupported schema_version. Writes refuse to overwrite it silently.
	ErrConfigCorrupted = errors.New("lingshu providers config corrupted")
	// ErrProviderNotFound indicates the requested provider ID does not exist.
	ErrProviderNotFound = errors.New("lingshu provider not found")
	// ErrProviderConflict indicates a duplicate provider ID.
	ErrProviderConflict = errors.New("lingshu provider conflict")
	// ErrValidation indicates invalid user-supplied provider input.
	ErrValidation = errors.New("lingshu validation error")
)

// ProviderRecord is the on-disk representation stored in <appDataDir>/lingshu-providers.json
// with POSIX 0600 permissions so users can also hand-edit the file directly.
type ProviderRecord struct {
	ID                 string                       `json:"provider_id"`
	Name               string                       `json:"name"`
	Adapter            string                       `json:"adapter"`
	BaseURL            string                       `json:"base_url"`
	APIKey             string                       `json:"api_key"`
	Models             map[string]domain.Capability `json:"models,omitempty"`
	ImageEnabled       *bool                        `json:"image_enabled,omitempty"`
	TextEnabled        *bool                        `json:"text_enabled,omitempty"`
	EnabledImageModels *[]string                    `json:"enabled_image_models,omitempty"`
	EnabledTextModels  *[]string                    `json:"enabled_text_models,omitempty"`
}

// IsImageEnabled reports whether image generation models are enabled for this provider (defaults to true).
func (r ProviderRecord) IsImageEnabled() bool {
	return r.ImageEnabled == nil || *r.ImageEnabled
}

// IsTextEnabled reports whether text/chat models are enabled for this provider (defaults to true).
func (r ProviderRecord) IsTextEnabled() bool {
	return r.TextEnabled == nil || *r.TextEnabled
}

// ToSDKSpec converts a stored provider record to the in-process SDK ProviderSpec.
func (r ProviderRecord) ToSDKSpec() sdk.ProviderSpec {
	var models map[string]domain.Capability
	if len(r.Models) > 0 {
		models = make(map[string]domain.Capability, len(r.Models))
		for k, v := range r.Models {
			models[k] = v
		}
	}
	return sdk.ProviderSpec{
		ID:      strings.TrimSpace(r.ID),
		Name:    strings.TrimSpace(r.Name),
		Adapter: strings.TrimSpace(r.Adapter),
		BaseURL: strings.TrimSpace(r.BaseURL),
		APIKey:  r.APIKey,
		Models:  models,
	}
}

type providersFile struct {
	SchemaVersion    int              `json:"schema_version"`
	ActiveProviderID string           `json:"active_provider_id"`
	Providers        []ProviderRecord `json:"providers"`
}

// ProviderSummary is the secret-free view returned by status and provider list endpoints.
type ProviderSummary struct {
	ProviderID         string    `json:"providerId"`
	Name               string    `json:"name"`
	Adapter            string    `json:"adapter"`
	BaseURL            string    `json:"baseUrl"`
	HasAPIKey          bool      `json:"hasApiKey"`
	APIKeyMasked       string    `json:"apiKeyMasked"`
	IsActive           bool      `json:"isActive"`
	ImageEnabled       bool      `json:"imageEnabled"`
	TextEnabled        bool      `json:"textEnabled"`
	EnabledImageModels *[]string `json:"enabledImageModels,omitempty"`
	EnabledTextModels  *[]string `json:"enabledTextModels,omitempty"`
}

// ProvidersList is returned by GET /workspace/lingshu/providers.
type ProvidersList struct {
	ActiveProviderID string            `json:"activeProviderId"`
	Providers        []ProviderSummary `json:"providers"`
}

// ProviderSecret is returned exclusively by GET /workspace/lingshu/providers/:id/secret.
type ProviderSecret struct {
	ProviderID string `json:"providerId"`
	APIKey     string `json:"apiKey"`
}

// ProviderInput is the payload for creating a new provider.
type ProviderInput struct {
	ProviderID string `json:"providerId,omitempty"`
	Name       string `json:"name"`
	Adapter    string `json:"adapter,omitempty"`
	BaseURL    string `json:"baseUrl"`
	APIKey     string `json:"apiKey"`
}

// ProviderUpdateInput is the payload for updating an existing provider.
// Nil APIKey preserves the existing stored key.
type ProviderUpdateInput struct {
	Name    string  `json:"name"`
	Adapter string  `json:"adapter,omitempty"`
	BaseURL string  `json:"baseUrl"`
	APIKey  *string `json:"apiKey,omitempty"`
}

// ProviderModelsUpdateInput is the payload for PUT /api/workspace/lingshu/providers/:id/models.
// Nil ImageEnabled / TextEnabled keeps the existing switch state.
// Nil EnabledImageModels / EnabledTextModels resets to auto-discovery mode;
// non-nil slices (including empty) save a strict whitelist.
type ProviderModelsUpdateInput struct {
	ImageEnabled       *bool     `json:"imageEnabled,omitempty"`
	TextEnabled        *bool     `json:"textEnabled,omitempty"`
	EnabledImageModels *[]string `json:"enabledImageModels"`
	EnabledTextModels  *[]string `json:"enabledTextModels"`
}

func cloneStringSlicePtr(in *[]string) *[]string {
	if in == nil {
		return nil
	}
	cp := make([]string, len(*in))
	copy(cp, *in)
	return &cp
}

func boolPtr(v bool) *bool {
	return &v
}

func validateEnabledModelList(in *[]string, categoryLabel string) (*[]string, error) {
	if in == nil {
		return nil, nil
	}
	if len(*in) > maxEnabledModelsPerCategory {
		return nil, fmt.Errorf("%w: %s白名单最多支持 %d 个模型", ErrValidation, categoryLabel, maxEnabledModelsPerCategory)
	}
	out := make([]string, 0, len(*in))
	seen := make(map[string]struct{}, len(*in))
	for _, raw := range *in {
		for _, r := range raw {
			if unicode.IsControl(r) {
				return nil, fmt.Errorf("%w: %s ID 不能包含换行或控制字符", ErrValidation, categoryLabel)
			}
		}
		trimmed := strings.TrimSpace(raw)
		n := utf8.RuneCountInString(trimmed)
		if n < 1 || n > maxModelIDRuneLength {
			return nil, fmt.Errorf("%w: %s ID 长度需在 1--%d 个字符之间", ErrValidation, categoryLabel, maxModelIDRuneLength)
		}
		if strings.EqualFold(trimmed, "auto") {
			return nil, fmt.Errorf("%w: %s白名单不能包含保留字 auto", ErrValidation, categoryLabel)
		}
		key := strings.ToLower(trimmed)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return &out, nil
}

// MaskAPIKey produces a non-reversible display mask of an API key.
//   - empty -> ""
//   - rune length <= 8 -> "••••••••"
//   - rune length > 8  -> first 3 runes + "••••" + last 4 runes
func MaskAPIKey(key string) string {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= 8 {
		return "••••••••"
	}
	return string(runes[:3]) + "••••" + string(runes[len(runes)-4:])
}

// ValidateProviderID validates an optional provider ID. Empty string is allowed
// when callers use it as an optional override; non-empty IDs must match
// [a-zA-Z0-9._-] with length 1..64.
func ValidateProviderID(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > 64 {
		return "", fmt.Errorf("%w: 服务商 ID 长度不能超过 64 个字符", ErrValidation)
	}
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		valid := (ch >= 'a' && ch <= 'z') ||
			(ch >= 'A' && ch <= 'Z') ||
			(ch >= '0' && ch <= '9') ||
			ch == '.' || ch == '_' || ch == '-'
		if !valid {
			return "", fmt.Errorf("%w: 服务商 ID 仅支持英文字母、数字及 . _ -", ErrValidation)
		}
	}
	return trimmed, nil
}

func validateProviderName(raw string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", fmt.Errorf("%w: 服务商名称不能包含换行或控制字符", ErrValidation)
	}
	trimmed := strings.TrimSpace(raw)
	count := utf8.RuneCountInString(trimmed)
	if count < 1 || count > 80 {
		return "", fmt.Errorf("%w: 服务商名称必填，且长度需在 1--80 个字符之间", ErrValidation)
	}
	return trimmed, nil
}

func validateProviderAdapter(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return "openai", nil
	}
	if trimmed != "openai" {
		return "", fmt.Errorf("%w: 不支持的接口协议 %q（当前仅支持 openai）", ErrValidation, raw)
	}
	return trimmed, nil
}

func validateProviderBaseURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: 接口地址 Base URL 不能为空", ErrValidation)
	}
	if fault := sdk.ValidateURL(trimmed); fault != nil {
		return "", fmt.Errorf("%w: 接口地址 Base URL 无效（必须是完整的 http/https API 根地址，且不能含内嵌认证、查询参数或片段）", ErrValidation)
	}
	return trimmed, nil
}

func validateProviderAPIKey(raw string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", fmt.Errorf("%w: API Key 不能包含换行或非法控制字符", ErrValidation)
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: API Key 不能为空", ErrValidation)
	}
	return trimmed, nil
}

func generateProviderID(name string, existing map[string]struct{}) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastDash = false
		} else if r == '.' || r == '_' || r == '-' {
			if b.Len() > 0 && !lastDash {
				b.WriteRune(r)
				lastDash = (r == '-')
			}
		} else if b.Len() > 0 && !lastDash {
			b.WriteByte('-')
			lastDash = true
		}
		if b.Len() >= 52 {
			break
		}
	}
	slug := strings.Trim(b.String(), "-._")
	if slug == "" {
		slug = "openai"
	}
	if _, clash := existing[strings.ToLower(slug)]; !clash {
		return slug
	}
	for suffix := 2; suffix < 10000; suffix++ {
		candidate := fmt.Sprintf("%s-%d", slug, suffix)
		if len(candidate) > 64 {
			maxPrefix := 64 - len(fmt.Sprintf("-%d", suffix))
			if maxPrefix < 1 {
				maxPrefix = 1
			}
			candidate = fmt.Sprintf("%s-%d", slug[:maxPrefix], suffix)
		}
		if _, clash := existing[strings.ToLower(candidate)]; !clash {
			return candidate
		}
	}
	return slug + "-alt"
}

// ProviderStore manages <appDataDir>/lingshu-providers.json as the sole source
// of desktop image-generation providers. It never probes or reads sibling
// lingshu repository configs.
type ProviderStore struct {
	mu       sync.RWMutex
	filePath string
}

// NewProviderStore constructs a ProviderStore backed by <appDataDir>/lingshu-providers.json.
func NewProviderStore(appDataDir string) *ProviderStore {
	trimmed := strings.TrimSpace(appDataDir)
	filePath := ""
	if trimmed != "" {
		filePath = filepath.Join(filepath.Clean(trimmed), ProvidersFileName)
	}
	return &ProviderStore{filePath: filePath}
}

// FilePath returns the absolute or cleaned path of lingshu-providers.json.
func (s *ProviderStore) FilePath() string {
	if s == nil {
		return ""
	}
	return s.filePath
}

func (s *ProviderStore) readFileLocked() (providersFile, bool, error) {
	if s == nil || strings.TrimSpace(s.filePath) == "" {
		return providersFile{SchemaVersion: ExpectedSchemaVersion, Providers: []ProviderRecord{}}, false, errors.New("工作区数据目录未初始化")
	}
	info, err := os.Stat(s.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return providersFile{
				SchemaVersion: ExpectedSchemaVersion,
				Providers:     []ProviderRecord{},
			}, false, nil
		}
		return providersFile{}, false, fmt.Errorf("无法读取服务商配置文件信息：%w", err)
	}
	if info.IsDir() {
		return providersFile{}, true, fmt.Errorf("%w: 服务商配置路径是一个目录而非 JSON 文件", ErrConfigCorrupted)
	}
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return providersFile{}, true, fmt.Errorf("无法读取服务商配置文件：%w", err)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return providersFile{}, true, fmt.Errorf("%w: 服务商配置文件为空或 JSON 格式无效，请检查并修复后重试", ErrConfigCorrupted)
	}
	var cfg providersFile
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&cfg); err != nil {
		return providersFile{}, true, fmt.Errorf("%w: 服务商配置文件 JSON 格式无效，请检查并修复后重试", ErrConfigCorrupted)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return providersFile{}, true, fmt.Errorf("%w: 服务商配置文件包含多余的 JSON 内容，请检查并修复后重试", ErrConfigCorrupted)
	}
	if cfg.SchemaVersion != 0 && cfg.SchemaVersion != ExpectedSchemaVersion {
		return providersFile{}, true, fmt.Errorf("%w: 服务商配置 schema_version=%d 不受支持（期望 %d）", ErrConfigCorrupted, cfg.SchemaVersion, ExpectedSchemaVersion)
	}
	if cfg.SchemaVersion == 0 {
		cfg.SchemaVersion = ExpectedSchemaVersion
	}
	if cfg.Providers == nil {
		cfg.Providers = []ProviderRecord{}
	}
	return cfg, true, nil
}

func (s *ProviderStore) writeFileLocked(cfg providersFile) error {
	if s == nil || strings.TrimSpace(s.filePath) == "" {
		return errors.New("工作区数据目录未初始化")
	}
	cfg.SchemaVersion = ExpectedSchemaVersion
	if cfg.Providers == nil {
		cfg.Providers = []ProviderRecord{}
	}
	encoded, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return errors.New("无法编码服务商配置文件")
	}
	encoded = append(encoded, '\n')

	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return fmt.Errorf("无法创建服务商配置目录：%w", err)
	}
	tmp, err := os.CreateTemp(dir, ".lingshu-providers-*")
	if err != nil {
		return fmt.Errorf("无法创建服务商配置临时文件：%w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		return fmt.Errorf("无法设置服务商配置文件权限：%w", err)
	}
	if _, err := tmp.Write(encoded); err != nil {
		return fmt.Errorf("无法写入服务商配置文件：%w", err)
	}
	if err := tmp.Sync(); err != nil {
		return fmt.Errorf("无法落盘服务商配置文件：%w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("无法关闭服务商配置临时文件：%w", err)
	}
	if err := securefile.Protect(tmpPath); err != nil {
		return fmt.Errorf("无法保护服务商配置文件权限：%w", err)
	}
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		return fmt.Errorf("无法保存服务商配置文件：%w", err)
	}
	_ = os.Chmod(s.filePath, 0o600)
	_ = securefile.Protect(s.filePath)
	cleanup = false
	return nil
}

func buildProviderSummary(rec ProviderRecord, activeID string) ProviderSummary {
	id := strings.TrimSpace(rec.ID)
	name := strings.TrimSpace(rec.Name)
	if name == "" {
		name = id
	}
	adapter := strings.TrimSpace(rec.Adapter)
	if adapter == "" {
		adapter = "openai"
	}
	trimmedKey := strings.TrimSpace(rec.APIKey)
	return ProviderSummary{
		ProviderID:         id,
		Name:               name,
		Adapter:            adapter,
		BaseURL:            strings.TrimSpace(rec.BaseURL),
		HasAPIKey:          trimmedKey != "",
		APIKeyMasked:       MaskAPIKey(rec.APIKey),
		IsActive:           id != "" && id == activeID,
		ImageEnabled:       rec.IsImageEnabled(),
		TextEnabled:        rec.IsTextEnabled(),
		EnabledImageModels: cloneStringSlicePtr(rec.EnabledImageModels),
		EnabledTextModels:  cloneStringSlicePtr(rec.EnabledTextModels),
	}
}

func buildProvidersList(cfg providersFile) ProvidersList {
	activeID := strings.TrimSpace(cfg.ActiveProviderID)
	items := make([]ProviderSummary, 0, len(cfg.Providers))
	for _, rec := range cfg.Providers {
		items = append(items, buildProviderSummary(rec, activeID))
	}
	return ProvidersList{
		ActiveProviderID: activeID,
		Providers:        items,
	}
}

// Inspect reads the latest providers file from disk and returns the sanitized
// provider list, structured issues, and whether an active usable provider is ready.
func (s *ProviderStore) Inspect() (ProvidersList, []Issue, bool) {
	empty := ProvidersList{ActiveProviderID: "", Providers: []ProviderSummary{}}
	if s == nil || strings.TrimSpace(s.filePath) == "" {
		return empty, []Issue{{
			Code:     "data_dir_missing",
			Scope:    "dataDir",
			Severity: "error",
			Message:  "应用数据目录未初始化，无法读取服务商配置",
		}}, false
	}

	s.mu.RLock()
	cfg, _, err := s.readFileLocked()
	s.mu.RUnlock()

	if err != nil {
		code := "config_unreadable"
		if errors.Is(err, ErrConfigCorrupted) {
			code = "config_invalid_json"
		}
		return empty, []Issue{{
			Code:     code,
			Scope:    "config",
			Severity: "error",
			Message:  unwrapStoreMessage(err),
		}}, false
	}

	list := buildProvidersList(cfg)
	if len(cfg.Providers) == 0 {
		return list, []Issue{{
			Code:     "provider_not_configured",
			Scope:    "provider",
			Severity: "warning",
			Message:  "尚未配置生图服务商，请添加一个 OpenAI 兼容服务商",
		}}, false
	}

	var issues []Issue
	seen := make(map[string]struct{}, len(cfg.Providers))
	activeID := strings.TrimSpace(cfg.ActiveProviderID)
	var activeRec *ProviderRecord
	hasError := false

	for i := range cfg.Providers {
		rec := cfg.Providers[i]
		id := strings.TrimSpace(rec.ID)
		if id == "" {
			hasError = true
			issues = append(issues, Issue{
				Code:     "provider_id_empty",
				Scope:    "config",
				Severity: "error",
				Message:  "服务商配置中存在空的 provider_id",
			})
			continue
		}
		lowerID := strings.ToLower(id)
		if _, dup := seen[lowerID]; dup {
			hasError = true
			issues = append(issues, Issue{
				Code:     "provider_id_duplicate",
				Scope:    "config",
				Severity: "error",
				Message:  fmt.Sprintf("服务商配置中存在重复的 provider_id：%s", id),
			})
			continue
		}
		seen[lowerID] = struct{}{}
		if id == activeID {
			copyRec := rec
			activeRec = &copyRec
		}
	}

	if activeID == "" {
		hasError = true
		issues = append(issues, Issue{
			Code:     "provider_not_active",
			Scope:    "provider",
			Severity: "error",
			Message:  "尚未启用任何生图服务商，请在服务商列表中点击「设为当前」",
		})
	} else if activeRec == nil {
		hasError = true
		issues = append(issues, Issue{
			Code:     "provider_not_found",
			Scope:    "provider",
			Severity: "error",
			Message:  fmt.Sprintf("当前启用的服务商 %q 不存在，请重新选择或添加服务商", activeID),
		})
	} else {
		if _, err := validateProviderAdapter(activeRec.Adapter); err != nil {
			hasError = true
			issues = append(issues, Issue{
				Code:     "provider_adapter_unsupported",
				Scope:    "provider",
				Severity: "error",
				Message:  fmt.Sprintf("当前服务商 %s 的接口协议不受支持（当前仅支持 openai）", activeRec.ID),
			})
		}
		if _, err := validateProviderBaseURL(activeRec.BaseURL); err != nil {
			hasError = true
			issues = append(issues, Issue{
				Code:     "provider_base_url_invalid",
				Scope:    "provider",
				Severity: "error",
				Message:  fmt.Sprintf("当前服务商 %s 的接口地址 Base URL 无效", activeRec.ID),
			})
		}
		if _, err := validateProviderAPIKey(activeRec.APIKey); err != nil {
			hasError = true
			issues = append(issues, Issue{
				Code:     "provider_api_key_invalid",
				Scope:    "provider",
				Severity: "error",
				Message:  fmt.Sprintf("当前服务商 %s 缺少有效的 API Key", activeRec.ID),
			})
		}
	}

	return list, issues, !hasError
}

// List reads and returns the masked providers list from disk.
func (s *ProviderStore) List() (ProvidersList, error) {
	s.mu.RLock()
	cfg, _, err := s.readFileLocked()
	s.mu.RUnlock()
	if err != nil {
		return ProvidersList{}, err
	}
	return buildProvidersList(cfg), nil
}

// Create validates and appends a new provider, auto-activating it if no active
// provider is currently set.
func (s *ProviderStore) Create(in ProviderInput) (ProviderSummary, ProvidersList, error) {
	name, err := validateProviderName(in.Name)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	adapter, err := validateProviderAdapter(in.Adapter)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	baseURL, err := validateProviderBaseURL(in.BaseURL)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	apiKey, err := validateProviderAPIKey(in.APIKey)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	explicitID, err := ValidateProviderID(in.ProviderID)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, _, err := s.readFileLocked()
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}

	existing := make(map[string]struct{}, len(cfg.Providers))
	activeExists := false
	for _, p := range cfg.Providers {
		existing[strings.ToLower(strings.TrimSpace(p.ID))] = struct{}{}
		if strings.TrimSpace(p.ID) == strings.TrimSpace(cfg.ActiveProviderID) && cfg.ActiveProviderID != "" {
			activeExists = true
		}
	}

	id := explicitID
	if id == "" {
		id = generateProviderID(name, existing)
	} else if _, dup := existing[strings.ToLower(id)]; dup {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 服务商 ID %q 已存在", ErrProviderConflict, id)
	}

	rec := ProviderRecord{
		ID:      id,
		Name:    name,
		Adapter: adapter,
		BaseURL: baseURL,
		APIKey:  apiKey,
	}
	cfg.Providers = append(cfg.Providers, rec)
	if strings.TrimSpace(cfg.ActiveProviderID) == "" || !activeExists {
		cfg.ActiveProviderID = rec.ID
	}

	if err := s.writeFileLocked(cfg); err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	list := buildProvidersList(cfg)
	return buildProviderSummary(rec, cfg.ActiveProviderID), list, nil
}

// Update modifies an existing provider. Nil APIKey keeps the existing stored secret.
func (s *ProviderStore) Update(id string, in ProviderUpdateInput) (ProviderSummary, ProvidersList, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 服务商 ID 不能为空", ErrValidation)
	}
	name, err := validateProviderName(in.Name)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	adapter, err := validateProviderAdapter(in.Adapter)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	baseURL, err := validateProviderBaseURL(in.BaseURL)
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	var nextKey string
	updateKey := false
	if in.APIKey != nil {
		validatedKey, keyErr := validateProviderAPIKey(*in.APIKey)
		if keyErr != nil {
			return ProviderSummary{}, ProvidersList{}, keyErr
		}
		nextKey = validatedKey
		updateKey = true
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, _, err := s.readFileLocked()
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}

	idx := -1
	for i := range cfg.Providers {
		if strings.TrimSpace(cfg.Providers[i].ID) == cleanID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanID)
	}

	cfg.Providers[idx].Name = name
	cfg.Providers[idx].Adapter = adapter
	cfg.Providers[idx].BaseURL = baseURL
	if updateKey {
		cfg.Providers[idx].APIKey = nextKey
	}

	if err := s.writeFileLocked(cfg); err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	list := buildProvidersList(cfg)
	return buildProviderSummary(cfg.Providers[idx], cfg.ActiveProviderID), list, nil
}

// UpdateModels updates a provider's image/text enablement switches and model whitelists.
// Nil whitelist fields reset to auto-discovery mode; non-nil slices save a strict whitelist.
func (s *ProviderStore) UpdateModels(id string, in ProviderModelsUpdateInput) (ProviderSummary, ProvidersList, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 服务商 ID 不能为空", ErrValidation)
	}
	enabledImage, err := validateEnabledModelList(in.EnabledImageModels, "生图模型")
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	enabledText, err := validateEnabledModelList(in.EnabledTextModels, "文本模型")
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, _, err := s.readFileLocked()
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}

	idx := -1
	for i := range cfg.Providers {
		if strings.TrimSpace(cfg.Providers[i].ID) == cleanID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanID)
	}

	if in.ImageEnabled != nil {
		cfg.Providers[idx].ImageEnabled = boolPtr(*in.ImageEnabled)
	}
	if in.TextEnabled != nil {
		cfg.Providers[idx].TextEnabled = boolPtr(*in.TextEnabled)
	}
	cfg.Providers[idx].EnabledImageModels = enabledImage
	cfg.Providers[idx].EnabledTextModels = enabledText

	if err := s.writeFileLocked(cfg); err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	list := buildProvidersList(cfg)
	return buildProviderSummary(cfg.Providers[idx], cfg.ActiveProviderID), list, nil
}

// Delete removes a provider by ID. If the deleted provider was active, the
// first remaining provider becomes active (or active is cleared if none remain).
func (s *ProviderStore) Delete(id string) (ProvidersList, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProvidersList{}, fmt.Errorf("%w: 服务商 ID 不能为空", ErrValidation)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, _, err := s.readFileLocked()
	if err != nil {
		return ProvidersList{}, err
	}

	idx := -1
	for i := range cfg.Providers {
		if strings.TrimSpace(cfg.Providers[i].ID) == cleanID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ProvidersList{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanID)
	}

	cfg.Providers = append(cfg.Providers[:idx], cfg.Providers[idx+1:]...)
	if strings.TrimSpace(cfg.ActiveProviderID) == cleanID {
		if len(cfg.Providers) > 0 {
			cfg.ActiveProviderID = strings.TrimSpace(cfg.Providers[0].ID)
		} else {
			cfg.ActiveProviderID = ""
		}
	}

	if err := s.writeFileLocked(cfg); err != nil {
		return ProvidersList{}, err
	}
	return buildProvidersList(cfg), nil
}

// Activate switches the active provider ID and persists immediately.
func (s *ProviderStore) Activate(id string) (ProviderSummary, ProvidersList, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 服务商 ID 不能为空", ErrValidation)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, _, err := s.readFileLocked()
	if err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}

	idx := -1
	for i := range cfg.Providers {
		if strings.TrimSpace(cfg.Providers[i].ID) == cleanID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ProviderSummary{}, ProvidersList{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanID)
	}

	cfg.ActiveProviderID = cleanID
	if err := s.writeFileLocked(cfg); err != nil {
		return ProviderSummary{}, ProvidersList{}, err
	}
	list := buildProvidersList(cfg)
	return buildProviderSummary(cfg.Providers[idx], cfg.ActiveProviderID), list, nil
}

// GetSecret returns the plaintext API key for a single stored provider.
// Callers must restrict this to loopback owner-authenticated reveal requests.
func (s *ProviderStore) GetSecret(id string) (ProviderSecret, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProviderSecret{}, fmt.Errorf("%w: 服务商 ID 不能为空", ErrValidation)
	}

	s.mu.RLock()
	cfg, _, err := s.readFileLocked()
	s.mu.RUnlock()
	if err != nil {
		return ProviderSecret{}, err
	}

	for _, rec := range cfg.Providers {
		if strings.TrimSpace(rec.ID) == cleanID {
			return ProviderSecret{
				ProviderID: cleanID,
				APIKey:     rec.APIKey,
			}, nil
		}
	}
	return ProviderSecret{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanID)
}

// GetRecord reads a single provider record from disk by ID without validating remote connectivity.
func (s *ProviderStore) GetRecord(id string) (ProviderRecord, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProviderRecord{}, fmt.Errorf("%w: 服务商 ID 不能为空", ErrValidation)
	}

	s.mu.RLock()
	cfg, _, err := s.readFileLocked()
	s.mu.RUnlock()
	if err != nil {
		return ProviderRecord{}, err
	}

	for _, rec := range cfg.Providers {
		if strings.TrimSpace(rec.ID) == cleanID {
			return rec, nil
		}
	}
	return ProviderRecord{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanID)
}

// Resolve loads and validates either the specified provider ID or the currently
// active provider for in-process SDK execution.
func (s *ProviderStore) Resolve(providerID string) (ProviderRecord, error) {
	s.mu.RLock()
	cfg, _, err := s.readFileLocked()
	s.mu.RUnlock()
	if err != nil {
		return ProviderRecord{}, err
	}

	targetID := strings.TrimSpace(providerID)
	if targetID == "" {
		targetID = strings.TrimSpace(cfg.ActiveProviderID)
	}
	if targetID == "" {
		return ProviderRecord{}, fmt.Errorf("%w: 尚未配置可用生图服务商，请先在设置中添加服务商", ErrValidation)
	}

	var found *ProviderRecord
	for i := range cfg.Providers {
		if strings.TrimSpace(cfg.Providers[i].ID) == targetID {
			rec := cfg.Providers[i]
			found = &rec
			break
		}
	}
	if found == nil {
		return ProviderRecord{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, targetID)
	}

	adapter, err := validateProviderAdapter(found.Adapter)
	if err != nil {
		return ProviderRecord{}, err
	}
	baseURL, err := validateProviderBaseURL(found.BaseURL)
	if err != nil {
		return ProviderRecord{}, err
	}
	apiKey, err := validateProviderAPIKey(found.APIKey)
	if err != nil {
		return ProviderRecord{}, err
	}
	found.ID = targetID
	found.Adapter = adapter
	found.BaseURL = baseURL
	found.APIKey = apiKey
	return *found, nil
}

func unwrapStoreMessage(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	for _, sentinel := range []error{ErrConfigCorrupted, ErrProviderNotFound, ErrProviderConflict, ErrValidation} {
		prefix := sentinel.Error() + ": "
		if strings.HasPrefix(msg, prefix) {
			return strings.TrimPrefix(msg, prefix)
		}
	}
	return msg
}

package lingshu

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"lingshu/pkg/domain"
)

// textModelsProviderTimeout is the per-provider timeout when fetching text models.
// Kept as a package variable so unit tests can verify partial timeout degradation quickly.
var textModelsProviderTimeout = 12 * time.Second

// TextModelInfo represents a single chat/text model option returned to the frontend.
type TextModelInfo struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// TextModelGroup holds the text models discovered for a single configured provider.
type TextModelGroup struct {
	ProviderID      string          `json:"providerId"`
	ProviderName    string          `json:"providerName"`
	IsActive        bool            `json:"isActive"`
	TextEnabled     bool            `json:"textEnabled"`
	OK              bool            `json:"ok"`
	Models          []TextModelInfo `json:"models"`
	TotalDiscovered int             `json:"totalDiscovered"`
	FilteredCount   int             `json:"filteredCount"`
	Error           string          `json:"error,omitempty"`
}

// TextModelsResult is returned by GET /api/workspace/lingshu/text-models.
type TextModelsResult struct {
	ActiveProviderID string           `json:"activeProviderId"`
	Groups           []TextModelGroup `json:"groups"`
}

// ListTextModels fetches available text/chat models from the specified provider,
// or concurrently across all configured providers with an API key when providerID is empty.
// A single provider failure or timeout degrades only that provider's group without
// blocking other providers.
func (s *Service) ListTextModels(ctx context.Context, providerID string) (TextModelsResult, error) {
	if s == nil || s.store == nil {
		return TextModelsResult{}, &EngineError{
			Command:  "text models list",
			ExitCode: 2,
			Code:     "config",
			Message:  "灵枢服务未初始化",
		}
	}
	if ctx == nil {
		ctx = context.Background()
	}

	cleanProviderID, err := ValidateProviderID(providerID)
	if err != nil {
		return TextModelsResult{}, err
	}

	s.store.mu.RLock()
	cfg, _, err := s.store.readFileLocked()
	s.store.mu.RUnlock()
	if err != nil {
		return TextModelsResult{}, err
	}

	activeID := strings.TrimSpace(cfg.ActiveProviderID)

	var targets []ProviderRecord
	if cleanProviderID != "" {
		found := false
		for _, rec := range cfg.Providers {
			if strings.TrimSpace(rec.ID) == cleanProviderID {
				targets = append(targets, rec)
				found = true
				break
			}
		}
		if !found {
			return TextModelsResult{}, fmt.Errorf("%w: 未找到服务商 %q", ErrProviderNotFound, cleanProviderID)
		}
	} else {
		for _, rec := range cfg.Providers {
			if strings.TrimSpace(rec.ID) == "" || strings.TrimSpace(rec.APIKey) == "" || !rec.IsTextEnabled() {
				continue
			}
			targets = append(targets, rec)
		}
		// Keep active provider first while preserving relative order for others.
		if len(targets) > 1 && activeID != "" {
			sort.SliceStable(targets, func(i, j int) bool {
				iActive := strings.TrimSpace(targets[i].ID) == activeID
				jActive := strings.TrimSpace(targets[j].ID) == activeID
				return iActive && !jActive
			})
		}
	}

	if len(targets) == 0 {
		return TextModelsResult{
			ActiveProviderID: activeID,
			Groups:           []TextModelGroup{},
		}, nil
	}

	timeout := textModelsProviderTimeout
	if timeout <= 0 {
		timeout = 12 * time.Second
	}

	groups := make([]TextModelGroup, len(targets))
	var wg sync.WaitGroup
	for i, rec := range targets {
		wg.Add(1)
		go func(idx int, record ProviderRecord) {
			defer wg.Done()
			groups[idx] = s.fetchProviderTextModels(ctx, record, activeID, timeout)
		}(i, rec)
	}
	wg.Wait()

	return TextModelsResult{
		ActiveProviderID: activeID,
		Groups:           groups,
	}, nil
}

func (s *Service) fetchProviderTextModels(ctx context.Context, rec ProviderRecord, activeID string, timeout time.Duration) TextModelGroup {
	id := strings.TrimSpace(rec.ID)
	name := strings.TrimSpace(rec.Name)
	if name == "" {
		name = id
	}
	group := TextModelGroup{
		ProviderID:   id,
		ProviderName: name,
		IsActive:     id != "" && id == activeID,
		TextEnabled:  rec.IsTextEnabled(),
		OK:           false,
		Models:       []TextModelInfo{},
	}

	if !rec.IsTextEnabled() {
		group.OK = true
		return group
	}

	if rec.EnabledTextModels != nil {
		whitelist := normalizeWhitelistIDs(*rec.EnabledTextModels)
		models := make([]TextModelInfo, 0, len(whitelist))
		for _, mID := range whitelist {
			models = append(models, TextModelInfo{
				ID:    mID,
				Label: mID,
			})
		}
		group.OK = true
		group.Models = models
		group.TotalDiscovered = len(models)
		group.FilteredCount = 0
		return group
	}

	if _, err := validateProviderAPIKey(rec.APIKey); err != nil {
		group.Error = unwrapStoreMessage(err)
		return group
	}
	if _, err := validateProviderBaseURL(rec.BaseURL); err != nil {
		group.Error = unwrapStoreMessage(err)
		return group
	}
	if _, err := validateProviderAdapter(rec.Adapter); err != nil {
		group.Error = unwrapStoreMessage(err)
		return group
	}

	engine, err := s.newEngine(rec.ToSDKSpec())
	if err != nil {
		group.Error = redactString(err.Error(), rec.APIKey)
		return group
	}

	provCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	res := engine.Models(provCtx, timeout)
	if res.Status != "succeeded" || res.Error != nil {
		if errors.Is(provCtx.Err(), context.DeadlineExceeded) && ctx.Err() == nil {
			group.Error = "连接超时"
			return group
		}
		if errors.Is(ctx.Err(), context.Canceled) {
			group.Error = "请求已取消"
			return group
		}
		engErr := mapDomainError("text models list", res.Error, rec.APIKey)
		msg := redactString(engErr.Message, rec.APIKey)
		if strings.TrimSpace(msg) == "" {
			msg = "获取模型列表失败"
		}
		group.Error = msg
		return group
	}

	models, totalDiscovered, filteredCount := filterAndSortTextModels(res.Models)
	group.OK = true
	group.Models = models
	group.TotalDiscovered = totalDiscovered
	group.FilteredCount = filteredCount
	return group
}

func filterAndSortTextModels(raw []domain.Model) (models []TextModelInfo, totalDiscovered int, filteredCount int) {
	models = make([]TextModelInfo, 0, len(raw))
	seen := map[string]struct{}{"auto": {}}

	for _, m := range raw {
		id := strings.TrimSpace(m.ID)
		if id == "" || strings.EqualFold(id, "auto") {
			continue
		}
		key := strings.ToLower(id)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		totalDiscovered++

		if isNonChatModel(m) {
			filteredCount++
			continue
		}
		models = append(models, TextModelInfo{
			ID:    id,
			Label: id,
		})
	}

	if len(models) > 1 {
		sort.SliceStable(models, func(i, j int) bool {
			ri := textModelSortRank(models[i].ID)
			rj := textModelSortRank(models[j].ID)
			if ri != rj {
				return ri < rj
			}
			return strings.ToLower(models[i].ID) < strings.ToLower(models[j].ID)
		})
	}

	return models, totalDiscovered, filteredCount
}

var nonChatImagePrefixes = []string{
	"dall-e",
	"gpt-image",
	"imagen",
	"flux",
	"seedream",
	"wanx",
	"kolors",
	"midjourney",
	"ideogram",
	"recraft",
	"sdxl",
	"stable-diffusion",
	"cogview",
	"jimeng",
}

var nonChatSubstrings = []string{
	"embedding",
	"rerank",
	"whisper",
	"tts",
	"text-to-speech",
	"speech-to-text",
	"transcribe",
	"moderation",
	"sora",
	"veo",
	"kling",
	"vidu",
	"seedance",
	"minimax-video",
	"cogvideo",
	"audio",
	"-image",
	"_image",
}

var knownMultimodalChatPrefixes = []string{
	"gpt-5",
	"gpt-4",
	"gpt-3.5",
	"o3",
	"o4",
	"o1",
	"gemini-",
	"claude-",
	"deepseek-",
	"qwen",
	"grok-",
	"llama",
	"mistral",
	"kimi",
	"glm-",
	"doubao",
	"hunyuan",
}

func modelBaseName(id string) string {
	lower := strings.ToLower(strings.TrimSpace(id))
	if idx := strings.LastIndex(lower, "/"); idx >= 0 && idx+1 < len(lower) {
		return lower[idx+1:]
	}
	return lower
}

func isNonChatModel(m domain.Model) bool {
	lower := strings.ToLower(strings.TrimSpace(m.ID))
	base := modelBaseName(m.ID)

	for _, prefix := range nonChatImagePrefixes {
		if strings.HasPrefix(base, prefix) || strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	for _, sub := range nonChatSubstrings {
		if strings.Contains(lower, sub) {
			return true
		}
	}

	// Exclude models that declare image-only capabilities unless they belong to
	// a recognized general-purpose multimodal chat family.
	if m.Capability != nil && (m.Capability.Generate || m.Capability.Edit) {
		for _, prefix := range knownMultimodalChatPrefixes {
			if strings.HasPrefix(base, prefix) {
				return false
			}
		}
		return true
	}

	return false
}

func textModelSortRank(id string) int {
	base := modelBaseName(id)
	switch {
	case strings.HasPrefix(base, "gpt-5"):
		return 10
	case strings.HasPrefix(base, "gpt-4"):
		return 20
	case base == "o3" || strings.HasPrefix(base, "o3-"):
		return 30
	case base == "o4" || strings.HasPrefix(base, "o4-"):
		return 40
	case strings.HasPrefix(base, "gemini-2.5"):
		return 50
	case strings.HasPrefix(base, "gemini-3"):
		return 60
	case strings.HasPrefix(base, "claude-"):
		return 70
	case strings.HasPrefix(base, "deepseek-"):
		return 80
	case strings.HasPrefix(base, "qwen"):
		return 90
	default:
		return 100
	}
}

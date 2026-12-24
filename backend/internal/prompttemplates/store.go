package prompttemplates

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"infinite-canvas/backend/internal/securefile"
)

const mediaRoutePrefix = "/api/workspace/lingshu/prompt-templates/media"

// Store manages the cached installed pack manifest and the user-owned
// favorites + custom templates file under <appDataDir>/lingshu/.
type Store struct {
	mu           sync.RWMutex
	dataDir      string
	userFilePath string
	packRootDir  string
	packDir      string
	packMetaPath string

	manifestLoaded bool
	cachedManifest *PackManifest
	cachedMeta     *PackMeta
}

// NewStore initializes a Store rooted strictly under <dataDir>/lingshu/.
func NewStore(dataDir string) *Store {
	cleanDir := strings.TrimSpace(dataDir)
	lingshuDir := ""
	userFile := ""
	packRoot := ""
	packDir := ""
	packMeta := ""
	if cleanDir != "" {
		lingshuDir = filepath.Join(cleanDir, "lingshu")
		userFile = filepath.Join(lingshuDir, UserStoreFileName)
		packRoot = filepath.Join(lingshuDir, "prompt-templates")
		packDir = filepath.Join(packRoot, "pack")
		packMeta = filepath.Join(packRoot, PackMetaFileName)
	}
	return &Store{
		dataDir:      cleanDir,
		userFilePath: userFile,
		packRootDir:  packRoot,
		packDir:      packDir,
		packMetaPath: packMeta,
	}
}

func (s *Store) UserFilePath() string { return s.userFilePath }
func (s *Store) PackRootDir() string  { return s.packRootDir }
func (s *Store) PackDir() string      { return s.packDir }
func (s *Store) PackMetaPath() string { return s.packMetaPath }

// InvalidatePackCache clears the in-memory manifest cache after pack install/upgrade/uninstall.
func (s *Store) InvalidatePackCache() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.manifestLoaded = false
	s.cachedManifest = nil
	s.cachedMeta = nil
	s.mu.Unlock()
}

// LoadInstalledPack returns the cached installed pack manifest and metadata (or nil if uninstalled).
func (s *Store) LoadInstalledPack() (*PackManifest, *PackMeta, error) {
	if s == nil || s.packDir == "" {
		return nil, nil, nil
	}
	s.mu.RLock()
	if s.manifestLoaded {
		m := s.cachedManifest
		meta := s.cachedMeta
		s.mu.RUnlock()
		return m, meta, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.manifestLoaded {
		return s.cachedManifest, s.cachedMeta, nil
	}

	manifestPath := filepath.Join(s.packDir, PackManifestFileName)
	manifest, err := readPackManifestFile(manifestPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.manifestLoaded = true
			s.cachedManifest = nil
			s.cachedMeta = nil
			return nil, nil, nil
		}
		return nil, nil, err
	}

	meta, metaErr := readPackMetaFile(s.packMetaPath)
	if metaErr != nil {
		// Derive minimal meta from manifest if pack-meta.json is missing.
		meta = &PackMeta{
			PackVersion:  manifest.PackVersion,
			UpstreamRepo: manifest.UpstreamRepo,
			UpstreamRef:  manifest.UpstreamRef,
			CaseCount:    len(manifest.Items),
			DiskBytes:    dirSizeBytes(s.packDir),
		}
	} else {
		if meta.PackVersion == "" {
			meta.PackVersion = manifest.PackVersion
		}
		if meta.CaseCount == 0 {
			meta.CaseCount = len(manifest.Items)
		}
		if meta.DiskBytes == 0 {
			meta.DiskBytes = dirSizeBytes(s.packDir)
		}
	}

	s.manifestLoaded = true
	s.cachedManifest = manifest
	s.cachedMeta = meta
	return manifest, meta, nil
}

// Catalog builds the full catalog view (custom templates + installed builtin templates + categories + favorites).
func (s *Store) Catalog(packStatus PackStatusSnapshot) (CatalogResponse, error) {
	s.mu.RLock()
	userState, err := s.readUserFileLocked()
	s.mu.RUnlock()
	if err != nil {
		return CatalogResponse{}, err
	}

	manifest, _, packErr := s.LoadInstalledPack()
	if packErr != nil {
		// Do not break user custom templates if the pack directory is missing or broken.
		manifest = nil
	}

	favSet := make(map[string]bool, len(userState.Favorites))
	favorites := make([]string, 0, len(userState.Favorites))
	for _, id := range userState.Favorites {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" && !favSet[trimmed] {
			favSet[trimmed] = true
			favorites = append(favorites, trimmed)
		}
	}

	customRecords := make([]CustomTemplateRecord, len(userState.CustomTemplates))
	copy(customRecords, userState.CustomTemplates)
	sort.SliceStable(customRecords, func(i, j int) bool {
		if customRecords[i].UpdatedAt != customRecords[j].UpdatedAt {
			return customRecords[i].UpdatedAt > customRecords[j].UpdatedAt
		}
		return customRecords[i].CreatedAt > customRecords[j].CreatedAt
	})

	builtinCount := 0
	if manifest != nil {
		builtinCount = len(manifest.Items)
	}
	items := make([]PromptTemplateItem, 0, len(customRecords)+builtinCount)
	categoryCounts := make(map[string]int, len(canonicalCategories))

	for _, rec := range customRecords {
		item := customRecordToItem(rec, favSet[rec.ID])
		items = append(items, item)
		categoryCounts[item.Category]++
	}

	if manifest != nil {
		packVersion := strings.TrimSpace(manifest.PackVersion)
		for _, bi := range manifest.Items {
			item := builtinManifestToItem(bi, packVersion, favSet[bi.ID])
			items = append(items, item)
			categoryCounts[item.Category]++
		}
	}

	categories := DefaultCategories()
	for i := range categories {
		categories[i].Count = categoryCounts[categories[i].ID]
	}

	return CatalogResponse{
		PackStatus:   packStatus,
		Categories:   categories,
		Favorites:    favorites,
		BuiltinCount: builtinCount,
		CustomCount:  len(customRecords),
		Items:        items,
	}, nil
}

// SetFavorite idempotently toggles a template ID in the user's favorites list.
func (s *Store) SetFavorite(id string, favorited bool) (FavoriteMutationResult, error) {
	cleanID, err := validateTemplateID(id)
	if err != nil {
		return FavoriteMutationResult{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	state, err := s.readUserFileLocked()
	if err != nil {
		return FavoriteMutationResult{}, err
	}

	next := make([]string, 0, len(state.Favorites)+1)
	found := false
	for _, existing := range state.Favorites {
		trimmed := strings.TrimSpace(existing)
		if trimmed == "" {
			continue
		}
		if trimmed == cleanID {
			found = true
			if favorited {
				next = append(next, trimmed)
			}
			continue
		}
		next = append(next, trimmed)
	}
	if favorited && !found {
		next = append(next, cleanID)
	}
	state.Favorites = next

	if err := s.writeUserFileLocked(state); err != nil {
		return FavoriteMutationResult{}, err
	}

	return FavoriteMutationResult{
		ID:        cleanID,
		Favorited: favorited,
		Favorites: cloneStrings(state.Favorites),
	}, nil
}

// CreateCustom validates and persists a new user custom prompt template.
func (s *Store) CreateCustom(in CustomTemplateInput) (PromptTemplateItem, error) {
	clean, err := validateCustomTemplateInput(in)
	if err != nil {
		return PromptTemplateItem{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	state, err := s.readUserFileLocked()
	if err != nil {
		return PromptTemplateItem{}, err
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	rec := CustomTemplateRecord{
		ID:              "custom-" + uuid.NewString(),
		Title:           clean.Title,
		Prompt:          clean.Prompt,
		Category:        clean.Category,
		Tags:            clean.Tags,
		AspectRatio:     clean.AspectRatio,
		CoverResourceID: clean.CoverResourceID,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	state.CustomTemplates = append(state.CustomTemplates, rec)

	if err := s.writeUserFileLocked(state); err != nil {
		return PromptTemplateItem{}, err
	}

	return customRecordToItem(rec, false), nil
}

// UpdateCustom updates an existing user custom prompt template by ID.
func (s *Store) UpdateCustom(id string, in CustomTemplateInput) (PromptTemplateItem, error) {
	cleanID, err := validateTemplateID(id)
	if err != nil {
		return PromptTemplateItem{}, err
	}
	clean, err := validateCustomTemplateInput(in)
	if err != nil {
		return PromptTemplateItem{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	state, err := s.readUserFileLocked()
	if err != nil {
		return PromptTemplateItem{}, err
	}

	idx := -1
	for i := range state.CustomTemplates {
		if state.CustomTemplates[i].ID == cleanID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return PromptTemplateItem{}, fmt.Errorf("%w: 未找到自定义模板 %q", ErrNotFound, cleanID)
	}

	state.CustomTemplates[idx].Title = clean.Title
	state.CustomTemplates[idx].Prompt = clean.Prompt
	state.CustomTemplates[idx].Category = clean.Category
	state.CustomTemplates[idx].Tags = clean.Tags
	state.CustomTemplates[idx].AspectRatio = clean.AspectRatio
	state.CustomTemplates[idx].CoverResourceID = clean.CoverResourceID
	state.CustomTemplates[idx].UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)

	if err := s.writeUserFileLocked(state); err != nil {
		return PromptTemplateItem{}, err
	}

	fav := containsString(state.Favorites, cleanID)
	return customRecordToItem(state.CustomTemplates[idx], fav), nil
}

// DeleteCustom removes a custom template by ID and cleans up any favorite reference to it.
func (s *Store) DeleteCustom(id string) (DeleteCustomResult, error) {
	cleanID, err := validateTemplateID(id)
	if err != nil {
		return DeleteCustomResult{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	state, err := s.readUserFileLocked()
	if err != nil {
		return DeleteCustomResult{}, err
	}

	idx := -1
	for i := range state.CustomTemplates {
		if state.CustomTemplates[i].ID == cleanID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return DeleteCustomResult{}, fmt.Errorf("%w: 未找到自定义模板 %q", ErrNotFound, cleanID)
	}

	state.CustomTemplates = append(state.CustomTemplates[:idx], state.CustomTemplates[idx+1:]...)
	filteredFavs := make([]string, 0, len(state.Favorites))
	for _, f := range state.Favorites {
		if strings.TrimSpace(f) != cleanID && strings.TrimSpace(f) != "" {
			filteredFavs = append(filteredFavs, strings.TrimSpace(f))
		}
	}
	state.Favorites = filteredFavs

	if err := s.writeUserFileLocked(state); err != nil {
		return DeleteCustomResult{}, err
	}

	return DeleteCustomResult{
		DeletedID: cleanID,
		Favorites: cloneStrings(state.Favorites),
	}, nil
}

// FindTemplate locates a template by ID across user custom templates and installed builtin templates.
func (s *Store) FindTemplate(id string) (*BuiltinManifestItem, *CustomTemplateRecord, error) {
	cleanID, err := validateTemplateID(id)
	if err != nil {
		return nil, nil, err
	}

	s.mu.RLock()
	state, err := s.readUserFileLocked()
	s.mu.RUnlock()
	if err != nil {
		return nil, nil, err
	}
	for i := range state.CustomTemplates {
		if state.CustomTemplates[i].ID == cleanID {
			cp := state.CustomTemplates[i]
			cp.Tags = cloneStrings(cp.Tags)
			return nil, &cp, nil
		}
	}

	manifest, _, packErr := s.LoadInstalledPack()
	if packErr == nil && manifest != nil {
		for i := range manifest.Items {
			if manifest.Items[i].ID == cleanID {
				cp := manifest.Items[i]
				cp.Tags = cloneStrings(cp.Tags)
				return &cp, nil, nil
			}
		}
	}

	return nil, nil, fmt.Errorf("%w: 未找到模板 %q", ErrNotFound, cleanID)
}

// ResolveMediaFile validates variant + filename and resolves a safe file path inside pack/.
func (s *Store) ResolveMediaFile(variant, filename string) (string, string, error) {
	if s == nil || s.packDir == "" {
		return "", "", fmt.Errorf("%w: 模板包目录未初始化", ErrNotFound)
	}
	var subDir string
	switch strings.TrimSpace(variant) {
	case "thumb":
		subDir = "thumbs"
	case "original":
		subDir = "originals"
	default:
		return "", "", fmt.Errorf("%w: 不支持的图片变体（仅允许 thumb 或 original）", ErrValidation)
	}

	if !IsValidMediaFilename(filename) {
		return "", "", fmt.Errorf("%w: 图片文件名非法", ErrValidation)
	}

	baseDir := filepath.Join(s.packDir, subDir)
	resolved := filepath.Join(baseDir, filename)
	rel, err := filepath.Rel(baseDir, resolved)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || strings.ContainsAny(rel, `/\`) {
		return "", "", fmt.Errorf("%w: 图片路径越界", ErrValidation)
	}

	info, err := os.Lstat(resolved)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", "", fmt.Errorf("%w: 模板图片不存在", ErrNotFound)
		}
		return "", "", err
	}
	if !info.Mode().IsRegular() {
		return "", "", fmt.Errorf("%w: 模板图片类型非法", ErrNotFound)
	}

	return resolved, MediaMimeTypeForFilename(filename), nil
}

func (s *Store) readUserFileLocked() (UserStoreFile, error) {
	empty := UserStoreFile{
		SchemaVersion:   UserStoreSchemaVersion,
		Favorites:       []string{},
		CustomTemplates: []CustomTemplateRecord{},
	}
	if s == nil || strings.TrimSpace(s.userFilePath) == "" {
		return empty, nil
	}

	info, err := os.Stat(s.userFilePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return empty, nil
		}
		return UserStoreFile{}, fmt.Errorf("无法读取用户模板文件信息：%w", err)
	}
	if info.IsDir() {
		return UserStoreFile{}, fmt.Errorf("%w: 用户模板路径是目录而非 JSON 文件", ErrUserStoreCorrupted)
	}

	raw, err := os.ReadFile(s.userFilePath)
	if err != nil {
		return UserStoreFile{}, fmt.Errorf("无法读取用户模板文件：%w", err)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		s.backupCorruptFileBestEffort(raw)
		return UserStoreFile{}, fmt.Errorf("%w: 用户模板文件为空或已损坏（已备份 .corrupt），请检查修复后重试", ErrUserStoreCorrupted)
	}

	var parsed UserStoreFile
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&parsed); err != nil {
		s.backupCorruptFileBestEffort(raw)
		return UserStoreFile{}, fmt.Errorf("%w: 用户模板文件 JSON 格式无效（已备份 .corrupt），请检查修复后重试", ErrUserStoreCorrupted)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		s.backupCorruptFileBestEffort(raw)
		return UserStoreFile{}, fmt.Errorf("%w: 用户模板文件包含多余内容（已备份 .corrupt），请检查修复后重试", ErrUserStoreCorrupted)
	}
	if parsed.SchemaVersion != 0 && parsed.SchemaVersion != UserStoreSchemaVersion {
		s.backupCorruptFileBestEffort(raw)
		return UserStoreFile{}, fmt.Errorf("%w: 用户模板文件 schemaVersion=%d 不受支持（已备份 .corrupt）", ErrUserStoreCorrupted, parsed.SchemaVersion)
	}
	if parsed.SchemaVersion == 0 {
		parsed.SchemaVersion = UserStoreSchemaVersion
	}
	if parsed.Favorites == nil {
		parsed.Favorites = []string{}
	}
	if parsed.CustomTemplates == nil {
		parsed.CustomTemplates = []CustomTemplateRecord{}
	}
	for i := range parsed.CustomTemplates {
		if parsed.CustomTemplates[i].Tags == nil {
			parsed.CustomTemplates[i].Tags = []string{}
		}
	}
	return parsed, nil
}

func (s *Store) backupCorruptFileBestEffort(raw []byte) {
	if s == nil || s.userFilePath == "" {
		return
	}
	backupPath := s.userFilePath + ".corrupt"
	if existing, err := os.ReadFile(backupPath); err == nil && bytes.Equal(existing, raw) {
		return
	}
	_ = writeAtomicFile(backupPath, raw, 0o600, true)
}

func (s *Store) writeUserFileLocked(state UserStoreFile) error {
	if s == nil || strings.TrimSpace(s.userFilePath) == "" {
		return errors.New("工作区数据目录未初始化")
	}
	state.SchemaVersion = UserStoreSchemaVersion
	if state.Favorites == nil {
		state.Favorites = []string{}
	}
	if state.CustomTemplates == nil {
		state.CustomTemplates = []CustomTemplateRecord{}
	}
	for i := range state.CustomTemplates {
		if state.CustomTemplates[i].Tags == nil {
			state.CustomTemplates[i].Tags = []string{}
		}
	}
	encoded, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return errors.New("无法编码用户模板文件")
	}
	encoded = append(encoded, '\n')
	return writeAtomicFile(s.userFilePath, encoded, 0o600, true)
}

func writeAtomicFile(targetPath string, data []byte, perm os.FileMode, protect bool) error {
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return fmt.Errorf("无法创建目标目录：%w", err)
	}
	tmp, err := os.CreateTemp(dir, ".prompt-templates-*")
	if err != nil {
		return fmt.Errorf("无法创建临时文件：%w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		return fmt.Errorf("无法设置文件权限：%w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		return fmt.Errorf("无法写入文件内容：%w", err)
	}
	if err := tmp.Sync(); err != nil {
		return fmt.Errorf("无法落盘文件内容：%w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("无法关闭临时文件：%w", err)
	}
	if protect {
		if err := securefile.Protect(tmpPath); err != nil {
			return fmt.Errorf("无法保护文件权限：%w", err)
		}
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return fmt.Errorf("无法原子替换文件：%w", err)
	}
	_ = os.Chmod(targetPath, perm)
	if protect {
		_ = securefile.Protect(targetPath)
	}
	cleanup = false
	return nil
}

func readPackManifestFile(manifestPath string) (*PackManifest, error) {
	info, err := os.Stat(manifestPath)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, fmt.Errorf("%w: manifest.json 是目录而非文件", ErrInvalidPack)
	}
	if info.Size() > MaxPackManifestBytes {
		return nil, fmt.Errorf("%w: manifest.json 体积超过上限", ErrInvalidPack)
	}
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, err
	}
	var m PackManifest
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("%w: manifest.json 解析失败：%v", ErrInvalidPack, err)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, fmt.Errorf("%w: manifest.json 包含多余内容", ErrInvalidPack)
	}
	if m.SchemaVersion != ManifestSchemaVersion {
		return nil, fmt.Errorf("%w: 不支持的 manifest schemaVersion=%d", ErrInvalidPack, m.SchemaVersion)
	}
	if strings.TrimSpace(m.PackVersion) == "" {
		return nil, fmt.Errorf("%w: manifest 缺少 packVersion", ErrInvalidPack)
	}
	if len(m.Items) == 0 {
		return nil, fmt.Errorf("%w: manifest 模板列表为空", ErrInvalidPack)
	}
	for i := range m.Items {
		if m.Items[i].Tags == nil {
			m.Items[i].Tags = []string{}
		}
	}
	return &m, nil
}

func readPackMetaFile(metaPath string) (*PackMeta, error) {
	raw, err := os.ReadFile(metaPath)
	if err != nil {
		return nil, err
	}
	var meta PackMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return nil, err
	}
	return &meta, nil
}

func customRecordToItem(rec CustomTemplateRecord, favorited bool) PromptTemplateItem {
	coverID := strings.TrimSpace(rec.CoverResourceID)
	thumbURL := ""
	originalURL := ""
	if coverID != "" {
		resourceURL := "/api/resources/" + url.PathEscape(coverID) + "/file"
		thumbURL = resourceURL
		originalURL = resourceURL
	}
	return PromptTemplateItem{
		ID:              rec.ID,
		Source:          "custom",
		Title:           rec.Title,
		Prompt:          rec.Prompt,
		Category:        rec.Category,
		Tags:            cloneStrings(rec.Tags),
		Featured:        false,
		Favorited:       favorited,
		ThumbURL:        thumbURL,
		OriginalURL:     originalURL,
		CoverResourceID: coverID,
		AspectRatio:     rec.AspectRatio,
		CreatedAt:       rec.CreatedAt,
		UpdatedAt:       rec.UpdatedAt,
	}
}

func builtinManifestToItem(bi BuiltinManifestItem, packVersion string, favorited bool) PromptTemplateItem {
	verQuery := ""
	if packVersion != "" {
		verQuery = "?v=" + url.QueryEscape(packVersion)
	}
	thumbURL := ""
	if bi.ThumbFile != "" {
		thumbURL = mediaRoutePrefix + "/thumb/" + url.PathEscape(bi.ThumbFile) + verQuery
	}
	originalURL := ""
	if bi.OriginalFile != "" {
		originalURL = mediaRoutePrefix + "/original/" + url.PathEscape(bi.OriginalFile) + verQuery
	}
	return PromptTemplateItem{
		ID:            bi.ID,
		Source:        "builtin",
		CaseNumber:    bi.CaseNumber,
		Title:         bi.Title,
		Prompt:        bi.Prompt,
		Category:      bi.Category,
		Tags:          cloneStrings(bi.Tags),
		Featured:      bi.Featured,
		Favorited:     favorited,
		ThumbURL:      thumbURL,
		OriginalURL:   originalURL,
		ThumbFile:     bi.ThumbFile,
		OriginalFile:  bi.OriginalFile,
		ThumbWidth:    bi.ThumbWidth,
		ThumbHeight:   bi.ThumbHeight,
		NaturalWidth:  bi.NaturalWidth,
		NaturalHeight: bi.NaturalHeight,
		AspectRatio:   bi.AspectRatio,
		SourceLabel:   bi.SourceLabel,
		SourceUrl:     bi.SourceUrl,
	}
}

func validateTemplateID(id string) (string, error) {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" || len(trimmed) > MaxTemplateIDLen {
		return "", fmt.Errorf("%w: 模板 ID 无效", ErrValidation)
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) || r == '/' || r == '\\' {
			return "", fmt.Errorf("%w: 模板 ID 包含非法字符", ErrValidation)
		}
	}
	return trimmed, nil
}

func validateCustomTemplateInput(in CustomTemplateInput) (CustomTemplateInput, error) {
	title := strings.TrimSpace(in.Title)
	titleRunes := utf8.RuneCountInString(title)
	if titleRunes < 1 || titleRunes > MaxTitleRunes {
		return CustomTemplateInput{}, fmt.Errorf("%w: 模板标题长度需在 1--%d 字之间", ErrValidation, MaxTitleRunes)
	}
	for _, r := range title {
		if unicode.IsControl(r) {
			return CustomTemplateInput{}, fmt.Errorf("%w: 模板标题不能包含控制字符", ErrValidation)
		}
	}

	prompt := strings.TrimSpace(in.Prompt)
	promptRunes := utf8.RuneCountInString(prompt)
	if promptRunes < 1 || promptRunes > MaxPromptRunes {
		return CustomTemplateInput{}, fmt.Errorf("%w: 提示词长度需在 1--%d 字之间", ErrValidation, MaxPromptRunes)
	}

	category := strings.TrimSpace(in.Category)
	if !IsValidCategory(category) {
		return CustomTemplateInput{}, fmt.Errorf("%w: 无效的模板分类 %q", ErrValidation, category)
	}

	aspectRatio := strings.TrimSpace(in.AspectRatio)
	if !IsValidAspectRatio(aspectRatio) {
		return CustomTemplateInput{}, fmt.Errorf("%w: 无效的比例预设 %q", ErrValidation, aspectRatio)
	}

	coverID := strings.TrimSpace(in.CoverResourceID)
	if len(coverID) > MaxCoverResourceIDLen {
		return CustomTemplateInput{}, fmt.Errorf("%w: 封面资源 ID 过长", ErrValidation)
	}
	for _, r := range coverID {
		if unicode.IsControl(r) || r == '/' || r == '\\' {
			return CustomTemplateInput{}, fmt.Errorf("%w: 封面资源 ID 包含非法字符", ErrValidation)
		}
	}

	if len(in.Tags) > MaxCustomTags {
		return CustomTemplateInput{}, fmt.Errorf("%w: 标签数量最多支持 %d 个", ErrValidation, MaxCustomTags)
	}
	tags := make([]string, 0, len(in.Tags))
	seen := make(map[string]struct{}, len(in.Tags))
	for _, rawTag := range in.Tags {
		tag := strings.TrimSpace(rawTag)
		if tag == "" {
			continue
		}
		for _, r := range tag {
			if unicode.IsControl(r) {
				return CustomTemplateInput{}, fmt.Errorf("%w: 标签不能包含控制字符", ErrValidation)
			}
		}
		if utf8.RuneCountInString(tag) > MaxTagRunes {
			return CustomTemplateInput{}, fmt.Errorf("%w: 单个标签长度不能超过 %d 字", ErrValidation, MaxTagRunes)
		}
		key := strings.ToLower(tag)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		tags = append(tags, tag)
	}

	return CustomTemplateInput{
		Title:           title,
		Prompt:          prompt,
		Category:        category,
		Tags:            tags,
		AspectRatio:     aspectRatio,
		CoverResourceID: coverID,
	}, nil
}

func cloneStrings(in []string) []string {
	if len(in) == 0 {
		return []string{}
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func containsString(list []string, target string) bool {
	for _, item := range list {
		if strings.TrimSpace(item) == target {
			return true
		}
	}
	return false
}

func dirSizeBytes(root string) int64 {
	var total int64
	_ = filepath.Walk(root, func(_ string, info os.FileInfo, err error) error {
		if err != nil || info == nil || info.IsDir() {
			return nil
		}
		total += info.Size()
		return nil
	})
	return total
}

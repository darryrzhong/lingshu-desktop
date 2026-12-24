package prompttemplates

import (
	"errors"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	ManifestSchemaVersion   = 1
	ReleaseSchemaVersion    = 1
	UserStoreSchemaVersion  = 1
	DefaultReleaseTag       = "prompt-templates-latest"
	ReleaseManifestFileName = "prompt-templates-release.json"
	UserStoreFileName       = "prompt-templates-user.json"
	PackMetaFileName        = "pack-meta.json"
	PackManifestFileName    = "manifest.json"
	PackLicenseFileName     = "LICENSE.txt"

	MaxTitleRunes           = 120
	MaxPromptRunes          = 12000
	MaxCustomTags           = 10
	MaxTagRunes             = 32
	MaxCoverResourceIDLen   = 128
	MaxTemplateIDLen        = 128
	MaxZipUploadBytes       = 300 << 20 // 300 MiB
	MaxZipEntryCount        = 3000
	MaxZipSingleFileBytes   = 20 << 20  // 20 MiB
	MaxZipTotalBytes        = 500 << 20 // 500 MiB
	MaxReleaseManifestBytes = 1 << 20   // 1 MiB
	MaxPackManifestBytes    = 16 << 20  // 16 MiB
)

var (
	ErrValidation          = errors.New("prompt templates validation error")
	ErrNotFound            = errors.New("prompt template not found")
	ErrConflict            = errors.New("prompt template conflict")
	ErrUserStoreCorrupted  = errors.New("prompt templates user store corrupted")
	ErrDownloadActive      = errors.New("prompt template pack download already in progress")
	ErrNotConfigured       = errors.New("prompt template release source not configured")
	ErrSSRFBlocked         = errors.New("prompt template remote url blocked by ssrf policy")
	ErrUpstream            = errors.New("prompt template upstream error")
	ErrInvalidPack         = errors.New("invalid prompt template pack archive")
	ErrHashMismatch        = errors.New("prompt template pack sha256 mismatch")
	ErrTooLarge            = errors.New("prompt template pack exceeds size limit")
	ErrResourceUnavailable = errors.New("local resource service unavailable")
)

// PackState describes the singleton lifecycle state of the official template pack.
type PackState string

const (
	PackStateIdle        PackState = "idle"
	PackStateChecking    PackState = "checking"
	PackStateDownloading PackState = "downloading"
	PackStateVerifying   PackState = "verifying"
	PackStateExtracting  PackState = "extracting"
	PackStateInstalled   PackState = "installed"
	PackStateError       PackState = "error"
	PackStateCancelled   PackState = "cancelled"
)

func (s PackState) IsActive() bool {
	switch s {
	case PackStateChecking, PackStateDownloading, PackStateVerifying, PackStateExtracting:
		return true
	default:
		return false
	}
}

// CategorySummary represents one of the 8 canonical Chinese prompt template categories.
type CategorySummary struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

var canonicalCategories = []CategorySummary{
	{ID: "photography", Label: "人像摄影"},
	{ID: "poster", Label: "创意海报"},
	{ID: "brand", Label: "品牌 Logo"},
	{ID: "infographic", Label: "信息图"},
	{ID: "illustration", Label: "插画 3D"},
	{ID: "product", Label: "产品电商"},
	{ID: "ui", Label: "界面设计"},
	{ID: "scene", Label: "场景与艺术"},
}

var validCategorySet = func() map[string]bool {
	m := make(map[string]bool, len(canonicalCategories))
	for _, c := range canonicalCategories {
		m[c.ID] = true
	}
	return m
}()

var validAspectRatioSet = map[string]bool{
	"":     true,
	"1:1":  true,
	"3:4":  true,
	"4:3":  true,
	"2:3":  true,
	"3:2":  true,
	"9:16": true,
	"16:9": true,
}

var (
	mediaFilenameRegexp = regexp.MustCompile(`^[a-zA-Z0-9._-]+\.(webp|png|jpg|jpeg)$`)
	thumbFilenameRegexp = regexp.MustCompile(`^[a-zA-Z0-9._-]+\.webp$`)
	sha256HexRegexp     = regexp.MustCompile(`^[a-fA-F0-9]{64}$`)
	zipFilenameRegexp   = regexp.MustCompile(`^[a-zA-Z0-9._-]+\.zip$`)
)

func DefaultCategories() []CategorySummary {
	out := make([]CategorySummary, len(canonicalCategories))
	copy(out, canonicalCategories)
	return out
}

func IsValidCategory(id string) bool {
	return validCategorySet[strings.TrimSpace(id)]
}

func IsValidAspectRatio(ar string) bool {
	return validAspectRatioSet[strings.TrimSpace(ar)]
}

func IsValidMediaFilename(name string) bool {
	if name == "" || strings.HasPrefix(name, ".") || strings.Contains(name, "..") {
		return false
	}
	if strings.ContainsAny(name, `/\`) || filepath.Base(name) != name {
		return false
	}
	return mediaFilenameRegexp.MatchString(name)
}

func IsValidThumbFilename(name string) bool {
	return IsValidMediaFilename(name) && thumbFilenameRegexp.MatchString(name)
}

func IsValidSHA256Hex(raw string) bool {
	return sha256HexRegexp.MatchString(strings.TrimSpace(raw))
}

func IsValidZipFileName(name string) bool {
	if name == "" || strings.HasPrefix(name, ".") || strings.Contains(name, "..") {
		return false
	}
	if strings.ContainsAny(name, `/\`) || filepath.Base(name) != name {
		return false
	}
	return zipFilenameRegexp.MatchString(name)
}

func MediaMimeTypeForFilename(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".webp":
		return "image/webp"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	default:
		return "application/octet-stream"
	}
}

// ReleaseManifest mirrors prompt-templates-release.json hosted on GitHub Releases.
type ReleaseManifest struct {
	SchemaVersion int    `json:"schemaVersion"`
	PackVersion   string `json:"packVersion"`
	UpstreamRepo  string `json:"upstreamRepo"`
	UpstreamRef   string `json:"upstreamRef"`
	CaseCount     int    `json:"caseCount"`
	ZipFileName   string `json:"zipFileName"`
	DownloadURL   string `json:"downloadUrl"`
	SizeBytes     int64  `json:"sizeBytes"`
	SHA256        string `json:"sha256"`
	PublishedAt   string `json:"publishedAt"`
	Notes         string `json:"notes"`
}

// PackManifest mirrors manifest.json inside the template pack zip archive.
type PackManifest struct {
	SchemaVersion int                   `json:"schemaVersion"`
	PackVersion   string                `json:"packVersion"`
	UpstreamRepo  string                `json:"upstreamRepo"`
	UpstreamRef   string                `json:"upstreamRef"`
	GeneratedAt   string                `json:"generatedAt"`
	CaseCount     int                   `json:"caseCount"`
	Items         []BuiltinManifestItem `json:"items"`
}

// BuiltinManifestItem is one curated template entry inside manifest.json.
type BuiltinManifestItem struct {
	ID            string   `json:"id"`
	CaseNumber    int      `json:"caseNumber"`
	Title         string   `json:"title"`
	Prompt        string   `json:"prompt"`
	Category      string   `json:"category"`
	Tags          []string `json:"tags"`
	Featured      bool     `json:"featured"`
	ThumbFile     string   `json:"thumbFile"`
	OriginalFile  string   `json:"originalFile"`
	ThumbWidth    int      `json:"thumbWidth"`
	ThumbHeight   int      `json:"thumbHeight"`
	NaturalWidth  int      `json:"naturalWidth"`
	NaturalHeight int      `json:"naturalHeight"`
	AspectRatio   string   `json:"aspectRatio"`
	SourceLabel   string   `json:"sourceLabel,omitempty"`
	SourceUrl     string   `json:"sourceUrl,omitempty"`
}

// PackMeta is persisted to <appDataDir>/lingshu/prompt-templates/pack-meta.json.
type PackMeta struct {
	PackVersion  string `json:"packVersion"`
	InstalledAt  string `json:"installedAt"`
	SHA256       string `json:"sha256"`
	Source       string `json:"source"` // "release" | "local-import"
	UpstreamRepo string `json:"upstreamRepo,omitempty"`
	UpstreamRef  string `json:"upstreamRef,omitempty"`
	CaseCount    int    `json:"caseCount"`
	DiskBytes    int64  `json:"diskBytes"`
	ZipFileName  string `json:"zipFileName,omitempty"`
}

// PackStatusSnapshot is returned by GET /pack/status and pack mutation endpoints.
type PackStatusSnapshot struct {
	State              PackState        `json:"state"`
	Installed          bool             `json:"installed"`
	Configured         bool             `json:"configured"`
	ReleaseRepo        string           `json:"releaseRepo"`
	ManifestURL        string           `json:"manifestUrl"`
	InstalledVersion   string           `json:"installedVersion"`
	InstalledAt        string           `json:"installedAt"`
	InstalledSHA256    string           `json:"installedSha256"`
	InstalledSource    string           `json:"installedSource"`
	CaseCount          int              `json:"caseCount"`
	DiskBytes          int64            `json:"diskBytes"`
	DownloadedBytes    int64            `json:"downloadedBytes"`
	TotalBytes         int64            `json:"totalBytes"`
	SpeedBytesPerSec   int64            `json:"speedBytesPerSec"`
	Percent            float64          `json:"percent"`
	ExtractProcessed   int              `json:"extractProcessed"`
	ExtractTotal       int              `json:"extractTotal"`
	TargetVersion      string           `json:"targetVersion"`
	HasPartialDownload bool             `json:"hasPartialDownload"`
	ErrorMessage       string           `json:"errorMessage"`
	Latest             *ReleaseManifest `json:"latest,omitempty"`
	HasUpdate          bool             `json:"hasUpdate"`
	LastCheckedAt      string           `json:"lastCheckedAt,omitempty"`
}

// CheckUpdateResult is returned by POST /pack/check-update.
type CheckUpdateResult struct {
	Configured       bool             `json:"configured"`
	Latest           *ReleaseManifest `json:"latest"`
	HasUpdate        bool             `json:"hasUpdate"`
	InstalledVersion string           `json:"installedVersion"`
}

// CustomTemplateRecord is the persisted custom template entry inside prompt-templates-user.json.
type CustomTemplateRecord struct {
	ID              string   `json:"id"`
	Title           string   `json:"title"`
	Prompt          string   `json:"prompt"`
	Category        string   `json:"category"`
	Tags            []string `json:"tags"`
	AspectRatio     string   `json:"aspectRatio"`
	CoverResourceID string   `json:"coverResourceId,omitempty"`
	CreatedAt       string   `json:"createdAt"`
	UpdatedAt       string   `json:"updatedAt"`
}

// UserStoreFile is the on-disk JSON schema of <appDataDir>/lingshu/prompt-templates-user.json.
type UserStoreFile struct {
	SchemaVersion   int                    `json:"schemaVersion"`
	Favorites       []string               `json:"favorites"`
	CustomTemplates []CustomTemplateRecord `json:"customTemplates"`
}

// CustomTemplateInput is the request payload for creating/updating a custom template.
type CustomTemplateInput struct {
	Title           string   `json:"title"`
	Prompt          string   `json:"prompt"`
	Category        string   `json:"category"`
	Tags            []string `json:"tags,omitempty"`
	AspectRatio     string   `json:"aspectRatio,omitempty"`
	CoverResourceID string   `json:"coverResourceId,omitempty"`
}

// PromptTemplateItem is the unified template DTO returned to the frontend.
type PromptTemplateItem struct {
	ID              string   `json:"id"`
	Source          string   `json:"source"` // "builtin" | "custom"
	CaseNumber      int      `json:"caseNumber,omitempty"`
	Title           string   `json:"title"`
	Prompt          string   `json:"prompt"`
	Category        string   `json:"category"`
	Tags            []string `json:"tags"`
	Featured        bool     `json:"featured"`
	Favorited       bool     `json:"favorited"`
	ThumbURL        string   `json:"thumbUrl"`
	OriginalURL     string   `json:"originalUrl"`
	ThumbFile       string   `json:"thumbFile,omitempty"`
	OriginalFile    string   `json:"originalFile,omitempty"`
	CoverResourceID string   `json:"coverResourceId,omitempty"`
	ThumbWidth      int      `json:"thumbWidth,omitempty"`
	ThumbHeight     int      `json:"thumbHeight,omitempty"`
	NaturalWidth    int      `json:"naturalWidth,omitempty"`
	NaturalHeight   int      `json:"naturalHeight,omitempty"`
	AspectRatio     string   `json:"aspectRatio"`
	SourceLabel     string   `json:"sourceLabel,omitempty"`
	SourceUrl       string   `json:"sourceUrl,omitempty"`
	CreatedAt       string   `json:"createdAt,omitempty"`
	UpdatedAt       string   `json:"updatedAt,omitempty"`
}

// CatalogResponse is returned by GET /api/workspace/lingshu/prompt-templates.
type CatalogResponse struct {
	PackStatus   PackStatusSnapshot   `json:"packStatus"`
	Categories   []CategorySummary    `json:"categories"`
	Favorites    []string             `json:"favorites"`
	BuiltinCount int                  `json:"builtinCount"`
	CustomCount  int                  `json:"customCount"`
	Items        []PromptTemplateItem `json:"items"`
}

// FavoriteMutationResult is returned by PUT /:id/favorite.
type FavoriteMutationResult struct {
	ID        string   `json:"id"`
	Favorited bool     `json:"favorited"`
	Favorites []string `json:"favorites"`
}

// DeleteCustomResult is returned by DELETE /custom/:id.
type DeleteCustomResult struct {
	DeletedID string   `json:"deletedId"`
	Favorites []string `json:"favorites"`
}

// MaterializeResult is returned by POST /:id/materialize-resource.
type MaterializeResult struct {
	ResourceID   string `json:"resourceId"`
	URL          string `json:"url"`
	StorageKey   string `json:"storageKey"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
	MimeType     string `json:"mimeType"`
	Deduplicated bool   `json:"deduplicated"`
}

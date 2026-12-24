package prompttemplates

import (
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"
)

const (
	EnvManifestURL = "LINGSHU_PROMPT_TEMPLATES_MANIFEST_URL"
	EnvReleaseRepo = "LINGSHU_PROMPT_TEMPLATES_RELEASE_REPO"
)

// DefaultReleaseRepo can be injected at link time via:
// -ldflags "-X infinite-canvas/backend/internal/prompttemplates.DefaultReleaseRepo=<owner>/<repo>"
// It intentionally defaults to empty and never falls back to glanderness/BeefTV.
var DefaultReleaseRepo = ""

var releaseRepoRegexp = regexp.MustCompile(`^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$`)

// ResolvedConfig represents the effective release source configuration.
type ResolvedConfig struct {
	Configured           bool
	ReleaseRepo          string
	ManifestURL          string
	AllowedLoopbackHost  string // exact host:port allowed for http:// loopback override (empty in production)
	AllowAnyLoopbackHTTP bool   // unit test hook only
}

// ResolveConfig resolves the remote manifest source with strict priority:
// 1. explicit overrideManifestURL (per-request mirror override)
// 2. LINGSHU_PROMPT_TEMPLATES_MANIFEST_URL
// 3. LINGSHU_PROMPT_TEMPLATES_RELEASE_REPO
// 4. DefaultReleaseRepo (-ldflags)
//
// Any reference to glanderness/BeefTV is explicitly rejected.
func ResolveConfig(overrideManifestURL string, allowLoopbackHTTP bool) (ResolvedConfig, error) {
	envManifest := strings.TrimSpace(os.Getenv(EnvManifestURL))
	envLoopbackHost := extractAllowedLoopbackOrigin(envManifest)

	// 1. Per-request manifest URL override.
	if rawOverride := strings.TrimSpace(overrideManifestURL); rawOverride != "" {
		cfg := ResolvedConfig{
			Configured:           true,
			ManifestURL:          rawOverride,
			AllowedLoopbackHost:  envLoopbackHost,
			AllowAnyLoopbackHTTP: allowLoopbackHTTP,
		}
		if _, err := ValidateRemoteURL(rawOverride, cfg.AllowedLoopbackHost, cfg.AllowAnyLoopbackHTTP); err != nil {
			return ResolvedConfig{}, err
		}
		return cfg, nil
	}

	// 2. Environment manifest URL override (supports local dev/test mock server).
	if envManifest != "" {
		cfg := ResolvedConfig{
			Configured:           true,
			ManifestURL:          envManifest,
			AllowedLoopbackHost:  envLoopbackHost,
			AllowAnyLoopbackHTTP: allowLoopbackHTTP,
		}
		if _, err := ValidateRemoteURL(envManifest, cfg.AllowedLoopbackHost, cfg.AllowAnyLoopbackHTTP); err != nil {
			return ResolvedConfig{}, err
		}
		return cfg, nil
	}

	// 3. Environment release repo override.
	if envRepo := strings.TrimSpace(os.Getenv(EnvReleaseRepo)); envRepo != "" {
		repo, err := ValidateReleaseRepo(envRepo)
		if err != nil {
			return ResolvedConfig{}, err
		}
		return ResolvedConfig{
			Configured:           true,
			ReleaseRepo:          repo,
			ManifestURL:          BuildFixedTagManifestURL(repo),
			AllowAnyLoopbackHTTP: allowLoopbackHTTP,
		}, nil
	}

	// 4. Compile-time -ldflags DefaultReleaseRepo.
	if defaultRepo := strings.TrimSpace(DefaultReleaseRepo); defaultRepo != "" {
		repo, err := ValidateReleaseRepo(defaultRepo)
		if err != nil {
			return ResolvedConfig{}, err
		}
		return ResolvedConfig{
			Configured:           true,
			ReleaseRepo:          repo,
			ManifestURL:          BuildFixedTagManifestURL(repo),
			AllowAnyLoopbackHTTP: allowLoopbackHTTP,
		}, nil
	}

	return ResolvedConfig{
		Configured:           false,
		AllowAnyLoopbackHTTP: allowLoopbackHTTP,
	}, nil
}

// ValidateReleaseRepo validates "<owner>/<repo>" and explicitly blocks upstream BeefTV.
func ValidateReleaseRepo(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	trimmed = strings.TrimSuffix(trimmed, ".git")
	if !releaseRepoRegexp.MatchString(trimmed) {
		return "", fmt.Errorf("%w: Release 仓库格式无效（期望 <owner>/<repo>）", ErrValidation)
	}
	owner, repo, ok := strings.Cut(trimmed, "/")
	if !ok || owner == "." || owner == ".." || repo == "." || repo == ".." {
		return "", fmt.Errorf("%w: Release 仓库格式无效（期望 <owner>/<repo>）", ErrValidation)
	}
	if isForbiddenBeefTVRepo(owner, repo) {
		return "", fmt.Errorf("%w: 禁止指向 BeefTV 上游仓库（glanderness/BeefTV）", ErrValidation)
	}
	return owner + "/" + repo, nil
}

// BuildFixedTagManifestURL constructs the fixed-tag GitHub Release manifest URL
// isolated from desktop app /releases/latest pointers.
func BuildFixedTagManifestURL(repo string) string {
	return fmt.Sprintf("https://github.com/%s/releases/download/%s/%s", repo, DefaultReleaseTag, ReleaseManifestFileName)
}

func isForbiddenBeefTVRepo(owner, repo string) bool {
	return strings.EqualFold(strings.TrimSpace(owner), "glanderness") &&
		strings.EqualFold(strings.TrimSpace(repo), "BeefTV")
}

func isForbiddenBeefTVURL(u *url.URL) bool {
	if u == nil {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host != "github.com" && host != "api.github.com" && host != "raw.githubusercontent.com" {
		return false
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if host == "api.github.com" && len(parts) >= 3 && strings.EqualFold(parts[0], "repos") {
		return isForbiddenBeefTVRepo(parts[1], parts[2])
	}
	if len(parts) >= 2 {
		return isForbiddenBeefTVRepo(parts[0], parts[1])
	}
	return false
}

// extractAllowedLoopbackOrigin returns normalized host:port when envManifest is
// an explicit loopback URL configured via LINGSHU_PROMPT_TEMPLATES_MANIFEST_URL.
func extractAllowedLoopbackOrigin(rawURL string) string {
	if rawURL == "" {
		return ""
	}
	u, err := url.Parse(rawURL)
	if err != nil || u == nil {
		return ""
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	if scheme != "http" && scheme != "https" {
		return ""
	}
	if !isLoopbackHostname(u.Hostname()) {
		return ""
	}
	return normalizedHostPort(u)
}

func normalizedHostPort(u *url.URL) string {
	if u == nil {
		return ""
	}
	host := strings.ToLower(strings.Trim(strings.TrimSpace(u.Hostname()), "[]"))
	port := strings.TrimSpace(u.Port())
	if port == "" {
		switch strings.ToLower(strings.TrimSpace(u.Scheme)) {
		case "https":
			port = "443"
		case "http":
			port = "80"
		}
	}
	if port == "" {
		return host
	}
	return net.JoinHostPort(host, port)
}

// ValidateRemoteURL enforces the SSRF and repository safety guard for manifest,
// download, and redirect URLs.
//
// Policy:
//   - Only https:// public URLs are allowed by default.
//   - Credentials in URL (user:pass@host) are rejected.
//   - Any glanderness/BeefTV GitHub URL is rejected.
//   - Literal private, loopback, link-local, multicast, and unspecified IPs are rejected,
//     EXCEPT loopback hosts matching allowedLoopbackHost (or any loopback host when
//     allowAnyLoopbackHTTP is explicitly enabled in unit tests).
//   - Plain http:// is strictly rejected EXCEPT for an explicitly allowed loopback origin.
func ValidateRemoteURL(rawURL string, allowedLoopbackHost string, allowAnyLoopbackHTTP bool) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, fmt.Errorf("%w: 远端地址不能为空", ErrValidation)
	}
	if strings.ContainsAny(trimmed, "\r\n\t ") {
		return nil, fmt.Errorf("%w: 远端地址包含非法空白字符", ErrSSRFBlocked)
	}
	u, err := url.Parse(trimmed)
	if err != nil || u == nil {
		return nil, fmt.Errorf("%w: 远端地址格式无效", ErrValidation)
	}
	if u.User != nil {
		return nil, fmt.Errorf("%w: 远端地址不允许携带认证凭据", ErrSSRFBlocked)
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return nil, fmt.Errorf("%w: 远端地址缺少主机名", ErrSSRFBlocked)
	}
	if isForbiddenBeefTVURL(u) {
		return nil, fmt.Errorf("%w: 禁止指向 BeefTV 上游仓库（glanderness/BeefTV）", ErrSSRFBlocked)
	}

	loopbackAllowed := isLoopbackHostname(host) &&
		(allowAnyLoopbackHTTP || (allowedLoopbackHost != "" && strings.EqualFold(normalizedHostPort(u), allowedLoopbackHost)))

	switch scheme {
	case "https":
		if loopbackAllowed {
			return u, nil
		}
		if err := rejectDisallowedHost(host); err != nil {
			return nil, err
		}
		return u, nil
	case "http":
		if loopbackAllowed {
			return u, nil
		}
		return nil, fmt.Errorf("%w: 模板包远端地址必须使用 https:// 协议", ErrSSRFBlocked)
	default:
		return nil, fmt.Errorf("%w: 不支持的远端地址协议：%s", ErrSSRFBlocked, scheme)
	}
}

func isLoopbackHostname(host string) bool {
	lower := strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]"))
	if lower == "localhost" {
		return true
	}
	ip := net.ParseIP(lower)
	return ip != nil && ip.IsLoopback()
}

func rejectDisallowedHost(host string) error {
	lower := strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]."))
	if lower == "" || lower == "localhost" || strings.HasSuffix(lower, ".localhost") ||
		strings.HasSuffix(lower, ".local") || strings.HasSuffix(lower, ".internal") {
		return fmt.Errorf("%w: 禁止访问本机或内网域名", ErrSSRFBlocked)
	}
	if ip := net.ParseIP(lower); ip != nil {
		if isDisallowedIP(ip) {
			return fmt.Errorf("%w: 禁止访问内网、回环或链路本地 IP 地址", ErrSSRFBlocked)
		}
	}
	return nil
}

func isDisallowedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
		// Carrier-grade NAT 100.64.0.0/10
		if ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127 {
			return true
		}
	}
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified()
}

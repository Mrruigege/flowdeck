package netguard

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// IsAllowedOrigin validates browser Origin headers for CORS and WebSocket upgrades.
// Allows local development origins, Tauri WebView origins, and explicit FLOWDECK_ALLOWED_ORIGINS.
func IsAllowedOrigin(origin string) bool {
	o := strings.TrimSpace(origin)
	if o == "" {
		return false
	}
	u, err := url.Parse(o)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Hostname())
	if scheme == "tauri" && host == "localhost" {
		return true
	}
	if (scheme == "http" || scheme == "https") && (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "tauri.localhost") {
		return true
	}
	if extra := strings.TrimSpace(os.Getenv("FLOWDECK_ALLOWED_ORIGINS")); extra != "" {
		for _, part := range strings.Split(extra, ",") {
			p := strings.TrimRight(strings.TrimSpace(part), "/")
			if p != "" && strings.EqualFold(p, strings.TrimRight(o, "/")) {
				return true
			}
		}
	}
	return false
}

// CheckWSOrigin validates WebSocket upgrade Origin headers.
// Non-browser clients (CLI, Go Runner) omit Origin and are permitted; browser origins must be trusted or same-host.
func CheckWSOrigin(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	if IsAllowedOrigin(origin) {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

var sensitiveEnvExact = map[string]bool{
	"FLOWDECK_DB_DSN":         true,
	"FLOWDECK_ADMIN_PASSWORD": true,
	"FLOWDECK_WEBHOOK_SECRET": true,
	"DATABASE_URL":            true,
	"DB_PASSWORD":             true,
	"MYSQL_PASSWORD":          true,
	"MYSQL_ROOT_PASSWORD":     true,
	"AWS_SECRET_ACCESS_KEY":   true,
	"AWS_SESSION_TOKEN":       true,
	"ANTHROPIC_API_KEY":       true,
	"OPENAI_API_KEY":          true,
	"GEMINI_API_KEY":          true,
	"GOOGLE_API_KEY":          true,
	"DEEPSEEK_API_KEY":        true,
	"OPENROUTER_API_KEY":      true,
	"GITHUB_TOKEN":            true,
	"GH_TOKEN":                true,
	"NPM_TOKEN":               true,
}

// IsSensitiveEnvKey prevents user-controlled ${VAR} templates from exfiltrating
// host database credentials, LLM API keys, admin secrets, or cloud root keys.
// User-managed integration credentials prefixed with FLOWDECK_MCP_ or MCP_ remain allowed.
func IsSensitiveEnvKey(name string) bool {
	k := strings.ToUpper(strings.TrimSpace(name))
	if k == "" {
		return true
	}
	if strings.HasPrefix(k, "FLOWDECK_MCP_") || strings.HasPrefix(k, "MCP_") {
		return false
	}
	if sensitiveEnvExact[k] {
		return true
	}
	for _, prefix := range []string{"FLOWDECK_DB_", "FLOWDECK_ADMIN_", "FLOWDECK_WEBHOOK_", "AWS_SECRET", "AWS_SESSION", "SSH_", "ANTHROPIC_", "OPENAI_", "GEMINI_", "DEEPSEEK_"} {
		if strings.HasPrefix(k, prefix) {
			return true
		}
	}
	for _, suffix := range []string{"_API_KEY", "_SECRET", "_SECRET_KEY", "_PASSWORD", "_PASSWD", "_TOKEN", "_DSN", "_PRIVATE_KEY"} {
		if strings.HasSuffix(k, suffix) {
			return true
		}
	}
	return false
}

// AllowPrivateURLs returns true when private/loopback upstream URLs are permitted
// (local desktop mode, or server mode with explicit FLOWDECK_ALLOW_PRIVATE_URLS=1).
func AllowPrivateURLs(isServerMode bool) bool {
	if !isServerMode {
		return true
	}
	v := strings.TrimSpace(os.Getenv("FLOWDECK_ALLOW_PRIVATE_URLS"))
	return v == "1" || strings.EqualFold(v, "true")
}

// ValidateURL performs static URL & host validation to block dangerous schemes and cloud metadata endpoints.
func ValidateURL(rawURL string, allowPrivate bool) error {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return fmt.Errorf("invalid URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return fmt.Errorf("only http/https URLs are allowed (got %q)", u.Scheme)
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return fmt.Errorf("URL host is required")
	}
	if isCloudMetadataHost(host) {
		return fmt.Errorf("access to cloud metadata host %q is blocked", host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if err := checkIP(ip, allowPrivate); err != nil {
			return err
		}
	} else if !allowPrivate && (host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal")) {
		return fmt.Errorf("access to internal host %q is blocked in server mode", host)
	}
	return nil
}

// SafeHTTPClient returns an http.Client whose DialContext validates every resolved IP
// against SSRF rules (and re-validates redirect targets), eliminating DNS rebinding and redirect bypasses.
func SafeHTTPClient(timeout time.Duration, allowPrivate bool) *http.Client {
	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          32,
		IdleConnTimeout:       60 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			if isCloudMetadataHost(strings.ToLower(host)) {
				return nil, fmt.Errorf("blocked cloud metadata host %q", host)
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			if len(ips) == 0 {
				return nil, fmt.Errorf("no IP resolved for %q", host)
			}
			for _, ipAddr := range ips {
				if err := checkIP(ipAddr.IP, allowPrivate); err != nil {
					return nil, err
				}
			}
			// Dial the first validated IP directly to prevent TOCTOU DNS rebinding.
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
		},
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("too many redirects")
			}
			return ValidateURL(req.URL.String(), allowPrivate)
		},
	}
}

func isCloudMetadataHost(host string) bool {
	return host == "169.254.169.254" ||
		host == "metadata.google.internal" ||
		host == "metadata.goog" ||
		host == "100.100.100.200" ||
		host == "fd00:ec2::254"
}

func checkIP(ip net.IP, allowPrivate bool) error {
	if ip == nil {
		return fmt.Errorf("invalid IP address")
	}
	// Always block cloud metadata IPv4/IPv6 link-local metadata even in local mode
	if ip.Equal(net.ParseIP("169.254.169.254")) || ip.Equal(net.ParseIP("100.100.100.200")) {
		return fmt.Errorf("blocked cloud metadata IP %s", ip.String())
	}
	if allowPrivate {
		return nil
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
		return fmt.Errorf("blocked private/loopback IP %s in server mode", ip.String())
	}
	return nil
}

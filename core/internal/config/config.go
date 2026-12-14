package config

import (
	"os"
	"path/filepath"
	"strings"
)

type Mode string

const (
	ModeLocal  Mode = "local"
	ModeServer Mode = "server"
	ModeRunner Mode = "runner"
)

type Config struct {
	Mode          Mode
	Addr          string
	DataDir       string
	DBDriver      string // sqlite (default for local) | mysql (recommended for team server)
	DBDSN         string // SQLite path or MySQL DSN e.g. user:pass@tcp(127.0.0.1:3306)/flowdeck?charset=utf8mb4&parseTime=True&loc=Local
	ServerURL     string // Used in runner/hybrid mode to connect to Team Server
	RunnerName    string
	RunnerTags    []string
	RunnerToken   string // Bearer token used by --mode=runner to authenticate with Team Server
	RunnerScope   string // PERSONAL | TEAM
	WebhookSecret string // Optional HMAC-SHA256 secret for GitHub/Gitee webhook verification
}

func Default() *Config {
	home, _ := os.UserHomeDir()
	host, _ := os.Hostname()
	return &Config{
		Mode:        ModeLocal,
		Addr:        "127.0.0.1:18420",
		DataDir:     filepath.Join(home, ".flowdeck"),
		DBDriver:    "sqlite",
		RunnerName:  host,
		RunnerTags:  []string{"local"},
		RunnerScope: "PERSONAL",
	}
}

func (c *Config) ApplyEnv() {
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_MODE")); v != "" {
		c.Mode = Mode(strings.ToLower(v))
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_ADDR")); v != "" {
		c.Addr = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_DATA_DIR")); v != "" {
		c.DataDir = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_DB_DRIVER")); v != "" {
		c.DBDriver = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_DB_DSN")); v != "" {
		c.DBDSN = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_SERVER_URL")); v != "" {
		c.ServerURL = strings.TrimRight(v, "/")
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_RUNNER_NAME")); v != "" {
		c.RunnerName = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_RUNNER_TOKEN")); v != "" {
		c.RunnerToken = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_RUNNER_SCOPE")); v != "" {
		c.RunnerScope = strings.ToUpper(v)
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_WEBHOOK_SECRET")); v != "" {
		c.WebhookSecret = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_RUNNER_TAGS")); v != "" {
		parts := strings.Split(v, ",")
		tags := make([]string, 0, len(parts))
		for _, p := range parts {
			if t := strings.TrimSpace(p); t != "" {
				tags = append(tags, t)
			}
		}
		if len(tags) > 0 {
			c.RunnerTags = tags
		}
	}
}

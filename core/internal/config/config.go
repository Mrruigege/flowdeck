package config

import (
	"os"
	"path/filepath"
	"strings"
)

type Mode string

const (
	ModeLocal Mode = "local"
)

type Config struct {
	Mode          Mode
	Addr          string
	DataDir       string
	DBDSN         string // SQLite file path (default <DataDir>/flowdeck.db)
	WebhookSecret string // Optional HMAC-SHA256 secret for GitHub/Gitee webhook verification
}

func Default() *Config {
	home, _ := os.UserHomeDir()
	return &Config{
		Mode:    ModeLocal,
		Addr:    "127.0.0.1:18420",
		DataDir: filepath.Join(home, ".flowdeck"),
	}
}

func (c *Config) ApplyEnv() {
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_ADDR")); v != "" {
		c.Addr = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_DATA_DIR")); v != "" {
		c.DataDir = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_DB_DSN")); v != "" {
		c.DBDSN = v
	}
	if v := strings.TrimSpace(os.Getenv("FLOWDECK_WEBHOOK_SECRET")); v != "" {
		c.WebhookSecret = v
	}
}

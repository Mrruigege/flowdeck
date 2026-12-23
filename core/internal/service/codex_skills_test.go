package service

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestSyncCodexMountedSkillsToDir(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	root := t.TempDir()

	// Create a pre-existing user skill and .system skill that FlowDeck must NEVER delete.
	userDir := filepath.Join(root, "user-custom-skill")
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userDir, "SKILL.md"), []byte("# User Owned"), 0o644); err != nil {
		t.Fatal(err)
	}

	sk := domain.SkillDefinition{
		UID:         "skl_codex_1",
		Code:        "go-audit",
		SpaceUID:    "spc_personal_default",
		Scope:       domain.ScopePersonal,
		Name:        "Go 安全审查",
		Description: "检查并发与 SQL 安全",
		ContentMd:   "# Go 安全审查\n\n必须使用参数化查询。",
		Enabled:     true,
	}
	if err := db.Create(&sk).Error; err != nil {
		t.Fatal(err)
	}
	bot := domain.BotAgent{
		UID:          "bot_codex_test",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "local-codex",
		Name:         "Codex 工程师",
		ExecutorKind: domain.ExecutorLocalCLI,
		Provider:     "codex",
		SkillUIDsCSV: sk.UID,
		Enabled:      true,
	}
	if err := db.Create(&bot).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Sync mounted skill -> written to root/go-audit/SKILL.md with valid YAML frontmatter
	if err := SyncCodexMountedSkillsToDir(db, root); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	writtenPath := filepath.Join(root, "go-audit", "SKILL.md")
	raw, err := os.ReadFile(writtenPath)
	if err != nil {
		t.Fatalf("expected synced SKILL.md at %s: %v", writtenPath, err)
	}
	text := string(raw)
	if !strings.HasPrefix(text, "---\nname: go-audit\n") || !strings.Contains(text, "必须使用参数化查询") {
		t.Fatalf("unexpected SKILL.md content:\n%s", text)
	}

	// 2. Unmount skill from Codex bot -> FlowDeck removes go-audit but preserves user-custom-skill
	if err := db.Model(&bot).Update("skill_uids_csv", "").Error; err != nil {
		t.Fatal(err)
	}
	if err := SyncCodexMountedSkillsToDir(db, root); err != nil {
		t.Fatalf("sync after unmount failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "go-audit")); !os.IsNotExist(err) {
		t.Fatalf("expected unmounted flowdeck skill dir to be removed")
	}
	if _, err := os.Stat(filepath.Join(userDir, "SKILL.md")); err != nil {
		t.Fatalf("expected user-owned skill to be untouched: %v", err)
	}
}

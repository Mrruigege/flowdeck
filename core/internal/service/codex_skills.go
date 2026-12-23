package service

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"gorm.io/gorm"
)

const flowdeckCodexSkillsManifest = ".flowdeck-managed.json"

type codexSkillsManifest struct {
	Slugs []string `json:"slugs"`
}

// SyncCodexMountedSkills synchronizes all Skills mounted on enabled local Codex bots
// into `~/.codex/skills/<slug>/SKILL.md` so Codex CLI natively discovers and loads them
// (including across desktop restarts). Only directories tracked in `.flowdeck-managed.json`
// are managed or cleaned up; built-in `.system` and user-installed Codex skills are never touched.
func SyncCodexMountedSkills(db *gorm.DB) error {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return err
	}
	return SyncCodexMountedSkillsToDir(db, filepath.Join(home, ".codex", "skills"))
}

// SyncCodexMountedSkillsToDir writes mounted Codex Bot skills into skillsRoot.
func SyncCodexMountedSkillsToDir(db *gorm.DB, skillsRoot string) error {
	if db == nil || strings.TrimSpace(skillsRoot) == "" {
		return nil
	}

	var bots []domain.BotAgent
	if err := db.Where("executor_kind = ? AND enabled = ?", domain.ExecutorLocalCLI, true).Find(&bots).Error; err != nil {
		return err
	}

	uidSet := map[string]struct{}{}
	for _, b := range bots {
		if !strings.EqualFold(strings.TrimSpace(b.Provider), "codex") {
			continue
		}
		for _, part := range strings.Split(b.SkillUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uidSet[u] = struct{}{}
			}
		}
	}

	uids := make([]string, 0, len(uidSet))
	for u := range uidSet {
		uids = append(uids, u)
	}
	sort.Strings(uids)

	var skills []domain.SkillDefinition
	if len(uids) > 0 {
		if err := db.Where("uid IN ? AND enabled = ?", uids, true).Order("id ASC").Find(&skills).Error; err != nil {
			return err
		}
	}

	if err := os.MkdirAll(skillsRoot, 0o755); err != nil {
		return err
	}

	// Read previous FlowDeck-managed manifest
	manifestPath := filepath.Join(skillsRoot, flowdeckCodexSkillsManifest)
	var prev codexSkillsManifest
	if raw, err := os.ReadFile(manifestPath); err == nil {
		_ = json.Unmarshal(raw, &prev)
	}

	nextSlugs := make([]string, 0, len(skills))
	nextSlugSet := make(map[string]struct{}, len(skills))

	for _, sk := range skills {
		slug := sanitizeCodexSkillSlug(sk.Code, sk.UID)
		if _, dup := nextSlugSet[slug]; dup {
			slug = slug + "-" + strings.TrimPrefix(sk.UID, "skl_")
		}
		nextSlugSet[slug] = struct{}{}
		nextSlugs = append(nextSlugs, slug)

		dir := filepath.Join(skillsRoot, slug)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		content := ensureCodexSkillFrontmatter(slug, sk.Name, sk.Description, sk.ContentMd)
		if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(content), 0o644); err != nil {
			return err
		}
	}

	// Remove any previously FlowDeck-managed skill directories that are no longer mounted
	for _, oldSlug := range prev.Slugs {
		oldSlug = strings.TrimSpace(oldSlug)
		if oldSlug == "" || oldSlug == ".system" || strings.Contains(oldSlug, "/") || strings.Contains(oldSlug, "\\") || strings.Contains(oldSlug, "..") {
			continue
		}
		if _, stillActive := nextSlugSet[oldSlug]; !stillActive {
			_ = os.RemoveAll(filepath.Join(skillsRoot, oldSlug))
		}
	}

	sort.Strings(nextSlugs)
	rawManifest, err := json.MarshalIndent(codexSkillsManifest{Slugs: nextSlugs}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(manifestPath, rawManifest, 0o644)
}

func sanitizeCodexSkillSlug(code, uid string) string {
	raw := strings.ToLower(strings.TrimSpace(code))
	var b strings.Builder
	for _, r := range raw {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_':
			b.WriteRune(r)
		case r == ' ' || r == '.' || r == '/':
			b.WriteRune('-')
		}
	}
	slug := strings.Trim(b.String(), "-_")
	if slug == "" || slug == ".system" {
		slug = "flowdeck-" + strings.TrimPrefix(strings.TrimSpace(uid), "skl_")
	}
	return slug
}

func ensureCodexSkillFrontmatter(slug, name, desc, contentMd string) string {
	trimmed := strings.TrimSpace(contentMd)
	if strings.HasPrefix(trimmed, "---\n") || strings.HasPrefix(trimmed, "---\r\n") {
		// Already has YAML frontmatter; ensure it ends with a newline.
		return trimmed + "\n"
	}
	d := strings.TrimSpace(desc)
	if d == "" {
		d = strings.TrimSpace(name)
	}
	if d == "" {
		d = "FlowDeck mounted skill " + slug
	}
	// Escape quotes safely in single-line YAML string
	d = strings.ReplaceAll(strings.ReplaceAll(d, "\r", " "), "\n", " ")
	d = strings.ReplaceAll(d, `"`, `\"`)
	var b strings.Builder
	b.WriteString("---\n")
	b.WriteString("name: " + slug + "\n")
	b.WriteString(`description: "` + d + "\"\n")
	b.WriteString("---\n\n")
	b.WriteString(trimmed)
	b.WriteString("\n")
	return b.String()
}

package service

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

var artifactSafeChars = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

func sanitizeArtifactToken(raw, fallbackVal string) string {
	s := strings.TrimSpace(raw)
	s = strings.ReplaceAll(s, " ", "-")
	s = artifactSafeChars.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-._")
	if s == "" {
		return fallbackVal
	}
	if len(s) > 48 {
		s = s[:48]
	}
	return s
}

func artifactKindDisplayLabel(kind string) string {
	switch strings.ToUpper(strings.TrimSpace(kind)) {
	case "PRD":
		return "需求规格 (PRD)"
	case "TECH_PLAN":
		return "技术设计方案"
	case "TEST_REPORT":
		return "测试验证报告"
	case "REVIEW_REPORT":
		return "代码审查报告"
	case "GIT_DIFF":
		return "Git Diff 快照"
	case "SUMMARY":
		return "阶段执行产出"
	default:
		return fallback(kind, "阶段产物")
	}
}

// resolveArtifactArchiveDir returns `<dataDir>/artifacts/<projectCode>/<reqCode>_<runUID>`
// so every stage's Markdown document is durably archived outside temporary Git worktrees
// and never pollutes the project's Git working tree.
func (s *WorkflowService) resolveArtifactArchiveDir(run *domain.WorkflowRun, req *domain.Requirement) string {
	baseRoot := strings.TrimSpace(s.dataDir)
	if baseRoot == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			baseRoot = filepath.Join(home, ".flowdeck")
		} else {
			baseRoot = "."
		}
	}

	projToken := "default"
	if req != nil && strings.TrimSpace(req.ProjectUID) != "" {
		var proj domain.Project
		if err := s.db.Where("uid = ?", req.ProjectUID).First(&proj).Error; err == nil {
			projToken = sanitizeArtifactToken(fallback(proj.Code, proj.Name), "default")
		}
	}

	reqCode := "req"
	if req != nil {
		reqCode = sanitizeArtifactToken(fallback(req.Code, req.UID), "req")
	}
	runToken := "run"
	if run != nil {
		runToken = sanitizeArtifactToken(run.UID, "run")
	}

	return filepath.Join(baseRoot, "artifacts", projToken, fmt.Sprintf("%s_%s", reqCode, runToken))
}

func formatArtifactMarkdown(
	req *domain.Requirement,
	run *domain.WorkflowRun,
	stage *domain.StageExecution,
	artKind, title, body string,
	attempt int,
	generatedAt time.Time,
) string {
	var b strings.Builder
	reqTitle := ""
	reqCode := ""
	if req != nil {
		reqTitle = req.Title
		reqCode = req.Code
	}
	stageName := title
	botName := ""
	nodeKey := ""
	if stage != nil {
		stageName = fallback(stage.NodeName, stage.NodeKey)
		botName = fallback(stage.BotName, stage.RoleKey)
		nodeKey = stage.NodeKey
	}

	b.WriteString(fmt.Sprintf("# %s\n\n", fallback(title, stageName)))
	if reqTitle != "" {
		b.WriteString(fmt.Sprintf("> **需求**：`%s` %s  \n", fallback(reqCode, "-"), reqTitle))
	}
	b.WriteString(fmt.Sprintf("> **阶段**：%s", stageName))
	if nodeKey != "" {
		b.WriteString(fmt.Sprintf(" (`%s`)", nodeKey))
	}
	b.WriteString(fmt.Sprintf(" · **产物类型**：%s", artifactKindDisplayLabel(artKind)))
	if botName != "" {
		b.WriteString(fmt.Sprintf(" · **执行 Bot**：%s", botName))
	}
	if attempt > 1 {
		b.WriteString(fmt.Sprintf(" · **第 %d 次尝试**", attempt))
	}
	b.WriteString("  \n")
	if run != nil && strings.TrimSpace(run.BranchName) != "" {
		b.WriteString(fmt.Sprintf("> **分支**：`%s` · **Run**：`%s` · **生成时间**：%s\n\n", run.BranchName, run.UID, generatedAt.Local().Format("2006-01-02 15:04:05")))
	} else {
		b.WriteString(fmt.Sprintf("> **生成时间**：%s\n\n", generatedAt.Local().Format("2006-01-02 15:04:05")))
	}
	b.WriteString("---\n\n")
	b.WriteString(strings.TrimSpace(body))
	b.WriteString("\n")
	return b.String()
}

// writeStageArtifactMarkdown writes the stage artifact to:
//  1. `<dataDir>/artifacts/<projectCode>/<reqCode>_<runUID>/<seq>-<nodeKey>-<kind>.md` (durable user archive)
//  2. `<workDir>/.flowdeck/artifacts/<seq>-<nodeKey>-<kind>.md` (git-excluded copy for downstream CLI bots)
//
// Returns the primary archive file path.
func (s *WorkflowService) writeStageArtifactMarkdown(
	run *domain.WorkflowRun,
	req *domain.Requirement,
	stage *domain.StageExecution,
	artKind, title, content string,
	attempt int,
) string {
	if strings.EqualFold(strings.TrimSpace(artKind), "GIT_DIFF") {
		return ""
	}
	s.runFileMu.Lock()
	defer s.runFileMu.Unlock()

	archiveDir := s.resolveArtifactArchiveDir(run, req)
	if err := os.MkdirAll(archiveDir, 0o755); err != nil {
		return ""
	}

	var existingCount int64
	if run != nil {
		s.db.Model(&domain.Artifact{}).
			Where("run_uid = ? AND kind <> ?", run.UID, "GIT_DIFF").
			Count(&existingCount)
	}
	seq := int(existingCount) + 1

	nodeToken := "stage"
	if stage != nil {
		nodeToken = sanitizeArtifactToken(stage.NodeKey, "stage")
	}
	kindToken := sanitizeArtifactToken(strings.ToLower(fallback(artKind, "summary")), "summary")
	attemptSuffix := ""
	if attempt > 1 {
		attemptSuffix = fmt.Sprintf("-v%d", attempt)
	}
	fileName := fmt.Sprintf("%02d-%s-%s%s.md", seq, nodeToken, kindToken, attemptSuffix)

	md := formatArtifactMarkdown(req, run, stage, artKind, title, content, attempt, time.Now())

	primaryPath := filepath.Join(archiveDir, fileName)
	if err := os.WriteFile(primaryPath, []byte(md), 0o644); err != nil {
		return ""
	}

	// Also mirror into worktree `.flowdeck/artifacts/` (already git-excluded) so downstream bots can inspect it.
	if run != nil {
		workDir := fallback(run.WorktreePath, run.RepoPath)
		if strings.TrimSpace(workDir) != "" {
			ensureFlowDeckGitExcluded(workDir)
			wtArtDir := filepath.Join(workDir, ".flowdeck", "artifacts")
			if err := os.MkdirAll(wtArtDir, 0o755); err == nil {
				_ = os.WriteFile(filepath.Join(wtArtDir, fileName), []byte(md), 0o644)
			}
		}
	}

	return primaryPath
}

// EnsureArtifactFile ensures the Artifact has a materialized `.md` file on disk inside `<dataDir>/artifacts/`
// (backfilling historical DB artifacts created before disk persistence existed) and returns its validated path.
func (s *WorkflowService) EnsureArtifactFile(artifactUID string) (string, *domain.Artifact, error) {
	var art domain.Artifact
	if err := s.db.Where("uid = ?", artifactUID).First(&art).Error; err != nil {
		return "", nil, fmt.Errorf("artifact not found")
	}

	baseRoot := strings.TrimSpace(s.dataDir)
	if baseRoot == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			baseRoot = filepath.Join(home, ".flowdeck")
		} else {
			baseRoot = "."
		}
	}
	allowedRoot := filepath.Clean(filepath.Join(baseRoot, "artifacts"))

	if p := strings.TrimSpace(art.FilePath); p != "" {
		cleaned := filepath.Clean(p)
		if strings.HasPrefix(cleaned, allowedRoot+string(filepath.Separator)) {
			if _, err := os.Stat(cleaned); err == nil {
				return cleaned, &art, nil
			}
		}
	}

	var run domain.WorkflowRun
	var runPtr *domain.WorkflowRun
	if art.RunUID != "" {
		if err := s.db.Where("uid = ?", art.RunUID).First(&run).Error; err == nil {
			runPtr = &run
		}
	}
	var req domain.Requirement
	var reqPtr *domain.Requirement
	if art.RequirementUID != "" {
		if err := s.db.Where("uid = ?", art.RequirementUID).First(&req).Error; err == nil {
			reqPtr = &req
		}
	}
	var stage domain.StageExecution
	var stagePtr *domain.StageExecution
	if art.StageUID != "" {
		if err := s.db.Where("uid = ?", art.StageUID).First(&stage).Error; err == nil {
			stagePtr = &stage
		}
	}

	archiveDir := s.resolveArtifactArchiveDir(runPtr, reqPtr)
	if err := os.MkdirAll(archiveDir, 0o755); err != nil {
		return "", &art, fmt.Errorf("create artifact directory: %w", err)
	}

	nodeToken := "stage"
	attempt := 1
	if stagePtr != nil {
		nodeToken = sanitizeArtifactToken(stagePtr.NodeKey, "stage")
		attempt = stagePtr.Attempt
	}
	kindToken := sanitizeArtifactToken(strings.ToLower(fallback(art.Kind, "summary")), "summary")
	ext := ".md"
	body := art.Content
	if strings.EqualFold(art.Kind, "GIT_DIFF") {
		ext = ".diff"
	} else {
		body = formatArtifactMarkdown(reqPtr, runPtr, stagePtr, art.Kind, art.Title, art.Content, attempt, art.CreatedAt)
	}
	fileName := fmt.Sprintf("%s-%s-%s%s", sanitizeArtifactToken(art.UID, "art"), nodeToken, kindToken, ext)
	fullPath := filepath.Clean(filepath.Join(archiveDir, fileName))
	if !strings.HasPrefix(fullPath, allowedRoot+string(filepath.Separator)) {
		return "", &art, fmt.Errorf("artifact path escapes archive root")
	}
	if err := os.WriteFile(fullPath, []byte(body), 0o644); err != nil {
		return "", &art, fmt.Errorf("write artifact file: %w", err)
	}
	art.FilePath = fullPath
	_ = s.db.Model(&art).Update("file_path", fullPath).Error
	return fullPath, &art, nil
}

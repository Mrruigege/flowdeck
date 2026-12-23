package service

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "\n...(内容过长已截断，完整版见 .flowdeck/handoff.md)"
}

// ensureFlowDeckGitExcluded adds `.flowdeck/` to the repository's git info/exclude file
// so handoff context files inside the Worktree never pollute `git status` or Diff snapshots.
func ensureFlowDeckGitExcluded(workDir string) {
	if strings.TrimSpace(workDir) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", workDir, "rev-parse", "--git-path", "info/exclude").Output()
	if err != nil {
		return
	}
	excludePath := strings.TrimSpace(string(out))
	if excludePath == "" {
		return
	}
	if !filepath.IsAbs(excludePath) {
		excludePath = filepath.Join(workDir, excludePath)
	}
	_ = os.MkdirAll(filepath.Dir(excludePath), 0o755)
	existing, _ := os.ReadFile(excludePath)
	if strings.Contains(string(existing), ".flowdeck/") {
		return
	}
	f, err := os.OpenFile(excludePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	prefix := ""
	if len(existing) > 0 && !strings.HasSuffix(string(existing), "\n") {
		prefix = "\n"
	}
	_, _ = f.WriteString(prefix + ".flowdeck/\n")
}

// syncWorktreeHandoffDossier writes the complete, untruncated cross-bot handoff dossier
// into `<worktree>/.flowdeck/handoff.md` so any downstream Bot (Claude -> Codex -> Gemini -> API)
// can inspect 100% of upstream design docs, decisions, and stage outputs without context loss.
func (s *WorkflowService) syncWorktreeHandoffDossier(
	run *domain.WorkflowRun,
	req *domain.Requirement,
	stages []domain.StageExecution,
	chatMsgs []domain.RequirementMessage,
	comments []domain.DiffComment,
) string {
	workDir := fallback(run.WorktreePath, run.RepoPath)
	if strings.TrimSpace(workDir) == "" {
		return ""
	}
	s.runFileMu.Lock()
	defer s.runFileMu.Unlock()

	ensureFlowDeckGitExcluded(workDir)

	flowDir := filepath.Join(workDir, ".flowdeck")
	if err := os.MkdirAll(flowDir, 0o755); err != nil {
		return ""
	}

	var b strings.Builder
	b.WriteString(fmt.Sprintf("# FlowDeck 跨机器人上下文交接档案 — [%s] %s\n\n", req.Code, req.Title))
	b.WriteString(fmt.Sprintf("- Run UID: `%s`\n", run.UID))
	if run.BranchName != "" {
		b.WriteString(fmt.Sprintf("- Worktree 分支: `%s`\n", run.BranchName))
	}
	b.WriteString(fmt.Sprintf("- 更新时间: %s\n\n", time.Now().Format("2006-01-02 15:04:05")))

	if strings.TrimSpace(req.Description) != "" {
		b.WriteString("## 原始需求描述\n\n")
		b.WriteString(req.Description + "\n\n")
	}

	if len(chatMsgs) > 0 {
		b.WriteString("## 需求群聊补充讨论\n\n")
		for _, m := range chatMsgs {
			b.WriteString(fmt.Sprintf("### [%s] %s (%s)\n%s\n\n", m.SenderType, m.SenderName, m.CreatedAt.Format("15:04:05"), m.Content))
		}
	}

	if len(stages) > 0 {
		b.WriteString("## 上游阶段完整输出（未截断）\n\n")
		for i, st := range stages {
			b.WriteString(fmt.Sprintf("### 阶段 %d: %s (`%s`) — 执行者: %s [%s]\n\n", i+1, st.NodeName, st.NodeKey, fallback(st.BotName, st.RoleKey), st.Status))
			if strings.TrimSpace(st.OutputSummary) != "" {
				b.WriteString(st.OutputSummary + "\n\n")
			}
		}
	}

	if len(comments) > 0 {
		b.WriteString("## Diff 审阅批注\n\n")
		for _, c := range comments {
			state := "待修复"
			if c.Resolved {
				state = "已解决"
			}
			b.WriteString(fmt.Sprintf("- [%s] `%s:%d` (%s): %s\n", state, c.FilePath, c.LineNumber, c.Author, c.Body))
		}
	}

	handoffPath := filepath.Join(flowDir, "handoff.md")
	if err := os.WriteFile(handoffPath, []byte(b.String()), 0o644); err != nil {
		return ""
	}
	return handoffPath
}

// captureLiveWorktreeSummary inspects the live Git Worktree for changed files and unified diff
// so downstream review/coding bots immediately see the exact code changes made by upstream bots.
func (s *WorkflowService) captureLiveWorktreeSummary(run *domain.WorkflowRun) (statText string, diffText string) {
	if run == nil || strings.TrimSpace(run.WorktreePath) == "" {
		return "", ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Check git status --short first
	statusOut, _ := exec.CommandContext(ctx, "git", "-C", run.WorktreePath, "status", "--short").Output()
	statusLines := strings.TrimSpace(string(statusOut))

	snap, err := s.wtMgr.CaptureDiff(ctx, run.WorktreePath, run.BaseCommit)
	if err != nil || snap == nil {
		if statusLines != "" {
			return "工作区变更文件:\n" + statusLines, ""
		}
		return "", ""
	}
	if snap.FilesChanged == 0 && statusLines == "" {
		return "", ""
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("共变更 %d 个文件（+%d / -%d 行）：\n", snap.FilesChanged, snap.Additions, snap.Deletions))
	for _, f := range snap.Files {
		sb.WriteString(fmt.Sprintf("- `%s` (+%d/-%d)\n", f.Path, f.Additions, f.Deletions))
	}
	if statusLines != "" && len(snap.Files) == 0 {
		sb.WriteString(statusLines + "\n")
	}
	return sb.String(), truncateRunes(snap.UnifiedDiff, 4500)
}

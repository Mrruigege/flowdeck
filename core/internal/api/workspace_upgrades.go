package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/google/uuid"
)

const maxAttachmentBytes = 12 * 1024 * 1024 // 12 MB per uploaded file/image

var safeAttachmentNameRe = regexp.MustCompile(`[^a-zA-Z0-9._\-\p{Han}]+`)
var safeAttachmentUIDRe = regexp.MustCompile(`^att_[a-zA-Z0-9]{6,20}$`)

func (s *Server) attachmentsDir() string {
	base := strings.TrimSpace(s.cfg.DataDir)
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, ".flowdeck")
	}
	dir := filepath.Join(base, "attachments")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

// POST /api/v1/attachments — uploads a file or pasted screenshot (base64 JSON) into ~/.flowdeck/attachments.
func (s *Server) handleUploadAttachment(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name       string `json:"name"`
		Mime       string `json:"mime"`
		DataBase64 string `json:"dataBase64"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAttachmentBytes*2)).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid attachment payload (max 12MB)")
		return
	}
	rawB64 := strings.TrimSpace(in.DataBase64)
	if idx := strings.Index(rawB64, ","); idx > 0 && strings.HasPrefix(rawB64[:idx], "data:") {
		if in.Mime == "" {
			header := strings.TrimPrefix(rawB64[:idx], "data:")
			if semi := strings.Index(header, ";"); semi > 0 {
				in.Mime = header[:semi]
			}
		}
		rawB64 = rawB64[idx+1:]
	}
	data, err := base64.StdEncoding.DecodeString(rawB64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid base64 data")
		return
	}
	if len(data) == 0 || len(data) > maxAttachmentBytes {
		writeErr(w, http.StatusBadRequest, "attachment size must be between 1 byte and 12MB")
		return
	}

	mimeType := strings.TrimSpace(in.Mime)
	if mimeType == "" {
		mimeType = http.DetectContentType(data)
	}
	isImage := strings.HasPrefix(strings.ToLower(mimeType), "image/")

	origName := strings.TrimSpace(filepath.Base(in.Name))
	if origName == "" || origName == "." || origName == "/" {
		if isImage {
			origName = "screenshot.png"
		} else {
			origName = "attachment.bin"
		}
	}
	safeName := safeAttachmentNameRe.ReplaceAllString(origName, "_")
	if len([]rune(safeName)) > 72 {
		ext := filepath.Ext(safeName)
		base := strings.TrimSuffix(safeName, ext)
		safeName = string([]rune(base)[:56]) + ext
	}

	uid := "att_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	destPath := filepath.Join(s.attachmentsDir(), uid+"__"+safeName)
	if err := os.WriteFile(destPath, data, 0o600); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to store attachment: "+err.Error())
		return
	}

	writeOK(w, executor.AttachmentRef{
		UID:     uid,
		Name:    origName,
		Path:    destPath,
		Mime:    mimeType,
		Size:    int64(len(data)),
		IsImage: isImage,
	})
}

// GET /api/v1/attachments/{uid} — serves an uploaded attachment cleanly for thumbnail preview.
func (s *Server) handleGetAttachment(w http.ResponseWriter, r *http.Request) {
	uid := strings.TrimSpace(r.PathValue("uid"))
	if !safeAttachmentUIDRe.MatchString(uid) {
		writeErr(w, http.StatusBadRequest, "invalid attachment uid")
		return
	}
	dir := s.attachmentsDir()
	matches, err := filepath.Glob(filepath.Join(dir, uid+"__*"))
	if err != nil || len(matches) == 0 {
		writeErr(w, http.StatusNotFound, "attachment not found")
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	ext := strings.ToLower(filepath.Ext(matches[0]))
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico":
		// Safe raster images can preview inline with nosniff + sandbox CSP.
	default:
		// Force download for HTML/SVG/scripts/documents to prevent stored XSS.
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filepath.Base(matches[0])))
	}
	http.ServeFile(w, r, matches[0])
}

// POST /api/v1/chat/sessions/{uid}/reset-native — clears native CLI session ID so next turn starts fresh.
func (s *Server) handleResetChatNativeSession(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	sess, err := s.chat.ResetNativeSession(uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, sess)
}

// POST /api/v1/permissions/{id}/decide — resolves a live interactive tool permission prompt (allow_once | allow_always | deny).
func (s *Server) handleDecidePermission(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var in struct {
		Decision string `json:"decision"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	dec := executor.DecisionDeny
	switch strings.ToLower(strings.TrimSpace(in.Decision)) {
	case "allow_once", "allow", "approve":
		dec = executor.DecisionAllowOnce
	case "allow_always", "turbo":
		dec = executor.DecisionAllowAlways
	default:
		dec = executor.DecisionDeny
	}
	ok := executor.GlobalPermissionBroker().Decide(id, dec)
	if !ok {
		writeErr(w, http.StatusNotFound, "permission request not found or already resolved")
		return
	}
	writeOK(w, map[string]any{"id": id, "decision": string(dec)})
}

// GET /api/v1/chat/sessions/{uid}/terminal/ws — interactive PTY terminal bound to a ChatSession's project directory,
// optionally resuming the exact native Claude/Codex session when ?takeover=1 is passed.
func (s *Server) handleChatTerminalWS(w http.ResponseWriter, r *http.Request) {
	uid := strings.TrimSpace(r.PathValue("uid"))
	var sess domain.ChatSession
	if err := s.db.Where("uid = ?", uid).First(&sess).Error; err != nil {
		writeErr(w, http.StatusNotFound, "chat session not found")
		return
	}
	var workDir string
	if sess.ProjectUID != "" {
		var proj domain.Project
		if s.db.Where("uid = ?", sess.ProjectUID).First(&proj).Error == nil {
			workDir = strings.TrimSpace(proj.RepoPath)
		}
	}
	if workDir == "" {
		workDir, _ = os.UserHomeDir()
	}

	initCmd := strings.TrimSpace(r.URL.Query().Get("cmd"))
	takeover := r.URL.Query().Get("takeover") == "1"
	if initCmd == "" && takeover {
		var bot domain.BotAgent
		_ = s.db.Where("uid = ?", sess.BotUID).First(&bot).Error
		initCmd = buildTerminalTakeoverCmd(bot.Provider, sess.NativeSessionID)
	}
	if r.URL.Query().Get("fresh") == "1" {
		s.ptyMgr.Kill("chat_" + uid)
	}
	extraEnv := map[string]string{
		"FLOWDECK_CHAT_SESSION": sess.UID,
		"FLOWDECK_WORKTREE":     workDir,
	}
	s.ptyMgr.HandleWebSocket(w, r, "chat_"+uid, workDir, initCmd, extraEnv)
}

func buildTerminalTakeoverCmd(provider, nativeSessionID string) string {
	p := strings.ToLower(strings.TrimSpace(provider))
	sid := strings.TrimSpace(nativeSessionID)
	// Validate sid to safe token characters before embedding in shell command
	if sid != "" && !regexp.MustCompile(`^[a-zA-Z0-9._\-:]+$`).MatchString(sid) {
		sid = ""
	}
	switch p {
	case "claude", "":
		if sid != "" {
			return fmt.Sprintf("claude --resume %s", sid)
		}
		return "claude"
	case "codex":
		if sid != "" {
			return fmt.Sprintf("codex resume %s", sid)
		}
		return "codex"
	case "gemini":
		return "gemini"
	case "opencode", "opencode2":
		return "opencode"
	case "cursor", "cursor-agent":
		return "cursor-agent"
	default:
		if spec, ok := executor.LookupAgentSpec(p); ok {
			return spec.Command
		}
		return "shell"
	}
}

// ==================== P2: Git Commit Draft / Commit & Push / PR Body ====================

func (s *Server) resolveRunGitDir(runUID string) (*domain.WorkflowRun, *domain.Requirement, string, error) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, nil, "", fmt.Errorf("workflow run not found")
	}
	var req domain.Requirement
	_ = s.db.Where("uid = ?", run.RequirementUID).First(&req).Error

	dir := strings.TrimSpace(run.WorktreePath)
	if dir == "" {
		dir = strings.TrimSpace(run.RepoPath)
	}
	if dir == "" {
		dir = strings.TrimSpace(req.RepoPath)
	}
	if dir == "" {
		return &run, &req, "", fmt.Errorf("该运行未关联有效的本机 Git 仓库目录")
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return &run, &req, "", fmt.Errorf("Git 目录不存在: %s", dir)
	}
	return &run, &req, dir, nil
}

func runGitCommand(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	var out, stderr bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	err := cmd.Run()
	combined := strings.TrimSpace(out.String())
	if err != nil {
		errTxt := strings.TrimSpace(stderr.String())
		if errTxt != "" {
			return combined, fmt.Errorf("%w: %s", err, errTxt)
		}
		return combined, err
	}
	return combined, nil
}

// POST /api/v1/runs/{uid}/git/commit-draft — inspects Git status/diffstat and builds a ready-to-edit
// Conventional Commit message + PR title & Markdown description.
func (s *Server) handleRunGitCommitDraft(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	run, req, dir, err := s.resolveRunGitDir(runUID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	branch, _ := runGitCommand(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	statusShort, _ := runGitCommand(ctx, dir, "status", "--short")
	diffStat, _ := runGitCommand(ctx, dir, "diff", "--stat", "HEAD")
	if diffStat == "" {
		diffStat, _ = runGitCommand(ctx, dir, "diff", "--stat")
	}
	remoteURL, _ := runGitCommand(ctx, dir, "remote", "get-url", "origin")

	changedFiles := make([]string, 0)
	for _, line := range strings.Split(statusShort, "\n") {
		line = strings.TrimSpace(line)
		if len(line) >= 3 {
			parts := strings.Fields(line)
			if len(parts) >= 2 {
				changedFiles = append(changedFiles, parts[len(parts)-1])
			}
		}
	}

	reqTitle := strings.TrimSpace(req.Title)
	if reqTitle == "" {
		reqTitle = "update changes"
	}
	commitType := "feat"
	lowTitle := strings.ToLower(reqTitle)
	if strings.Contains(lowTitle, "fix") || strings.Contains(reqTitle, "修复") || strings.Contains(reqTitle, "bug") {
		commitType = "fix"
	} else if strings.Contains(lowTitle, "refactor") || strings.Contains(reqTitle, "重构") || strings.Contains(reqTitle, "优化") {
		commitType = "refactor"
	} else if strings.Contains(lowTitle, "doc") || strings.Contains(reqTitle, "文档") {
		commitType = "docs"
	} else if strings.Contains(lowTitle, "test") || strings.Contains(reqTitle, "测试") {
		commitType = "test"
	}

	commitMsg := fmt.Sprintf("%s: %s", commitType, reqTitle)
	prTitle := commitMsg
	var prBody strings.Builder
	prBody.WriteString("## 变更摘要\n")
	if strings.TrimSpace(req.Description) != "" {
		prBody.WriteString(strings.TrimSpace(req.Description) + "\n\n")
	} else {
		prBody.WriteString("- " + reqTitle + "\n\n")
	}
	if len(changedFiles) > 0 {
		prBody.WriteString("## 涉及文件\n")
		limit := len(changedFiles)
		if limit > 20 {
			limit = 20
		}
		for _, f := range changedFiles[:limit] {
			prBody.WriteString("- `" + f + "`\n")
		}
		if len(changedFiles) > limit {
			prBody.WriteString(fmt.Sprintf("- ... 以及其余 %d 个文件\n", len(changedFiles)-limit))
		}
		prBody.WriteString("\n")
	}
	prBody.WriteString(fmt.Sprintf("## 验证\n- 由 FlowDeck 工作流 `%s`（分支 `%s`）生成并完成 Diff 审阅。\n", run.UID, fallback(branch, run.BranchName)))

	writeOK(w, map[string]any{
		"dir":           dir,
		"branch":        fallback(branch, run.BranchName),
		"remoteUrl":     remoteURL,
		"hasChanges":    strings.TrimSpace(statusShort) != "",
		"changedCount":  len(changedFiles),
		"changedFiles":  changedFiles,
		"diffStat":      diffStat,
		"commitMessage": commitMsg,
		"prTitle":       prTitle,
		"prBody":        prBody.String(),
	})
}

// POST /api/v1/runs/{uid}/git/commit-push — commits all changes in the run's repo/worktree and optionally pushes.
func (s *Server) handleRunGitCommitPush(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	_, _, dir, err := s.resolveRunGitDir(runUID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	var in struct {
		Message string `json:"message"`
		Push    bool   `json:"push"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	msg := strings.TrimSpace(in.Message)
	if msg == "" {
		writeErr(w, http.StatusBadRequest, "commit message is required")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	branch, _ := runGitCommand(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	statusShort, _ := runGitCommand(ctx, dir, "status", "--short")
	committed := false
	if strings.TrimSpace(statusShort) != "" {
		if _, err := runGitCommand(ctx, dir, "add", "-A"); err != nil {
			writeErr(w, http.StatusBadRequest, "git add 失败: "+err.Error())
			return
		}
		if _, err := runGitCommand(ctx, dir, "commit", "-m", msg); err != nil {
			writeErr(w, http.StatusBadRequest, "git commit 失败: "+err.Error())
			return
		}
		committed = true
	}

	sha, _ := runGitCommand(ctx, dir, "rev-parse", "--short", "HEAD")
	pushed := false
	var pushOutput string
	if in.Push {
		if branch == "" || branch == "HEAD" {
			writeErr(w, http.StatusBadRequest, "当前处于 detached HEAD，无法直接 push")
			return
		}
		out, pushErr := runGitCommand(ctx, dir, "push", "-u", "origin", branch)
		if pushErr != nil {
			writeErr(w, http.StatusBadRequest, "已本地提交 ("+sha+")，但 git push 失败: "+pushErr.Error())
			return
		}
		pushed = true
		pushOutput = out
	}

	writeOK(w, map[string]any{
		"dir":        dir,
		"branch":     branch,
		"commitSha":  sha,
		"committed":  committed,
		"pushed":     pushed,
		"pushOutput": pushOutput,
	})
}

package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/Mrruigege/flowdeck/core/internal/service"
)

func (s *Server) handleDeleteBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.BotAgent{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	s.syncLocalCodexSkills()
	writeOK(w, map[string]any{"deleted": uid})
}

// POST /api/v1/bots/{uid}/test — real (or opt-in DryRun) multi-turn test chat against a BotAgent's actual engine.
func (s *Server) handleTestBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var bot domain.BotAgent
	if err := s.db.Where("uid = ?", uid).First(&bot).Error; err != nil {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	var in struct {
		Prompt   string `json:"prompt"`
		DryRun   bool   `json:"dryRun"`
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" && len(in.Messages) > 0 {
		prompt = strings.TrimSpace(in.Messages[len(in.Messages)-1].Content)
	}
	if prompt == "" {
		prompt = "请用两句话介绍你的角色职责，并确认你已就绪。"
	}

	// Build conversational context when prior turns exist
	fullPrompt := prompt
	if len(in.Messages) > 1 {
		var hist strings.Builder
		hist.WriteString("以下是之前的试聊上下文：\n")
		for _, m := range in.Messages[:len(in.Messages)-1] {
			roleLabel := "用户"
			if m.Role == "assistant" {
				roleLabel = bot.Name
			}
			hist.WriteString(fmt.Sprintf("%s: %s\n", roleLabel, strings.TrimSpace(m.Content)))
		}
		hist.WriteString("\n最新用户消息：\n" + prompt)
		fullPrompt = hist.String()
	}

	execImpl, err := s.workflow.Registry().Resolve(bot.ExecutorKind, in.DryRun)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	var sysBuilder strings.Builder
	if strings.TrimSpace(bot.SystemPrompt) != "" {
		sysBuilder.WriteString(strings.TrimSpace(bot.SystemPrompt) + "\n")
	}
	if strings.TrimSpace(bot.SkillUIDsCSV) != "" {
		uids := splitNonEmptyCSV(bot.SkillUIDsCSV)
		if len(uids) > 0 {
			var skills []domain.SkillDefinition
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&skills).Error
			for _, sk := range skills {
				sysBuilder.WriteString("\n[Skill: " + sk.Name + "]\n" + sk.ContentMd + "\n")
			}
		}
	}

	var mcpConfigPath string
	var servers []domain.MCPServer
	if strings.TrimSpace(bot.MCPServerUIDsCSV) != "" {
		if uids := splitNonEmptyCSV(bot.MCPServerUIDsCSV); len(uids) > 0 {
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&servers).Error
		}
	}
	var httpTools []domain.MCPTool
	if strings.TrimSpace(bot.MCPToolUIDsCSV) != "" {
		if uids := splitNonEmptyCSV(bot.MCPToolUIDsCSV); len(uids) > 0 {
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&httpTools).Error
		}
	}
	if len(servers) > 0 || len(httpTools) > 0 {
		rpcURL := mcp.ResolveLocalGatewayRPCURL(s.cfg.Addr)
		if cfgPath, cfgErr := mcp.WriteTempBotMCPConfig(servers, rpcURL, httpTools); cfgErr == nil && cfgPath != "" {
			mcpConfigPath = cfgPath
			defer os.Remove(cfgPath)
		}
		sysBuilder.WriteString("\n[已挂载 MCP 服务]\n")
		for _, srv := range servers {
			sysBuilder.WriteString(fmt.Sprintf("- %s (%s, %d 个工具)\n", srv.Name, srv.Transport, srv.ToolCount))
		}
		if len(httpTools) > 0 {
			groupCounts := map[string]int{}
			for _, tl := range httpTools {
				groupCounts[mcp.EffectiveToolGroup(tl)]++
			}
			for g, cnt := range groupCounts {
				sysBuilder.WriteString(fmt.Sprintf("- flowdeck-%s (HTTP聚合MCP, %d 个工具)\n", g, cnt))
			}
		}
	}

	if memBlock := service.ComposeMemoryRulesBlock(s.db, ""); memBlock != "" {
		sysBuilder.WriteString("\n\n" + memBlock + "\n")
	}

	var out strings.Builder
	var toolCalls []string
	var resolvedBinary string
	var promptTokens, completionTokens int
	start := time.Now()
	execErr := execImpl.Execute(r.Context(), executor.ExecutionRequest{
		NodeKey:       "bot_test",
		NodeName:      "Bot 试聊验证 — " + bot.Name,
		Prompt:        service.PrependMemoryRulesToPrompt(s.db, "", fullPrompt),
		SystemPrompt:  sysBuilder.String(),
		Provider:      bot.Provider,
		Model:         bot.Model,
		BaseURL:       bot.BaseURL,
		APIKeyEnv:     bot.APIKeyEnv,
		MCPConfigPath: mcpConfigPath,
		DryRun:        in.DryRun,
		Attempt:       1,
	}, func(ev executor.StreamEvent) {
		switch ev.Type {
		case "text":
			out.WriteString(ev.Content)
		case "tool_call":
			if bin, ok := ev.Meta["binary"].(string); ok && bin != "" {
				resolvedBinary = bin
			} else if ev.Content != "" {
				toolCalls = append(toolCalls, ev.Content)
			}
		case "usage":
			if pt, ok := ev.Meta["promptTokens"].(int); ok {
				promptTokens = pt
			}
			if ct, ok := ev.Meta["completionTokens"].(int); ok {
				completionTokens = ct
			}
		}
	})
	durMs := time.Since(start).Milliseconds()
	if execErr != nil {
		writeErr(w, http.StatusBadGateway, execErr.Error())
		return
	}
	writeOK(w, map[string]any{
		"botUid":           bot.UID,
		"botName":          bot.Name,
		"executorKind":     bot.ExecutorKind,
		"provider":         bot.Provider,
		"model":            bot.Model,
		"binary":           resolvedBinary,
		"dryRun":           in.DryRun,
		"durationMs":       durMs,
		"promptTokens":     promptTokens,
		"completionTokens": completionTokens,
		"toolCalls":        toolCalls,
		"reply":            fallback(strings.TrimSpace(out.String()), "连接正常，但引擎未返回文本内容。"),
	})
}

// POST /api/v1/bots/{uid}/test/stream — SSE streaming real-time test chat for a BotAgent.
func (s *Server) handleTestBotStream(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var bot domain.BotAgent
	if err := s.db.Where("uid = ?", uid).First(&bot).Error; err != nil {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	var in struct {
		Prompt   string `json:"prompt"`
		DryRun   bool   `json:"dryRun"`
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" && len(in.Messages) > 0 {
		prompt = strings.TrimSpace(in.Messages[len(in.Messages)-1].Content)
	}
	if prompt == "" {
		prompt = "请用两句话说明你的职责，并确认当前运行环境已连通。"
	}

	fullPrompt := prompt
	if len(in.Messages) > 1 {
		var hist strings.Builder
		hist.WriteString("以下是之前的试聊上下文：\n")
		for _, m := range in.Messages[:len(in.Messages)-1] {
			roleLabel := "用户"
			if m.Role == "assistant" {
				roleLabel = bot.Name
			}
			hist.WriteString(fmt.Sprintf("%s: %s\n", roleLabel, strings.TrimSpace(m.Content)))
		}
		hist.WriteString("\n最新用户消息：\n" + prompt)
		fullPrompt = hist.String()
	}

	execImpl, err := s.workflow.Registry().Resolve(bot.ExecutorKind, in.DryRun)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = fmt.Fprintf(w, ":%s\n\n", strings.Repeat(" ", 2048))
	flusher.Flush()

	sendSSE := func(eventType string, payload any) {
		b, mErr := json.Marshal(payload)
		if mErr != nil {
			return
		}
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventType, string(b))
		flusher.Flush()
	}

	var sysBuilder strings.Builder
	if strings.TrimSpace(bot.SystemPrompt) != "" {
		sysBuilder.WriteString(strings.TrimSpace(bot.SystemPrompt) + "\n")
	}
	if strings.TrimSpace(bot.SkillUIDsCSV) != "" {
		uids := splitNonEmptyCSV(bot.SkillUIDsCSV)
		if len(uids) > 0 {
			var skills []domain.SkillDefinition
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&skills).Error
			for _, sk := range skills {
				sysBuilder.WriteString("\n[Skill: " + sk.Name + "]\n" + sk.ContentMd + "\n")
			}
		}
	}

	var mcpConfigPath string
	var servers []domain.MCPServer
	if strings.TrimSpace(bot.MCPServerUIDsCSV) != "" {
		if uids := splitNonEmptyCSV(bot.MCPServerUIDsCSV); len(uids) > 0 {
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&servers).Error
		}
	}
	var httpTools []domain.MCPTool
	if strings.TrimSpace(bot.MCPToolUIDsCSV) != "" {
		if uids := splitNonEmptyCSV(bot.MCPToolUIDsCSV); len(uids) > 0 {
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&httpTools).Error
		}
	}
	if len(servers) > 0 || len(httpTools) > 0 {
		rpcURL := mcp.ResolveLocalGatewayRPCURL(s.cfg.Addr)
		if cfgPath, cfgErr := mcp.WriteTempBotMCPConfig(servers, rpcURL, httpTools); cfgErr == nil && cfgPath != "" {
			mcpConfigPath = cfgPath
			defer os.Remove(cfgPath)
		}
		sysBuilder.WriteString("\n[已挂载 MCP 服务]\n")
		for _, srv := range servers {
			sysBuilder.WriteString(fmt.Sprintf("- %s (%s, %d 个工具)\n", srv.Name, srv.Transport, srv.ToolCount))
		}
		if len(httpTools) > 0 {
			groupCounts := map[string]int{}
			for _, tl := range httpTools {
				groupCounts[mcp.EffectiveToolGroup(tl)]++
			}
			for g, cnt := range groupCounts {
				sysBuilder.WriteString(fmt.Sprintf("- flowdeck-%s (HTTP聚合MCP, %d 个工具)\n", g, cnt))
			}
		}
	}

	if memBlock := service.ComposeMemoryRulesBlock(s.db, ""); memBlock != "" {
		sysBuilder.WriteString("\n\n" + memBlock + "\n")
	}

	sendSSE("agent_start", map[string]any{
		"botUid":       bot.UID,
		"botName":      bot.Name,
		"roleKey":      bot.RoleKey,
		"executorKind": string(bot.ExecutorKind),
		"provider":     bot.Provider,
		"model":        bot.Model,
	})

	var out strings.Builder
	var resolvedBinary string
	var promptTokens, completionTokens int
	trace := service.NewTraceCollector()
	start := time.Now()
	execErr := execImpl.Execute(r.Context(), executor.ExecutionRequest{
		NodeKey:       "bot_test",
		NodeName:      "Bot 试聊验证 — " + bot.Name,
		Prompt:        service.PrependMemoryRulesToPrompt(s.db, "", fullPrompt),
		SystemPrompt:  sysBuilder.String(),
		Provider:      bot.Provider,
		Model:         bot.Model,
		BaseURL:       bot.BaseURL,
		APIKeyEnv:     bot.APIKeyEnv,
		MCPConfigPath: mcpConfigPath,
		DryRun:        in.DryRun,
		Attempt:       1,
	}, func(ev executor.StreamEvent) {
		trace.Observe(ev)
		switch ev.Type {
		case "text":
			out.WriteString(ev.Content)
			sendSSE("text", map[string]any{"delta": ev.Content})
		case "thinking":
			if !strings.HasPrefix(ev.Content, "[stderr]") {
				sendSSE("thinking", map[string]any{"delta": ev.Content})
			}
		case "tool_call":
			if bin, ok := ev.Meta["binary"].(string); ok && bin != "" {
				resolvedBinary = bin
			}
			if internal, ok := ev.Meta["internal"].(bool); ok && internal {
				return
			}
			sendSSE("tool_call", map[string]any{
				"id":      ev.Meta["id"],
				"kind":    ev.Meta["kind"],
				"server":  ev.Meta["server"],
				"name":    ev.Meta["tool"],
				"summary": ev.Meta["summary"],
				"status":  ev.Meta["status"],
				"content": ev.Content,
			})
		case "tool_result":
			sendSSE("tool_result", map[string]any{
				"id":      ev.Meta["id"],
				"status":  ev.Meta["status"],
				"isError": ev.Meta["isError"],
				"output":  ev.Content,
			})
		case "usage":
			if pt, ok := ev.Meta["promptTokens"].(int); ok {
				promptTokens = pt
			}
			if ct, ok := ev.Meta["completionTokens"].(int); ok {
				completionTokens = ct
			}
			sendSSE("usage", map[string]any{
				"promptTokens":     promptTokens,
				"completionTokens": completionTokens,
			})
		}
	})
	durMs := time.Since(start).Milliseconds()
	toolSteps, thinkingText := trace.Finalize(execErr != nil)
	if execErr != nil {
		sendSSE("error", map[string]any{
			"error":      execErr.Error(),
			"durationMs": durMs,
			"toolSteps":  toolSteps,
			"thinking":   thinkingText,
		})
		return
	}
	sendSSE("done", map[string]any{
		"botUid":           bot.UID,
		"botName":          bot.Name,
		"binary":           resolvedBinary,
		"durationMs":       durMs,
		"promptTokens":     promptTokens,
		"completionTokens": completionTokens,
		"toolSteps":        toolSteps,
		"thinking":         thinkingText,
		"reply":            fallback(strings.TrimSpace(out.String()), "连接正常，但引擎未返回文本内容。"),
	})
}

func splitNonEmptyCSV(csv string) []string {
	parts := strings.Split(csv, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if v := strings.TrimSpace(p); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func (s *Server) handleUpdateMemory(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var item domain.MemoryItem
	if err := s.db.Where("uid = ?", uid).First(&item).Error; err != nil {
		writeErr(w, http.StatusNotFound, "memory item not found")
		return
	}
	var in struct {
		Title      *string `json:"title"`
		Content    *string `json:"content"`
		Category   *string `json:"category"`
		ProjectUID *string `json:"projectUid"`
		Pinned     *bool   `json:"pinned"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
		updates["title"] = strings.TrimSpace(*in.Title)
	}
	if in.Content != nil && strings.TrimSpace(*in.Content) != "" {
		updates["content"] = strings.TrimSpace(*in.Content)
	}
	if in.Category != nil && strings.TrimSpace(*in.Category) != "" {
		updates["category"] = strings.ToUpper(strings.TrimSpace(*in.Category))
	}
	if in.ProjectUID != nil {
		updates["project_uid"] = strings.TrimSpace(*in.ProjectUID)
	}
	if in.Pinned != nil {
		updates["pinned"] = *in.Pinned
	}
	if len(updates) > 0 {
		_ = s.db.Model(&item).Updates(updates).Error
		_ = s.db.Where("uid = ?", uid).First(&item).Error
	}
	writeOK(w, item)
}

func (s *Server) handleDeleteMemory(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.MemoryItem{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "memory item not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

// POST /api/v1/runs/{uid}/apply — commits any pending Worktree edits and merges them into the original repository.
func (s *Server) handleApplyRunToRepo(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res, err := s.workflow.ApplyRunToRepo(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, res)
}

// POST /api/v1/system/pick-directory — opens the native OS folder/file chooser (macOS / Windows / Linux)
// and auto-detects project name & Git branch so users can add a project with 1 click and zero typing.
func (s *Server) handlePickLocalDirectory(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Prompt string `json:"prompt"`
		Mode   string `json:"mode"` // "directory" (default) | "file"
	}
	_ = json.NewDecoder(r.Body).Decode(&in)

	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		if strings.EqualFold(in.Mode, "file") {
			prompt = "选择文件"
		} else {
			prompt = "选择本地项目目录"
		}
	}
	isFile := strings.EqualFold(strings.TrimSpace(in.Mode), "file")

	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()

	chosen, cancelled, err := openNativePathPicker(ctx, prompt, isFile)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if cancelled || strings.TrimSpace(chosen) == "" {
		writeOK(w, map[string]any{
			"cancelled": true,
			"path":      "",
		})
		return
	}

	cleanPath := filepath.Clean(strings.TrimSpace(chosen))
	suggestedName := filepath.Base(cleanPath)
	isGitRepo := false
	baseBranch := "main"
	if !isFile {
		if _, statErr := os.Stat(filepath.Join(cleanPath, ".git")); statErr == nil {
			isGitRepo = true
		}
		if isGitRepo {
			if out, gitErr := exec.CommandContext(ctx, "git", "-C", cleanPath, "symbolic-ref", "--short", "HEAD").Output(); gitErr == nil {
				if br := strings.TrimSpace(string(out)); br != "" {
					baseBranch = br
				}
			} else if out2, gitErr2 := exec.CommandContext(ctx, "git", "-C", cleanPath, "rev-parse", "--abbrev-ref", "HEAD").Output(); gitErr2 == nil {
				if br := strings.TrimSpace(string(out2)); br != "" && br != "HEAD" {
					baseBranch = br
				}
			}
		}
	}

	writeOK(w, map[string]any{
		"cancelled":     false,
		"path":          cleanPath,
		"suggestedName": suggestedName,
		"isGitRepo":     isGitRepo,
		"baseBranch":    baseBranch,
	})
}

func openNativePathPicker(ctx context.Context, prompt string, isFile bool) (string, bool, error) {
	safePrompt := strings.ReplaceAll(strings.ReplaceAll(prompt, `"`, `'`), "\n", " ")
	switch runtime.GOOS {
	case "darwin":
		script := fmt.Sprintf(`POSIX path of (choose folder with prompt "%s")`, safePrompt)
		if isFile {
			script = fmt.Sprintf(`POSIX path of (choose file with prompt "%s")`, safePrompt)
		}
		out, err := exec.CommandContext(ctx, "osascript", "-e", script).CombinedOutput()
		if err != nil {
			msg := strings.ToLower(string(out))
			if strings.Contains(msg, "user canceled") || strings.Contains(msg, "-128") {
				return "", true, nil
			}
			return "", false, fmt.Errorf("打开系统目录选择器失败: %s", strings.TrimSpace(string(out)))
		}
		return strings.TrimRight(strings.TrimSpace(string(out)), "/"), false, nil
	case "windows":
		var ps string
		if isFile {
			ps = fmt.Sprintf(`Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = '%s'; if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }`, safePrompt)
		} else {
			ps = fmt.Sprintf(`Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '%s'; if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }`, safePrompt)
		}
		out, err := exec.CommandContext(ctx, "powershell", "-NoProfile", "-STA", "-Command", ps).CombinedOutput()
		if err != nil {
			return "", false, fmt.Errorf("打开系统目录选择器失败: %s", strings.TrimSpace(string(out)))
		}
		picked := strings.TrimSpace(string(out))
		if picked == "" {
			return "", true, nil
		}
		return picked, false, nil
	default:
		if _, err := exec.LookPath("zenity"); err == nil {
			args := []string{"--file-selection", "--title=" + safePrompt}
			if !isFile {
				args = append(args, "--directory")
			}
			out, err := exec.CommandContext(ctx, "zenity", args...).CombinedOutput()
			if err != nil {
				if exitErr, ok := err.(*exec.ExitError); ok && exitErr.ExitCode() == 1 {
					return "", true, nil
				}
				return "", false, fmt.Errorf("打开目录选择器失败: %s", strings.TrimSpace(string(out)))
			}
			return strings.TrimSpace(string(out)), false, nil
		}
		return "", false, fmt.Errorf("当前系统未检测到可用的图形目录选择器，请手动输入路径")
	}
}

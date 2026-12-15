package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
)

func (s *Server) handleDeleteBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.BotAgent{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

// POST /api/v1/bots/{uid}/test — quickly smoke-test a BotAgent with a single prompt.
func (s *Server) handleTestBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var bot domain.BotAgent
	if err := s.db.Where("uid = ?", uid).First(&bot).Error; err != nil {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	var in struct {
		Prompt string `json:"prompt"`
		DryRun bool   `json:"dryRun"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		prompt = "请用一句话介绍你的角色、可用技能以及你当前的运行环境。"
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
		uids := strings.Split(bot.SkillUIDsCSV, ",")
		var skills []domain.SkillDefinition
		_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&skills).Error
		for _, sk := range skills {
			sysBuilder.WriteString("\n[Skill: " + sk.Name + "]\n" + sk.ContentMd + "\n")
		}
	}

	var out strings.Builder
	start := time.Now()
	execErr := execImpl.Execute(r.Context(), executor.ExecutionRequest{
		NodeKey:      "bot_test",
		NodeName:     "Bot 试聊验证 — " + bot.Name,
		Prompt:       prompt,
		SystemPrompt: sysBuilder.String(),
		Provider:     bot.Provider,
		Model:        bot.Model,
		BaseURL:      bot.BaseURL,
		APIKeyEnv:    bot.APIKeyEnv,
		DryRun:       in.DryRun,
		Attempt:      1,
	}, func(ev executor.StreamEvent) {
		if ev.Type == "text" {
			out.WriteString(ev.Content)
		}
	})
	durMs := time.Since(start).Milliseconds()
	if execErr != nil {
		writeErr(w, http.StatusBadGateway, execErr.Error())
		return
	}
	writeOK(w, map[string]any{
		"botUid":       bot.UID,
		"botName":      bot.Name,
		"executorKind": bot.ExecutorKind,
		"provider":     bot.Provider,
		"model":        bot.Model,
		"dryRun":       in.DryRun,
		"durationMs":   durMs,
		"reply":        fallback(strings.TrimSpace(out.String()), "连接正常，Bot 已就绪。"),
	})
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

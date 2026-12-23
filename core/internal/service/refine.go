package service

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
)

// RefineRequirementInput asks a local read-only Agent to inspect the project repository
// and turn a brief idea into a clear title + structured, codebase-grounded requirement description.
type RefineRequirementInput struct {
	ProjectUID  string `json:"projectUid"`
	BotUID      string `json:"botUid"`
	Title       string `json:"title"`
	Description string `json:"description"`
	DryRun      bool   `json:"dryRun,omitempty"`
}

type RefineRequirementResult struct {
	Title            string `json:"title"`
	Description      string `json:"description"`
	BotUID           string `json:"botUid"`
	BotName          string `json:"botName"`
	Model            string `json:"model,omitempty"`
	DurationMs       int64  `json:"durationMs"`
	PromptTokens     int    `json:"promptTokens,omitempty"`
	CompletionTokens int    `json:"completionTokens,omitempty"`
}

var (
	refineTitleBlockRe = regexp.MustCompile(`(?is)<!--\s*TITLE\s*-->([\s\S]*?)<!--\s*/TITLE\s*-->`)
	refineDescBlockRe  = regexp.MustCompile(`(?is)<!--\s*DESCRIPTION\s*-->([\s\S]*?)<!--\s*/DESCRIPTION\s*-->`)
)

func (s *WorkflowService) RefineRequirement(ctx context.Context, in RefineRequirementInput) (*RefineRequirementResult, error) {
	rawTitle := strings.TrimSpace(in.Title)
	rawDesc := strings.TrimSpace(in.Description)
	if rawTitle == "" && rawDesc == "" {
		return nil, errors.New("请先输入一句话想法或需求标题，再让 AI 读仓完善")
	}

	var proj domain.Project
	var hasProj bool
	var workDir string
	if uid := strings.TrimSpace(in.ProjectUID); uid != "" {
		if err := s.db.Preload("Repositories").Where("uid = ?", uid).First(&proj).Error; err == nil {
			hasProj = true
			for _, repo := range proj.Repositories {
				if repo.PrimaryRepo && strings.TrimSpace(repo.RepoPath) != "" {
					workDir = strings.TrimSpace(repo.RepoPath)
					break
				}
			}
			if workDir == "" && len(proj.Repositories) > 0 {
				workDir = strings.TrimSpace(proj.Repositories[0].RepoPath)
			}
			if workDir == "" {
				workDir = strings.TrimSpace(proj.RepoPath)
			}
		}
	}

	bot, err := s.resolveRefineBot(in.BotUID)
	if err != nil {
		return nil, err
	}

	execImpl, err := s.registry.Resolve(bot.ExecutorKind, in.DryRun)
	if err != nil {
		return nil, fmt.Errorf("所选 Agent 执行器不可用: %w", err)
	}

	runCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()

	var projMeta strings.Builder
	if hasProj {
		projMeta.WriteString(fmt.Sprintf("项目名称：%s\n", proj.Name))
		if strings.TrimSpace(proj.BaseBranch) != "" {
			projMeta.WriteString(fmt.Sprintf("基准分支：%s\n", strings.TrimSpace(proj.BaseBranch)))
		}
		if workDir != "" {
			projMeta.WriteString(fmt.Sprintf("本地仓库目录：%s\n", workDir))
		}
		if desc := strings.TrimSpace(proj.Description); desc != "" {
			projMeta.WriteString(fmt.Sprintf("项目说明：%s\n", desc))
		}
	}

	userInputSection := ""
	if rawTitle != "" {
		userInputSection += fmt.Sprintf("用户暂定标题：%s\n", rawTitle)
	}
	if rawDesc != "" {
		userInputSection += fmt.Sprintf("用户原始想法 / 描述：\n%s\n", rawDesc)
	}

	prompt := fmt.Sprintf(`你现在担任「需求前置分析 Agent」。请严格以**只读方式**检索当前项目代码库（严禁修改、新建或删除任何文件，严禁执行任何写操作命令），结合真实代码结构，将用户的简短想法完善成一份可直接交给研发 Agent 执行的清晰需求文档。

%s
%s
请按以下要求分析并输出：
1. 先快速查阅与该想法最相关的代码文件、组件、接口或数据结构（保持高效，不要过度扫描无关文件）。
2. 结合项目真实文件路径与现状，补齐具体改造点与验收标准，避免空泛套话。
3. 严格按照下面两个标记块输出最终结果（不要输出多余寒暄或过程汇报）：

<!-- TITLE -->
精炼明确的需求标题（建议 10~28 字，不要带引号或编号）
<!-- /TITLE -->
<!-- DESCRIPTION -->
## 背景与目标
（用 1~3 句话说明要解决的核心问题与预期效果）

## 涉及模块与文件
- `+"`真实文件路径`"+`：简述现有逻辑及需要改动的部分

## 具体改造要求
1. ...
2. ...

## 边界与验收标准
- [ ] ...
<!-- /DESCRIPTION -->`, projMeta.String(), userInputSection)

	projectUID := ""
	if hasProj {
		projectUID = proj.UID
	}

	execReq := executor.ExecutionRequest{
		NodeKey:             "requirement_refine",
		NodeName:            "AI 读仓完善需求 — " + bot.Name,
		Prompt:              PrependMemoryRulesToPrompt(s.db, projectUID, prompt),
		SystemPrompt:        composeBotSystemPromptForProject(s.db, bot, projectUID),
		WorkDir:             workDir,
		Provider:            bot.Provider,
		Model:               bot.Model,
		BaseURL:             bot.BaseURL,
		APIKeyEnv:           bot.APIKeyEnv,
		ReadOnly:            true,
		PermissionMode:      executor.PermissionReview,
		InteractiveApproval: false,
		DryRun:              in.DryRun,
		Attempt:             1,
	}

	var textBuf strings.Builder
	var promptTokens, completionTokens int
	var observedModel string
	start := time.Now()

	execErr := execImpl.Execute(runCtx, execReq, func(ev executor.StreamEvent) {
		switch ev.Type {
		case "model":
			if m := strings.TrimSpace(ev.Content); m != "" {
				observedModel = m
			}
		case "text":
			textBuf.WriteString(ev.Content)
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

	if errors.Is(ctx.Err(), context.Canceled) {
		return nil, context.Canceled
	}
	if execErr != nil && strings.TrimSpace(textBuf.String()) == "" {
		return nil, fmt.Errorf("AI 读仓完善失败: %w", execErr)
	}

	parsedTitle, parsedDesc := parseRefinedRequirementOutput(textBuf.String(), rawTitle, rawDesc)
	return &RefineRequirementResult{
		Title:            parsedTitle,
		Description:      parsedDesc,
		BotUID:           bot.UID,
		BotName:          bot.Name,
		Model:            fallback(observedModel, strings.TrimSpace(bot.Model)),
		DurationMs:       durMs,
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
	}, nil
}

func (s *WorkflowService) resolveRefineBot(botUID string) (*domain.BotAgent, error) {
	if uid := strings.TrimSpace(botUID); uid != "" {
		var b domain.BotAgent
		if err := s.db.Where("uid = ?", uid).First(&b).Error; err != nil {
			return nil, fmt.Errorf("未找到指定的 Bot (%s)", uid)
		}
		return &b, nil
	}
	var bots []domain.BotAgent
	if err := s.db.Where("enabled = ?", true).Order("id asc").Find(&bots).Error; err != nil || len(bots) == 0 {
		return nil, errors.New("当前没有可用的 Bot，请先在「我的 BOTS」中启用一个本机 CLI 或 API 机器人")
	}
	// Prefer a local_cli bot since it can inspect the local repository directly.
	for i := range bots {
		if bots[i].ExecutorKind == domain.ExecutorLocalCLI {
			return &bots[i], nil
		}
	}
	return &bots[0], nil
}

func parseRefinedRequirementOutput(raw, fallbackTitle, fallbackDesc string) (string, string) {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return fallbackTitle, fallbackDesc
	}

	var title, desc string
	if m := refineTitleBlockRe.FindStringSubmatch(cleaned); len(m) == 2 {
		title = cleanRefinedTitle(m[1])
	}
	if m := refineDescBlockRe.FindStringSubmatch(cleaned); len(m) == 2 {
		desc = strings.TrimSpace(m[1])
	}

	if desc == "" {
		// Strip title block if present and treat remaining body as description.
		rem := strings.TrimSpace(refineTitleBlockRe.ReplaceAllString(cleaned, ""))
		rem = strings.TrimSpace(strings.TrimPrefix(rem, "<!-- DESCRIPTION -->"))
		rem = strings.TrimSpace(strings.TrimSuffix(rem, "<!-- /DESCRIPTION -->"))
		desc = rem
	}

	if title == "" {
		// If the model started with a markdown H1 heading, lift it as the title.
		lines := strings.Split(desc, "\n")
		if len(lines) > 0 && strings.HasPrefix(strings.TrimSpace(lines[0]), "# ") {
			cand := cleanRefinedTitle(strings.TrimPrefix(strings.TrimSpace(lines[0]), "# "))
			if cand != "" {
				title = cand
				desc = strings.TrimSpace(strings.Join(lines[1:], "\n"))
			}
		}
	}

	if title == "" {
		title = fallbackTitle
	}
	if desc == "" {
		desc = fallbackDesc
	}
	return title, desc
}

func cleanRefinedTitle(raw string) string {
	s := strings.TrimSpace(raw)
	if idx := strings.IndexAny(s, "\r\n"); idx != -1 {
		s = strings.TrimSpace(s[:idx])
	}
	s = strings.TrimLeft(s, "#*-• ")
	s = strings.Trim(s, "`\"'“”《》【】 ")
	return strings.TrimSpace(s)
}

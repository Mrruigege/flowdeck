package service

import "strings"

type stagePolicy struct {
	TaskKind            string
	Label               string
	AllowWrite          bool
	DefaultArtifactKind string
	Prompt              string
}

const (
	defaultPromptDesign = `1. 先阅读项目现有代码结构，理解技术栈、目录规范与相关模块实现。
2. 输出清晰可执行的技术设计方案，必须包含：需求拆解、涉及改动的文件清单、接口/数据模型设计、关键边界条件与异常兜底、以及验证方案。
3. 严禁在本阶段直接修改或新增任何业务代码文件，等人工确认方案后再进入编码阶段。`

	defaultPromptImplement = `1. 严格按照上游已确认的技术设计方案与项目规范，在当前隔离 Git Worktree 中编写或修改代码。
2. 保持改动最小且聚焦，避免无关重构；同步补充关键单元测试并在本地运行校验。
3. 完成后输出清晰的改动汇总：修改/新增的文件清单、核心实现说明以及本地测试结果。`

	defaultPromptReview = `1. 结合需求目标、上游技术方案以及当前 Worktree 的 Git Diff 进行严格 Code Review。
2. 重点检查：逻辑 Bug、空指针与边界条件、并发安全、SQL/安全风险、错误处理与代码规范一致性。
3. 按严重级别（严重 / 建议）列出具体文件路径、行号与修复建议；本阶段以审查为主，不要擅自大规模改动业务代码。`

	defaultPromptTest = `1. 针对本次需求改动，补充核心正常路径与异常边界的自动化测试用例。
2. 在当前 Worktree 中运行测试或构建命令验证回归通过。
3. 汇总测试覆盖范围、执行命令、通过情况以及发现的任何缺陷。`
)

// resolveStagePolicy derives the stage's task kind, write permission, artifact type, and explicit SOP prompt.
// Existing templates without taskKind/stagePrompt remain 100% compatible via smart inference.
func resolveStagePolicy(node GraphNode) stagePolicy {
	kind := strings.ToLower(strings.TrimSpace(node.TaskKind))
	if kind == "" {
		keyName := strings.ToLower(node.Key + " " + node.Name)
		switch {
		case node.ArtifactKind == "TECH_PLAN" || node.ArtifactKind == "PRD" ||
			strings.Contains(keyName, "design") || strings.Contains(keyName, "analyze") ||
			strings.Contains(keyName, "plan") || strings.Contains(keyName, "设计") || strings.Contains(keyName, "方案") || strings.Contains(keyName, "分析"):
			kind = "design"
		case strings.Contains(keyName, "review") || strings.Contains(keyName, "cr") || strings.Contains(keyName, "审查"):
			kind = "review"
		case node.ArtifactKind == "TEST_REPORT" || strings.Contains(keyName, "test") || strings.Contains(keyName, "qa") || strings.Contains(keyName, "测试"):
			kind = "test"
		case node.CaptureDiff || strings.Contains(keyName, "implement") || strings.Contains(keyName, "code") ||
			strings.Contains(keyName, "fix") || strings.Contains(keyName, "编码") || strings.Contains(keyName, "实现") || strings.Contains(keyName, "开发") || strings.Contains(keyName, "修复"):
			kind = "implement"
		default:
			kind = "custom"
		}
	}

	var p stagePolicy
	switch kind {
	case "design":
		p = stagePolicy{
			TaskKind:            "design",
			Label:               "方案设计",
			AllowWrite:          false,
			DefaultArtifactKind: "TECH_PLAN",
			Prompt:              defaultPromptDesign,
		}
	case "implement":
		p = stagePolicy{
			TaskKind:            "implement",
			Label:               "编码实现",
			AllowWrite:          true,
			DefaultArtifactKind: "SUMMARY",
			Prompt:              defaultPromptImplement,
		}
	case "review":
		p = stagePolicy{
			TaskKind:            "review",
			Label:               "代码审查",
			AllowWrite:          false,
			DefaultArtifactKind: "SUMMARY",
			Prompt:              defaultPromptReview,
		}
	case "test":
		p = stagePolicy{
			TaskKind:            "test",
			Label:               "测试验证",
			AllowWrite:          true,
			DefaultArtifactKind: "TEST_REPORT",
			Prompt:              defaultPromptTest,
		}
	default:
		p = stagePolicy{
			TaskKind:            "custom",
			Label:               "自定义任务",
			AllowWrite:          true,
			DefaultArtifactKind: "SUMMARY",
			Prompt:              "",
		}
	}

	if node.AllowWrite != nil {
		p.AllowWrite = *node.AllowWrite
	}
	if strings.TrimSpace(node.StagePrompt) != "" {
		p.Prompt = strings.TrimSpace(node.StagePrompt)
	}
	return p
}

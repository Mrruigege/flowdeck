package executor

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

// DemoExecutor provides a deterministic local sandbox simulation of AI stages so developers
// can walk through the entire 3-stage pipeline, real Git Worktree isolation, live SSE streaming,
// inline Git Diff comments, and Reject -> Re-implement loops without external API keys.
type DemoExecutor struct{}

func (e *DemoExecutor) Kind() domain.ExecutorKind {
	return domain.ExecutorBuiltinAPI
}

func (e *DemoExecutor) Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error {
	attempt := req.Attempt
	if attempt <= 0 {
		attempt = 1
	}

	emit(StreamEvent{
		Type:    "thinking",
		Content: fmt.Sprintf("[演练沙箱 Attempt #%d] 正在解析阶段「%s」上下文与注入的分层记忆...", attempt, fallbackStr(req.NodeName, req.NodeKey)),
	})

	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(120 * time.Millisecond):
	}

	if req.NodeKey == "implement" {
		return e.executeImplementDemo(ctx, req, attempt, emit)
	}

	// Default analysis / tech-plan stage output
	chunks := []string{
		fmt.Sprintf("## 技术分析与实施方案（Attempt #%d）\n\n", attempt),
		"### 1. 目标拆解\n",
		"- 已融合团队共享记忆与个人偏好约束，在独立 Git Worktree 中隔离改动。\n",
		"- 保持数据收敛到 FlowDeck 空间，本机密钥与本地环境不上传。\n\n",
		"### 2. 建议变更清单\n",
		"1. 新增/更新功能模块实现与边界错误处理。\n",
		"2. 补充针对核心状态流转的单元测试用例。\n",
		"3. 生成统一 Git Diff 快照并进入人工行内审阅门禁。\n",
	}
	for _, c := range chunks {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(60 * time.Millisecond):
		}
		emit(StreamEvent{Type: "text", Content: c})
	}
	emit(StreamEvent{
		Type: "usage",
		Meta: map[string]any{"promptTokens": 420, "completionTokens": 215},
	})
	return nil
}

func (e *DemoExecutor) executeImplementDemo(ctx context.Context, req ExecutionRequest, attempt int, emit func(StreamEvent)) error {
	emit(StreamEvent{
		Type:    "tool_call",
		Content: fmt.Sprintf("在 Worktree 目录生成演练变更文件 (WorkDir=%s)", fallbackStr(req.WorkDir, "virtual")),
	})

	// If a real local worktree directory is mounted, write a real file so `git diff` captures authentic hunks.
	if strings.TrimSpace(req.WorkDir) != "" {
		demoDir := filepath.Join(req.WorkDir, ".flowdeck-demo")
		if err := os.MkdirAll(demoDir, 0o755); err == nil {
			target := filepath.Join(demoDir, fmt.Sprintf("run_%s.md", req.RunUID))
			var b strings.Builder
			b.WriteString(fmt.Sprintf("# FlowDeck Delivery Patch (%s)\n\n", req.RunUID))
			b.WriteString(fmt.Sprintf("- Attempt: %d\n", attempt))
			b.WriteString("- Mode: Local Worktree Sandbox\n\n")
			b.WriteString("## Changes Implemented\n")
			b.WriteString("- Added workflow execution handler with SSE progress streaming.\n")
			b.WriteString("- Wired worktree diff capture and inline comment persistence.\n")
			if attempt > 1 {
				b.WriteString("\n## Addressed Review Feedback\n")
				b.WriteString("- Incorporated reviewer inline diff comments from previous attempt.\n")
				if idx := strings.Index(req.Prompt, "【审阅打回意见"); idx >= 0 {
					snippet := strings.TrimSpace(req.Prompt[idx:])
					if len(snippet) > 300 {
						snippet = snippet[:300] + "..."
					}
					b.WriteString("\n```text\n" + snippet + "\n```\n")
				}
			}
			if err := os.WriteFile(target, []byte(b.String()), 0o644); err != nil {
				return err
			}
			emit(StreamEvent{
				Type:    "tool_call",
				Content: fmt.Sprintf("已写入变更文件: %s", filepath.Join(".flowdeck-demo", fmt.Sprintf("run_%s.md", req.RunUID))),
			})
		}
	}

	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(120 * time.Millisecond):
	}

	summary := fmt.Sprintf("### 编码实现摘要（Attempt #%d）\n\n- 已在隔离 Worktree 完成核心改动与校验。\n- 即将自动提取 Git Diff 快照并提交至「Diff 审阅与人工审批」门禁。\n", attempt)
	if attempt > 1 {
		summary += "- 已根据上一轮审阅打回意见与行内批注完成定向修正。\n"
	}
	emit(StreamEvent{Type: "text", Content: summary})
	emit(StreamEvent{
		Type: "usage",
		Meta: map[string]any{"promptTokens": 680, "completionTokens": 310},
	})
	return nil
}

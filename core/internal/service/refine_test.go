package service

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestParseRefinedRequirementOutput(t *testing.T) {
	raw := `<!-- TITLE -->
优化 Agent 对话历史排版并修复表格渲染
<!-- /TITLE -->
<!-- DESCRIPTION -->
## 背景与目标
收窄右侧对话历史栏并修复 GFM 表格渲染。

## 涉及模块与文件
- ` + "`web/src/components/AgentStreamCard.tsx`" + `：补齐 GFM 表格解析
<!-- /DESCRIPTION -->`

	title, desc := parseRefinedRequirementOutput(raw, "旧标题", "旧描述")
	if title != "优化 Agent 对话历史排版并修复表格渲染" {
		t.Fatalf("unexpected title: %q", title)
	}
	if !strings.Contains(desc, "## 背景与目标") || !strings.Contains(desc, "AgentStreamCard.tsx") {
		t.Fatalf("unexpected desc: %q", desc)
	}

	// Fallback when no markers exist but starts with H1
	rawH1 := "# 自动提炼的标题\n\n## 目标\n详细描述正文"
	t2, d2 := parseRefinedRequirementOutput(rawH1, "", "原始想法")
	if t2 != "自动提炼的标题" {
		t.Fatalf("expected H1 title, got %q", t2)
	}
	if d2 != "## 目标\n详细描述正文" {
		t.Fatalf("unexpected desc after H1 lift: %q", d2)
	}
}

func TestRefineRequirementDryRun(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "flowdeck.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	wf := NewWorkflowService(db, t.TempDir(), executor.NewRegistry(), NewEventBroker())

	var proj domain.Project
	if err := db.First(&proj).Error; err != nil {
		t.Fatalf("load seeded project: %v", err)
	}
	res, err := wf.RefineRequirement(context.Background(), RefineRequirementInput{
		ProjectUID:  proj.UID,
		Description: "把创建需求弹窗精简一下",
		DryRun:      true,
	})
	if err != nil {
		t.Fatalf("RefineRequirement dryRun failed: %v", err)
	}
	if res.BotName == "" || res.Description == "" {
		t.Fatalf("expected non-empty result, got %+v", res)
	}
}

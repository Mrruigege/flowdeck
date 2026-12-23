package service

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

type scriptedAutonomousExecutor struct {
	mu      sync.Mutex
	refStep int
	calls   []string
	coderID string
	revID   string
}

func (e *scriptedAutonomousExecutor) Kind() domain.ExecutorKind { return domain.ExecutorBuiltinAPI }

func (e *scriptedAutonomousExecutor) Execute(ctx context.Context, req executor.ExecutionRequest, emit func(executor.StreamEvent)) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.calls = append(e.calls, req.NodeKey)

	// Referee calls have NodeKey starting with "referee_"
	if strings.HasPrefix(req.NodeKey, "referee_") {
		e.refStep++
		var dec map[string]any
		switch e.refStep {
		case 1:
			dec = map[string]any{
				"action":       "dispatch",
				"reason":       "先由开发工程师实现接口",
				"targetBotUid": e.coderID,
				"instruction":  "实现 /ping 接口并补充单测",
				"allowWrite":   true,
			}
		case 2:
			dec = map[string]any{
				"action":       "dispatch",
				"reason":       "开发完成，请审查员独立 Code Review",
				"targetBotUid": e.revID,
				"instruction":  "审查 /ping 实现是否存在边界问题",
				"allowWrite":   false,
			}
		case 3:
			dec = map[string]any{
				"action":       "dispatch",
				"reason":       "Code Review 提出 1 处待修复，打回开发修复",
				"targetBotUid": e.coderID,
				"instruction":  "根据审查意见补充错误处理",
				"allowWrite":   true,
			}
		default:
			dec = map[string]any{
				"action":  "finish",
				"reason":  "修复与审查均已通过",
				"summary": "已完成 /ping 接口实现、问题修复及独立审查，等待人工确认。",
			}
		}
		raw, _ := json.Marshal(dec)
		emit(executor.StreamEvent{Type: "text", Content: "```json\n" + string(raw) + "\n```"})
		return nil
	}

	// Worker calls
	if req.ReadOnly {
		emit(executor.StreamEvent{Type: "text", Content: "审查意见：需要补充空值处理。"})
	} else {
		emit(executor.StreamEvent{Type: "text", Content: "已完成代码修改并跑通单元测试。"})
	}
	return nil
}

func TestAutonomousRefereeLoopAndHumanApproval(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}

	refBot := domain.BotAgent{
		UID:          "bot_ref",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "referee",
		Name:         "架构裁判",
		ExecutorKind: domain.ExecutorBuiltinAPI,
		Provider:     "anthropic",
		Enabled:      true,
	}
	coderBot := domain.BotAgent{
		UID:          "bot_coder",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "coder",
		Name:         "Claude开发",
		ExecutorKind: domain.ExecutorBuiltinAPI,
		Provider:     "anthropic",
		Enabled:      true,
	}
	revBot := domain.BotAgent{
		UID:          "bot_rev",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "reviewer",
		Name:         "Codex审查",
		ExecutorKind: domain.ExecutorBuiltinAPI,
		Provider:     "anthropic",
		Enabled:      true,
	}
	for _, b := range []domain.BotAgent{refBot, coderBot, revBot} {
		if err := db.Create(&b).Error; err != nil {
			t.Fatal(err)
		}
	}

	req := domain.Requirement{
		UID:      "req_auto_1",
		Code:     "FD-901",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Title:    "新增健康检查接口",
		Status:   "BACKLOG",
	}
	if err := db.Create(&req).Error; err != nil {
		t.Fatal(err)
	}

	scripted := &scriptedAutonomousExecutor{coderID: coderBot.UID, revID: revBot.UID}
	reg := executor.NewRegistry()
	reg.Register(scripted)
	wf := NewWorkflowService(db, t.TempDir(), reg, NewEventBroker())

	run, err := wf.StartAutonomousRun(context.Background(), StartAutonomousRunInput{
		RequirementUID: req.UID,
		RefereeBotUID:  refBot.UID,
		MemberBotUIDs:  []string{coderBot.UID, revBot.UID},
		MaxTurns:       8,
	})
	if err != nil {
		t.Fatalf("StartAutonomousRun failed: %v", err)
	}
	wf.WaitIdle()

	// Should finish 3 worker turns (code -> review -> fix) and pause at WAITING_APPROVAL for human confirmation!
	var updated domain.WorkflowRun
	_ = db.Where("uid = ?", run.UID).First(&updated).Error
	if updated.Status != "WAITING_APPROVAL" {
		t.Fatalf("expected WAITING_APPROVAL after referee finish, got %s (err=%s)", updated.Status, updated.ErrorMsg)
	}
	if updated.CurrentTurn != 3 {
		t.Fatalf("expected 3 autonomous worker turns, got %d", updated.CurrentTurn)
	}

	// Verify referee decision cards were persisted in the group room
	var refCardCount int64
	db.Model(&domain.RequirementMessage{}).Where("requirement_uid = ? AND msg_kind = ?", req.UID, "referee_decision").Count(&refCardCount)
	if refCardCount != 3 {
		t.Fatalf("expected 3 referee_decision cards, got %d", refCardCount)
	}

	// Human approves completion -> APPROVED & DONE
	approved, err := wf.DecideHumanGate(context.Background(), run.UID, "APPROVE", "确认无误", "owner")
	if err != nil {
		t.Fatalf("DecideHumanGate approve failed: %v", err)
	}
	if approved.Status != "APPROVED" {
		t.Fatalf("expected APPROVED, got %s", approved.Status)
	}
}

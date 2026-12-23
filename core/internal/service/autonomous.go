package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/notify"
	"github.com/google/uuid"
)

const (
	RunModePipeline   = "PIPELINE"
	RunModeAutonomous = "AUTONOMOUS"
)

type StartAutonomousRunInput struct {
	RequirementUID string   `json:"requirementUid"`
	RefereeBotUID  string   `json:"refereeBotUid"`
	MemberBotUIDs  []string `json:"memberBotUids"`
	MaxTurns       int      `json:"maxTurns"`
	Goal           string   `json:"goal"`
	RepoPath       string   `json:"repoPath"`
	DryRun         bool     `json:"dryRun"`
}

type RefereeDecision struct {
	Action       string `json:"action"`                 // dispatch | ask_human | finish
	Reason       string `json:"reason"`                 // Concise Chinese explanation for humans
	TargetBotUID string `json:"targetBotUid,omitempty"` // Worker Bot UID when action == dispatch
	Instruction  string `json:"instruction,omitempty"`  // Actionable task instruction for the target worker
	AllowWrite   *bool  `json:"allowWrite,omitempty"`   // Defaults to true unless reviewer/read-only
	Question     string `json:"question,omitempty"`     // Prompt for human when action == ask_human
	Summary      string `json:"summary,omitempty"`      // Final delivery summary when action == finish
}

func (s *WorkflowService) setAutonomousCancel(runUID string, cancel context.CancelFunc) {
	s.autonomousCancelsMu.Lock()
	defer s.autonomousCancelsMu.Unlock()
	if prev, ok := s.autonomousCancels[runUID]; ok && prev != nil {
		prev()
	}
	if cancel != nil {
		s.autonomousCancels[runUID] = cancel
	} else {
		delete(s.autonomousCancels, runUID)
	}
}

func (s *WorkflowService) clearAutonomousCancel(runUID string) {
	s.autonomousCancelsMu.Lock()
	defer s.autonomousCancelsMu.Unlock()
	delete(s.autonomousCancels, runUID)
}

// StartAutonomousRun starts a new Referee-Driven Autonomous Swarm run on a requirement
// (works both when creating a new requirement group AND when upgrading an existing normal chat group mid-flight).
func (s *WorkflowService) StartAutonomousRun(ctx context.Context, in StartAutonomousRunInput) (*domain.WorkflowRun, error) {
	var req domain.Requirement
	if err := s.db.Where("uid = ?", strings.TrimSpace(in.RequirementUID)).First(&req).Error; err != nil {
		return nil, fmt.Errorf("requirement not found: %w", err)
	}

	var referee domain.BotAgent
	if err := s.db.Where("uid = ? AND enabled = ?", strings.TrimSpace(in.RefereeBotUID), true).First(&referee).Error; err != nil {
		return nil, fmt.Errorf("未找到可用的裁判 Bot")
	}

	memberUIDs := dedupeStrings(in.MemberBotUIDs)
	if len(memberUIDs) == 0 {
		return nil, fmt.Errorf("请至少选择 1 位参与干活的群成员 Bot")
	}
	var members []domain.BotAgent
	if err := s.db.Where("uid IN ? AND enabled = ?", memberUIDs, true).Find(&members).Error; err != nil || len(members) == 0 {
		return nil, fmt.Errorf("所选群成员 Bot 不可用")
	}
	validMemberUIDs := make([]string, 0, len(members))
	memberNames := make([]string, 0, len(members))
	for _, m := range members {
		validMemberUIDs = append(validMemberUIDs, m.UID)
		memberNames = append(memberNames, "@"+m.Name)
	}
	membersJSONBytes, _ := json.Marshal(validMemberUIDs)

	maxTurns := in.MaxTurns
	if maxTurns <= 0 {
		maxTurns = 8
	}
	if maxTurns > 30 {
		maxTurns = 30
	}

	// Pause any prior active autonomous run on this requirement cleanly before starting a new one.
	var prevRuns []domain.WorkflowRun
	_ = s.db.Where("requirement_uid = ? AND run_mode = ? AND status = ?", req.UID, RunModeAutonomous, "RUNNING").Find(&prevRuns).Error
	for _, pr := range prevRuns {
		_, _ = s.PauseAutonomousRun(pr.UID, "已切换为新的裁判自治会话")
	}

	// Reuse existing worktree if this requirement already has one on disk (seamless mid-chat upgrade!),
	// otherwise create a fresh isolated worktree if a Git repo is attached.
	runUID := "run_" + uuid.NewString()[:8]
	repoPath := strings.TrimSpace(in.RepoPath)
	if repoPath == "" {
		repoPath = strings.TrimSpace(req.RepoPath)
	}
	if repoPath == "" && req.ProjectUID != "" {
		var proj domain.Project
		if s.db.Where("uid = ?", req.ProjectUID).First(&proj).Error == nil {
			repoPath = strings.TrimSpace(proj.RepoPath)
		}
	}

	var wtPath, branchName, baseCommit string
	var latestExisting domain.WorkflowRun
	if s.db.Where("requirement_uid = ? AND worktree_path <> ''", req.UID).Order("id DESC").First(&latestExisting).Error == nil {
		if st, statErr := os.Stat(latestExisting.WorktreePath); statErr == nil && st.IsDir() {
			repoPath = fallback(latestExisting.RepoPath, repoPath)
			wtPath = latestExisting.WorktreePath
			branchName = latestExisting.BranchName
			baseCommit = latestExisting.BaseCommit
		}
	}
	if wtPath == "" && repoPath != "" {
		ws, wtErr := s.wtMgr.Create(ctx, repoPath, runUID)
		if wtErr != nil {
			return nil, fmt.Errorf("setup git worktree: %w", wtErr)
		}
		repoPath = ws.RepoRoot
		wtPath = ws.WorktreePath
		branchName = ws.BranchName
		baseCommit = ws.BaseCommit
	}

	now := time.Now().UTC()
	run := domain.WorkflowRun{
		UID:               runUID,
		RequirementUID:    req.UID,
		TemplateUID:       "",
		SpaceUID:          req.SpaceUID,
		Scope:             req.Scope,
		RunMode:           RunModeAutonomous,
		RefereeBotUID:     referee.UID,
		MemberBotUIDsJSON: string(membersJSONBytes),
		MaxTurns:          maxTurns,
		CurrentTurn:       0,
		AutonomousGoal:    strings.TrimSpace(in.Goal),
		Status:            "RUNNING",
		CurrentNodeKey:    "referee",
		RepoPath:          repoPath,
		WorktreePath:      wtPath,
		BranchName:        branchName,
		BaseCommit:        baseCommit,
		DryRun:            in.DryRun,
		StartedAt:         now,
	}
	if err := s.db.Create(&run).Error; err != nil {
		return nil, err
	}
	_ = s.db.Model(&req).Updates(map[string]any{
		"status":    "RUNNING",
		"repo_path": repoPath,
	}).Error

	goalSuffix := ""
	if run.AutonomousGoal != "" {
		goalSuffix = " · 目标：" + truncateRunes(run.AutonomousGoal, 80)
	}
	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		NodeKey:        "referee",
		MsgKind:        "stage_event",
		SenderType:     "system",
		SenderName:     "裁判自治引擎",
		Content:        fmt.Sprintf("⚖️ 已开启裁判自治模式：裁判 @%s，成员 %s（上限 %d 轮%s）", referee.Name, strings.Join(memberNames, "、"), maxTurns, goalSuffix),
		Meta: map[string]any{
			"runMode":       RunModeAutonomous,
			"refereeBotUid": referee.UID,
			"refereeName":   referee.Name,
			"memberBotUids": validMemberUIDs,
			"maxTurns":      maxTurns,
		},
	})

	runCtx, cancel := context.WithCancel(context.Background())
	s.setAutonomousCancel(run.UID, cancel)
	s.bgWG.Add(1)
	go func(id string) {
		defer s.bgWG.Done()
		defer s.clearAutonomousCancel(id)
		s.runAutonomousLoop(runCtx, id, "")
	}(run.UID)

	return &run, nil
}

// PauseAutonomousRun immediately cancels the running autonomous loop and marks it PAUSED.
func (s *WorkflowService) PauseAutonomousRun(runUID, reason string) (*domain.WorkflowRun, error) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	if !strings.EqualFold(run.RunMode, RunModeAutonomous) {
		return nil, fmt.Errorf("该任务不是裁判自治模式")
	}

	s.autonomousCancelsMu.Lock()
	if cancel, ok := s.autonomousCancels[runUID]; ok && cancel != nil {
		cancel()
		delete(s.autonomousCancels, runUID)
	}
	s.autonomousCancelsMu.Unlock()

	if run.Status == "RUNNING" {
		_ = s.db.Model(&run).Update("status", "PAUSED").Error
		run.Status = "PAUSED"
		_ = s.db.Model(&domain.Requirement{}).Where("uid = ?", run.RequirementUID).Update("status", "IN_PROGRESS").Error

		notice := fallback(strings.TrimSpace(reason), "⏸ 已暂停裁判自治，可在群里补充指导意见后随时点击「继续自治」。")
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: run.RequirementUID,
			RunUID:         run.UID,
			NodeKey:        "referee",
			MsgKind:        "stage_event",
			SenderType:     "system",
			SenderName:     "裁判自治引擎",
			Content:        notice,
			Meta:           map[string]any{"runStatus": "PAUSED"},
		})
		s.broker.Publish(run.UID, RunEvent{
			NodeKey: "referee",
			Type:    "stage_status",
			Content: notice,
			Meta:    map[string]any{"runStatus": "PAUSED"},
		})
	}
	return &run, nil
}

// ResumeAutonomousRun resumes a PAUSED/FAILED/WAITING_APPROVAL autonomous run, optionally appending human guidance and extra turns.
func (s *WorkflowService) ResumeAutonomousRun(ctx context.Context, runUID string, extraTurns int, humanNote, author string) (*domain.WorkflowRun, error) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	if !strings.EqualFold(run.RunMode, RunModeAutonomous) {
		return nil, fmt.Errorf("该任务不是裁判自治模式")
	}
	if run.Status == "RUNNING" {
		return &run, nil
	}

	if extraTurns <= 0 {
		if run.CurrentTurn >= run.MaxTurns {
			extraTurns = 5
		}
	}
	newMax := run.MaxTurns
	if extraTurns > 0 {
		base := run.MaxTurns
		if run.CurrentTurn > base {
			base = run.CurrentTurn
		}
		newMax = base + extraTurns
		if newMax > 50 {
			newMax = 50
		}
	}

	trimmedNote := strings.TrimSpace(humanNote)
	if trimmedNote != "" {
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: run.RequirementUID,
			RunUID:         run.UID,
			MsgKind:        "text",
			SenderType:     "user",
			SenderName:     fallback(strings.TrimSpace(author), "你"),
			Content:        trimmedNote,
			Meta:           map[string]any{"autonomousSteering": true},
		})
	}

	_ = s.db.Model(&run).Updates(map[string]any{
		"status":    "RUNNING",
		"max_turns": newMax,
		"error_msg": "",
	}).Error
	run.Status = "RUNNING"
	run.MaxTurns = newMax
	_ = s.db.Model(&domain.Requirement{}).Where("uid = ?", run.RequirementUID).Update("status", "RUNNING").Error

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: run.RequirementUID,
		RunUID:         run.UID,
		NodeKey:        "referee",
		MsgKind:        "stage_event",
		SenderType:     "system",
		SenderName:     "裁判自治引擎",
		Content:        fmt.Sprintf("▶️ 已恢复裁判自治（当前第 %d/%d 轮）", run.CurrentTurn, newMax),
		Meta:           map[string]any{"runStatus": "RUNNING", "maxTurns": newMax},
	})
	s.broker.Publish(run.UID, RunEvent{
		NodeKey: "referee",
		Type:    "stage_status",
		Content: "已恢复裁判自治",
		Meta:    map[string]any{"runStatus": "RUNNING", "maxTurns": newMax},
	})

	runCtx, cancel := context.WithCancel(context.Background())
	s.setAutonomousCancel(run.UID, cancel)
	s.bgWG.Add(1)
	go func(id, note string) {
		defer s.bgWG.Done()
		defer s.clearAutonomousCancel(id)
		s.runAutonomousLoop(runCtx, id, note)
	}(run.UID, trimmedNote)

	return &run, nil
}

func (s *WorkflowService) decideAutonomousGate(ctx context.Context, run *domain.WorkflowRun, req *domain.Requirement, decision, comment, author string) (*domain.WorkflowRun, error) {
	now := time.Now().UTC()
	author = fallback(strings.TrimSpace(author), "reviewer")

	var gateStage domain.StageExecution
	_ = s.db.Where("run_uid = ? AND node_type = ?", run.UID, "human_gate").Order("id DESC").First(&gateStage).Error

	if decision == "APPROVE" {
		summary := fmt.Sprintf("人工确认通过（审阅人: %s）", author)
		if strings.TrimSpace(comment) != "" {
			summary += " — " + strings.TrimSpace(comment)
		}
		if gateStage.ID != 0 {
			_ = s.db.Model(&gateStage).Updates(map[string]any{
				"status":         "COMPLETED",
				"output_summary": summary,
				"finished_at":    &now,
			}).Error
		}
		_ = s.db.Model(run).Updates(map[string]any{
			"status":      "APPROVED",
			"finished_at": &now,
		}).Error
		if req != nil && req.UID != "" {
			_ = s.db.Model(req).Update("status", "DONE").Error
		}
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: run.RequirementUID,
			RunUID:         run.UID,
			StageUID:       gateStage.UID,
			NodeKey:        "autonomous_finish",
			MsgKind:        "stage_event",
			SenderType:     "user",
			SenderName:     author,
			Content:        "✅ " + summary + "（可点击右上角「合并到原仓库」同步代码）",
			Meta:           map[string]any{"decision": "APPROVE", "runStatus": "APPROVED"},
		})
		s.broker.Publish(run.UID, RunEvent{
			StageUID: gateStage.UID,
			NodeKey:  "autonomous_finish",
			Type:     "done",
			Content:  summary,
			Meta:     map[string]any{"runStatus": "APPROVED", "decision": "APPROVE"},
		})
		var updated domain.WorkflowRun
		_ = s.db.Where("uid = ?", run.UID).First(&updated).Error
		return &updated, nil
	}

	// REJECT -> collect rejection feedback + unresolved diff comments and resume autonomous referee loop!
	var comments []domain.DiffComment
	_ = s.db.Where("run_uid = ? AND resolved = ?", run.UID, false).Order("id ASC").Find(&comments).Error

	var fb strings.Builder
	fb.WriteString("【人工审阅打回意见 — 请裁判据此继续分派成员修复并复审】\n")
	if strings.TrimSpace(comment) != "" {
		fb.WriteString(fmt.Sprintf("- 驳回意见（%s）：%s\n", author, strings.TrimSpace(comment)))
	}
	for _, c := range comments {
		fb.WriteString(fmt.Sprintf("- 行内批注 [%s:%d (%s)] by %s: %s\n", c.FilePath, c.LineNumber, c.Side, c.Author, c.Body))
	}
	if gateStage.ID != 0 {
		_ = s.db.Model(&gateStage).Updates(map[string]any{
			"status":         "REJECTED",
			"output_summary": fb.String(),
			"finished_at":    &now,
		}).Error
	}

	return s.ResumeAutonomousRun(ctx, run.UID, 4, fb.String(), author)
}

func (s *WorkflowService) runAutonomousLoop(ctx context.Context, runUID, initialFeedback string) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return
	}
	var req domain.Requirement
	if err := s.db.Where("uid = ?", run.RequirementUID).First(&req).Error; err != nil {
		return
	}
	var referee domain.BotAgent
	if err := s.db.Where("uid = ?", run.RefereeBotUID).First(&referee).Error; err != nil {
		s.failRun(&run, &req, "裁判 Bot 不存在")
		return
	}

	var memberUIDs []string
	_ = json.Unmarshal([]byte(run.MemberBotUIDsJSON), &memberUIDs)
	var members []domain.BotAgent
	if len(memberUIDs) > 0 {
		_ = s.db.Where("uid IN ? AND enabled = ?", memberUIDs, true).Find(&members).Error
	}
	if len(members) == 0 {
		s.failRun(&run, &req, "群内没有可用的成员 Bot")
		return
	}
	memberByUID := make(map[string]domain.BotAgent, len(members))
	for _, m := range members {
		memberByUID[m.UID] = m
	}

	recentTargets := make([]string, 0, 12)
	steeringFeedback := strings.TrimSpace(initialFeedback)

	for {
		if ctx.Err() != nil {
			return
		}
		// Refresh run from DB to respect external Pause / MaxTurns changes
		if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil || run.Status != "RUNNING" {
			return
		}

		// Circuit Breaker #1: Max turns reached -> cleanly pause and ask human whether to continue (+5 turns)
		if run.CurrentTurn >= run.MaxTurns {
			s.pauseAutonomousWithCard(&run, &req, "autonomous_pause",
				fmt.Sprintf("已达到本轮自治上限（%d / %d 轮）", run.CurrentTurn, run.MaxTurns),
				"为避免持续消耗 Token，自治已自动暂停。你可以查看当前进展或补充新指示后点击「继续自治 (+5 轮)」，也可直接手动接管。",
			)
			return
		}

		// Step A: Ask Referee Bot for structured next-step decision
		refPrompt := s.buildRefereePrompt(&run, &req, &referee, members, steeringFeedback)
		steeringFeedback = "" // consumed

		decision, refErr := s.invokeRefereeBot(ctx, &run, &req, &referee, members, refPrompt)
		if ctx.Err() != nil {
			return
		}
		if refErr != nil {
			s.failRun(&run, &req, fmt.Sprintf("裁判「%s」调度失败: %v", referee.Name, refErr))
			return
		}

		action := strings.ToLower(strings.TrimSpace(decision.Action))
		switch action {
		case "finish":
			s.enterAutonomousHumanReview(ctx, &run, &req, &referee, decision)
			return

		case "ask_human":
			question := fallback(strings.TrimSpace(decision.Question), fallback(strings.TrimSpace(decision.Reason), "裁判需要你确认下一步方向"))
			s.pauseAutonomousWithCard(&run, &req, "autonomous_question", question, strings.TrimSpace(decision.Reason))
			return

		case "dispatch":
			targetBot, ok := memberByUID[strings.TrimSpace(decision.TargetBotUID)]
			if !ok {
				// Fallback match by name / roleKey if model wrote name instead of UID
				targetBot, ok = matchMemberBot(members, decision.TargetBotUID)
			}
			if !ok {
				targetBot = members[0]
			}

			// Circuit Breaker #2: Detect runaway back-and-forth loop (6 consecutive turns bouncing between 1-2 bots)
			recentTargets = append(recentTargets, targetBot.UID)
			if isRunawayBounceLoop(recentTargets) {
				s.pauseAutonomousWithCard(&run, &req, "autonomous_question",
					"检测到群内连续多次来回返工尚未收敛，已自动暂停请人工拍板",
					fmt.Sprintf("裁判最新意图：%s。建议你在下方补充一句明确指示（或直接查看 Diff），再继续自治。", fallback(strings.TrimSpace(decision.Reason), "继续指派 "+targetBot.Name)),
				)
				return
			}

			allowWrite := true
			if decision.AllowWrite != nil {
				allowWrite = *decision.AllowWrite
			} else if isLikelyReadOnlyInstruction(targetBot, decision.Instruction) {
				allowWrite = false
			}

			run.CurrentTurn++
			turnKey := fmt.Sprintf("turn_%d", run.CurrentTurn)
			_ = s.db.Model(&run).Updates(map[string]any{
				"current_turn":     run.CurrentTurn,
				"current_node_key": turnKey,
			}).Error

			reasonText := fallback(strings.TrimSpace(decision.Reason), fmt.Sprintf("指派 @%s 执行第 %d 轮任务", targetBot.Name, run.CurrentTurn))
			instrText := fallback(strings.TrimSpace(decision.Instruction), "请基于需求目标和当前群聊上下文推进任务。")

			// Post visible Referee Decision Card in the group chat
			_, _ = s.AppendGroupMessage(GroupMessageInput{
				RequirementUID: req.UID,
				RunUID:         run.UID,
				NodeKey:        turnKey,
				MsgKind:        "referee_decision",
				SenderType:     "system",
				SenderName:     referee.Name,
				BotUID:         referee.UID,
				Content:        reasonText,
				Meta: map[string]any{
					"turn":          run.CurrentTurn,
					"maxTurns":      run.MaxTurns,
					"action":        "dispatch",
					"reason":        reasonText,
					"targetBotUid":  targetBot.UID,
					"targetBotName": targetBot.Name,
					"instruction":   instrText,
					"allowWrite":    allowWrite,
				},
			})
			s.broker.Publish(run.UID, RunEvent{
				NodeKey: turnKey,
				Type:    "stage_status",
				Content: fmt.Sprintf("⚖️ 第 %d/%d 轮 · 裁判指派 @%s：%s", run.CurrentTurn, run.MaxTurns, targetBot.Name, reasonText),
				Meta: map[string]any{
					"runStatus":     "RUNNING",
					"currentTurn":   run.CurrentTurn,
					"maxTurns":      run.MaxTurns,
					"targetBotUid":  targetBot.UID,
					"targetBotName": targetBot.Name,
				},
			})

			// Step B: Execute selected Worker Bot with real-time SSE streaming
			workerErr := s.executeAutonomousWorkerTurn(ctx, &run, &req, &targetBot, turnKey, instrText, allowWrite)
			if ctx.Err() != nil {
				return
			}
			if workerErr != nil {
				// Feed worker error back to the referee (or surface cleanly) instead of silent crash
				_, _ = s.AppendGroupMessage(GroupMessageInput{
					RequirementUID: req.UID,
					RunUID:         run.UID,
					NodeKey:        turnKey,
					MsgKind:        "stage_event",
					SenderType:     "system",
					SenderName:     "裁判自治引擎",
					Content:        fmt.Sprintf("⚠️ @%s 本轮执行异常：%v（已交给裁判评估下一步）", targetBot.Name, workerErr),
					Meta:           map[string]any{"workerError": workerErr.Error()},
				})
				steeringFeedback = fmt.Sprintf("上一轮指派给 %s 执行报错：%v。请判断是否改派其他成员或暂停询问人工。", targetBot.Name, workerErr)
			}

		default:
			// Unrecognized action -> safely pause for human review
			s.pauseAutonomousWithCard(&run, &req, "autonomous_question",
				"裁判未能生成有效调度指令，已安全暂停",
				fallback(strings.TrimSpace(decision.Reason), "请补充提示或点击继续自治"),
			)
			return
		}
	}
}

func (s *WorkflowService) invokeRefereeBot(
	ctx context.Context,
	run *domain.WorkflowRun,
	req *domain.Requirement,
	referee *domain.BotAgent,
	members []domain.BotAgent,
	prompt string,
) (*RefereeDecision, error) {
	execImpl, err := s.registry.Resolve(referee.ExecutorKind, run.DryRun)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	turnIdx := run.CurrentTurn + 1
	stage := domain.StageExecution{
		UID:          "stg_" + uuid.NewString()[:8],
		RunUID:       run.UID,
		NodeKey:      fmt.Sprintf("referee_%d", turnIdx),
		NodeName:     fmt.Sprintf("裁判裁决 #%d", turnIdx),
		NodeType:     "referee",
		RoleKey:      referee.RoleKey,
		BotUID:       referee.UID,
		BotName:      referee.Name,
		ExecutorKind: referee.ExecutorKind,
		Provider:     referee.Provider,
		Model:        referee.Model,
		Status:       "RUNNING",
		Attempt:      1,
		InputPrompt:  prompt,
		StartedAt:    &now,
	}
	_ = s.db.Create(&stage).Error

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  stage.NodeKey,
		Type:     "stage_status",
		Content:  fmt.Sprintf("⚖️ 裁判 @%s 正在评估当前进展并决策第 %d 轮派单...", referee.Name, turnIdx),
		Meta: map[string]any{
			"runStatus":   "RUNNING",
			"currentTurn": run.CurrentTurn,
			"maxTurns":    run.MaxTurns,
			"refereeEval": true,
		},
	})

	sysPrompt := buildRefereeSystemPrompt(referee)
	if memBlock := ComposeMemoryRulesBlock(s.db, req.ProjectUID); memBlock != "" {
		sysPrompt = memBlock + "\n\n" + sysPrompt
	}
	execReq := executor.ExecutionRequest{
		RunUID:         run.UID,
		StageUID:       stage.UID,
		NodeKey:        stage.NodeKey,
		NodeName:       stage.NodeName,
		Prompt:         PrependMemoryRulesToPrompt(s.db, req.ProjectUID, prompt),
		SystemPrompt:   sysPrompt,
		WorkDir:        fallback(run.WorktreePath, run.RepoPath),
		Provider:       referee.Provider,
		Model:          referee.Model,
		BaseURL:        referee.BaseURL,
		APIKeyEnv:      referee.APIKeyEnv,
		ReadOnly:       true,
		PermissionMode: executor.PermissionReview,
		DryRun:         run.DryRun,
		Attempt:        1,
	}

	var outBuf strings.Builder
	var promptTokens, completionTokens int
	var observedModel string
	start := time.Now()
	execErr := execImpl.Execute(ctx, execReq, func(ev executor.StreamEvent) {
		switch ev.Type {
		case "text":
			outBuf.WriteString(ev.Content)
		case "model":
			if m := strings.TrimSpace(ev.Content); m != "" {
				observedModel = m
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
	finished := time.Now().UTC()
	durMs := time.Since(start).Milliseconds()

	if execErr != nil {
		if errors.Is(ctx.Err(), context.Canceled) {
			_ = s.db.Model(&stage).Updates(map[string]any{"status": "CANCELLED", "finished_at": &finished, "duration_ms": durMs}).Error
			return nil, ctx.Err()
		}
		_ = s.db.Model(&stage).Updates(map[string]any{
			"status":            "FAILED",
			"error_msg":         execErr.Error(),
			"prompt_tokens":     promptTokens,
			"completion_tokens": completionTokens,
			"duration_ms":       durMs,
			"finished_at":       &finished,
		}).Error
		return nil, execErr
	}

	rawText := strings.TrimSpace(outBuf.String())
	upd := map[string]any{
		"status":            "COMPLETED",
		"output_summary":    rawText,
		"prompt_tokens":     promptTokens,
		"completion_tokens": completionTokens,
		"duration_ms":       durMs,
		"finished_at":       &finished,
	}
	if observedModel != "" {
		upd["model"] = observedModel
	}
	_ = s.db.Model(&stage).Updates(upd).Error

	dec, parseErr := parseRefereeDecisionJSON(rawText, members)
	if parseErr != nil {
		return nil, fmt.Errorf("裁判未返回可解析的 JSON 决策: %v（原始输出：%s）", parseErr, truncateRunes(rawText, 160))
	}
	return dec, nil
}

func (s *WorkflowService) executeAutonomousWorkerTurn(
	ctx context.Context,
	run *domain.WorkflowRun,
	req *domain.Requirement,
	bot *domain.BotAgent,
	turnKey string,
	instruction string,
	allowWrite bool,
) error {
	execImpl, err := s.registry.Resolve(bot.ExecutorKind, run.DryRun)
	if err != nil {
		return err
	}

	now := time.Now().UTC()
	modeTag := "可写开发"
	if !allowWrite {
		modeTag = "只读审查"
	}
	stageName := fmt.Sprintf("第 %d 轮 · %s（%s）", run.CurrentTurn, bot.Name, modeTag)
	stage := domain.StageExecution{
		UID:          "stg_" + uuid.NewString()[:8],
		RunUID:       run.UID,
		NodeKey:      turnKey,
		NodeName:     stageName,
		NodeType:     "ai",
		RoleKey:      bot.RoleKey,
		BotUID:       bot.UID,
		BotName:      bot.Name,
		ExecutorKind: bot.ExecutorKind,
		Provider:     bot.Provider,
		Model:        bot.Model,
		Status:       "RUNNING",
		Attempt:      1,
		InputPrompt:  instruction,
		StartedAt:    &now,
	}
	_ = s.db.Create(&stage).Error

	workerPrompt := s.buildAutonomousWorkerPrompt(run, req, bot, instruction, allowWrite)
	mcpConfigPath := s.writeBotMCPConfig(bot)
	if mcpConfigPath != "" {
		defer os.Remove(mcpConfigPath)
	}

	permMode := executor.PermissionAuto
	if !allowWrite {
		permMode = executor.PermissionReview
	}

	execReq := executor.ExecutionRequest{
		RunUID:         run.UID,
		StageUID:       stage.UID,
		NodeKey:        turnKey,
		NodeName:       stageName,
		Prompt:         PrependMemoryRulesToPrompt(s.db, req.ProjectUID, workerPrompt),
		SystemPrompt:   composeBotSystemPromptForProject(s.db, bot, req.ProjectUID),
		WorkDir:        fallback(run.WorktreePath, run.RepoPath),
		Provider:       bot.Provider,
		Model:          bot.Model,
		BaseURL:        bot.BaseURL,
		APIKeyEnv:      bot.APIKeyEnv,
		MCPConfigPath:  mcpConfigPath,
		ReadOnly:       !allowWrite,
		PermissionMode: permMode,
		DryRun:         run.DryRun,
		Attempt:        1,
	}

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  turnKey,
		Type:     "stage_status",
		Content:  fmt.Sprintf("开始执行 %s", stageName),
		Meta: map[string]any{
			"stageStatus":  "RUNNING",
			"stageName":    stageName,
			"botUid":       bot.UID,
			"botName":      bot.Name,
			"roleKey":      bot.RoleKey,
			"executorKind": string(bot.ExecutorKind),
		},
	})

	var textBuf, logBuf strings.Builder
	var promptTokens, completionTokens int
	var observedModel string
	trace := NewTraceCollector()
	start := time.Now()

	execErr := execImpl.Execute(ctx, execReq, func(ev executor.StreamEvent) {
		trace.Observe(ev)
		switch ev.Type {
		case "model":
			if m := strings.TrimSpace(ev.Content); m != "" {
				observedModel = m
			}
		case "text":
			textBuf.WriteString(ev.Content)
			logBuf.WriteString(ev.Content)
		case "thinking", "tool_call", "tool_result":
			logBuf.WriteString("[" + ev.Type + "] " + ev.Content + "\n")
		case "usage":
			if pt, ok := ev.Meta["promptTokens"].(int); ok {
				promptTokens = pt
			}
			if ct, ok := ev.Meta["completionTokens"].(int); ok {
				completionTokens = ct
			}
		}
		s.broker.Publish(run.UID, RunEvent{
			StageUID: stage.UID,
			NodeKey:  turnKey,
			Type:     ev.Type,
			Content:  ev.Content,
			Meta:     ev.Meta,
		})
	})

	finished := time.Now().UTC()
	durMs := time.Since(start).Milliseconds()
	toolSteps, thinkingText := trace.Finalize(execErr != nil)
	outputText := strings.TrimSpace(textBuf.String())

	if execErr != nil {
		status := "FAILED"
		if errors.Is(ctx.Err(), context.Canceled) {
			status = "CANCELLED"
		}
		_ = s.db.Model(&stage).Updates(map[string]any{
			"status":            status,
			"output_summary":    outputText,
			"logs_text":         logBuf.String(),
			"error_msg":         execErr.Error(),
			"prompt_tokens":     promptTokens,
			"completion_tokens": completionTokens,
			"duration_ms":       durMs,
			"finished_at":       &finished,
		}).Error
		if status == "CANCELLED" && outputText != "" {
			_, _ = s.AppendGroupMessage(GroupMessageInput{
				RequirementUID: req.UID,
				RunUID:         run.UID,
				StageUID:       stage.UID,
				NodeKey:        turnKey,
				MsgKind:        "text",
				SenderType:     "agent",
				SenderName:     bot.Name,
				RoleKey:        bot.RoleKey,
				BotUID:         bot.UID,
				ExecutorKind:   string(bot.ExecutorKind),
				Content:        outputText + "\n\n_(本轮自治已暂停，以上为已生成内容)_",
				Meta: map[string]any{
					"stageName":        stageName,
					"status":           "CANCELLED",
					"thinking":         thinkingText,
					"toolSteps":        toolSteps,
					"promptTokens":     promptTokens,
					"completionTokens": completionTokens,
					"durationMs":       durMs,
				},
			})
		}
		return execErr
	}

	if outputText == "" {
		outputText = fallback(strings.TrimSpace(logBuf.String()), fmt.Sprintf("已完成「%s」", stageName))
	}
	doneUpd := map[string]any{
		"status":            "COMPLETED",
		"output_summary":    outputText,
		"logs_text":         logBuf.String(),
		"prompt_tokens":     promptTokens,
		"completion_tokens": completionTokens,
		"duration_ms":       durMs,
		"finished_at":       &finished,
	}
	if observedModel != "" {
		doneUpd["model"] = observedModel
	}
	_ = s.db.Model(&stage).Updates(doneUpd).Error

	// Capture live Worktree Diff whenever a write-enabled turn completes
	if allowWrite && run.WorktreePath != "" {
		_, _ = s.captureAndStoreDiff(ctx, run, stage.UID)
	}

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		StageUID:       stage.UID,
		NodeKey:        turnKey,
		MsgKind:        "text",
		SenderType:     "agent",
		SenderName:     bot.Name,
		RoleKey:        bot.RoleKey,
		BotUID:         bot.UID,
		ExecutorKind:   string(bot.ExecutorKind),
		Content:        outputText,
		Meta: map[string]any{
			"stageName":        stageName,
			"turn":             run.CurrentTurn,
			"allowWrite":       allowWrite,
			"status":           "COMPLETED",
			"model":            fallback(observedModel, bot.Model),
			"provider":         bot.Provider,
			"thinking":         thinkingText,
			"toolSteps":        toolSteps,
			"promptTokens":     promptTokens,
			"completionTokens": completionTokens,
			"durationMs":       durMs,
		},
	})

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  turnKey,
		Type:     "stage_status",
		Content:  fmt.Sprintf("完成 %s", stageName),
		Meta: map[string]any{
			"stageStatus":      "COMPLETED",
			"stageName":        stageName,
			"promptTokens":     promptTokens,
			"completionTokens": completionTokens,
			"durationMs":       durMs,
		},
	})
	return nil
}

func (s *WorkflowService) enterAutonomousHumanReview(
	ctx context.Context,
	run *domain.WorkflowRun,
	req *domain.Requirement,
	referee *domain.BotAgent,
	dec *RefereeDecision,
) {
	now := time.Now().UTC()
	summary := fallback(strings.TrimSpace(dec.Summary), fallback(strings.TrimSpace(dec.Reason), "裁判评估全部目标与审查项均已通过，请人工审阅确认。"))

	stage := domain.StageExecution{
		UID:           "stg_" + uuid.NewString()[:8],
		RunUID:        run.UID,
		NodeKey:       "autonomous_finish",
		NodeName:      "自治完工 · 人工审阅确认",
		NodeType:      "human_gate",
		BotUID:        referee.UID,
		BotName:       referee.Name,
		Status:        "WAITING_APPROVAL",
		Attempt:       1,
		OutputSummary: summary,
		StartedAt:     &now,
	}
	var diffArt *domain.Artifact
	if run.WorktreePath != "" {
		diffArt, _ = s.captureAndStoreDiff(ctx, run, stage.UID)
	}
	_ = s.db.Create(&stage).Error

	// Persist final Markdown summary artifact
	summaryArt := domain.Artifact{
		UID:            "art_" + uuid.NewString()[:8],
		RunUID:         run.UID,
		StageUID:       stage.UID,
		RequirementUID: req.UID,
		SpaceUID:       run.SpaceUID,
		Scope:          run.Scope,
		Kind:           "SUMMARY",
		Title:          fmt.Sprintf("裁判自治交付总结（共 %d 轮）", run.CurrentTurn),
		Content:        summary,
	}
	_ = s.db.Create(&summaryArt).Error

	_ = s.db.Model(run).Updates(map[string]any{
		"status":           "WAITING_APPROVAL",
		"current_node_key": "autonomous_finish",
	}).Error
	_ = s.db.Model(req).Update("status", "WAITING_REVIEW").Error

	meta := map[string]any{
		"gateType":     "autonomous_finish",
		"nodeName":     "自治完工 · 人工确认",
		"isFinalGate":  true,
		"diffReview":   diffArt != nil,
		"branchName":   run.BranchName,
		"summary":      summary,
		"turnsUsed":    run.CurrentTurn,
		"refereeName":  referee.Name,
		"summaryArtId": summaryArt.UID,
	}
	if diffArt != nil {
		meta["diffArtifactUid"] = diffArt.UID
		meta["diffTitle"] = diffArt.Title
	}

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		StageUID:       stage.UID,
		NodeKey:        "autonomous_finish",
		MsgKind:        "gate_card",
		SenderType:     "system",
		SenderName:     referee.Name + "（裁判）",
		Content:        summary,
		Meta:           meta,
	})

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  "autonomous_finish",
		Type:     "gate_waiting",
		Content:  "裁判宣布自治完工，等待人工确认",
		Meta: map[string]any{
			"runStatus": "WAITING_APPROVAL",
			"gateType":  "autonomous_finish",
		},
	})
	s.notifier.DispatchAsync(notify.EventPayload{
		EventType:        "gate_waiting",
		RequirementCode:  req.Code,
		RequirementTitle: req.Title,
		RunUID:           run.UID,
		BranchName:       run.BranchName,
		Status:           "WAITING_APPROVAL",
		Summary:          summary,
	})
}

func (s *WorkflowService) pauseAutonomousWithCard(run *domain.WorkflowRun, req *domain.Requirement, gateType, headline, detail string) {
	_ = s.db.Model(run).Update("status", "PAUSED").Error
	_ = s.db.Model(req).Update("status", "IN_PROGRESS").Error

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		NodeKey:        "referee",
		MsgKind:        "gate_card",
		SenderType:     "system",
		SenderName:     "裁判自治引擎",
		Content:        headline,
		Meta: map[string]any{
			"gateType":    gateType,
			"headline":    headline,
			"detail":      detail,
			"currentTurn": run.CurrentTurn,
			"maxTurns":    run.MaxTurns,
		},
	})
	s.broker.Publish(run.UID, RunEvent{
		NodeKey: "referee",
		Type:    "stage_status",
		Content: headline,
		Meta: map[string]any{
			"runStatus":   "PAUSED",
			"gateType":    gateType,
			"currentTurn": run.CurrentTurn,
			"maxTurns":    run.MaxTurns,
		},
	})
}

func buildRefereeSystemPrompt(referee *domain.BotAgent) string {
	var b strings.Builder
	b.WriteString("你是 FlowDeck 多 Agent 需求群聊的【裁判 / 调度官（Referee）】。\n")
	b.WriteString("你的核心职责：\n")
	b.WriteString("1. 你自己不直接修改代码，而是根据需求目标、真实代码改动（git diff）与群聊最新进展，每轮决策下一步应该指派哪一位群成员 Bot 干什么。\n")
	b.WriteString("2. 典型的工程闭环：先指派开发 Bot 写代码/跑测试（allowWrite=true）→ 检测到代码改动后指派审查 Bot 做独立 Code Review（allowWrite=false）→ 若审查发现问题则打回开发 Bot 修复（allowWrite=true）→ 复审通过且验证无误后输出 finish 交由人工最终确认。\n")
	b.WriteString("3. 如果人类用户在群聊中发出了最新指示或纠偏意见，必须最高优先级遵守。\n")
	b.WriteString("4. 如果需求存在明显歧义、需要人工提供密钥/外部确认、或多次返工仍卡住，选择 ask_human 暂停并提出清晰问题。\n")
	b.WriteString("5. 严禁输出多余的寒暄，必须且只能输出一个合法的 JSON 对象（可用 ```json 包裹），字段如下：\n")
	b.WriteString("{\n")
	b.WriteString(`  "action": "dispatch" | "ask_human" | "finish",` + "\n")
	b.WriteString(`  "reason": "1-2句中文说明你的判断依据",` + "\n")
	b.WriteString(`  "targetBotUid": "当 action=dispatch 时填写成员列表中的准确 botUid",` + "\n")
	b.WriteString(`  "instruction": "当 action=dispatch 时给目标 Bot 的具体、可执行、可验收任务指令",` + "\n")
	b.WriteString(`  "allowWrite": true,` + "\n")
	b.WriteString(`  "question": "当 action=ask_human 时需要人类回答的问题",` + "\n")
	b.WriteString(`  "summary": "当 action=finish 时给人工审阅看的完整中文交付总结（改动点、审查结论、测试情况）"` + "\n")
	b.WriteString("}\n")
	if referee != nil && strings.TrimSpace(referee.SystemPrompt) != "" {
		b.WriteString("\n补充角色背景：\n" + strings.TrimSpace(referee.SystemPrompt))
	}
	return b.String()
}

func (s *WorkflowService) buildRefereePrompt(
	run *domain.WorkflowRun,
	req *domain.Requirement,
	referee *domain.BotAgent,
	members []domain.BotAgent,
	extraFeedback string,
) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("## 需求目标（%s）\n标题：%s\n", req.Code, req.Title))
	if strings.TrimSpace(req.Description) != "" {
		b.WriteString("需求描述：\n" + strings.TrimSpace(req.Description) + "\n")
	}
	if strings.TrimSpace(run.AutonomousGoal) != "" {
		b.WriteString("附加自治目标：\n" + strings.TrimSpace(run.AutonomousGoal) + "\n")
	}
	b.WriteString(fmt.Sprintf("\n## 轮次预算\n当前已完成 %d / %d 轮（接下来是第 %d 轮决策）。\n", run.CurrentTurn, run.MaxTurns, run.CurrentTurn+1))

	b.WriteString("\n## 可调度的群成员 Bot 名册（请严格使用下方 botUid）\n")
	for _, m := range members {
		b.WriteString(fmt.Sprintf("- botUid=`%s` | 名称=%s | 角色=%s | 引擎=%s/%s | 说明=%s\n",
			m.UID, m.Name, m.RoleKey, m.ExecutorKind, m.Provider, fallback(strings.TrimSpace(m.Description), "通用研发 Bot")))
	}

	if run.WorktreePath != "" {
		if snap := collectWorktreeEvidence(run.WorktreePath); snap != "" {
			b.WriteString("\n## 真实代码仓状态（Worktree 客观证据）\n" + snap + "\n")
		}
	}

	var msgs []domain.RequirementMessage
	_ = s.db.Where("requirement_uid = ?", req.UID).Order("id DESC").Limit(16).Find(&msgs).Error
	if len(msgs) > 0 {
		b.WriteString("\n## 近期群聊与执行记录（按时间正序）\n")
		for i := len(msgs) - 1; i >= 0; i-- {
			m := msgs[i]
			tag := m.SenderType
			if m.MsgKind == "referee_decision" {
				tag = "referee"
			}
			body := truncateRunes(strings.TrimSpace(m.Content), 1000)
			if body == "" {
				continue
			}
			b.WriteString(fmt.Sprintf("- [%s · %s]: %s\n", tag, m.SenderName, body))
		}
	}

	if strings.TrimSpace(extraFeedback) != "" {
		b.WriteString("\n## 最新高优先级提示\n" + strings.TrimSpace(extraFeedback) + "\n")
	}

	b.WriteString("\n请基于以上信息输出你的 JSON 决策：")
	return b.String()
}

func (s *WorkflowService) buildAutonomousWorkerPrompt(
	run *domain.WorkflowRun,
	req *domain.Requirement,
	bot *domain.BotAgent,
	instruction string,
	allowWrite bool,
) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("## 需求背景（%s：%s）\n", req.Code, req.Title))
	if strings.TrimSpace(req.Description) != "" {
		b.WriteString(strings.TrimSpace(req.Description) + "\n\n")
	}
	b.WriteString(fmt.Sprintf("## 本轮裁判指派给你的任务（第 %d 轮）\n", run.CurrentTurn))
	b.WriteString(instruction + "\n\n")
	if allowWrite {
		b.WriteString("【执行权限】本轮允许你在当前 Worktree 中直接修改代码并运行构建/测试验证，完成后清晰汇报改动文件与验证结果。\n")
	} else {
		b.WriteString("【执行权限】本轮为只读审查/分析模式，请勿修改代码文件。请直接基于真实代码与 Diff 给出明确结论（通过 / 需修改及具体问题清单）。\n")
	}

	if run.WorktreePath != "" {
		if snap := collectWorktreeEvidence(run.WorktreePath); snap != "" {
			b.WriteString("\n## 当前 Worktree 变更概览\n" + snap + "\n")
		}
	}

	var msgs []domain.RequirementMessage
	_ = s.db.Where("requirement_uid = ? AND msg_kind IN ?", req.UID, []string{"text", "referee_decision"}).Order("id DESC").Limit(8).Find(&msgs).Error
	if len(msgs) > 0 {
		b.WriteString("\n## 近期群聊上下文\n")
		for i := len(msgs) - 1; i >= 0; i-- {
			m := msgs[i]
			b.WriteString(fmt.Sprintf("- [%s]: %s\n", m.SenderName, truncateRunes(strings.TrimSpace(m.Content), 700)))
		}
	}
	return b.String()
}

func collectWorktreeEvidence(worktreePath string) string {
	if strings.TrimSpace(worktreePath) == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var parts []string
	if out, err := exec.CommandContext(ctx, "git", "-C", worktreePath, "status", "--short").Output(); err == nil {
		s := strings.TrimSpace(string(out))
		if s == "" {
			parts = append(parts, "git status: (工作区暂无未提交改动)")
		} else {
			parts = append(parts, "git status:\n"+truncateRunes(s, 1200))
		}
	}
	if out, err := exec.CommandContext(ctx, "git", "-C", worktreePath, "diff", "--stat").Output(); err == nil {
		if s := strings.TrimSpace(string(out)); s != "" {
			parts = append(parts, "git diff --stat:\n"+truncateRunes(s, 1200))
		}
	}
	return strings.Join(parts, "\n\n")
}

func parseRefereeDecisionJSON(raw string, members []domain.BotAgent) (*RefereeDecision, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, fmt.Errorf("empty referee response")
	}

	// 1. Try direct JSON or fenced ```json block or first balanced {...}
	candidates := []string{trimmed}
	if idx := strings.Index(trimmed, "```"); idx >= 0 {
		rest := trimmed[idx+3:]
		if nl := strings.Index(rest, "\n"); nl >= 0 {
			rest = rest[nl+1:]
		}
		if end := strings.Index(rest, "```"); end >= 0 {
			candidates = append([]string{strings.TrimSpace(rest[:end])}, candidates...)
		}
	}
	if start := strings.Index(trimmed, "{"); start >= 0 {
		if end := strings.LastIndex(trimmed, "}"); end > start {
			candidates = append(candidates, strings.TrimSpace(trimmed[start:end+1]))
		}
	}

	for _, cand := range candidates {
		var dec RefereeDecision
		if err := json.Unmarshal([]byte(cand), &dec); err == nil && strings.TrimSpace(dec.Action) != "" {
			return &dec, nil
		}
	}

	// 2. Fallback: if the referee wrote plain Chinese prose mentioning finish or a member bot
	low := strings.ToLower(trimmed)
	if strings.Contains(low, "finish") || strings.Contains(trimmed, "全部通过") || strings.Contains(trimmed, "可以完工") {
		return &RefereeDecision{
			Action:  "finish",
			Reason:  "裁判判断任务已达成目标",
			Summary: trimmed,
		}, nil
	}
	for _, m := range members {
		if strings.Contains(trimmed, m.Name) || strings.Contains(trimmed, m.UID) {
			return &RefereeDecision{
				Action:       "dispatch",
				Reason:       truncateRunes(trimmed, 120),
				TargetBotUID: m.UID,
				Instruction:  trimmed,
			}, nil
		}
	}
	return nil, fmt.Errorf("no valid JSON decision block found")
}

func matchMemberBot(members []domain.BotAgent, token string) (domain.BotAgent, bool) {
	t := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(token), "@"))
	if t == "" {
		return domain.BotAgent{}, false
	}
	for _, m := range members {
		if strings.EqualFold(m.UID, t) || strings.EqualFold(m.Name, t) || strings.EqualFold(m.RoleKey, t) {
			return m, true
		}
	}
	for _, m := range members {
		if strings.Contains(strings.ToLower(m.Name), t) || strings.Contains(t, strings.ToLower(m.Name)) {
			return m, true
		}
	}
	return domain.BotAgent{}, false
}

func isLikelyReadOnlyInstruction(bot domain.BotAgent, instr string) bool {
	low := strings.ToLower(instr + " " + bot.RoleKey + " " + bot.Name)
	if strings.Contains(low, "修复") || strings.Contains(low, "修改") || strings.Contains(low, "实现") || strings.Contains(low, "编写") || strings.Contains(low, "implement") || strings.Contains(low, "fix") {
		return false
	}
	return strings.Contains(low, "review") || strings.Contains(low, "审查") || strings.Contains(low, "评审") || strings.Contains(low, "只读")
}

// isRunawayBounceLoop returns true if the last 6 dispatches bounced strictly between 1-2 bots without terminating.
func isRunawayBounceLoop(targets []string) bool {
	if len(targets) < 6 {
		return false
	}
	tail := targets[len(targets)-6:]
	uniq := map[string]struct{}{}
	for _, id := range tail {
		uniq[id] = struct{}{}
	}
	// 6 consecutive turns oscillating only between 2 bots (e.g. A-B-A-B-A-B) or 4 identical in a row
	if len(uniq) == 1 {
		return true
	}
	if len(uniq) == 2 && tail[0] == tail[2] && tail[2] == tail[4] && tail[1] == tail[3] && tail[3] == tail[5] {
		return true
	}
	return false
}

func dedupeStrings(in []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v == "" {
			continue
		}
		if _, ok := seen[v]; ok {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	return out
}

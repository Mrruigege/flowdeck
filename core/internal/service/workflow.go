package service

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/Mrruigege/flowdeck/core/internal/notify"
	"github.com/Mrruigege/flowdeck/core/internal/worktree"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type GraphNode struct {
	Key          string      `json:"key"`
	Name         string      `json:"name"`
	Type         string      `json:"type"` // ai | auto_gate | human_gate | parallel
	TaskKind     string      `json:"taskKind,omitempty"`    // design | implement | review | test | custom
	StagePrompt  string      `json:"stagePrompt,omitempty"` // Explicit per-stage SOP & deliverable instructions
	AllowWrite   *bool       `json:"allowWrite,omitempty"`  // nil => inferred from taskKind (design/review=false, implement/test=true)
	Role         string      `json:"role,omitempty"`
	BotUID       string      `json:"botUid,omitempty"`
	ArtifactKind string      `json:"artifactKind,omitempty"`
	CaptureDiff  bool        `json:"captureDiff,omitempty"`
	Cmd          string      `json:"cmd,omitempty"`
	MaxRetries   int         `json:"maxRetries,omitempty"`
	RetryTarget  string      `json:"retryTarget,omitempty"`
	DiffReview   bool        `json:"diffReview,omitempty"`
	RejectTarget string      `json:"rejectTarget,omitempty"`
	Branches     []GraphNode `json:"branches,omitempty"`
}

type GraphSpec struct {
	Nodes []GraphNode `json:"nodes"`
}

type StartRunInput struct {
	RequirementUID   string            `json:"requirementUid"`
	TemplateUID      string            `json:"templateUid"`
	RepoPath         string            `json:"repoPath"`
	DryRun           bool              `json:"dryRun"`
	NodeBotOverrides map[string]string `json:"nodeBotOverrides,omitempty"`
}

type RunDetail struct {
	Run         domain.WorkflowRun      `json:"run"`
	Requirement domain.Requirement      `json:"requirement"`
	Template    domain.WorkflowTemplate `json:"template"`
	Stages      []domain.StageExecution `json:"stages"`
	Artifacts   []domain.Artifact       `json:"artifacts"`
	Comments    []domain.DiffComment    `json:"comments"`
}

type stageOutcome struct {
	err         error
	retryTarget string
	retryReason string
}

type WorkflowService struct {
	db                 *gorm.DB
	dataDir            string
	localGatewayRPCURL string
	registry           *executor.Registry
	wtMgr              *worktree.Manager
	broker             *EventBroker
	notifier           *notify.Dispatcher

	bgWG             sync.WaitGroup
	activeMentionsMu sync.RWMutex
	activeMentions   map[string]*ActiveMentionStream
}

func NewWorkflowService(db *gorm.DB, dataDir string, reg *executor.Registry, broker *EventBroker) *WorkflowService {
	if reg == nil {
		reg = executor.NewRegistry()
	}
	if broker == nil {
		broker = NewEventBroker()
	}
	return &WorkflowService{
		db:                 db,
		dataDir:            dataDir,
		localGatewayRPCURL: mcp.ResolveLocalGatewayRPCURL(os.Getenv("FLOWDECK_ADDR")),
		registry:           reg,
		wtMgr:              worktree.NewManager(dataDir),
		broker:             broker,
		notifier:           notify.NewDispatcher(db, nil),
		activeMentions:     make(map[string]*ActiveMentionStream),
	}
}

func (s *WorkflowService) SetLocalGatewayRPCURL(rpcURL string) {
	if strings.TrimSpace(rpcURL) != "" {
		s.localGatewayRPCURL = strings.TrimSpace(rpcURL)
	}
}

func (s *WorkflowService) writeBotMCPConfig(bot *domain.BotAgent) string {
	if bot == nil {
		return ""
	}
	var servers []domain.MCPServer
	if strings.TrimSpace(bot.MCPServerUIDsCSV) != "" {
		var uids []string
		for _, p := range strings.Split(bot.MCPServerUIDsCSV, ",") {
			if v := strings.TrimSpace(p); v != "" {
				uids = append(uids, v)
			}
		}
		if len(uids) > 0 {
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&servers).Error
		}
	}
	var httpTools []domain.MCPTool
	if strings.TrimSpace(bot.MCPToolUIDsCSV) != "" {
		var uids []string
		for _, p := range strings.Split(bot.MCPToolUIDsCSV, ",") {
			if v := strings.TrimSpace(p); v != "" {
				uids = append(uids, v)
			}
		}
		if len(uids) > 0 {
			_ = s.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&httpTools).Error
		}
	}
	if len(servers) == 0 && len(httpTools) == 0 {
		return ""
	}
	cfgPath, cfgErr := mcp.WriteTempBotMCPConfig(servers, s.localGatewayRPCURL, httpTools)
	if cfgErr != nil {
		return ""
	}
	return cfgPath
}

func (s *WorkflowService) Notifier() *notify.Dispatcher {
	return s.notifier
}

func (s *WorkflowService) Broker() *EventBroker {
	return s.broker
}

func (s *WorkflowService) Registry() *executor.Registry {
	return s.registry
}

// WaitIdle waits for any background workflow goroutines (useful in tests & graceful shutdown).
func (s *WorkflowService) WaitIdle() {
	s.bgWG.Wait()
}

func (s *WorkflowService) StartRun(ctx context.Context, in StartRunInput) (*domain.WorkflowRun, error) {
	var req domain.Requirement
	if err := s.db.Where("uid = ?", in.RequirementUID).First(&req).Error; err != nil {
		return nil, fmt.Errorf("requirement not found: %w", err)
	}

	var tpl domain.WorkflowTemplate
	if strings.TrimSpace(in.TemplateUID) != "" {
		if err := s.db.Where("uid = ?", in.TemplateUID).First(&tpl).Error; err != nil {
			return nil, fmt.Errorf("workflow template not found: %w", err)
		}
	} else {
		if err := s.db.Where("uid = ?", "wft_mvp_3stage").First(&tpl).Error; err != nil {
			if err2 := s.db.Order("id ASC").First(&tpl).Error; err2 != nil {
				return nil, fmt.Errorf("no workflow template available")
			}
		}
	}

	graph, err := parseGraph(tpl.GraphJSON)
	if err != nil {
		return nil, err
	}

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
	if repoPath != "" {
		ws, wtErr := s.wtMgr.Create(ctx, repoPath, runUID)
		if wtErr != nil {
			return nil, fmt.Errorf("setup git worktree: %w", wtErr)
		}
		repoPath = ws.RepoRoot
		wtPath = ws.WorktreePath
		branchName = ws.BranchName
		baseCommit = ws.BaseCommit
	} else if in.DryRun {
		sandboxRepo, sbErr := s.initSandboxRepo(ctx, runUID, req.Code, req.Title)
		if sbErr == nil {
			if ws, wtErr := s.wtMgr.Create(ctx, sandboxRepo, runUID); wtErr == nil {
				repoPath = ws.RepoRoot
				wtPath = ws.WorktreePath
				branchName = ws.BranchName
				baseCommit = ws.BaseCommit
			}
		}
	}

	overridesJSON := ""
	if len(in.NodeBotOverrides) > 0 {
		if b, mErr := json.Marshal(in.NodeBotOverrides); mErr == nil {
			overridesJSON = string(b)
		}
	}

	now := time.Now().UTC()
	run := domain.WorkflowRun{
		UID:                  runUID,
		RequirementUID:       req.UID,
		TemplateUID:          tpl.UID,
		SpaceUID:             req.SpaceUID,
		Scope:                req.Scope,
		Status:               "RUNNING",
		CurrentNodeKey:       graph.Nodes[0].Key,
		RepoPath:             repoPath,
		WorktreePath:         wtPath,
		BranchName:           branchName,
		BaseCommit:           baseCommit,
		NodeBotOverridesJSON: overridesJSON,
		DryRun:               in.DryRun,
		StartedAt:            now,
	}
	if err := s.db.Create(&run).Error; err != nil {
		return nil, err
	}
	_ = s.db.Model(&req).Updates(map[string]any{
		"status":    "RUNNING",
		"repo_path": repoPath,
	}).Error

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		NodeKey:        run.CurrentNodeKey,
		MsgKind:        "stage_event",
		SenderType:     "system",
		SenderName:     "流程引擎",
		Content:        fmt.Sprintf("已启动流程「%s」（共 %d 个节点%s）", tpl.Name, len(graph.Nodes), func() string {
			if run.BranchName != "" {
				return " · 分支 " + run.BranchName
			}
			return ""
		}()),
		Meta: map[string]any{
			"templateUid":  tpl.UID,
			"templateName": tpl.Name,
			"branchName":   run.BranchName,
			"dryRun":       run.DryRun,
		},
	})

	s.broker.Publish(run.UID, RunEvent{
		Type:    "stage_status",
		NodeKey: run.CurrentNodeKey,
		Content: fmt.Sprintf("启动流水线「%s」（DryRun=%v, Branch=%s）", tpl.Name, run.DryRun, fallback(run.BranchName, "none")),
		Meta: map[string]any{
			"runStatus":  run.Status,
			"branchName": run.BranchName,
			"worktree":   run.WorktreePath,
		},
	})

	s.bgWG.Add(1)
	go func(id string) {
		defer s.bgWG.Done()
		s.executeFrom(context.Background(), id, 0, "")
	}(run.UID)

	return &run, nil
}

func (s *WorkflowService) executeFrom(ctx context.Context, runUID string, startIdx int, feedback string) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return
	}
	var req domain.Requirement
	if err := s.db.Where("uid = ?", run.RequirementUID).First(&req).Error; err != nil {
		return
	}
	var tpl domain.WorkflowTemplate
	if err := s.db.Where("uid = ?", run.TemplateUID).First(&tpl).Error; err != nil {
		return
	}
	graph, err := parseGraph(tpl.GraphJSON)
	if err != nil {
		s.failRun(&run, &req, err.Error())
		return
	}

	idx := startIdx
	for idx < len(graph.Nodes) {
		node := graph.Nodes[idx]
		nodeName := fallback(node.Name, node.Key)
		_ = s.db.Model(&run).Update("current_node_key", node.Key).Error

		switch node.Type {
		case "human_gate":
			var prevAttempts int64
			s.db.Model(&domain.StageExecution{}).Where("run_uid = ? AND node_key = ?", run.UID, node.Key).Count(&prevAttempts)
			attempt := int(prevAttempts) + 1
			now := time.Now().UTC()
			stage := domain.StageExecution{
				UID:           "stg_" + uuid.NewString()[:8],
				RunUID:        run.UID,
				NodeKey:       node.Key,
				NodeName:      nodeName,
				NodeType:      node.Type,
				Status:        "WAITING_APPROVAL",
				Attempt:       attempt,
				OutputSummary: "等待人工审阅 Git Diff 与行内批注审批",
				StartedAt:     &now,
			}
			var diffArt *domain.Artifact
			if run.WorktreePath != "" {
				diffArt, _ = s.captureAndStoreDiff(ctx, &run, stage.UID)
			}
			_ = s.db.Create(&stage).Error

			_ = s.db.Model(&run).Updates(map[string]any{
				"status":           "WAITING_APPROVAL",
				"current_node_key": node.Key,
			}).Error
			_ = s.db.Model(&req).Update("status", "WAITING_REVIEW").Error

			isFinalGate := idx >= len(graph.Nodes)-1
			nextStageName := ""
			if !isFinalGate {
				nextStageName = fallback(graph.Nodes[idx+1].Name, graph.Nodes[idx+1].Key)
			}
			resolvedRejectTarget := strings.TrimSpace(node.RejectTarget)
			if resolvedRejectTarget == "" && idx > 0 {
				resolvedRejectTarget = graph.Nodes[idx-1].Key
			}
			rejectTargetName := resolvedRejectTarget
			if rIdx := findNodeIndex(graph.Nodes, resolvedRejectTarget); rIdx >= 0 {
				rejectTargetName = fallback(graph.Nodes[rIdx].Name, graph.Nodes[rIdx].Key)
			}

			gateMeta := map[string]any{
				"stageUid":         stage.UID,
				"stageName":        nodeName,
				"nodeKey":          node.Key,
				"attempt":          attempt,
				"branchName":       run.BranchName,
				"diffReview":       node.DiffReview,
				"isFinalGate":      isFinalGate,
				"nextStageName":    nextStageName,
				"rejectTarget":     resolvedRejectTarget,
				"rejectTargetName": rejectTargetName,
				"gateStatus":       "WAITING_APPROVAL",
			}
			if diffArt != nil {
				gateMeta["diffTitle"] = diffArt.Title
				gateMeta["artifactUid"] = diffArt.UID
			}
			// Attach the latest stage document artifact (e.g. TECH_PLAN / PRD / SUMMARY) so the user can review it directly at the gate.
			var latestDocArt domain.Artifact
			if err := s.db.Where("run_uid = ? AND kind <> ?", run.UID, "GIT_DIFF").Order("id DESC").First(&latestDocArt).Error; err == nil && latestDocArt.UID != "" {
				gateMeta["stageArtifactUid"] = latestDocArt.UID
				gateMeta["stageArtifactTitle"] = latestDocArt.Title
				gateMeta["stageArtifactKind"] = latestDocArt.Kind
				if latestDocArt.FilePath != "" {
					gateMeta["stageArtifactFilePath"] = latestDocArt.FilePath
				}
			}
			gateContent := fmt.Sprintf("阶段「%s」等待人工确认：确认通过后将自动进入下一阶段「%s」，或打回「%s」重新修改。", nodeName, nextStageName, fallback(rejectTargetName, "上一阶段"))
			if isFinalGate {
				gateContent = fmt.Sprintf("最终阶段「%s」已就绪，请审阅产物与代码变更后决定确认完结需求，或打回「%s」继续修改。", nodeName, fallback(rejectTargetName, "上一阶段"))
			}
			_, _ = s.AppendGroupMessage(GroupMessageInput{
				RequirementUID: req.UID,
				RunUID:         run.UID,
				StageUID:       stage.UID,
				NodeKey:        node.Key,
				MsgKind:        "gate_card",
				SenderType:     "system",
				SenderName:     "人工确认卡点",
				Content:        gateContent,
				Meta:           gateMeta,
			})

			s.broker.Publish(run.UID, RunEvent{
				StageUID: stage.UID,
				NodeKey:  node.Key,
				Type:     "gate_waiting",
				Content:  fmt.Sprintf("阶段「%s」已就绪，请审阅 Diff 并执行审批通过或打回修复。", nodeName),
				Meta: map[string]any{
					"stageStatus": "WAITING_APPROVAL",
					"runStatus":   "WAITING_APPROVAL",
					"attempt":     attempt,
				},
			})
			s.notifier.DispatchAsync(notify.EventPayload{
				EventType:        "gate_waiting",
				RequirementCode:  req.Code,
				RequirementTitle: req.Title,
				RunUID:           run.UID,
				BranchName:       run.BranchName,
				Status:           "WAITING_APPROVAL",
				Summary:          fmt.Sprintf("阶段「%s」等待人工审阅 Git Diff", nodeName),
			})
			_ = s.db.Create(&domain.InboxItem{
				UID:      "ibx_" + uuid.NewString()[:8],
				SpaceUID: run.SpaceUID,
				Scope:    run.Scope,
				Category: "APPROVAL",
				Severity: "WARNING",
				Title:    fmt.Sprintf("待审批 [%s] %s", req.Code, req.Title),
				Body:     fmt.Sprintf("阶段「%s」已生成 Git Diff 快照（分支 %s），请审阅并执行通过或打回修复。", nodeName, fallback(run.BranchName, "-")),
				RefType:  "RUN",
				RefUID:   run.UID,
				Status:   "UNREAD",
			}).Error
			return

		case "parallel":
			s.broker.Publish(run.UID, RunEvent{
				NodeKey: node.Key,
				Type:    "stage_status",
				Content: fmt.Sprintf("开始并行 Fan-out 阶段「%s」（共 %d 个分支）", nodeName, len(node.Branches)),
				Meta:    map[string]any{"stageStatus": "RUNNING", "parallelCount": len(node.Branches)},
			})

			outcomes := make([]stageOutcome, len(node.Branches))
			var wg sync.WaitGroup
			for bIdx, branch := range node.Branches {
				wg.Add(1)
				go func(bi int, bn GraphNode) {
					defer wg.Done()
					outcomes[bi] = s.executeSingleNode(ctx, &run, &req, bn, "")
				}(bIdx, branch)
			}
			wg.Wait()

			// Check if any branch triggered an auto-retry loop first, or failed fatally.
			var retryTarget, retryReason string
			var fatalErr error
			for _, oc := range outcomes {
				if oc.retryTarget != "" && retryTarget == "" {
					retryTarget = oc.retryTarget
					retryReason = oc.retryReason
				}
				if oc.err != nil && oc.retryTarget == "" && fatalErr == nil {
					fatalErr = oc.err
				}
			}

			if retryTarget != "" {
				targetIdx := findNodeIndex(graph.Nodes, retryTarget)
				if targetIdx >= 0 && targetIdx < idx {
					s.broker.Publish(run.UID, RunEvent{
						NodeKey: retryTarget,
						Type:    "stage_status",
						Content: fmt.Sprintf("并行分支门禁触发自动重试，回流至阶段「%s」自动修复", retryTarget),
						Meta:    map[string]any{"autoRetry": true, "retryTarget": retryTarget},
					})
					feedback = retryReason
					idx = targetIdx
					continue
				}
			}
			if fatalErr != nil {
				s.failRun(&run, &req, fatalErr.Error())
				return
			}
			s.broker.Publish(run.UID, RunEvent{
				NodeKey: node.Key,
				Type:    "stage_status",
				Content: fmt.Sprintf("并行 Fan-in 阶段「%s」全部 %d 个分支均已完成", nodeName, len(node.Branches)),
				Meta:    map[string]any{"stageStatus": "COMPLETED"},
			})
			idx++

		default:
			oc := s.executeSingleNode(ctx, &run, &req, node, feedback)
			feedback = "" // Consumed by the target node
			if oc.retryTarget != "" {
				targetIdx := findNodeIndex(graph.Nodes, oc.retryTarget)
				if targetIdx >= 0 && targetIdx < idx {
					s.broker.Publish(run.UID, RunEvent{
						NodeKey: oc.retryTarget,
						Type:    "stage_status",
						Content: fmt.Sprintf("自动门禁「%s」未通过，自动携带失败日志打回「%s」修复重跑", nodeName, oc.retryTarget),
						Meta:    map[string]any{"autoRetry": true, "retryTarget": oc.retryTarget},
					})
					feedback = oc.retryReason
					idx = targetIdx
					continue
				}
			}
			if oc.err != nil {
				s.failRun(&run, &req, oc.err.Error())
				return
			}
			idx++
		}
	}

	finished := time.Now().UTC()
	_ = s.db.Model(&run).Updates(map[string]any{
		"status":      "APPROVED",
		"finished_at": &finished,
	}).Error
	_ = s.db.Model(&req).Update("status", "DONE").Error
	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		MsgKind:        "stage_event",
		SenderType:     "system",
		SenderName:     "流程引擎",
		Content:        "🎉 流水线全部阶段已顺利完成！",
		Meta:           map[string]any{"runStatus": "APPROVED"},
	})
	s.autoApplyRunToRepo(ctx, &run, &req)
	s.broker.Publish(run.UID, RunEvent{
		Type:    "done",
		Content: "流水线全部阶段已完成",
		Meta:    map[string]any{"runStatus": "APPROVED"},
	})
	s.notifier.DispatchAsync(notify.EventPayload{
		EventType:        "done",
		RequirementCode:  req.Code,
		RequirementTitle: req.Title,
		RunUID:           run.UID,
		BranchName:       run.BranchName,
		Status:           "APPROVED",
		Summary:          "流水线全部阶段已完成",
	})
}

func (s *WorkflowService) executeSingleNode(
	ctx context.Context,
	run *domain.WorkflowRun,
	req *domain.Requirement,
	node GraphNode,
	feedback string,
) stageOutcome {
	nodeName := fallback(node.Name, node.Key)
	var prevAttempts int64
	s.db.Model(&domain.StageExecution{}).Where("run_uid = ? AND node_key = ?", run.UID, node.Key).Count(&prevAttempts)
	attempt := int(prevAttempts) + 1

	now := time.Now().UTC()
	stage := domain.StageExecution{
		UID:       "stg_" + uuid.NewString()[:8],
		RunUID:    run.UID,
		NodeKey:   node.Key,
		NodeName:  nodeName,
		NodeType:  node.Type,
		RoleKey:   node.Role,
		Status:    "RUNNING",
		Attempt:   attempt,
		StartedAt: &now,
	}

	if node.Type == "auto_gate" {
		_ = s.db.Create(&stage).Error
		s.broker.Publish(run.UID, RunEvent{
			StageUID: stage.UID,
			NodeKey:  node.Key,
			Type:     "stage_status",
			Content:  fmt.Sprintf("开始自动门禁「%s」（Attempt #%d）", nodeName, attempt),
			Meta:     map[string]any{"stageStatus": "RUNNING", "attempt": attempt},
		})
		start := time.Now()
		workDir := fallback(run.WorktreePath, run.RepoPath)
		var logBuf strings.Builder
		out, runErr := executor.RunAutoGate(ctx, node.Cmd, workDir, func(ev executor.StreamEvent) {
			logBuf.WriteString(ev.Content)
			s.broker.Publish(run.UID, RunEvent{
				StageUID: stage.UID,
				NodeKey:  node.Key,
				Type:     ev.Type,
				Content:  ev.Content,
				Meta:     ev.Meta,
			})
		})
		finished := time.Now().UTC()
		durMs := time.Since(start).Milliseconds()

		if runErr != nil {
			_ = s.db.Model(&stage).Updates(map[string]any{
				"status":      "FAILED",
				"logs_text":   logBuf.String(),
				"error_msg":   runErr.Error(),
				"duration_ms": durMs,
				"finished_at": &finished,
			}).Error

			// Auto-retry back to AI stage if configured and retries remain!
			maxRetries := node.MaxRetries
			if maxRetries > 0 && attempt <= maxRetries {
				target := fallback(node.RetryTarget, "implement")
				reason := fmt.Sprintf("【自动门禁失败 — Attempt #%d/%d，请根据报错日志修复】\n命令: %s\n错误: %v\n输出:\n%s",
					attempt, maxRetries+1, node.Cmd, runErr, strings.TrimSpace(out))
				_, _ = s.AppendGroupMessage(GroupMessageInput{
					RequirementUID: req.UID,
					RunUID:         run.UID,
					StageUID:       stage.UID,
					NodeKey:        node.Key,
					MsgKind:        "stage_event",
					SenderType:     "system",
					SenderName:     "自动门禁",
					Content:        fmt.Sprintf("⚠️ 自动门禁「%s」第 %d 次检测未通过（`%s`），已自动携带错误日志打回阶段「%s」修复重跑。", nodeName, attempt, node.Cmd, target),
					Meta:           map[string]any{"autoRetry": true, "retryTarget": target, "cmd": node.Cmd},
				})
				return stageOutcome{
					err:         runErr,
					retryTarget: target,
					retryReason: reason,
				}
			}
			return stageOutcome{err: fmt.Errorf("自动门禁「%s」失败: %v", nodeName, runErr)}
		}

		_ = s.db.Model(&stage).Updates(map[string]any{
			"status":         "COMPLETED",
			"output_summary": out,
			"logs_text":      logBuf.String(),
			"duration_ms":    durMs,
			"finished_at":    &finished,
		}).Error
		gateArtTitle := fmt.Sprintf("%s（Attempt #%d）", nodeName, attempt)
		gateArtContent := fallback(strings.TrimSpace(out), "PASS (no output)")
		gateArtPath := s.writeStageArtifactMarkdown(run, req, &stage, "TEST_REPORT", gateArtTitle, gateArtContent, attempt)
		gateArt := domain.Artifact{
			UID:            "art_" + uuid.NewString()[:8],
			RunUID:         run.UID,
			StageUID:       stage.UID,
			RequirementUID: req.UID,
			SpaceUID:       run.SpaceUID,
			Scope:          run.Scope,
			Kind:           "TEST_REPORT",
			Title:          gateArtTitle,
			Content:        gateArtContent,
			FilePath:       gateArtPath,
		}
		_ = s.db.Create(&gateArt).Error
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: req.UID,
			RunUID:         run.UID,
			StageUID:       stage.UID,
			NodeKey:        node.Key,
			MsgKind:        "stage_event",
			SenderType:     "system",
			SenderName:     "自动门禁",
			Content:        fmt.Sprintf("✅ 自动门禁「%s」检测通过（耗时 %dms · `%s`）", nodeName, durMs, node.Cmd),
			Meta: map[string]any{
				"durationMs":       durMs,
				"cmd":              node.Cmd,
				"artifactUid":      gateArt.UID,
				"artifactTitle":    gateArt.Title,
				"artifactKind":     gateArt.Kind,
				"artifactFilePath": gateArt.FilePath,
			},
		})
		s.broker.Publish(run.UID, RunEvent{
			StageUID: stage.UID,
			NodeKey:  node.Key,
			Type:     "stage_status",
			Content:  fmt.Sprintf("自动门禁「%s」通过（%dms）", nodeName, durMs),
			Meta:     map[string]any{"stageStatus": "COMPLETED", "durationMs": durMs},
		})
		return stageOutcome{}
	}

	// Default: "ai" stage — resolve explicitly overridden bot > template-bound bot > role fallback
	bot := s.resolveBotForNode(run, node)
	if bot != nil {
		stage.BotUID = bot.UID
		stage.BotName = bot.Name
		stage.ExecutorKind = bot.ExecutorKind
		stage.Provider = bot.Provider
		stage.Model = bot.Model
	} else {
		stage.ExecutorKind = domain.ExecutorBuiltinAPI
		stage.Provider = "anthropic"
	}

	prompt := s.buildStagePrompt(run, req, node, feedback)
	stage.InputPrompt = prompt
	_ = s.db.Create(&stage).Error

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  node.Key,
		Type:     "stage_status",
		Content:  fmt.Sprintf("开始阶段「%s」（角色=%s, 执行器=%s, Attempt #%d）", nodeName, fallback(node.Role, "default"), stage.ExecutorKind, attempt),
		Meta: map[string]any{
			"stageStatus":  "RUNNING",
			"executorKind": stage.ExecutorKind,
			"botName":      stage.BotName,
			"attempt":      attempt,
		},
	})

	execImpl, resolveErr := s.registry.Resolve(stage.ExecutorKind, run.DryRun)
	if resolveErr != nil {
		finished := time.Now().UTC()
		_ = s.db.Model(&stage).Updates(map[string]any{
			"status":      "FAILED",
			"error_msg":   resolveErr.Error(),
			"finished_at": &finished,
		}).Error
		return stageOutcome{err: resolveErr}
	}

	env := map[string]string{
		"FLOWDECK_OWNER_USER": req.Assignee,
	}
	if bot != nil && bot.RunnerTag != "" {
		env["FLOWDECK_TARGET_RUNNER_TAG"] = bot.RunnerTag
	}

	stagePolicy := resolveStagePolicy(node)
	execReq := executor.ExecutionRequest{
		RunUID:   run.UID,
		StageUID: stage.UID,
		NodeKey:  node.Key,
		NodeName: nodeName,
		Prompt:   prompt,
		WorkDir:  fallback(run.WorktreePath, run.RepoPath),
		Provider: stage.Provider,
		Model:    stage.Model,
		ReadOnly: !stagePolicy.AllowWrite,
		DryRun:   run.DryRun,
		Attempt:  attempt,
		Env:      env,
	}
	if bot != nil {
		execReq.SystemPrompt = composeBotSystemPromptForProject(s.db, bot, req.ProjectUID)
		execReq.BaseURL = bot.BaseURL
		execReq.APIKeyEnv = bot.APIKeyEnv
		if cfgPath := s.writeBotMCPConfig(bot); cfgPath != "" {
			execReq.MCPConfigPath = cfgPath
			defer os.Remove(cfgPath)
		}
	}

	var textBuf, logBuf strings.Builder
	var promptTokens, completionTokens int
	var observedModel string
	trace := NewTraceCollector()

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  node.Key,
		Type:     "stage_status",
		Content:  fmt.Sprintf("开始执行阶段「%s」", nodeName),
		Meta: map[string]any{
			"stageStatus":  "RUNNING",
			"stageName":    nodeName,
			"botUid":       stage.BotUID,
			"botName":      fallback(stage.BotName, fallback(node.Role, "AI 机器人")),
			"roleKey":      stage.RoleKey,
			"executorKind": string(stage.ExecutorKind),
		},
	})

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
			NodeKey:  node.Key,
			Type:     ev.Type,
			Content:  ev.Content,
			Meta:     ev.Meta,
		})
	})
	finished := time.Now().UTC()
	durMs := time.Since(start).Milliseconds()
	toolSteps, thinkingText := trace.Finalize(execErr != nil)

	if execErr != nil {
		upd := map[string]any{
			"status":            "FAILED",
			"logs_text":         logBuf.String(),
			"error_msg":         execErr.Error(),
			"prompt_tokens":     promptTokens,
			"completion_tokens": completionTokens,
			"duration_ms":       durMs,
			"finished_at":       &finished,
		}
		if observedModel != "" {
			upd["model"] = observedModel
		}
		_ = s.db.Model(&stage).Updates(upd).Error
		return stageOutcome{err: fmt.Errorf("阶段「%s」执行失败: %v", nodeName, execErr)}
	}

	outputText := strings.TrimSpace(textBuf.String())
	if outputText == "" {
		outputText = strings.TrimSpace(logBuf.String())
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

	artKind := fallback(node.ArtifactKind, stagePolicy.DefaultArtifactKind)
	artTitle := fmt.Sprintf("%s（Attempt #%d）", nodeName, attempt)
	artFilePath := s.writeStageArtifactMarkdown(run, req, &stage, artKind, artTitle, outputText, attempt)
	stageArt := domain.Artifact{
		UID:            "art_" + uuid.NewString()[:8],
		RunUID:         run.UID,
		StageUID:       stage.UID,
		RequirementUID: req.UID,
		SpaceUID:       run.SpaceUID,
		Scope:          run.Scope,
		Kind:           artKind,
		Title:          artTitle,
		Content:        outputText,
		FilePath:       artFilePath,
	}
	_ = s.db.Create(&stageArt).Error

	var capturedDiffTitle string
	if node.CaptureDiff && run.WorktreePath != "" {
		if diffArt, diffErr := s.captureAndStoreDiff(ctx, run, stage.UID); diffErr == nil && diffArt != nil {
			capturedDiffTitle = diffArt.Title
			s.broker.Publish(run.UID, RunEvent{
				StageUID: stage.UID,
				NodeKey:  node.Key,
				Type:     "diff",
				Content:  fmt.Sprintf("已捕获 Worktree Git Diff 快照（%s）", diffArt.Title),
				Meta:     map[string]any{"artifactUid": diffArt.UID},
			})
		}
	}

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		StageUID:       stage.UID,
		NodeKey:        node.Key,
		MsgKind:        "text",
		SenderType:     "agent",
		SenderName:     fallback(stage.BotName, fallback(node.Role, "AI 机器人")),
		RoleKey:        fallback(node.Role, func() string {
			if bot != nil {
				return bot.RoleKey
			}
			return ""
		}()),
		BotUID:       stage.BotUID,
		ExecutorKind: string(stage.ExecutorKind),
		Content:      fallback(outputText, fmt.Sprintf("已完成阶段「%s」", nodeName)),
		Meta: map[string]any{
			"stageName":        nodeName,
			"attempt":          attempt,
			"durationMs":       durMs,
			"promptTokens":     promptTokens,
			"completionTokens": completionTokens,
			"model":            stage.Model,
			"provider":         stage.Provider,
			"artifactUid":      stageArt.UID,
			"artifactTitle":    stageArt.Title,
			"artifactKind":     artKind,
			"artifactFilePath": stageArt.FilePath,
			"diffTitle":        capturedDiffTitle,
			"toolSteps":        toolSteps,
			"thinking":         thinkingText,
		},
	})

	s.broker.Publish(run.UID, RunEvent{
		StageUID: stage.UID,
		NodeKey:  node.Key,
		Type:     "stage_status",
		Content:  fmt.Sprintf("阶段「%s」执行完成（%dms）", nodeName, durMs),
		Meta: map[string]any{
			"stageStatus":      "COMPLETED",
			"durationMs":       durMs,
			"promptTokens":     promptTokens,
			"completionTokens": completionTokens,
		},
	})
	return stageOutcome{}
}

func (s *WorkflowService) DecideHumanGate(ctx context.Context, runUID, decision, comment, author string) (*domain.WorkflowRun, error) {
	decision = strings.ToUpper(strings.TrimSpace(decision))
	if decision != "APPROVE" && decision != "REJECT" {
		return nil, fmt.Errorf("decision must be APPROVE or REJECT")
	}
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	if run.Status != "WAITING_APPROVAL" {
		return nil, fmt.Errorf("workflow run is not waiting for approval (status=%s)", run.Status)
	}
	var req domain.Requirement
	_ = s.db.Where("uid = ?", run.RequirementUID).First(&req).Error
	var tpl domain.WorkflowTemplate
	if err := s.db.Where("uid = ?", run.TemplateUID).First(&tpl).Error; err != nil {
		return nil, err
	}
	graph, err := parseGraph(tpl.GraphJSON)
	if err != nil {
		return nil, err
	}

	var gateStage domain.StageExecution
	_ = s.db.Where("run_uid = ? AND node_key = ?", run.UID, run.CurrentNodeKey).Order("id DESC").First(&gateStage).Error
	now := time.Now().UTC()
	author = fallback(strings.TrimSpace(author), "reviewer")

	if decision == "APPROVE" {
		summary := fmt.Sprintf("审批通过（审批人: %s）", author)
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
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: req.UID,
			RunUID:         run.UID,
			StageUID:       gateStage.UID,
			NodeKey:        run.CurrentNodeKey,
			MsgKind:        "stage_event",
			SenderType:     "user",
			SenderName:     author,
			Content:        "✅ " + summary,
			Meta:           map[string]any{"decision": "APPROVE"},
		})
		gateIdx := findNodeIndex(graph.Nodes, run.CurrentNodeKey)
		if gateIdx >= 0 && gateIdx+1 < len(graph.Nodes) {
			_ = s.db.Model(&run).Update("status", "RUNNING").Error
			_ = s.db.Model(&req).Update("status", "RUNNING").Error
			s.bgWG.Add(1)
			go func(id string, nextIdx int) {
				defer s.bgWG.Done()
				s.executeFrom(context.Background(), id, nextIdx, "")
			}(runUID, gateIdx+1)
		} else {
			_ = s.db.Model(&run).Updates(map[string]any{
				"status":      "APPROVED",
				"finished_at": &now,
			}).Error
			_ = s.db.Model(&req).Update("status", "DONE").Error
			s.autoApplyRunToRepo(ctx, &run, &req)
			s.broker.Publish(run.UID, RunEvent{
				StageUID: gateStage.UID,
				NodeKey:  run.CurrentNodeKey,
				Type:     "done",
				Content:  summary,
				Meta:     map[string]any{"runStatus": "APPROVED", "decision": "APPROVE"},
			})
			s.notifier.DispatchAsync(notify.EventPayload{
				EventType:        "done",
				RequirementCode:  req.Code,
				RequirementTitle: req.Title,
				RunUID:           run.UID,
				BranchName:       run.BranchName,
				Status:           "APPROVED",
				Summary:          summary,
			})
		}
		var updated domain.WorkflowRun
		_ = s.db.Where("uid = ?", runUID).First(&updated).Error
		return &updated, nil
	}

	var comments []domain.DiffComment
	_ = s.db.Where("run_uid = ? AND resolved = ?", run.UID, false).Order("id ASC").Find(&comments).Error

	var fb strings.Builder
	fb.WriteString("【人工确认打回意见 — 请根据以下修改意见逐项调整并重新输出】\n")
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

	gateIdx := findNodeIndex(graph.Nodes, run.CurrentNodeKey)
	targetIdx := -1
	if gateIdx >= 0 && strings.TrimSpace(graph.Nodes[gateIdx].RejectTarget) != "" {
		targetIdx = findNodeIndex(graph.Nodes, graph.Nodes[gateIdx].RejectTarget)
	}
	if targetIdx < 0 && gateIdx > 0 {
		// Default fallback: return to the immediately preceding stage (e.g. Design Gate -> Design)
		targetIdx = gateIdx - 1
	}
	if targetIdx < 0 {
		targetIdx = 0
	}

	_ = s.db.Model(&run).Updates(map[string]any{
		"status":           "RUNNING",
		"current_node_key": graph.Nodes[targetIdx].Key,
	}).Error
	_ = s.db.Model(&req).Update("status", "RUNNING").Error

	_, _ = s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         run.UID,
		StageUID:       gateStage.UID,
		NodeKey:        graph.Nodes[targetIdx].Key,
		MsgKind:        "stage_event",
		SenderType:     "user",
		SenderName:     author,
		Content:        fmt.Sprintf("↩️ 审批打回（携带 %d 条行内批注），已回流至阶段「%s」修复：%s", len(comments), fallback(graph.Nodes[targetIdx].Name, graph.Nodes[targetIdx].Key), fallback(strings.TrimSpace(comment), "请按批注修改")),
		Meta:           map[string]any{"decision": "REJECT", "commentsCount": len(comments), "targetKey": graph.Nodes[targetIdx].Key},
	})

	s.broker.Publish(run.UID, RunEvent{
		StageUID: gateStage.UID,
		NodeKey:  graph.Nodes[targetIdx].Key,
		Type:     "stage_status",
		Content:  fmt.Sprintf("Diff 审阅打回（携带 %d 条行内批注），自动回流至阶段「%s」修复", len(comments), fallback(graph.Nodes[targetIdx].Name, graph.Nodes[targetIdx].Key)),
		Meta: map[string]any{
			"decision":      "REJECT",
			"runStatus":     "RUNNING",
			"commentsCount": len(comments),
		},
	})

	s.bgWG.Add(1)
	go func(id string, idx int, feedback string) {
		defer s.bgWG.Done()
		s.executeFrom(context.Background(), id, idx, feedback)
	}(runUID, targetIdx, fb.String())

	var updated domain.WorkflowRun
	_ = s.db.Where("uid = ?", runUID).First(&updated).Error
	return &updated, nil
}

func (s *WorkflowService) AddDiffComment(runUID, artifactUID, filePath string, lineNumber int, side, author, body string) (*domain.DiffComment, error) {
	if strings.TrimSpace(filePath) == "" || strings.TrimSpace(body) == "" {
		return nil, fmt.Errorf("filePath and body are required")
	}
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	if strings.TrimSpace(artifactUID) == "" {
		var latestDiff domain.Artifact
		if err := s.db.Where("run_uid = ? AND kind = ?", runUID, "GIT_DIFF").Order("id DESC").First(&latestDiff).Error; err == nil {
			artifactUID = latestDiff.UID
		}
	}
	c := domain.DiffComment{
		UID:         "cmt_" + uuid.NewString()[:8],
		RunUID:      runUID,
		ArtifactUID: artifactUID,
		FilePath:    strings.TrimSpace(filePath),
		LineNumber:  lineNumber,
		Side:        fallback(strings.ToUpper(strings.TrimSpace(side)), "NEW"),
		Author:      fallback(strings.TrimSpace(author), "reviewer"),
		Body:        strings.TrimSpace(body),
	}
	if err := s.db.Create(&c).Error; err != nil {
		return nil, err
	}
	s.broker.Publish(runUID, RunEvent{
		Type:    "comment",
		Content: fmt.Sprintf("新增行内批注 %s:%d — %s", c.FilePath, c.LineNumber, c.Body),
		Meta: map[string]any{
			"commentUid": c.UID,
			"filePath":   c.FilePath,
			"lineNumber": c.LineNumber,
		},
	})
	return &c, nil
}

func (s *WorkflowService) ToggleDiffCommentResolved(commentUID string) (*domain.DiffComment, error) {
	var c domain.DiffComment
	if err := s.db.Where("uid = ?", commentUID).First(&c).Error; err != nil {
		return nil, fmt.Errorf("comment not found")
	}
	c.Resolved = !c.Resolved
	if err := s.db.Model(&c).Update("resolved", c.Resolved).Error; err != nil {
		return nil, err
	}
	return &c, nil
}

func (s *WorkflowService) DeleteDiffComment(commentUID string) error {
	res := s.db.Where("uid = ?", commentUID).Delete(&domain.DiffComment{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return fmt.Errorf("comment not found")
	}
	return nil
}

func (s *WorkflowService) RefreshDiff(ctx context.Context, runUID string) (*domain.Artifact, error) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	if run.WorktreePath == "" {
		return nil, fmt.Errorf("run has no attached git worktree")
	}
	return s.captureAndStoreDiff(ctx, &run, "")
}

// ApplyRunToRepo commits any pending changes in the run's Worktree and merges the branch back into the original repo.
func (s *WorkflowService) ApplyRunToRepo(ctx context.Context, runUID string) (*worktree.ApplyResult, error) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	if strings.TrimSpace(run.RepoPath) == "" || strings.TrimSpace(run.BranchName) == "" {
		return nil, fmt.Errorf("该任务未绑定本地 Git 仓库或工作区分支，无法合并代码")
	}
	var req domain.Requirement
	_ = s.db.Where("uid = ?", run.RequirementUID).First(&req).Error

	commitMsg := fmt.Sprintf("feat(%s): %s", fallback(req.Code, run.UID), fallback(req.Title, "FlowDeck workflow changes"))
	res, err := s.wtMgr.ApplyToRepo(ctx, run.RepoPath, run.WorktreePath, run.BranchName, commitMsg)
	if err != nil {
		return nil, err
	}
	if res.Merged && res.CommitSHA != "" {
		_ = s.db.Model(&run).Update("merged_commit", res.CommitSHA).Error
	}

	prefix := "📦 "
	if res.NeedsManual {
		prefix = "⚠️ "
	}
	if req.UID != "" {
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: req.UID,
			RunUID:         run.UID,
			MsgKind:        "stage_event",
			SenderType:     "system",
			SenderName:     "Git 合并",
			Content:        prefix + res.Message,
			Meta: map[string]any{
				"merged":       res.Merged,
				"needsManual":  res.NeedsManual,
				"commitSha":    res.CommitSHA,
				"branchName":   res.BranchName,
				"targetBranch": res.TargetBranch,
				"filesChanged": res.FilesChanged,
			},
		})
	}
	return res, nil
}

// autoApplyRunToRepo automatically commits and merges real (non-sandbox) Worktree changes into the user's repo on completion.
func (s *WorkflowService) autoApplyRunToRepo(ctx context.Context, run *domain.WorkflowRun, req *domain.Requirement) {
	if run == nil || run.DryRun || strings.TrimSpace(run.RepoPath) == "" || strings.TrimSpace(run.BranchName) == "" {
		return
	}
	if s.dataDir != "" && strings.HasPrefix(run.RepoPath, filepath.Join(s.dataDir, "sandboxes")) {
		return
	}
	if _, err := s.ApplyRunToRepo(ctx, run.UID); err != nil && req != nil && req.UID != "" {
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: req.UID,
			RunUID:         run.UID,
			MsgKind:        "stage_event",
			SenderType:     "system",
			SenderName:     "Git 合并",
			Content:        fmt.Sprintf("⚠️ 自动同步代码到原仓库失败：%v（改动仍保留在分支 %s）", err, run.BranchName),
		})
	}
}

func (s *WorkflowService) GetRunDetail(runUID string) (*RunDetail, error) {
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", runUID).First(&run).Error; err != nil {
		return nil, fmt.Errorf("workflow run not found")
	}
	var req domain.Requirement
	_ = s.db.Where("uid = ?", run.RequirementUID).First(&req).Error
	var tpl domain.WorkflowTemplate
	_ = s.db.Where("uid = ?", run.TemplateUID).First(&tpl).Error

	var stages []domain.StageExecution
	_ = s.db.Where("run_uid = ?", runUID).Order("id ASC").Find(&stages).Error
	var artifacts []domain.Artifact
	_ = s.db.Where("run_uid = ?", runUID).Order("id DESC").Find(&artifacts).Error
	var comments []domain.DiffComment
	_ = s.db.Where("run_uid = ?", runUID).Order("id ASC").Find(&comments).Error

	return &RunDetail{
		Run:         run,
		Requirement: req,
		Template:    tpl,
		Stages:      stages,
		Artifacts:   artifacts,
		Comments:    comments,
	}, nil
}

func (s *WorkflowService) PromoteRequirement(reqUID, targetSpaceUID string) (*domain.Requirement, int, error) {
	var src domain.Requirement
	if err := s.db.Where("uid = ?", reqUID).First(&src).Error; err != nil {
		return nil, 0, fmt.Errorf("requirement not found")
	}
	if src.Scope == domain.ScopeTeam {
		return nil, 0, fmt.Errorf("requirement is already in a team space")
	}
	if src.PromotedToUID != "" {
		var existing domain.Requirement
		if s.db.Where("uid = ?", src.PromotedToUID).First(&existing).Error == nil {
			return &existing, 0, nil
		}
	}

	var target domain.Space
	if strings.TrimSpace(targetSpaceUID) != "" {
		if err := s.db.Where("uid = ? AND scope = ?", targetSpaceUID, domain.ScopeTeam).First(&target).Error; err != nil {
			return nil, 0, fmt.Errorf("target team space not found")
		}
	} else {
		if err := s.db.Where("scope = ?", domain.ScopeTeam).First(&target).Error; err != nil {
			return nil, 0, fmt.Errorf("no team space available")
		}
	}

	var total int64
	s.db.Model(&domain.Requirement{}).Count(&total)
	promoted := domain.Requirement{
		UID:           "req_" + uuid.NewString()[:8],
		Code:          fmt.Sprintf("FD-%d", 101+total),
		SpaceUID:      target.UID,
		Scope:         domain.ScopeTeam,
		Title:         src.Title,
		Description:   src.Description,
		Status:        src.Status,
		Priority:      src.Priority,
		SourceType:    "PROMOTED",
		SourceRef:     src.Code,
		Assignee:      src.Assignee,
		RepoPath:      src.RepoPath,
		ExecutionMode: "HYBRID",
		OriginUID:     src.UID,
	}

	var srcArtifacts []domain.Artifact
	_ = s.db.Where("requirement_uid = ?", src.UID).Order("id ASC").Find(&srcArtifacts).Error

	promotedArtifacts := 0
	err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&promoted).Error; err != nil {
			return err
		}
		if err := tx.Model(&src).Update("promoted_to_uid", promoted.UID).Error; err != nil {
			return err
		}
		for _, a := range srcArtifacts {
			cloned := domain.Artifact{
				UID:            "art_" + uuid.NewString()[:8],
				RunUID:         a.RunUID,
				StageUID:       a.StageUID,
				RequirementUID: promoted.UID,
				SpaceUID:       target.UID,
				Scope:          domain.ScopeTeam,
				Kind:           a.Kind,
				Title:          a.Title,
				Content:        a.Content,
				MetadataJSON:   a.MetadataJSON,
				OriginUID:      a.UID,
			}
			if err := tx.Create(&cloned).Error; err != nil {
				return err
			}
			promotedArtifacts++
		}
		return nil
	})
	if err != nil {
		return nil, 0, err
	}
	return &promoted, promotedArtifacts, nil
}

func (s *WorkflowService) PromoteMemory(memUID, targetSpaceUID string) (*domain.MemoryItem, error) {
	var src domain.MemoryItem
	if err := s.db.Where("uid = ?", memUID).First(&src).Error; err != nil {
		return nil, fmt.Errorf("memory item not found")
	}
	if src.Scope == domain.ScopeTeam {
		return nil, fmt.Errorf("memory item is already in a team space")
	}
	if src.PromotedToUID != "" {
		var existing domain.MemoryItem
		if s.db.Where("uid = ?", src.PromotedToUID).First(&existing).Error == nil {
			return &existing, nil
		}
	}
	var target domain.Space
	if strings.TrimSpace(targetSpaceUID) != "" {
		if err := s.db.Where("uid = ? AND scope = ?", targetSpaceUID, domain.ScopeTeam).First(&target).Error; err != nil {
			return nil, fmt.Errorf("target team space not found")
		}
	} else {
		if err := s.db.Where("scope = ?", domain.ScopeTeam).First(&target).Error; err != nil {
			return nil, fmt.Errorf("no team space available")
		}
	}

	promoted := domain.MemoryItem{
		UID:       "mem_" + uuid.NewString()[:8],
		SpaceUID:  target.UID,
		Scope:     domain.ScopeTeam,
		Layer:     "TEAM_PROJECT",
		Category:  src.Category,
		Title:     src.Title,
		Content:   src.Content,
		Pinned:    src.Pinned,
		OriginUID: src.UID,
	}
	err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&promoted).Error; err != nil {
			return err
		}
		return tx.Model(&src).Update("promoted_to_uid", promoted.UID).Error
	})
	if err != nil {
		return nil, err
	}
	return &promoted, nil
}

func (s *WorkflowService) captureAndStoreDiff(ctx context.Context, run *domain.WorkflowRun, stageUID string) (*domain.Artifact, error) {
	snap, err := s.wtMgr.CaptureDiff(ctx, run.WorktreePath, run.BaseCommit)
	if err != nil {
		return nil, err
	}
	metaBytes, _ := json.Marshal(map[string]any{
		"filesChanged": snap.FilesChanged,
		"additions":    snap.Additions,
		"deletions":    snap.Deletions,
		"files":        snap.Files,
		"branchName":   run.BranchName,
		"baseCommit":   run.BaseCommit,
	})
	art := domain.Artifact{
		UID:            "art_" + uuid.NewString()[:8],
		RunUID:         run.UID,
		StageUID:       stageUID,
		RequirementUID: run.RequirementUID,
		SpaceUID:       run.SpaceUID,
		Scope:          run.Scope,
		Kind:           "GIT_DIFF",
		Title:          fmt.Sprintf("Git Diff (%d files, +%d/-%d)", snap.FilesChanged, snap.Additions, snap.Deletions),
		Content:        snap.UnifiedDiff,
		MetadataJSON:   string(metaBytes),
	}
	if err := s.db.Create(&art).Error; err != nil {
		return nil, err
	}
	return &art, nil
}

func (s *WorkflowService) resolveBotForNode(run *domain.WorkflowRun, node GraphNode) *domain.BotAgent {
	// Priority 1: per-run override selected by the developer when launching this requirement group.
	if run != nil && strings.TrimSpace(run.NodeBotOverridesJSON) != "" {
		var overrides map[string]string
		if json.Unmarshal([]byte(run.NodeBotOverridesJSON), &overrides) == nil {
			if uid := strings.TrimSpace(overrides[node.Key]); uid != "" {
				var bot domain.BotAgent
				if s.db.Where("uid = ?", uid).First(&bot).Error == nil {
					return &bot
				}
			}
		}
	}
	// Priority 2: explicit BotUID mounted on the pipeline template node.
	if uid := strings.TrimSpace(node.BotUID); uid != "" {
		var bot domain.BotAgent
		if s.db.Where("uid = ?", uid).First(&bot).Error == nil {
			return &bot
		}
	}
	// Priority 3: fallback by role key.
	spaceUID := ""
	if run != nil {
		spaceUID = run.SpaceUID
	}
	return s.resolveBotForRole(node.Role, spaceUID)
}

func (s *WorkflowService) resolveBotForRole(roleKey, spaceUID string) *domain.BotAgent {
	roleKey = strings.TrimSpace(roleKey)
	var bot domain.BotAgent
	if roleKey != "" {
		if err := s.db.Where("role_key = ? AND scope = ? AND enabled = ?", roleKey, domain.ScopePersonal, true).First(&bot).Error; err == nil {
			return &bot
		}
		if err := s.db.Where("role_key = ? AND space_uid = ? AND enabled = ?", roleKey, spaceUID, true).First(&bot).Error; err == nil {
			return &bot
		}
		if err := s.db.Where("role_key = ? AND enabled = ?", roleKey, true).First(&bot).Error; err == nil {
			return &bot
		}
	}
	if err := s.db.Where("enabled = ?", true).Order("id ASC").First(&bot).Error; err == nil {
		return &bot
	}
	return nil
}

func (s *WorkflowService) buildStagePrompt(run *domain.WorkflowRun, req *domain.Requirement, node GraphNode, reviewFeedback string) string {
	// Load all prior completed stages for this run (exact cross-bot handoff chain)
	var completedStages []domain.StageExecution
	_ = s.db.Where("run_uid = ? AND status IN ?", run.UID, []string{"COMPLETED", "APPROVED"}).Order("id ASC").Find(&completedStages).Error

	// Load recent user clarifications & @Bot discussions from the requirement group chat
	var allMsgs []domain.RequirementMessage
	_ = s.db.Where("requirement_uid = ? AND msg_kind = ?", req.UID, "text").Order("id ASC").Find(&allMsgs).Error
	var discussionMsgs []domain.RequirementMessage
	for idx, m := range allMsgs {
		// Skip the opening requirement brief (already included below) and stage outputs (included in completedStages)
		if idx == 0 && m.SenderType == "user" {
			continue
		}
		if m.StageUID != "" {
			continue
		}
		discussionMsgs = append(discussionMsgs, m)
	}
	if len(discussionMsgs) > 10 {
		discussionMsgs = discussionMsgs[len(discussionMsgs)-10:]
	}

	// Load unresolved inline Diff comments if any
	var comments []domain.DiffComment
	_ = s.db.Where("run_uid = ?", run.UID).Order("id ASC").Find(&comments).Error

	// Persist FULL untruncated dossier inside `<worktree>/.flowdeck/handoff.md` (git-excluded)
	handoffPath := s.syncWorktreeHandoffDossier(run, req, completedStages, discussionMsgs, comments)

	stagePolicy := resolveStagePolicy(node)
	modeLabel := "可写入代码（当前隔离 Worktree）"
	if !stagePolicy.AllowWrite {
		modeLabel = "只读模式（严禁修改业务代码文件）"
	}

	var b strings.Builder
	b.WriteString(fmt.Sprintf("# 需求 [%s] %s\n", req.Code, req.Title))
	if req.Description != "" {
		b.WriteString(req.Description + "\n")
	}
	b.WriteString(fmt.Sprintf("\n## 本阶段明确任务与交付要求\n- 阶段名称: %s（%s）\n- 执行权限: %s\n", fallback(node.Name, node.Key), stagePolicy.Label, modeLabel))
	if run.BranchName != "" {
		b.WriteString(fmt.Sprintf("- 隔离 Git 分支: `%s`\n", run.BranchName))
	}
	if handoffPath != "" {
		b.WriteString("- 完整上下文档案: `.flowdeck/handoff.md`（已自动 git-exclude；如需核对上游完整未截断记录可直接读取）\n")
	}
	if strings.TrimSpace(stagePolicy.Prompt) != "" {
		b.WriteString("\n### 阶段指令 (SOP)\n" + strings.TrimSpace(stagePolicy.Prompt) + "\n")
	}

	if req.ProjectUID != "" {
		var proj domain.Project
		if s.db.Where("uid = ?", req.ProjectUID).First(&proj).Error == nil && strings.TrimSpace(proj.ProjectRules) != "" {
			b.WriteString("\n## 项目规范 (" + proj.Name + ")\n" + proj.ProjectRules + "\n")
		}
	}

	var memories []domain.MemoryItem
	memQ := s.db.Where("pinned = ?", true)
	if req.ProjectUID != "" {
		memQ = memQ.Where("(project_uid IS NULL OR project_uid = '' OR project_uid = ?)", req.ProjectUID)
	} else {
		memQ = memQ.Where("(project_uid IS NULL OR project_uid = '')")
	}
	_ = memQ.Order("id ASC").Find(&memories).Error
	if len(memories) > 0 {
		b.WriteString("\n## 规范记忆上下文（全局规范 + 项目专属避坑）\n")
		for _, m := range memories {
			scopeTag := "全局"
			if m.ProjectUID != "" {
				scopeTag = "项目专属"
			}
			b.WriteString(fmt.Sprintf("- [%s/%s] %s: %s\n", scopeTag, m.Category, m.Title, m.Content))
		}
	}

	// Include user clarifications & group discussions so no mid-flight requirement change is lost
	if len(discussionMsgs) > 0 {
		b.WriteString("\n## 需求群聊补充讨论与用户澄清\n")
		for _, m := range discussionMsgs {
			b.WriteString(fmt.Sprintf("- **%s**: %s\n", m.SenderName, truncateRunes(strings.TrimSpace(m.Content), 1200)))
		}
	}

	// Cross-bot handoff chain: include every completed upstream stage's Bot identity and generous rune-safe output
	if len(completedStages) > 0 {
		b.WriteString("\n## 上游机器人交接上下文（请基于以下前置结论继续工作，不要丢弃上下文或重复造轮子）\n")
		for idx, st := range completedStages {
			executorLabel := fallback(st.BotName, fallback(st.RoleKey, "上游机器人"))
			if st.Provider != "" {
				executorLabel += " · " + st.Provider
			}
			b.WriteString(fmt.Sprintf("\n### 上游阶段 %d：%s（执行者：%s，第 %d 次尝试）\n", idx+1, st.NodeName, executorLabel, st.Attempt))
			out := strings.TrimSpace(st.OutputSummary)
			if out != "" {
				b.WriteString(truncateRunes(out, 6000) + "\n")
			} else {
				b.WriteString("（该阶段无文本摘要，请直接检查当前 Worktree 代码变更）\n")
			}
		}
	} else {
		// Fallback to non-diff artifacts if stage rows aren't present
		var artifacts []domain.Artifact
		_ = s.db.Where("run_uid = ? AND kind != ?", run.UID, "GIT_DIFF").Order("id ASC").Find(&artifacts).Error
		if len(artifacts) > 0 {
			b.WriteString("\n## 前置阶段产物\n")
			for _, a := range artifacts {
				b.WriteString(fmt.Sprintf("### %s (%s)\n%s\n\n", a.Title, a.Kind, truncateRunes(a.Content, 6000)))
			}
		}
	}

	// Live Worktree code changes so downstream Review/QA/Follow-up bots immediately see what upstream wrote!
	if statText, diffText := s.captureLiveWorktreeSummary(run); statText != "" {
		b.WriteString("\n## 当前 Worktree 实际代码变更（上游机器人已写入分支）\n")
		b.WriteString(statText + "\n")
		if diffText != "" {
			b.WriteString("```diff\n" + diffText + "\n```\n")
		}
	}

	// Unresolved inline Diff review comments
	var openComments []domain.DiffComment
	for _, c := range comments {
		if !c.Resolved {
			openComments = append(openComments, c)
		}
	}
	if len(openComments) > 0 {
		b.WriteString("\n## 待处理的行内代码批注\n")
		for _, c := range openComments {
			b.WriteString(fmt.Sprintf("- `%s:%d` (%s): %s\n", c.FilePath, c.LineNumber, c.Author, c.Body))
		}
	}

	if strings.TrimSpace(reviewFeedback) != "" {
		b.WriteString("\n## 本次打回与修正要求\n" + strings.TrimSpace(reviewFeedback) + "\n")
	}
	return b.String()
}

func (s *WorkflowService) failRun(run *domain.WorkflowRun, req *domain.Requirement, msg string) {
	now := time.Now().UTC()
	_ = s.db.Model(run).Updates(map[string]any{
		"status":      "FAILED",
		"error_msg":   msg,
		"finished_at": &now,
	}).Error
	if req != nil && req.ID != 0 {
		_ = s.db.Model(req).Update("status", "FAILED").Error
		_, _ = s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: req.UID,
			RunUID:         run.UID,
			NodeKey:        run.CurrentNodeKey,
			MsgKind:        "stage_event",
			SenderType:     "system",
			SenderName:     "流程引擎",
			Content:        "❌ 流水线执行异常中断：" + msg,
			Meta:           map[string]any{"runStatus": "FAILED"},
		})
	}
	s.broker.Publish(run.UID, RunEvent{
		NodeKey: run.CurrentNodeKey,
		Type:    "error",
		Content: msg,
		Meta:    map[string]any{"runStatus": "FAILED"},
	})
	if req != nil {
		s.notifier.DispatchAsync(notify.EventPayload{
			EventType:        "error",
			RequirementCode:  req.Code,
			RequirementTitle: req.Title,
			RunUID:           run.UID,
			BranchName:       run.BranchName,
			Status:           "FAILED",
			Summary:          msg,
		})
		_ = s.db.Create(&domain.InboxItem{
			UID:      "ibx_" + uuid.NewString()[:8],
			SpaceUID: run.SpaceUID,
			Scope:    run.Scope,
			Category: "ERROR",
			Severity: "ERROR",
			Title:    fmt.Sprintf("执行异常 [%s] %s", req.Code, req.Title),
			Body:     truncateStr(msg, 360),
			RefType:  "RUN",
			RefUID:   run.UID,
			Status:   "UNREAD",
		}).Error
	}
}

func (s *WorkflowService) initSandboxRepo(ctx context.Context, runUID, code, title string) (string, error) {
	repoDir := filepath.Join(s.dataDir, "sandboxes", runUID)
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		return "", err
	}
	readme := fmt.Sprintf("# FlowDeck Sandbox Repository\n\nRequirement: %s — %s\n", code, title)
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte(readme), 0o644); err != nil {
		return "", err
	}
	cmds := [][]string{
		{"init"},
		{"config", "user.email", "sandbox@flowdeck.local"},
		{"config", "user.name", "FlowDeck Sandbox"},
		{"add", "."},
		{"commit", "-m", "chore: initialize FlowDeck sandbox"},
	}
	for _, args := range cmds {
		cmd := exec.CommandContext(ctx, "git", args...)
		cmd.Dir = repoDir
		if out, err := cmd.CombinedOutput(); err != nil {
			return "", fmt.Errorf("git %v: %w (%s)", args, err, strings.TrimSpace(string(out)))
		}
	}
	return repoDir, nil
}

func parseGraph(raw string) (*GraphSpec, error) {
	var spec GraphSpec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		return nil, fmt.Errorf("invalid workflow template graphJson: %w", err)
	}
	if len(spec.Nodes) == 0 {
		return nil, fmt.Errorf("workflow template has no nodes")
	}
	return &spec, nil
}

func findNodeIndex(nodes []GraphNode, key string) int {
	for i, n := range nodes {
		if n.Key == key {
			return i
		}
	}
	return -1
}

func fallback(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}

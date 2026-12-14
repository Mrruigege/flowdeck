# FlowDeck 架构与产品设计蓝图

## 1. 设计目标与核心问题

FlowDeck 旨在解决多 AI Agent 研发协作中的三个结构性痛点：

1. **脱离第三方 IM 强绑定**：不依赖飞书/Slack 即可完成「需求收口 → 多角色流水线执行 → 实时流式观察 → Git Diff 行内批注 → 人工审批 → PR 交付」全链路闭环；外部 IM 降级为可插拔通知/触发渠道。
2. **打破本地与远程割裂**：既支持个人单机零配置开箱即用，也支持团队集中部署；允许同一条工作流中自由混编「内置云端 API 机器人」「开发者本机 Claude/Codex/Ollama 机器人」「远程共享 Linux Runner」。
3. **统一收敛团队数据，同时保留个人灵活性**：个人可以自由做本地实验、使用个人订阅与本地环境；团队能在统一工作区看到所有共享需求、状态、产物、Diff、记忆与成本统计，个人成果可一键升级沉淀到团队。

---

## 2. 系统总体架构

```mermaid
flowchart TB
    subgraph Apps["多端入口 (共享一套 React 前端)"]
        Desktop["Tauri 2 桌面端\nmacOS / Windows"]
        Web["Web / 移动端 PWA"]
        CLI["flowdeck CLI / IDE 触发"]
    end

    subgraph LocalSidecar["本机 Go Sidecar (--mode=local | runner)"]
        LocalAPI["Local HTTP/SSE API"]
        LocalDB["本地 SQLite (Personal Space)"]
        LocalExec["Local Executors\nClaude CLI · Codex CLI · Ollama · Shell"]
        Worktree["本机 Git Worktree & Diff 引擎"]
    end

    subgraph TeamHub["团队中心 Server (--mode=server)"]
        HubAPI["Team REST + SSE + MCP Gateway"]
        TeamDB["MySQL / PostgreSQL / SQLite (Team Space)"]
        Workflow["DAG 状态机编排引擎"]
        CloudExec["Built-in API Executors\nAnthropic · OpenAI · DeepSeek · Gemini"]
        RunnerHub["Runner WebSocket Hub"]
        Channels["可插拔渠道\nWeb 内置(必选) · 飞书 · 企微 · 钉钉 · Slack · Webhook"]
    end

    subgraph RemoteWorkers["远程共享 Runner (--mode=runner)"]
        LinuxWorker["Linux 构建 / 巡检节点\n标签路由: tag:build / tag:gpu"]
    end

    Desktop <--> LocalAPI
    Desktop <-->|"团队空间直连"| HubAPI
    Web <--> HubAPI
    CLI --> LocalAPI
    CLI --> HubAPI
    LocalAPI --> LocalDB & LocalExec & Worktree
    LocalSidecar <-->|"反向 WebSocket 注册为个人本地 Runner"| RunnerHub
    RemoteWorkers <-->|"反向 WebSocket 注册"| RunnerHub
    HubAPI --> TeamDB & Workflow & CloudExec & Channels
    Workflow --> CloudExec & RunnerHub
```

---

## 3. 双空间同构数据收敛模型

### 3.1 统一领域实体（Personal 与 Team 完全同构）

所有核心实体均携带：
- `uid`（全局唯一 UUID，确保从个人空间 `Promote` 到团队空间时零主键冲突）；
- `space_id` 与 `scope`（`PERSONAL` | `TEAM`）；
- `origin_uid`（记录来源，支持溯源个人实验升级为团队需求、个人记忆沉淀为团队记忆）。

核心表：
- `spaces`：空间定义（个人空间 / 团队空间，含同步策略与权限边界）。
- `requirements`：统一需求卡片（支持手动创建、CLI 发起、GitHub/Jira/Linear/Webhook 收口，包含 `source_type`、`source_ref`、`status`、`priority`、`assignee`、`promoted_to_uid`）。
- `workflow_templates` & `workflow_nodes`：支持 **串行 + 并行分支 + 自动门禁（Auto Gate）+ 人工审批（Human Gate）** 的 DAG 状态机模板。
- `workflow_runs` & `stage_executions`：需求流转实例与每次节点执行记录（记录实际执行位置 `LOCAL_CLI` / `BUILTIN_API` / `REMOTE_RUNNER`、Runner ID、Token、估算成本、Git 分支/Commit、结构化摘要）。
- `artifacts`：产物与 Diff（PRD Markdown、技术方案、Git Diff 快照、行内审阅批注）。
- `bot_agents`：角色与能力定义（可绑定 `executor_type`：`builtin_api` | `local_cli` | `local_ollama` | `remote_runner`，支持「个人覆盖优先，未配回落团队共享」的双层绑定策略）。
- `runner_nodes`：在线执行节点注册表（支持个人笔记本 Local Runner 与团队远程 Linux Runner，按 `owner_user`、`tags`、`capabilities` 路由）。
- `memory_items`：分层记忆库（`TEAM_GLOBAL` → `TEAM_PROJECT` → `PERSONAL` 三层自动合并注入）。

### 3.2 「数据上云、算力下沉」与隐私边界

| 数据类别 | 团队需求在「本机 Runner」执行时的流向 |
| --- | --- |
| 个人 API Key / Claude & Codex 登录态 / 本地 `.env` | **严格留在开发者本机**，绝不上传团队服务器 |
| 本机未提交的完整代码仓库 | **留在开发者本机 Worktree** |
| 阶段状态、脱敏执行进度、产物 Markdown、Git Diff、分支/PR 链接、Token 与耗时统计 | **实时回传并收敛到团队空间**，供团队看板呈现与归档 |

---

## 4. `AgentExecutor` 统一执行接口

```go
type ExecutionRequest struct {
    RunUID       string
    NodeKey      string
    Prompt       string
    WorkDir      string
    SystemPrompt string
    Model        string
    Env          map[string]string
}

type StreamEvent struct {
    Type    string         // thinking | tool_call | text | diff | usage | done | error
    Content string
    Meta    map[string]any
}

type AgentExecutor interface {
    Kind() string // "builtin_api" | "local_cli" | "local_ollama" | "remote_runner"
    Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error
}
```

---

## 5. 分期演进路线（Roadmap）

### M1：单机可用 MVP + 桌面端底座（已完成）
- [x] 建立独立仓库 `flowdeck`，完成 `core/`（Go 3 模式底座 + 双空间模型）、`web/`（React 工作台骨架）、`desktop/`（Tauri 2 + Go Sidecar 骨架）初始化。
- [x] 打通 `builtin_api`（OpenAI / Anthropic 兼容 SSE 协议）、`local_ollama`（NDJSON 流式）与 `local_cli`（`claude` stream-json / `codex` / `gemini` 流式执行器），并提供零外部 Key 的 Dry-Run 演练沙箱。
- [x] 打通本地 Git Worktree 隔离、实时 SSE 执行日志流（支持历史回放）与 Git Diff 审阅批注回流。
- [x] 完成 3 阶段默认状态机模板（需求分析 → 编码实现 → Diff 审阅审批，支持携带行内批注打回重做）与个人 → 团队空间 Promote 收敛（同步收敛产物与记忆）。

### M2：团队中心 Server + 混合远程协同（已完成）
- [x] 完善 `--mode=server` 团队多用户权限（RBAC：`ADMIN` / `MAINTAINER` / `MEMBER` / `VIEWER` + Bearer Token 认证）与 `--mode=runner` 反向 WebSocket 心跳/任务派发协议。
- [x] 桌面端/前端支持切换与挂载「个人本地空间 + 团队远程空间」，登录团队后自动通过反向 WebSocket 将本机 Sidecar 注册为个人 Local Runner。
- [x] 升级状态机支持并行分支（Fan-out/Fan-in）与自动化门禁重试（测试/构建失败自动携带报错日志打回 AI 修复）。
- [x] 需求多源收口：`flowdeck` CLI 快捷发起、GitHub/Gitee Issue & Generic Webhook 自动建卡片（支持签名校验与幂等去重）。

### M3：资产沉淀与开放生态（已完成）
- [x] Workflow Pack（模板 + 机器人角色 + 三层记忆 + HTTP→MCP 工具）一键导出与跨空间幂等导入（`flowdeck.pack/v1`，严禁明文密钥外泄）。
- [x] HTTP→MCP 零代码网关（标准 MCP JSON-RPC 2.0 `POST /api/v1/mcp/rpc`，支持 `{{param}}` 插值与 `${ENV}` 密钥展开）与三层记忆库（`TEAM_GLOBAL` → `TEAM_PROJECT` → `PERSONAL`）融合注入。
- [x] 可插拔外部通知渠道（飞书 / 企微 / 钉钉 / Slack / 通用 Webhook，异步事件分发与连通性测试）与移动端 PWA（`manifest.webmanifest` + 响应式安全区适配）。

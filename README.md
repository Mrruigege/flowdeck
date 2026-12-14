# FlowDeck

> **本地优先、团队可收敛的混合多 AI Agent 研发协同工作台**
> *Local-First, Team-Converged Hybrid AI Workflow Workbench*

FlowDeck 将 **个人本地 AI 算力（Claude Code / Codex / Ollama / 本机 Git Worktree）** 与 **团队共享需求、状态机流水线、云端机器人、三层记忆库、HTTP→MCP 网关与 Diff 审批沉淀** 融为一体——**零外部 IM 强依赖**（无需飞书也能 100% 闭环），同时支持单机桌面 App（macOS / Windows）、移动端 PWA 与团队远程服务器混合协同。

---

## 核心能力（M1 ~ M3 已全部落地）

1. **双空间同构与一键收敛（Personal Space + Team Workspace）**
   - 个人空间与团队空间共享同一套数据模型（`Scope: PERSONAL | TEAM`）。
   - 开发者可在个人空间零阻力实验；成熟后一键 **Promote（升级发布）** 到团队空间，连同产物（`Artifact`）与记忆（`MemoryItem`）一并沉淀并保留 `OriginUID` 溯源血缘。
2. **一套 Go 内核，三种运行形态 + 配套 CLI**
   - `flowdeck-core --mode=local`：单机桌面 Sidecar（SQLite WAL），开箱零登录阻力，且支持通过 `/api/v1/remote/connect` 动态挂载为团队服务器的个人 Local Runner。
   - `flowdeck-core --mode=server`：团队中心控制面，内置四级 RBAC（`ADMIN / MAINTAINER / MEMBER / VIEWER`）与 Bearer Token 认证。
   - `flowdeck-core --mode=runner`：轻量执行节点，通过反向 WebSocket（`/api/v1/runners/ws`）注册、心跳保活并接收标签路由任务，**个人密钥与代码仓库严格留在执行节点本地**。
   - `flowdeck` CLI：支持 `login`、`create`（支持 `-run -dry-run`）、`list`、`promote`、`runners`。
3. **四类机器人统一编排（`AgentExecutor`）与高级状态机**
   - 内置云端 API（Anthropic / OpenAI / DeepSeek SSE 流）、本机 CLI（`claude` stream-json / `codex` / `gemini`）、本机 Ollama（NDJSON 流）、远程共享 Runner（WebSocket 流式回传），以及零 API Key 的本地演练沙箱（Dry-Run）。
   - 支持 **串行 + 并行分支（Fan-out/Fan-in）+ 自动门禁失败自动打回 AI 修复 + Git Worktree 隔离 Diff 行内批注审批**。
4. **资产沉淀与开放生态**
   - **Workflow Pack（`flowdeck.pack/v1`）**：一键打包导出/幂等导入模板、机器人（仅保留 `apiKeyEnv`）、三层记忆与 MCP 工具。
   - **HTTP→MCP 零代码网关（`POST /api/v1/mcp/rpc`）**：标准 MCP JSON-RPC 2.0（`initialize` / `tools/list` / `tools/call`），支持 `{{param}}` 插值与 `${ENV}` 运行时密钥展开。
   - **三层记忆自动融合**：按 `TEAM_GLOBAL → TEAM_PROJECT → PERSONAL` 顺序自动注入阶段上下文。
   - **多源收口与可插拔通知**：支持 GitHub / Gitee / Generic Webhook 幂等收口；按需插拔飞书、企业微信、钉钉、Slack、通用 Webhook 推送审批与状态事件。

---

## 目录结构

```text
flowdeck/
├── Makefile                     # 启动 Core / Server / Runner / Web / 构建 CLI & Sidecar
├── docs/
│   └── ARCHITECTURE.md          # 完整架构设计、双空间模型与 M1~M3 路线图
├── core/                        # Go 1.25 统一后端内核 + CLI
│   ├── cmd/
│   │   ├── flowdeck-core/       # local | server | runner 启动入口
│   │   └── flowdeck/            # 快捷 CLI 工具
│   └── internal/
│       ├── auth/                # RBAC 权限与 Bearer Token 鉴权
│       ├── config/              # 模式与环境变量配置
│       ├── domain/              # 双空间领域模型（Space / Requirement / Run / Bot / Runner / Memory / MCPTool / Channel）
│       ├── executor/            # AgentExecutor（Anthropic / OpenAI / Ollama / Local CLI / AutoGate / DryRun）
│       ├── worktree/            # 本机 Git Worktree 隔离与 Unified Diff 捕获引擎
│       ├── runner/              # 反向 WebSocket Hub、Runner Agent 与本地桥接
│       ├── mcp/                 # HTTP→MCP 零代码 JSON-RPC 2.0 网关
│       ├── notify/              # 可插拔外部通知分发器（飞书 / 企微 / 钉钉 / Slack / Webhook）
│       ├── service/             # 状态机编排（并行/重试/审批回流）、SSE Broker、Pack 导入导出
│       ├── store/               # SQLite 迁移、WAL 并发保护与默认种子数据
│       └── api/                 # REST + SSE + WebSocket + Webhook + MCP RPC
├── web/                         # React + TypeScript + Vite 前端工作台（支持亮暗双主题与 PWA）
└── desktop/                     # Tauri 2 桌面端骨架（macOS / Windows，内嵌 Go Sidecar）
```

---

## 快速开始

### 1. 本地单机模式（零配置开箱体验）

```bash
# 终端 1：启动本地核心引擎（http://127.0.0.1:18420）
make dev-core

# 终端 2：启动前端工作台（http://127.0.0.1:5174，支持手机局域网 PWA 安装）
make dev-web
```

打开浏览器后点击任意需求上的 **「并行演练」**，即可零 API Key 体验三阶段/并行状态机、真实 Git Worktree Diff、SSE 实时日志流、行内批注与打回 AI 自动修复闭环。

### 2. 团队中心 Server（SQLite 或 MySQL 8）+ 远程/本机 Runner 协同

```bash
# 方式 A：零配置 SQLite 启动团队中心（默认 http://0.0.0.0:18421，测试账号 admin/flowdeck-admin、developer/flowdeck-dev、viewer/flowdeck-viewer）
make dev-server

# 方式 B：接入 MySQL 8 作为团队中心存储（推荐生产/多人并发团队使用）
FLOWDECK_DB_DSN="root:password@tcp(127.0.0.1:3306)/flowdeck?charset=utf8mb4&parseTime=True&loc=Local" make dev-server-mysql
# 或直接使用参数：flowdeck-core --mode=server --db-driver=mysql --db-dsn="<dsn>"

# 启动独立 Runner 节点（或直接在前端顶部点击「登录团队」自动挂载本机为个人 Local Runner）
FLOWDECK_SERVER_URL=http://127.0.0.1:18421 FLOWDECK_RUNNER_TOKEN=<token> make dev-runner
```

### 3. 构建二进制、CLI 与测试验收

```bash
make test-core     # 全量 Go 单元测试（含 -race 竞态检测）
make build-core    # 构建 dist/flowdeck-core
make build-cli     # 构建 dist/flowdeck
```

### 4. 打包 Tauri 2 桌面端（需 Rust 工具链）

```bash
make build-sidecar
make dev-desktop
```

详细架构与路线图请参阅 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

<div align="center">

# FlowDeck

**本地优先、团队可协同的多 AI Agent 研发工作台**  
*Local-First, Team-Ready Multi-Agent Engineering Workbench*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![CI](https://github.com/Mrruigege/flowdeck/actions/workflows/ci.yml/badge.svg)](https://github.com/Mrruigege/flowdeck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Mrruigege/flowdeck?include_prereleases&label=Release)](https://github.com/Mrruigege/flowdeck/releases)
[![Go](https://img.shields.io/badge/Go-1.25+-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-FFC131?logo=tauri&logoColor=black)](https://v2.tauri.app/)
[![React 18](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)

[功能亮点](#-核心特性) · [架构总览](#-架构总览) · [下载安装](#-下载与安装) · [源码运行](#-源码运行) · [团队部署](#-团队空间与服务端部署) · [参与贡献](./CONTRIBUTING.md)

</div>

---

## 为什么做 FlowDeck？

现代研发工程师的电脑上往往同时装着 **Claude Code、Codex、Gemini CLI、Cursor Agent、OpenCode、Ollama** 等多个 AI 工具，但日常开发中经常遇到几个痛点：

- **工具割裂**：CLI、对话窗口、MCP 工具、项目规范散落各处，切换成本高、上下文容易丢失。
- **缺乏编排与卡点**：复杂需求需要「方案设计 → 代码实现 → Code Review → 人工审 Diff → 合并入库」多角色接力，单靠一个聊天框很难把控质量。
- **安全与效率难以平衡**：全自动执行担心误改代码或乱跑命令，每一步都手动敲又太慢。
- **团队协同断层**：个人跑通的流程模版、MCP、Skills 难以沉淀给团队；团队空间里需求缺乏明确的责任人、审批人和用量观测。

**FlowDeck** 用一套 **Go 单内核 + React 18 工作台 + Tauri 2 桌面端** 解决上述问题：个人在本机零登录开箱即用，团队可一键接入 MySQL 服务端与远程 Runner，实现从个人提效到团队协同的完整闭环。

---

## ✨ 核心特性

### 1. 个人空间 × 团队空间，彻底隔离又可按需联动
- **个人本地空间（Local · SQLite）**：零账号、零配置，数据完全存储在本地 SQLite，直接调度本机 CLI / Ollama / Git 仓库。
- **团队协作空间（Team · MySQL 8 / SQLite）**：支持多成员注册登录、四级 RBAC（`ADMIN / MAINTAINER / MEMBER / VIEWER`）以及独立的分布式 Runner 算力节点；团队内的 Agent 对话按用户私有隔离，项目、需求与资产团队共享。
- **安全拉取团队资产到本地**：可将团队的流程模版、Bot、Skills、规范记忆与 MCP 一键下载到个人空间；团队 **HTTP→MCP 网关采用云端代理模式**，通过用户 Bearer Token 鉴权转发，**企业内网密钥永不下发到个人电脑**。

### 2. 统一调度 25+ Coding Agent 引擎
- **本机 CLI & ACP 引擎**：原生适配 Claude Code（`stream-json`）、Codex（JSONL + 自动探测 `~/.codex/config.toml` 模型）、Gemini CLI、OpenCode、Cursor Agent、Copilot CLI、Kimi、Qwen、Aider、Goose、Cline 等 25+ 本机引擎。
- **内置模型 API & 本机 Ollama**：直连 Anthropic、OpenAI、DeepSeek、OpenRouter 等流式 API，或免费用本机 Ollama 模型。
- **云端共享 Runner**：通过反向 WebSocket（`/api/v1/runners/ws`）挂载团队编译机 / 私有执行节点，代码和密钥留在 Runner 本地。

### 3. 需求群聊 + 可视化流水线 + Git Worktree Diff 审阅
- **像拉群一样推进研发**：每个需求都是一个独立群聊，支持按流程模版串行/并行调度多个 Bot 接力执行，也可随时 `@指定Bot` 介入讨论或修复问题。
- **流式卡片与可随时打断**：实时 SSE 卡片将 AI 的「思考过程」「MCP / Tool 调用折叠明细」与「正式回复」清晰分区展示；运行中可一键中止生成并保留已完成的部分输出。
- **人工卡点 & Git Worktree 隔离**：每次流水线执行自动创建隔离 `git worktree` 分支，在人工卡点审阅实时 Unified Diff 与阶段 Markdown 产物，支持通过继续、打回上游重做，以及一键合并回主仓库。

### 4. 持久化 Agent 对话与跨 Agent 上下文交接
- 右侧无冗余时间分组对话列表，自动提炼每轮对话语义摘要。
- 对话框底部随时切换任意 Bot，自由选择 **携带历史上下文无缝交接** 或 **开启全新上下文段**，不同模型的专长自由组合。

### 5. 三档执行权限控制（Request Review / Auto / Turbo）
- **Request Review**：写文件、执行命令、敏感操作逐次弹窗确认。
- **Auto（默认）**：常规操作自动放行，遇到越权或高风险指令时实时拦截并弹出审批卡片，支持 **「仅允许本次执行」单次提权**（不会永久污染你的长期权限模式）。
- **Turbo**：全自动放行，适合可信沙箱与高频自动化场景。

### 6. MCP 中心（标准 MCP + HTTP→MCP 零代码网关）& Skills / 规范记忆
- **标准 MCP 服务**：原生支持 `stdio`、`http`、`sse` 三种传输协议，支持粘贴主流客户端配置 JSON 导入、自动探测工具 Schema 与在线试调。
- **HTTP→MCP 零代码网关（`POST /api/v1/mcp/rpc`）**：支持粘贴 OpenAPI / Swagger 文档批量将内部 HTTP 接口（如 Jenkins、Jira、内部发布平台）封装为标准 MCP 工具组，支持 `{{param}}` 插值与 `${ENV}` 密钥展开，并按分组批量挂载到 Bot。
- **Skills & 规范记忆**：支持按全局/项目两级沉淀研发规范与团队经验，自动注入到 Bot 对话与流水线上下文中。

### 7. 团队空间按人视角协作
- **需求与项目明确到人**：团队空间新建需求必选**需求负责人**（默认自己），可选指定**卡点审批人**；支持在需求群聊顶部一键转派并自动留痕。
- **团队成员负载总览 & 双视图工作台**：团队概览提供 **「全部团队 / 与我相关」** 切换与成员负载卡片；项目区支持 **「按项目 | 按成员」** 双视图切换，快速查看某位成员跨项目的全部需求及未指派历史需求。

### 8. 定时任务（Autopilot）与全链路用量监控
- **定时自动化**：通过 Cron 表达式或 Webhook 定时唤醒 Bot 执行巡检、日报、依赖检查等任务并记录执行历史。
- **精细化用量监控**：聚合 Agent 对话、需求群 `@调用`、流水线节点、定时任务与 MCP 调用 5 大来源；精确采集 Claude Prompt Cache Token，严格分离 Provider 与真实底层模型，支持按 Bot / 引擎模型 / 项目 / 团队成员统计与服务端分页明细检索。

---

## 🏗 架构总览

```mermaid
flowchart LR
    subgraph Client["前端与桌面端"]
        Desktop["FlowDeck Desktop\n(Tauri 2 · macOS / Windows)"]
        Web["React 18 + Vite 工作台\n(Web / 局域网 PWA)"]
    end

    subgraph Core["Go 1.25 统一内核 (flowdeck-core)"]
        Local["--mode=local\n本机 Sidecar (127.0.0.1:18420)\nSQLite WAL"]
        Server["--mode=server\n团队中心控制面 (:18421)\nMySQL 8 / SQLite · RBAC"]
        Runner["--mode=runner\n反向 WebSocket 执行节点"]
    end

    subgraph Runtime["执行能力与外部生态"]
        CLI["25+ Local CLI / ACP\n(Claude / Codex / Gemini / ...)"]
        LLM["Cloud LLM API & Ollama"]
        MCP["Standard MCP (stdio/http/sse)\n& HTTP→MCP Gateway"]
        WT["Git Worktree 隔离引擎\n+ 内置 XTerm 终端"]
    end

    Desktop --> Local
    Desktop -. "切换团队空间 / 下载资产" .-> Server
    Web --> Local
    Web -. "切换团队空间" .-> Server
    Server <-->|"WebSocket /api/v1/runners/ws"| Runner
    Local --> CLI
    Local --> LLM
    Local --> MCP
    Local --> WT
    Runner --> CLI
    Runner --> WT
    Server --> LLM
    Server --> MCP
```

---

## 📦 下载与安装

前往 [**GitHub Releases**](https://github.com/Mrruigege/flowdeck/releases) 下载最新发行版（首版 `v0.1.0`）：

| 平台 | 推荐下载文件 | 说明 |
| --- | --- | --- |
| **macOS (Apple Silicon M1/M2/M3/M4)** | `FlowDeck_*_aarch64.dmg` | 拖入 Applications 即可使用，内置 `flowdeck-core` Sidecar |
| **macOS (Intel)** | `FlowDeck_*_x64.dmg` | Intel Mac 桌面安装包 |
| **Windows (x64)** | `FlowDeck_*_x64-setup.exe` / `.msi` | Windows 桌面安装程序 |
| **服务端 / Runner / CLI** | `flowdeck-cli-v0.1.0-<os>-<arch>.tar.gz` / `.zip` | 包含 `flowdeck-core` 与 `flowdeck` 命令行工具 |

> **macOS 首次打开提示「已损坏 / 无法验证开发者」？**  
> 开源首版安装包暂未接入 Apple Developer 公证签名。将 `FlowDeck.app` 拖入「应用程序」后，在终端执行一次以下命令解除隔离属性即可正常打开：
> ```bash
> xattr -cr /Applications/FlowDeck.app
> ```

---

## 🚀 源码运行

### 环境依赖
- **Go**: `1.25+`
- **Node.js**: `20+`
- **Git**: `2.30+`（支持 `git worktree`）
- **Rust**: 最新 stable（仅构建 Tauri 2 桌面端时需要）

### 1. 本地单机模式（零配置体验）

```bash
git clone https://github.com/Mrruigege/flowdeck.git
cd flowdeck

# 终端 1：启动本地核心引擎（http://127.0.0.1:18420）
make dev-core

# 终端 2：启动前端工作台（http://127.0.0.1:5174）
make dev-web
```

打开 `http://127.0.0.1:5174`，即可开始添加本地 Git 项目、配置本机 CLI/API Bot、挂载 MCP 并拉群协同开发。

### 2. 构建桌面端安装包 & 发行产物

```bash
# 本地启动 Tauri 桌面开发窗口
make build-sidecar
make dev-desktop

# 构建生产级桌面安装包（.app / .dmg 或 .msi / .exe）
make build-desktop

# 一键产出带 SHA256SUMS.txt 的版本发布包到 dist/release-v0.1.0/
make package-release VERSION=v0.1.0
```

### 3. 运行测试

```bash
# 后端静态检查 + 全量竞态测试
cd core && go vet ./... && go test -race -count=1 ./...

# 前端 TypeScript 类型检查 + 生产构建
cd web && npx tsc --noEmit && npm run build
```

---

## 🏢 团队空间与服务端部署

FlowDeck 团队服务端支持 **SQLite 零配置快速试用** 或 **MySQL 8 生产部署**，启动时自动迁移全部数据表。

### 方式 A：SQLite 零配置启动

```bash
make dev-server
# 默认监听 http://0.0.0.0:18421，数据保存在 ~/.flowdeck-server
```

### 方式 B：MySQL 8 部署（推荐多人团队）

```bash
# 请提前创建空库：CREATE DATABASE flowdeck DEFAULT CHARACTER SET utf8mb4;
FLOWDECK_DB_DSN="root:<password>@tcp(127.0.0.1:3306)/flowdeck?charset=utf8mb4&parseTime=True&loc=Local" \
  make dev-server-mysql
```

> 首次初始化会自动内置以下演示账号（生产环境请及时修改密码或停用）：
> - 管理员：`admin` / `flowdeck-admin`（`ADMIN`）
> - 开发者：`developer` / `flowdeck-dev`（`MEMBER`）
> - 观察者：`viewer` / `flowdeck-viewer`（`VIEWER`）

### 挂载团队远程 Runner

在桌面端或网页端切换到 **「团队空间」→「团队管理」** 生成 90 天 Runner Token，随后在任意构建机/开发机上运行：

```bash
FLOWDECK_SERVER_URL=http://<server-host>:18421 \
FLOWDECK_RUNNER_TOKEN=<runner-token> \
FLOWDECK_RUNNER_TAGS=linux,go,docker \
  make dev-runner
```

---

## 📂 目录结构

```text
flowdeck/
├── .github/workflows/           # CI 测试与多平台 Tag 自动发版工作流
├── Makefile                     # 开发、测试、构建与发行打包命令
├── docs/                        # 架构与设计文档
├── core/                        # Go 1.25 统一后端内核 + CLI
│   ├── cmd/
│   │   ├── flowdeck-core/       # local | server | runner 统一启动入口
│   │   └── flowdeck/            # 快捷命令行工具
│   └── internal/
│       ├── api/                 # REST + SSE + WebSocket + Team Pull + MCP RPC
│       ├── auth/                # 四级 RBAC 与 Bearer Token 鉴权
│       ├── config/              # 运行模式与环境变量配置
│       ├── domain/              # 核心领域模型（Space / Project / Requirement / Bot / MCP / Memory / Chat / Autopilot）
│       ├── executor/            # 25+ CLI/ACP/API/Ollama 执行器、权限拦截器与进程组中止
│       ├── mcp/                 # 标准 MCP Client（stdio/http/sse）+ HTTP→MCP 网关
│       ├── notify/              # 可插拔外部通知（飞书 / 企微 / 钉钉 / Slack / Webhook）
│       ├── ptyterm/             # 内置 PTY 终端会话引擎
│       ├── runner/              # 反向 WebSocket Runner Hub 与本地桥接
│       ├── service/             # 状态机编排、需求群聊、Agent 对话交接、定时任务与全链路用量统计
│       ├── store/               # SQLite WAL / MySQL 8 自动迁移与种子数据
│       └── worktree/            # Git Worktree 隔离与 Unified Diff 引擎
├── web/                         # React 18 + TypeScript + Vite 前端工作台（支持亮暗双主题）
└── desktop/                     # Tauri 2 桌面端外壳（内嵌 Go Sidecar）
```

---

## 🛠 技术栈

- **后端内核**：Go 1.25、GORM（Pure-Go SQLite & MySQL 8）、Gorilla WebSocket、creack/pty、SSE
- **前端工作台**：React 18、TypeScript、Vite 6、Lucide Icons、XTerm.js
- **桌面壳**：Tauri 2（Rust）+ Go Sidecar 进程管理

---

## 🤝 参与贡献

欢迎提交 Issue、Feature Request 或 Pull Request！详情请参阅 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

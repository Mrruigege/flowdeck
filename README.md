<div align="center">

<img src="./web/public/icon.png" width="92" height="92" alt="FlowDeck Icon" />

# FlowDeck

**本地优先的多 AI Agent 研发工作台**  
*Local-First Multi-Agent Engineering Workbench*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![CI](https://github.com/Mrruigege/flowdeck/actions/workflows/ci.yml/badge.svg)](https://github.com/Mrruigege/flowdeck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Mrruigege/flowdeck?color=6366f1&label=Release)](https://github.com/Mrruigege/flowdeck/releases/latest)
[![Go](https://img.shields.io/badge/Go-1.25+-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-FFC131?logo=tauri&logoColor=black)](https://v2.tauri.app/)
[![React 18](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)

[为什么选择 FlowDeck](#-为什么选择-flowdeck) · [核心能力](#-核心能力) · [下载安装](#-下载与安装) · [快速上手](#-快速上手) · [源码开发](#-源码开发) · [参与贡献](./CONTRIBUTING.md)

</div>

---

## 💡 为什么选择 FlowDeck？

如今每个开发者的本机几乎都同时装着 **Claude Code、Codex、Gemini CLI、Cursor Agent、OpenCode、Ollama** 等多个 AI 编程工具，但在真实工程交付中，依然面临四个常见痛点：

- **工具割裂、上下文碎片化**：CLI 窗口、聊天界面、MCP 服务与项目规范散落各处，跨模型协作全靠人工复制粘贴。
- **复杂需求缺乏编排与质量卡点**：一个完整需求往往需要「架构设计 → 编码实现 → Code Review → 审阅 Diff → 合并主分支」多角色协同，单靠一个聊天框很难稳定收敛。
- **权限控制一刀切**：全自动执行担心误删文件或误推远端，步步手动敲命令又大幅拖慢效率。
- **数据与代码隐私顾虑**：不需要云端账号、不需要额外数据库运维，研发上下文与代码仓库应该完全留在你的本地机器上。

**FlowDeck** 以 **Go 1.25 单内核 + React 18 工作台 + Tauri 2 原生桌面壳** 打造开箱即用的本地多 Agent 研发中心：**零登录、零云端依赖、SQLite WAL 本地持久化 + Git Worktree 物理隔离**，把你本机的所有 AI 编程能力真正组织成一支高效、可控、可审计的研发小队。

---

## ✨ 核心能力

### 1. 统一接入 25+ Coding Agent 与大模型引擎
- **本机 CLI & ACP 协议引擎**：原生适配 Claude Code（`stream-json` 实时流）、Codex（JSONL 流 + 自动读取 `~/.codex/config.toml` 模型 + Codex Skills 自动挂载）、Gemini CLI、OpenCode、Cursor Agent、Copilot CLI、Kimi、Qwen、Aider、Goose、Cline 等 25+ 本机引擎。
- **云端流式 API & 本机 Ollama**：支持直连 Anthropic、OpenAI、DeepSeek、OpenRouter 等兼容接口，也支持零成本调用本机 Ollama 模型。

### 2. 需求协同群：流水线编排 + 裁判自治多 Agent 协作
- **两种协作范式自由切换**：
  - **流程模版模式**：可视化编排串行/并行阶段（如「设计 → 实现 → Review → 测试」），每个节点绑定专属 Bot、阶段提示词与产出规范，支持阶段间上下文无损交接。
  - **裁判自治模式（Autonomous Referee）**：只需勾选参与群聊的 Bot 并指定一位「裁判 Bot」，由裁判根据需求进度动态指派编码、修 Bug、Code Review，未通过审查自动打回重写，直到收敛交付。
- **人工审批卡点 & Git Worktree 隔离**：每次需求运行自动在独立 `git worktree` 分支执行，互不污染主仓库；卡点处实时查看 **Unified Diff**、阶段 Markdown 产物与内置 XTerm 终端，支持「批准推进 / 打回重做 / 一键合并回主分支」。
- **流式执行卡片与随时打断**：实时 SSE 卡片将「思考过程」「MCP / Tool 调用折叠日志」与「最终回复」分区呈现；执行中支持一键中止进程组并保留已完成输出，随时 `@指定Bot` 插话介入。

### 3. 持久化 Agent 对话与跨模型无缝交接
- 紧凑、无冗余的右侧时间分组对话历史，自动提炼每轮会话摘要，支持一键折叠与快速检索。
- 输入框底部随时切换任意 Bot，并自由控制 **「携带当前上下文交接」** 或 **「开启全新上下文段」**；支持粘贴截图/拖拽文件、原生 CLI 会话续接与一键打开内置终端接管。

### 4. 三档精细权限控制（Request Review / Auto / Turbo）
- **Request Review**：写文件、执行 Shell、敏感操作逐项弹出审批确认。
- **Auto（默认）**：常规只读与低风险操作自动放行；遇到越权写入或高风险命令实时拦截并弹窗，支持 **「仅允许本次执行」单次提权**，不改变你的默认安全策略。
- **Turbo**：全自动放行，适用于隔离 Worktree 或高频批处理任务。

### 5. MCP 中心（标准 MCP + HTTP→MCP 零代码网关）、Skills 与规范记忆
- **标准 MCP 服务**：原生支持 `stdio`、`http`、`sse` 三种传输模式，支持直接粘贴主流 MCP JSON 配置导入、自动探测工具列表与参数 Schema、在线试调。
- **HTTP→MCP 零代码网关（`POST /api/v1/mcp/rpc`）**：导入 OpenAPI / Swagger 文档即可将内部 HTTP 接口（Jenkins、Jira、内部发布平台等）一键封装为标准 MCP 工具组，支持按分组批量挂载到 Bot。
- **Skills 与规范记忆**：支持 Markdown 源码直接粘贴或本地目录导入 Skill（同时兼容 Claude 与 Codex 挂载）；支持沉淀**全局/项目两级规范记忆**（如代码风格、输出语言约束），稳定注入全链路对话与流水线上下文。

### 6. 定时任务（Autopilot）与全链路用量监控
- **定时自动化**：通过 Cron 表达式或本地 Webhook 定时唤醒指定 Bot 执行巡检、日报汇总、依赖审查等任务。
- **精细化 Token 用量监控**：统一汇总 Agent 对话、需求群 `@调用`、流水线节点、定时任务与 MCP 调用 5 大来源，精确采集 Prompt Cache Token，严格区分 Provider 与真实底层模型，支持多维度趋势图与服务端分页明细检索。

---

## 🏗 架构总览

```mermaid
flowchart LR
    subgraph Desktop["桌面端与界面"]
        Tauri["FlowDeck Desktop\n(Tauri 2 · macOS / Windows)"]
        Web["React 18 + Vite 工作台"]
    end

    subgraph Core["Go 1.25 本地内核 (flowdeck-core)"]
        API["REST / SSE / WebSocket / MCP RPC\n127.0.0.1:18420"]
        Engine["状态机流水线 · 裁判自治 · 对话交接\n权限拦截 · 定时任务 · 用量统计"]
        DB["SQLite WAL\n(~/.flowdeck/flowdeck.db)"]
    end

    subgraph Local["本机执行生态"]
        CLI["25+ Local CLI / ACP\n(Claude / Codex / Gemini / ...)"]
        LLM["LLM API & Ollama"]
        MCP["Standard MCP (stdio/http/sse)\n& HTTP→MCP Gateway"]
        Git["Git Worktree 隔离引擎\n+ 内置 PTY/XTerm 终端"]
    end

    Tauri --> API
    Web --> API
    API --> Engine
    Engine --> DB
    Engine --> CLI
    Engine --> LLM
    Engine --> MCP
    Engine --> Git
```

---

## 📦 下载与安装

前往 [**GitHub Releases**](https://github.com/Mrruigege/flowdeck/releases/latest) 下载对应平台的最新安装包：

| 平台 | 推荐安装包 | 说明 |
| --- | --- | --- |
| **macOS (Apple Silicon M1/M2/M3/M4)** | `FlowDeck_*_aarch64.dmg` | 拖入 `Applications` 即可使用，已内置 `flowdeck-core` Sidecar |
| **macOS (Intel)** | `FlowDeck_*_x64.dmg` | Intel Mac 桌面安装包 |
| **Windows (x64)** | `FlowDeck_*_x64-setup.exe` / `.msi` | Windows 桌面安装程序 |
| **CLI 二进制** | `flowdeck-cli-v*-<os>-<arch>.tar.gz` / `.zip` | 包含 `flowdeck-core` 核心与 `flowdeck` 命令行工具 |

> **macOS 首次打开提示「已损坏 / 无法验证开发者」？**  
> 开源版本暂未配置 Apple Developer 公证签名。将 `FlowDeck.app` 拖入「应用程序」后，在终端执行一次以下命令解除隔离属性即可正常打开：
> ```bash
> xattr -cr /Applications/FlowDeck.app
> ```

---

## ⚡ 快速上手

1. **打开 FlowDeck**：启动桌面端后自动拉起内置 `flowdeck-core`（监听 `127.0.0.1:18420`），无需注册或登录。
2. **添加本机 Bot**：进入「我的 BOTS」，一键选用已安装的 Claude Code / Codex / Gemini CLI 等本机引擎，或配置任意 OpenAI / Anthropic 兼容 API 与 Ollama 模型。
3. **装备能力（可选）**：在「MCP 中心」「SKILLS」「规范记忆」中接入你的工具与个人偏好规范，勾选挂载到对应 Bot。
4. **开始研发**：
   - 在 **「Agent 对话」** 中进行日常问答、代码排查，并随时切换不同 Agent 接力。
   - 在 **「我的项目」** 中选择本地 Git 仓库目录，创建需求并选择「流程模版」或「裁判自治群」，实时观看多 Agent 在隔离 Worktree 中协同编码与审阅 Diff。

---

## 🛠 源码开发

### 环境依赖
- **Go**: `1.25+`
- **Node.js**: `20+`
- **Git**: `2.30+`（需支持 `git worktree`）
- **Rust**: 最新 stable（仅构建 Tauri 2 桌面端时需要）

### 本地开发模式

```bash
git clone https://github.com/Mrruigege/flowdeck.git
cd flowdeck

# 终端 1：启动 Go 本地核心服务 (http://127.0.0.1:18420)
make dev-core

# 终端 2：启动 React 前端工作台 (http://127.0.0.1:5174)
make dev-web
```

浏览器访问 `http://127.0.0.1:5174` 即可开始调试。

### 构建桌面端与测试

```bash
# 本地启动 Tauri 桌面开发窗口
make build-sidecar
make dev-desktop

# 构建生产级桌面安装包（.app / .dmg 或 .msi / .exe）
make build-desktop

# 运行后端全量竞态测试 & 前端类型检查和构建
cd core && go vet ./... && go test -race -count=1 ./...
cd web && npx tsc --noEmit && npm run build
```

---

## 📂 目录结构

```text
flowdeck/
├── .github/workflows/           # CI 自动测试与多平台 Release 发版工作流
├── Makefile                     # 本地开发、测试与打包快捷命令
├── core/                        # Go 1.25 本地后端内核 + CLI
│   ├── cmd/
│   │   ├── flowdeck-core/       # 本地 Sidecar 核心服务入口
│   │   └── flowdeck/            # 命令行工具
│   └── internal/
│       ├── api/                 # REST / SSE / WebSocket / MCP RPC 接口层
│       ├── config/              # 本地配置与环境变量
│       ├── domain/              # 核心领域模型（Project / Requirement / Bot / MCP / Skill / Memory / Chat / Autopilot）
│       ├── executor/            # 25+ CLI/ACP/API/Ollama 执行器、权限拦截与进程中止
│       ├── mcp/                 # 标准 MCP Client (stdio/http/sse) & HTTP→MCP 网关
│       ├── netguard/            # 本地网络与出站安全校验
│       ├── notify/              # 外部通知渠道（飞书 / 企微 / 钉钉 / Slack / Webhook）
│       ├── ptyterm/             # 内置 PTY 终端引擎
│       ├── service/             # 流水线编排、需求群聊、裁判自治、Codex Skills、Agent 对话交接、定时任务与用量统计
│       ├── store/               # SQLite WAL 存储与自动迁移
│       └── worktree/            # Git Worktree 隔离与 Unified Diff 引擎
├── web/                         # React 18 + TypeScript + Vite 6 前端工作台（支持亮暗双主题）
└── desktop/                     # Tauri 2 (Rust) 原生桌面端外壳（内嵌 Go Sidecar）
```

---

## 🤝 参与贡献

欢迎提交 Issue、建议或 Pull Request！详情请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

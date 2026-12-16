package executor

import (
	"os/exec"
	"strings"
)

// AgentProtocol describes how FlowDeck communicates with a local CLI coding agent.
type AgentProtocol string

const (
	// ProtocolClaudeStream uses Claude Code's native stream-json + partial-messages + --mcp-config.
	ProtocolClaudeStream AgentProtocol = "claude_stream"
	// ProtocolCodexJSON uses OpenAI Codex CLI's `codex exec --json` JSONL protocol.
	ProtocolCodexJSON AgentProtocol = "codex_json"
	// ProtocolACP uses the standard Agent Client Protocol (JSON-RPC 2.0 over stdio),
	// giving streaming thoughts/text, structured tool cards, MCP server injection, and permission gating.
	ProtocolACP AgentProtocol = "acp"
	// ProtocolCLIStdio invokes a one-shot non-interactive CLI command and streams stdout/stderr.
	ProtocolCLIStdio AgentProtocol = "cli_stdio"
)

// AgentSpec is a single declarative entry in FlowDeck's local Coding Agent registry.
// Inspired by stablyai/orca's declarative catalog + unified ACP layer: adding a new ACP agent
// requires only a small struct entry here instead of a bespoke parser.
type AgentSpec struct {
	ID                string            `json:"id"`
	Name              string            `json:"name"`
	Vendor            string            `json:"vendor"`
	Description       string            `json:"description"`
	Protocol          AgentProtocol     `json:"protocol"`
	Command           string            `json:"command"`
	CommandAliases    []string          `json:"commandAliases,omitempty"`
	ACPArgs           []string          `json:"-"`
	Env               map[string]string `json:"-"`
	SupportsMCP       bool              `json:"supportsMcp"`
	SupportsStreaming bool              `json:"supportsStreaming"`
	InstallHint       string            `json:"installHint,omitempty"`
}

// BuiltinAgentCatalog lists the built-in local CLI Coding Agents supported by FlowDeck.
// Ordering determines display order within each group.
var BuiltinAgentCatalog = []AgentSpec{
	// === Native Deep Protocols ===
	{
		ID:                "claude",
		Name:              "Claude Code",
		Vendor:            "Anthropic",
		Description:       "复用本机 Claude 登录态，支持流式思考卡片、工具调用与 --mcp-config",
		Protocol:          ProtocolClaudeStream,
		Command:           "claude",
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @anthropic-ai/claude-code",
	},
	{
		ID:                "codex",
		Name:              "OpenAI Codex CLI",
		Vendor:            "OpenAI",
		Description:       "调用本机 codex exec --json，适合代码生成、自动修改与跨模型审查",
		Protocol:          ProtocolCodexJSON,
		Command:           "codex",
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @openai/codex",
	},

	// === Unified ACP (Agent Client Protocol) Coding Agents ===
	{
		ID:                "gemini",
		Name:              "Gemini CLI",
		Vendor:            "Google",
		Description:       "基于 ACP 协议直连本机 Gemini CLI，支持流式卡片、超长上下文与 MCP",
		Protocol:          ProtocolACP,
		Command:           "gemini",
		ACPArgs:           []string{"--acp"},
		Env:               map[string]string{"NO_BROWSER": "true"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @google/gemini-cli",
	},
	{
		ID:                "opencode",
		Name:              "OpenCode",
		Vendor:            "OpenCode",
		Description:       "开源多模型终端 Agent，通过 ACP 协议支持流式工具卡片与 MCP 透传",
		Protocol:          ProtocolACP,
		Command:           "opencode",
		CommandAliases:    []string{"opencode2"},
		ACPArgs:           []string{"acp"},
		Env:               map[string]string{"OPENCODE_CLIENT": "acp", "OPENCODE_ENABLE_QUESTION_TOOL": "false"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "brew install anomalyco/tap/opencode",
	},
	{
		ID:                "cursor",
		Name:              "Cursor Agent CLI",
		Vendor:            "Cursor",
		Description:       "复用本机 Cursor 订阅通过 ACP 协议执行代码分析与自动修改",
		Protocol:          ProtocolACP,
		Command:           "cursor-agent",
		ACPArgs:           []string{"--disable-auto-update", "acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "curl https://cursor.com/install -fsS | bash",
	},
	{
		ID:                "copilot",
		Name:              "GitHub Copilot CLI",
		Vendor:            "GitHub",
		Description:       "调用 GitHub Copilot CLI ACP 模式，原生支持流式输出与 MCP 工具",
		Protocol:          ProtocolACP,
		Command:           "copilot",
		ACPArgs:           []string{"--acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @github/copilot",
	},
	{
		ID:                "kimi",
		Name:              "Kimi CLI",
		Vendor:            "Moonshot",
		Description:       "月之暗面 Kimi Coding Agent，通过 ACP 接入流式卡片与 MCP",
		Protocol:          ProtocolACP,
		Command:           "kimi",
		CommandAliases:    []string{"kimi-code"},
		ACPArgs:           []string{"acp"},
		Env:               map[string]string{"KIMI_CODE_NO_AUTO_UPDATE": "1"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "uv tool install kimi-cli",
	},
	{
		ID:                "qwen-code",
		Name:              "Qwen Code CLI",
		Vendor:            "Alibaba",
		Description:       "通义千问 Qwen Code CLI，支持 ACP 流式思考、代码编辑与 MCP",
		Protocol:          ProtocolACP,
		Command:           "qwen",
		ACPArgs:           []string{"--acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @qwen-code/qwen-code",
	},
	{
		ID:                "codebuddy",
		Name:              "CodeBuddy CLI",
		Vendor:            "Tencent",
		Description:       "腾讯 CodeBuddy Coding Agent，通过 ACP 协议接入流式卡片与 MCP",
		Protocol:          ProtocolACP,
		Command:           "codebuddy",
		CommandAliases:    []string{"cbc"},
		ACPArgs:           []string{"--acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @tencent-ai/codebuddy-code",
	},
	{
		ID:                "qoder-cn",
		Name:              "Qoder CLI (国内版)",
		Vendor:            "Qoder",
		Description:       "Qoder CLI 国内版，通过 ACP 协议支持流式卡片与 MCP",
		Protocol:          ProtocolACP,
		Command:           "qoderclicn",
		CommandAliases:    []string{"qodercn"},
		ACPArgs:           []string{"--acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @qoder-ai/qodercli-cn",
	},
	{
		ID:                "qoder",
		Name:              "Qoder CLI",
		Vendor:            "Qoder",
		Description:       "Qoder CLI 国际版，通过 ACP 协议支持流式卡片与 MCP",
		Protocol:          ProtocolACP,
		Command:           "qodercli",
		CommandAliases:    []string{"qoder"},
		ACPArgs:           []string{"--acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @qoder-ai/qodercli",
	},
	{
		ID:                "kiro",
		Name:              "Kiro CLI",
		Vendor:            "AWS",
		Description:       "AWS Kiro Coding Agent，基于 ACP 协议接入流式输出与 MCP",
		Protocol:          ProtocolACP,
		Command:           "kiro-cli",
		ACPArgs:           []string{"acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "curl -fsSL https://cli.kiro.dev/install | bash",
	},
	{
		ID:                "goose",
		Name:              "Goose CLI",
		Vendor:            "Block",
		Description:       "开源可扩展开发 Agent，支持 ACP 协议与丰富 MCP 生态",
		Protocol:          ProtocolACP,
		Command:           "goose",
		ACPArgs:           []string{"acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "brew install block-goose-cli",
	},
	{
		ID:                "cline",
		Name:              "Cline CLI",
		Vendor:            "Cline",
		Description:       "Cline 终端版 Agent，通过 ACP 协议运行在本地项目目录",
		Protocol:          ProtocolACP,
		Command:           "cline",
		ACPArgs:           []string{"--acp"},
		Env:               map[string]string{"CLINE_SESSION_BACKEND_MODE": "local"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g cline",
	},
	{
		ID:                "droid",
		Name:              "Factory Droid",
		Vendor:            "Factory",
		Description:       "Factory Droid CLI，通过 exec --output-format acp 接入流式卡片",
		Protocol:          ProtocolACP,
		Command:           "droid",
		ACPArgs:           []string{"exec", "--output-format", "acp"},
		Env:               map[string]string{"DROID_DISABLE_AUTO_UPDATE": "true", "FACTORY_DROID_AUTO_UPDATE_ENABLED": "false"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "curl -fsSL https://app.factory.ai/cli | sh",
	},
	{
		ID:                "grok",
		Name:              "Grok CLI",
		Vendor:            "xAI",
		Description:       "xAI Grok CLI Agent，通过 ACP 协议支持流式推理与工具调用",
		Protocol:          ProtocolACP,
		Command:           "grok",
		ACPArgs:           []string{"agent"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @xai-org/grok-cli",
	},
	{
		ID:                "auggie",
		Name:              "Augment Auggie",
		Vendor:            "Augment",
		Description:       "Augment Code CLI，擅长大型代码库语义检索与重构",
		Protocol:          ProtocolACP,
		Command:           "auggie",
		ACPArgs:           []string{"--acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @augmentcode/auggie",
	},
	{
		ID:                "kilo",
		Name:              "Kilo Code CLI",
		Vendor:            "Kilo",
		Description:       "Kilo Code 开源多模型 Agent，支持 ACP 流式卡片与 MCP",
		Protocol:          ProtocolACP,
		Command:           "kilo",
		CommandAliases:    []string{"kilocode"},
		ACPArgs:           []string{"acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @kilocode/cli",
	},
	{
		ID:                "hermes",
		Name:              "Hermes Agent",
		Vendor:            "Nous",
		Description:       "Nous Hermes CLI Agent，通过 ACP 协议执行编程任务",
		Protocol:          ProtocolACP,
		Command:           "hermes",
		ACPArgs:           []string{"acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "pip install hermes-agent",
	},
	{
		ID:                "devin",
		Name:              "Devin CLI",
		Vendor:            "Cognition",
		Description:       "Cognition Devin 终端 Agent，支持 ACP 协议接入",
		Protocol:          ProtocolACP,
		Command:           "devin",
		ACPArgs:           []string{"acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @cognition/devin",
	},
	{
		ID:                "dsh",
		Name:              "DeepSeek Harness",
		Vendor:            "DeepSeek",
		Description:       "DeepSeek 原生 Agent Harness，通过 --profile acp 接入",
		Protocol:          ProtocolACP,
		Command:           "dsh",
		ACPArgs:           []string{"--profile", "acp"},
		SupportsMCP:       true,
		SupportsStreaming: true,
		InstallHint:       "cargo install dsh",
	},

	// === General Non-Interactive CLI Fallback ===
	{
		ID:                "aider",
		Name:              "Aider CLI",
		Vendor:            "Aider",
		Description:       "经典 Git 原生 AI 结对编程工具（aider --message 自动改代码）",
		Protocol:          ProtocolCLIStdio,
		Command:           "aider",
		SupportsMCP:       false,
		SupportsStreaming: true,
		InstallHint:       "pip install aider-chat",
	},
	{
		ID:                "amp",
		Name:              "Sourcegraph Amp",
		Vendor:            "Sourcegraph",
		Description:       "Sourcegraph Amp 编程助手（非交互命令行模式）",
		Protocol:          ProtocolCLIStdio,
		Command:           "amp",
		SupportsMCP:       false,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @sourcegraph/amp",
	},
	{
		ID:                "trae",
		Name:              "TRAE CLI",
		Vendor:            "ByteDance",
		Description:       "字节 TRAE 命令行 Agent（traecli）",
		Protocol:          ProtocolCLIStdio,
		Command:           "traecli",
		SupportsMCP:       false,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @trae/cli",
	},
	{
		ID:                "pi",
		Name:              "Pi Coding Agent",
		Vendor:            "pi.dev",
		Description:       "轻量可扩展终端 Agent（pi）",
		Protocol:          ProtocolCLIStdio,
		Command:           "pi",
		SupportsMCP:       false,
		SupportsStreaming: true,
		InstallHint:       "npm install -g @mariozechner/pi-coding-agent",
	},
}

// LookupAgentSpec finds a catalog entry by its canonical ID, primary command, or any alias.
func LookupAgentSpec(provider string) (AgentSpec, bool) {
	key := strings.ToLower(strings.TrimSpace(provider))
	if key == "" {
		return AgentSpec{}, false
	}
	for _, spec := range BuiltinAgentCatalog {
		if spec.ID == key || strings.ToLower(spec.Command) == key {
			return spec, true
		}
		for _, alias := range spec.CommandAliases {
			if strings.ToLower(alias) == key {
				return spec, true
			}
		}
	}
	return AgentSpec{}, false
}

// ResolveSpecBinary searches PATH for the spec's primary command and aliases, returning
// the matched command name and absolute resolved path.
func ResolveSpecBinary(spec AgentSpec) (matchedCmd string, resolvedPath string, ok bool) {
	candidates := make([]string, 0, 1+len(spec.CommandAliases))
	if spec.Command != "" {
		candidates = append(candidates, spec.Command)
	}
	candidates = append(candidates, spec.CommandAliases...)
	for _, cmd := range candidates {
		if path, err := exec.LookPath(cmd); err == nil && path != "" {
			return cmd, path, true
		}
	}
	return spec.Command, "", false
}

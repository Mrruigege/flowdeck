# FlowDeck 统一工作台：可展开侧边栏 + Project 需求群聊 + 灵活机器人挂载设计

## 1. 设计目标
解决本地 Worktree 工作台与团队控制台割裂、侧边栏纯图标过窄、Workflow 交互缺乏群聊协作感，以及机器人执行位置不够透明灵活的问题：
1. **可展开/折叠侧边栏**：默认展开（`244px`，图标 + 中文标签 + 徽章 + 数据库/连接状态），支持一键折叠为紧凑模式（`52px`）并持久化。
2. **统一工作台结构**：以 `Project → 需求群聊室` 为主工作流，右侧可切换三合一上下文抽屉（链路进度图 / Git Diff 与行内批注 / 本地 Worktree 终端）；能力中心与运维治理收敛在侧边栏下半区。
3. **拉群式多 Agent 协同**：发起需求 = 选 Project + 选流程模板（自动拉入对应机器人）+ 可按节点临时覆盖挂载的机器人 + 一句话描述 → 建群并按流程接力；同时支持在群里随时 `@任意机器人` 插话交互。
4. **显式机器人挂载与下发覆盖**：在流程编排节点直接选择具体机器人（清晰标注云端 `BUILTIN_API` / 本地 `LOCAL_CLI` / `REMOTE_RUNNER` / `LOCAL_OLLAMA`），下发/发起需求时允许按节点覆盖机器人，本次运行严格按挂载的机器人执行。
5. **群聊一等卡点（Gate）**：`auto_gate` 失败自动把日志发群并打回修复；`human_gate` 在群内弹出结构化审批卡片（通过 / 展开 Diff / 打回修复 / 本地终端接管），联动收件箱与 Webhook 通知。

## 2. 数据模型与后端接口

### 2.1 新增表：`requirement_messages`
```go
type RequirementMessage struct {
    ID             uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
    UID            string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
    RequirementUID string    `gorm:"size:64;not null;index" json:"requirementUid"`
    RunUID         string    `gorm:"size:64;index" json:"runUid,omitempty"`
    StageUID       string    `gorm:"size:64;index" json:"stageUid,omitempty"`
    NodeKey        string    `gorm:"size:64" json:"nodeKey,omitempty"`
    MsgKind        string    `gorm:"size:24;default:text;not null" json:"msgKind"` // text | stage_event | gate_card | artifact | system
    SenderType     string    `gorm:"size:16;not null" json:"senderType"`           // user | agent | system
    SenderName     string    `gorm:"size:128;not null" json:"senderName"`
    RoleKey        string    `gorm:"size:64" json:"roleKey,omitempty"`
    BotUID         string    `gorm:"size:64" json:"botUid,omitempty"`
    ExecutorKind   string    `gorm:"size:32" json:"executorKind,omitempty"`
    Content        string    `gorm:"type:longtext;not null" json:"content"`
    MetaJSON       string    `gorm:"type:text" json:"metaJson,omitempty"`
    CreatedAt      time.Time `json:"createdAt"`
}
```

### 2.2 节点级机器人显式挂载与运行期覆盖
- `GraphNode` 新增可选字段 `BotUID string \`json:"botUid,omitempty"\``：流程编排中既可只设 `Role`，也可直接指定具体 `BotUID`。
- `WorkflowRun` 新增可选字段 `NodeBotOverridesJSON string \`gorm:"type:text" json:"nodeBotOverridesJson,omitempty"\``：发起需求群时用户对各节点机器人的临时覆盖（`map[nodeKey]botUid`），不修改团队原模板。
- 机器人解析优先级：`run.NodeBotOverrides[node.Key]` → `node.BotUID` → 按 `node.Role` 匹配团队/个人机器人。

### 2.3 新增 API 端点
- `GET /api/v1/requirements/{uid}/messages`：拉取需求群聊完整消息流（含群成员机器人列表与关联最新 Run）。
- `POST /api/v1/requirements/{uid}/messages`：在群内发送消息，支持 `mentionBotUid`（`@机器人` 即时唤起该机器人并写入回复消息，支持携带项目规则与群聊历史上下文）。
- `POST /api/v1/requirements/{uid}/runs`：扩展支持 `nodeBotOverrides: Record<string, string>`。
- `POST /api/v1/requirements/launch-group`：一站式「拉群发起需求」原子接口（创建 Requirement + 写入开场用户消息 + 拉群系统提示 + 立即启动 WorkflowRun，返回 Requirement + Run + 初始消息）。

## 3. 前端组件结构
- `App.tsx`：统一三栏外壳（可折叠侧边栏 + 主工作区 + 底部状态栏），侧边栏包含 Project → 需求树、本地自由 Worktree 入口、收件箱、能力与治理分区、团队服务器连接状态卡。
- `RequirementGroupRoom.tsx`（新建）：多 Agent 需求群聊主画布 + 顶部阶段进度条 + 群内卡点审批卡片 + `@机器人` 输入栏 + 右侧可开关三合一抽屉（链路进度图 / Diff 审阅 / 本地 Worktree PTY 终端）。
- `LaunchGroupModal.tsx`（新建）：拉群式新建需求弹窗（选 Project → 选模板 → 预览并按节点灵活替换云端/本地机器人 → 填需求描述 → 一键拉群启动）。
- `ProjectsManageModal.tsx`（新建）：快速新建/管理 Project 与绑定仓库，直接联动侧边栏 Project 树。
- `PipelinesView.tsx`：AI 节点属性面板增加「绑定具体机器人」下拉（清晰标注云端/本地执行器），支持“按角色自动匹配”或“指定具体机器人”。

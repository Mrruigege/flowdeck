# Contributing to FlowDeck

感谢你关注并愿意参与 **FlowDeck** 的建设！

## 开发环境要求

- **Go**: `1.25+`
- **Node.js**: `20+`
- **Rust**: 最新 stable（仅打包 Tauri 2 桌面端时需要）
- **Git**: `2.30+`（支持 `git worktree`）

## 本地启动

```bash
# 终端 1：启动本地 Go 内核（http://127.0.0.1:18420）
make dev-core

# 终端 2：启动 React 前端开发服务器（http://127.0.0.1:5174）
make dev-web
```

## 提交规范与验证

在发起 Pull Request 前，请确保本地验证通过：

```bash
# 1. Go 静态检查与全量竞态测试
cd core && go vet ./... && go test -race -count=1 ./...

# 2. TypeScript 类型检查与生产构建
cd web && npx tsc --noEmit && npm run build
```

推荐遵循 Conventional Commits 风格：`feat:`、`fix:`、`refactor:`、`docs:`、`test:`、`chore:`。

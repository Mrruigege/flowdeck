.PHONY: dev-core dev-server dev-runner dev-web test-core build-core build-cli build-sidecar dev-desktop build-desktop

TARGET_TRIPLE := $(shell rustc -vV 2>/dev/null | sed -n 's/host: //p')

dev-core:
	cd core && go run ./cmd/flowdeck-core --mode=local --addr=127.0.0.1:18420

dev-server:
	cd core && go run ./cmd/flowdeck-core --mode=server --addr=0.0.0.0:18421 --data-dir=$(HOME)/.flowdeck-server

dev-server-mysql:
	cd core && go run ./cmd/flowdeck-core --mode=server --addr=0.0.0.0:18421 --db-driver=mysql --db-dsn="$${FLOWDECK_DB_DSN:-root:devflow123@tcp(127.0.0.1:3306)/flowdeck?charset=utf8mb4&parseTime=True&loc=Asia%2FShanghai}"

dev-runner:
	cd core && go run ./cmd/flowdeck-core --mode=runner --server-url=$${FLOWDECK_SERVER_URL:-http://127.0.0.1:18421} --token=$${FLOWDECK_RUNNER_TOKEN} --runner-tags=$${FLOWDECK_RUNNER_TAGS:-local}

dev-web:
	cd web && npm install && npm run dev

test-core:
	cd core && go test -race -count=1 -v ./...

build-core:
	cd core && go build -o ../dist/flowdeck-core ./cmd/flowdeck-core

build-cli:
	cd core && go build -o ../dist/flowdeck ./cmd/flowdeck

build-sidecar:
	@if [ -z "$(TARGET_TRIPLE)" ]; then \
		echo "未检测到 rustc，请先安装 Rust 工具链 (https://rustup.rs) 或显式传入 TARGET_TRIPLE"; \
		exit 1; \
	fi
	mkdir -p desktop/src-tauri/binaries
	cd core && go build -trimpath -ldflags="-s -w" -o ../desktop/src-tauri/binaries/flowdeck-core-$(TARGET_TRIPLE) ./cmd/flowdeck-core

dev-desktop:
	cd desktop && npm run dev

build-desktop: build-sidecar
	cd desktop && npm run build

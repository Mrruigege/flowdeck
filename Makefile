.PHONY: dev-core dev-web test-core build-core build-cli build-sidecar dev-desktop build-desktop package-release

VERSION ?= v0.2.1
TARGET_TRIPLE := $(shell rustc -vV 2>/dev/null | sed -n 's/host: //p')

dev-core:
	cd core && go run ./cmd/flowdeck-core --mode=local --addr=127.0.0.1:18420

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

package-release: build-desktop
	mkdir -p dist/release-$(VERSION)
	cd core && go build -trimpath -ldflags="-s -w" -o ../dist/release-$(VERSION)/flowdeck-core ./cmd/flowdeck-core
	cd core && go build -trimpath -ldflags="-s -w" -o ../dist/release-$(VERSION)/flowdeck ./cmd/flowdeck
	tar -czf dist/release-$(VERSION)/flowdeck-cli-$(VERSION)-$(shell go env GOOS)-$(shell go env GOARCH).tar.gz -C dist/release-$(VERSION) flowdeck-core flowdeck
	rm -f dist/release-$(VERSION)/flowdeck-core dist/release-$(VERSION)/flowdeck
	@for dmg in desktop/src-tauri/target/release/bundle/dmg/*.dmg; do \
		if [ -f "$$dmg" ]; then \
			cp "$$dmg" "dist/release-$(VERSION)/FlowDeck-$(VERSION)-$(shell go env GOOS)-$(shell go env GOARCH).dmg"; \
		fi; \
	done
	cd dist/release-$(VERSION) && shasum -a 256 * > SHA256SUMS.txt
	@echo "Release artifacts ready in dist/release-$(VERSION):"
	@ls -lh dist/release-$(VERSION)

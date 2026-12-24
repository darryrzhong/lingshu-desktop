.PHONY: bootstrap-bun check-backend build-web build-desktop build-prompt-template-pack dev-backend dev-web

ROOT_DIR := $(CURDIR)
BUN_VERSION := 1.4.2
BUN_BIN := $(ROOT_DIR)/.tools/bun/bun
export PATH := $(ROOT_DIR)/.tools/bun:$(PATH)
export GOTOOLCHAIN := local

bootstrap-bun:
	@if [ -x "$(BUN_BIN)" ] && [ "$$($(BUN_BIN) --version)" = "$(BUN_VERSION)" ]; then \
		echo "Local bun $(BUN_VERSION) ready: $(BUN_BIN)"; \
	else \
		echo "Installing project-local bun v$(BUN_VERSION) into .tools/bun ..."; \
		mkdir -p "$(ROOT_DIR)/.tools/bun" "$(ROOT_DIR)/.tmp"; \
		curl -fL "https://github.com/oven-sh/bun/releases/download/bun-v$(BUN_VERSION)/bun-darwin-aarch64.zip" -o "$(ROOT_DIR)/.tmp/bun-$(BUN_VERSION).zip"; \
		echo "90987a3a16d7db556d886ac3d551e7b6d3edf0a1cf43acaed622e8676be1d12f  $(ROOT_DIR)/.tmp/bun-$(BUN_VERSION).zip" | shasum -a 256 -c -; \
		unzip -q -o "$(ROOT_DIR)/.tmp/bun-$(BUN_VERSION).zip" -d "$(ROOT_DIR)/.tools/bun"; \
		mv "$(ROOT_DIR)/.tools/bun/bun-darwin-aarch64/bun" "$(BUN_BIN)"; \
		rm -rf "$(ROOT_DIR)/.tools/bun/bun-darwin-aarch64" "$(ROOT_DIR)/.tmp/bun-$(BUN_VERSION).zip"; \
		chmod +x "$(BUN_BIN)"; \
	fi

check-backend:
	cd "$(ROOT_DIR)/backend" && go test ./internal/lingshu/... ./internal/workspacesettings/... ./internal/handler -run 'TestProbe|TestService|TestWorkspace'

build-web: bootstrap-bun
	cd "$(ROOT_DIR)/web" && bun install --frozen-lockfile && bun run build:desktop

build-desktop: bootstrap-bun
	mkdir -p "$(ROOT_DIR)/backend/cmd/desktop/build"
	cp "$(ROOT_DIR)/assets/app-icon.png" "$(ROOT_DIR)/backend/cmd/desktop/build/appicon.png"
	cd "$(ROOT_DIR)/backend/cmd/desktop" && CGO_ENABLED=1 go run github.com/wailsapp/wails/v2/cmd/wails@v2.16.0 build -clean -trimpath

PROMPT_TEMPLATE_PACK_VERSION ?= $(shell date -u +%Y.%m.%d)
PROMPT_TEMPLATE_PACK_OUT_DIR ?= $(ROOT_DIR)/dist/prompt-template-pack

build-prompt-template-pack:
	python3 "$(ROOT_DIR)/scripts/build-prompt-template-pack.py" \
		--pack-version "$(PROMPT_TEMPLATE_PACK_VERSION)" \
		--out-dir "$(PROMPT_TEMPLATE_PACK_OUT_DIR)" \
		$(if $(PROMPT_TEMPLATE_SOURCE_DIR),--source-dir "$(PROMPT_TEMPLATE_SOURCE_DIR)",) \
		$(if $(PROMPT_TEMPLATE_RELEASE_REPO),--release-repo "$(PROMPT_TEMPLATE_RELEASE_REPO)",) \
		$(if $(PROMPT_TEMPLATE_DOWNLOAD_BASE_URL),--download-base-url "$(PROMPT_TEMPLATE_DOWNLOAD_BASE_URL)",)

DEV_DATA_DIR := $(ROOT_DIR)/.local/dev-data
DEV_OWNER_TOKEN_FILE := $(DEV_DATA_DIR)/agent_owner_token

dev-backend:
	cd "$(ROOT_DIR)/backend" && CANVAS_BACKEND_DATA_DIR="$(DEV_DATA_DIR)" BEEFTV_UI_BOOTSTRAP=1 go run ./cmd/server

dev-web: bootstrap-bun
	@token="$${VITE_OWNER_TOKEN:-}"; \
	if [ -z "$$token" ] && [ -r "$(DEV_OWNER_TOKEN_FILE)" ]; then \
		token="$$(tr -d '\r\n' < "$(DEV_OWNER_TOKEN_FILE)")"; \
	elif [ -z "$$token" ]; then \
		echo "提示：未检测到 $(DEV_OWNER_TOKEN_FILE)，请先启动 make dev-backend 后再重启 make dev-web，否则 /api/ops 写操作将返回 403。"; \
	fi; \
	cd "$(ROOT_DIR)/web" && VITE_OWNER_TOKEN="$$token" bun run dev

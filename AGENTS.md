# 灵枢桌面端（lingshu-desktop）项目规范

## 项目定位与核心功能

灵枢桌面端（`lingshu-desktop`）是面向个人与内部团队的本地图片创作画布桌面应用，基于 BeefTV `v3.0.3`（Go + Wails v2 + React 19 / Vite 8 / Tailwind CSS 4）二次裁剪开发，**仅保留图片生成、参考图编辑与画布资产管理能力**，全部生图与模型调用通过进程内引入同级项目 `lingshu/pkg/lingshu` 与 `lingshu/pkg/domain` Go SDK 直接执行，独立打包态不内嵌 `lingshu` CLI 二进制。

- 无限画布：图片节点、提示词节点、节点连线传递 1--16 张参考图、分组与版本对比。
- 灵枢原生引擎：进程内复用 `lingshu/pkg/lingshu` SDK 的 Responses／Images 双接口、自动六场景选模、比例预设、独立透明 PNG 标注层（`markup`）、6 阶段实时进度回调与原字节离线存储；服务商配置独立保存在应用私有目录 `<appDataDir>/lingshu-providers.json`。

## 核心目录结构

```text
lingshu-desktop/
├── backend/                     # Go 本地服务与 Wails v2 桌面壳
│   ├── cmd/desktop/             # Wails 桌面入口与打包配置（wails.json）
│   ├── cmd/server/              # 纯 HTTP 开发调试入口
│   └── internal/
│       ├── lingshu/             # 独立服务商存储（ProviderStore）、进程内 SDK 服务与结果映射
│       ├── workspacesettings/   # 工作区偏好持久化与设置快照
│       ├── handler/             # 本机回环 HTTP／SSE 路由（含服务商 CRUD 与按需查看密钥）
│       └── task/                # 任务队列、状态流转与画布回填
├── web/                         # React 19 + TypeScript + Vite 8 画布前端
├── assets/                      # 应用图标与静态资源（稀疏跳过上游演示视频）
├── docs/
│   ├── plans/                   # 现行进行中／待实施阶段方案
│   └── archive/                 # 已落地历史方案归档（默认不作为现行真源读取）
├── scripts/                     # 去二进制独立打包与构建脚本
├── Makefile                     # 本地零全局污染工具链与常用验证入口
├── LICENSE / NOTICE             # 保留 BeefTV Source Available 1.0 与上游 MIT 声明
└── .tools/                      # 被忽略的项目本地工具（bun 1.4.2）
```

## 文档入口

- 项目说明与快速开始：[README.md](README.md)
- 当前进度与验证快照：[ROADMAP.md](ROADMAP.md)
- 现行阶段方案：`docs/plans/`（已落地方案归档于 `docs/archive/`，默认不作为现行真源）
- 底层生图契约参考：`../lingshu/docs/contracts.md`

## 约定与注意事项

- 工具链零全局污染：前端统一使用项目本地 `.tools/bun/bun`（固定 `1.4.2`，通过 `make bootstrap-bun` 安装并核对官方 SHA-256），禁止提交 `package-lock.json` 或 `pnpm-lock.yaml`；Go 使用 `GOTOOLCHAIN=local`（`backend/go.mod` 为 `go 1.27.2`，通过 `replace lingshu => ../../lingshu` 编译期引用同级 SDK）；Wails 通过 `go run github.com/wailsapp/wails/v2/cmd/wails@v2.16.0` 调用。
- 运行时零主仓依赖：开发态（`CANVAS_BACKEND_DATA_DIR=.local/dev-data`）与独立打包态（`dist/LingshuDesktop.app`）的服务商配置和任务快照全部落盘于 `<appDataDir>/lingshu-providers.json` 与 `<appDataDir>/lingshu/`，绝不探测或读取 `../lingshu/config/providers.local.json`。
- 上游隔离：远端 `upstream` 已禁用推送（`DISABLED`），基线固定为 BeefTV `v3.0.3`（`a540cf840b56efb2013ba7a581a43605742c679b`）；不把 `data/` 或真实密钥提交入 Git。

## 项目红线

- **协议与用途红线**：必须完整保留 `LICENSE`、`NOTICE` 与 `THIRD_PARTY_NOTICES.md`；本项目仅限个人及内部团队自用，未经 BeefTV 权利人书面授权不得对外售卖、白标分发或作为在线／托管服务向第三方开放。
- **通过稳定 SDK 契约协同**：桌面端仅通过 `lingshu/pkg/lingshu` 与 `lingshu/pkg/domain` 公共导出包交互，严禁引入 `os/exec` 子进程调用或依赖 `lingshu/internal/*`。
- **密钥安全红线**：桌面端服务商配置存于自身私有目录 `<appDataDir>/lingshu-providers.json`（POSIX `0600` 明文 JSON，支持手工编辑，不入 Git、不入 SQLite、不打入 `.app`）；状态接口、列表、任务快照、日志、支持追踪与错误均须零明文泄露；仅本机回环 owner 授权的按需查看端点（`GET /api/workspace/lingshu/providers/:id/secret`，强制 `Cache-Control: private, no-store` 且排除在访问日志与支持追踪外）支持前端眼睛按钮显隐明文，前端全局 Store 严禁缓存明文密钥。
- **未知态严禁自动重试**：SDK 返回 `unknown`（退出语义 `3`）时必须映射为「待人工核对」状态并强制 `noAutoRetry: true`，后端 `/retry` 与 `/recover` 必须返回 HTTP 409 拦截，前端一律禁止自动重发、换模型或降级参数。

## 常用命令与验证

准备项目本地工具链（仅装 `.tools/bun/`）：

```bash
make bootstrap-bun
```

后端静态检查与测试验证：

```bash
cd backend && GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./...
```

前端构建与独立 macOS 打包（去二进制单可执行文件）：

```bash
make build-web
./scripts/package-lingshu-desktop-macos.sh
```

本地联调启动：

```bash
make dev-backend
make dev-web
```

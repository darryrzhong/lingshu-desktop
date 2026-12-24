# 灵枢桌面端（lingshu-desktop）ROADMAP

> 本项目进度快照源；同一事项只留一个当前状态，历史「下一步」不构成授权。

## 当前阶段

已完成基础生图闭环、灵枢 SDK 进程内原生接入与独立服务商存储重构、文本提示词节点连线生图与 AI 润色、服务商生图与文本模型启用管理、画布图片工具补齐、离线提示词模板库（`/templates` 工作台 + Release 自动发包管线 + 画布抽屉／拖拽／存为模板闭环）以及端到端双主题验收。

## 进行中

- 无

## 待办

- 无

## 阻塞与待确认

- 无

## 最近完成

- 2026-12-25 03:49：完成侧边栏提示词模板库与画布联动（一期 + 二期 + Release 自动发包管线）-- 新增 `scripts/build-prompt-template-pack.py` 与 `.github/workflows/release-prompt-templates.yml`（固定 Tag `prompt-templates-latest` 且 `--latest=false`），更新 `Makefile`、`THIRD_PARTY_NOTICES.md` 与 macOS 打包 `-ldflags`；后端新增 `backend/internal/prompttemplates/*` 与 13 个 HTTP 路由（`desktopnet.Proxy`、Range 206 断点续传、SHA-256、防 Zip Slip／Bomb、原子切换、本地 `.zip` 导入与原图幂等物化）；前端新增 `/templates` 独立工作台（未安装引导、546 项缩略图 Masonry、左图右文原图详情弹窗、「去创作」默认新建项目 + 下拉选已有项目 / 「用作参考图」）与画布底部「提示词模板」抽屉、拖拽建节点／覆写提示词／`Alt` 建参考图连线及图片／文本节点「存为模板」闭环。
- 2026-12-24 22:13：完成前端去 BeefTV 品牌化与灵枢视觉升级 -- 设计并落地几何星枢矢量徽标（`lingshu-logo.svg`、`lingshu-mark-mask.svg`、`logo.svg` 及 1024×1024 `assets/app-icon.{svg,png}`），升级首屏／路由加载扫光动效与玄墨靛青双主题调色板（`workspace-palette`、`app-theme`、`skin-themes`、`semantic-tokens`），清理前端 10 处可见 BeefTV 文案并物理删除无用旧图（`beef-logo.png`、`beef-mark.png`、`beeftv-loading-preview.svg`），重新打包验证 `dist/LingshuDesktop.app`。
- 2026-12-24 21:57：完成画布图片工具补齐与交互细节优化 -- 恢复宫格切分（`split`）与调色（`colorGrade`）工具栏入口，局部重绘（`maskEdit`）升级为透明底红块 PNG 直通灵枢 Images `markup` 通道并补齐画笔／橡皮擦自定义 SVG 光标与 1:1 实时笔刷范围圈，后端新增多模态识图反推提示词 SSE 接口（`image_reverse.go`）并在前端实现右侧新建连线文本节点流式写入；同步修复图片裁切底部工具条在窄图下被挤压换行与按钮变形问题，并完成真实线上生图／编辑人工验收。
- 2026-12-24 18:58：完成服务商生图与文本模型启用管理 -- 后端在 `<appDataDir>/lingshu-providers.json` 的服务商记录中扩展 `image_enabled`/`text_enabled` 开关与 `enabled_image_models`/`enabled_text_models` 白名单，新增 `GET/PUT /api/workspace/lingshu/providers/:id/models` 供管理弹窗拉取与保存配置，文本模型配置白名单后本地 0ms 直出、生图模型按白名单收敛能力并保留 `auto`；前端设置页服务商卡片新增「管理模型」弹窗（双 Tab 搜索、勾选、开关与手填模型 ID），画布文本模型与生图面板同步只消费已启用模型。
- 2026-12-24 17:45：完成文本提示词节点连线生图与原生服务商 AI 润色 -- 后端新增 `GET /api/workspace/lingshu/text-models`（并发拉取多服务商文本模型、保守排除非对话模型、主流 LLM 优先排序、单服务商 12 秒超时降级）与 `POST /api/workspace/lingshu/text/polish`（直连 `/v1/chat/completions` 的 SSE 流式润色／生成、非流式 JSON 兜底、90 秒超时与断连取消、400/404/409 预检与日志／错误全量脱敏）；前端放行连线非空文本节点的图片空框生图并统一 `[upstreamText, basePrompt]` 合并顺序，文本节点移除 `1--15` 份数框并接入跨服务商分组文本模型选择器、3 个快捷润色胶囊与空白原地流式写入／非空右侧新建连线子文本节点流式写入。

## 最近验证

- 2026-12-25 03:32：侧边栏提示词模板库与画布联动全量验收 -- `build-prompt-template-pack.py` 产出并自检 546 套样本包（SHA-256 吻合、1,094 条 `ZIP_STORED`），workflow YAML 与打包脚本语法通过；后端 `go vet ./...` 与 `go test -count=1 ./internal/prompttemplates/... ./internal/handler/...` 全绿；前端 `typecheck`、`check:palette`、`test:canvas`（36/36）、定向单测（33/33）与 `structure-budget.mjs` 通过；隔离数据目录 + mock Release 服务 Playwright 1440×900 亮暗双主题 E2E 全链路与截图验收通过（`PAGE_ERRORS=0`）；`./scripts/package-lingshu-desktop-macos.sh` 产出 46 MB `dist/LingshuDesktop.app`（零模板图片内嵌）且 `codesign --verify --deep --strict` 通过。
- 2026-12-24 22:13：前端灵枢品牌化与视觉主题升级验收 -- `bun scripts/workspace-palette.ts --check` 与 `bun test test/lingshu-stage3-slimming.test.tsx`（4 项）通过，`make build-web` 构建通过，Playwright 1440×900 暗色／亮色双主题及 1024×1024 应用图标截图视觉验收通过；`./scripts/package-lingshu-desktop-macos.sh` 重新打包 `dist/LingshuDesktop.app` 并通过 `codesign --verify --deep --strict` 及包内安全检查。
- 2026-12-24 21:57：画布图片工具补齐与服务商模型启用管理提交前全量验收 -- 后端 `GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./...` 55 包全过；前端 `tsc --noEmit` 0 错误、4 个核心单测文件（26 项全过）与 `make build-web` 构建通过；Web 端真实线上体验已由用户直接验收完成。
- 2026-12-24 18:58：服务商生图与文本模型启用管理验收通过 -- 用户已确认前后端实现与界面交互验收完成，方案已归档至 `docs/archive/`。
- 2026-12-24 17:45：文本连线生图与 AI 润色全量验收（零线上付费调用）-- 后端 `GOTOOLCHAIN=local go vet ./... && go test -count=1 ./internal/lingshu/... ./internal/handler/...` 全通过；前端 `.tools/bun/bun run typecheck`、6 个定向 `bun test` 文件（54 项全过）与 `make build-web` 通过；本地 `cmd/server` + 双服务商 mock OpenAI 服务完成 Playwright 深浅双主题 E2E 视觉验收（纯文本连线空框生图、跨服务商分组下拉与 3 快捷胶囊且无份数框、非空节点点击「转英文提示词」右侧新建连线子节点流式写入且原节点不变、子节点再连线空框生图成功，日志／DOM／存储零密钥泄露）。

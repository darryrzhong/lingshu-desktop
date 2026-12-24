# 灵枢桌面端（lingshu-desktop）分阶段实施计划

> **状态**：已归档（阶段 0--3 已完成；文中的 CLI 子进程方案已被后续 SDK 进程内原生接入方案替代，现行架构请以 `AGENTS.md` 与 `README.md` 为准）
>
> **日期**：2026-12-24
>
> **定位**：个人与内部团队自用的本地图片创作画布桌面端（基于 BeefTV `v3.0.3` 裁剪 + 子进程调用同级 `lingshu` CLI）。

---

## 0. 已定架构原则与基线结论

### 0.1 不可动摇的设计约束

1. **用途与许可边界**：基于 BeefTV `v3.0.3`（commit `a540cf840b56efb2013ba7a581a43605742c679b`），遵循 `LICENSE` Part A（BeefTV Source Available License 1.0）与 Part B（MIT），仅限个人与内部团队使用，保留全部 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES.md` 与 `docs/legal/` 文件，不对外售卖或托管。
2. **零侵入 `lingshu` 主仓**：所有桌面端逻辑留在本仓库；与 `lingshu` 严格通过 CLI `schema_version=1` JSON 与退出码 `0/1/2/3` 通信，确保 `lingshu` 维持独立无头交付形态。
3. **单一真源与密钥隔离**：API Key 只留在 `lingshu` 的 `0600` 配置文件（或环境变量）中，不复制到 BeefTV SQLite 或前端存储；所有响应与日志均不得回显密钥。
4. **先闭环、后瘦身**：BeefTV 原仓库含 1,270 个后端非测试 Go 文件与 1,120 个前端 TS/TSX 文件，交叉引用密集。必须严格按「阶段 1 接通生图闭环 -> 阶段 2 收敛纯图片界面与标注层 -> 阶段 3 深度裁剪重模块与独立打包」顺序实施，每阶段独立可运行、可验收。

### 0.2 阶段 0 已落地基线

- 独立目录 `/Users/never/projects/lingshu-desktop`，`main` 分支基于 BeefTV `v3.0.3`（稀疏跳过 `assets/readme/` 营销视频与上游文档站点源码，`upstream` 远端已禁用 push）。
- 本地零全局依赖工具链：`.tools/bun/bun`（`1.4.2`，已核对官方 SHA-256）、`Makefile` 封装 `bootstrap-bun` / `check-backend` / `build-web` / `build-desktop`。
- 后端新增 `backend/internal/lingshu/probe.go` 与单元测试，接入 `workspacesettings` 与 `handler/workspace_settings.go`：
  - 持久化字段：`lingshuBinaryPath`、`lingshuConfigPath`、`lingshuDataDir`、`lingshuProviderId`（存于 `workspace-preferences.json`）。
  - 探测接口：`GET /api/workspace/lingshu/status`、`POST /api/workspace/lingshu/check`，并同步内嵌至 `GET /api/workspace/settings` 的 `lingshu` 字段。
  - 校验项：二进制存在／可执行／`lingshu version` 返回 `schema_version=1`、配置文件严格 JSON 解码、内联 `api_key` 强制 `0600` 权限、环境变量存在性（仅返回布尔值）与数据目录解析。

---

## 1. 阶段 1：接入 `LingshuExecutor` 跑通图片生成闭环（预计 2--3 天）

### 1.1 目标

用 `lingshu` CLI 完整替代 BeefTV 原有的图片生成执行路径，在现有画布中端到端跑通**文生图、多参考图编辑、连续版本编辑（`--parent-task`）、批量 1--4 张实时进度、异常与未知态保护、原字节导出**。

### 1.2 后端设计与改动清单

#### A. 新增 `backend/internal/lingshu/` 执行与查询层

1. **`backend/internal/lingshu/models.go`（模型与能力发现）**
   - 封装 `ListModels(ctx, settings, timeout)` 调用 `lingshu models list --config <cfg> [--provider <id>]`。
   - 解析 `schema_version=1` JSON，返回在线模型列表、内置／覆盖能力声明（`qualities`、`formats`、`complexities`、`markup`、`max_images`、`max_inputs`）及固定 `auto` 路由条目。
   - 新增路由 `GET /api/workspace/lingshu/models`（走 `guardLocal`），供前端参数面板动态拉取可选型号与能力，不依赖 BeefTV 的多渠道 `channels` 表。

2. **`backend/internal/lingshu/runner.go`（核心 CLI 执行器）**
   - 输入结构 `ExecuteRequest`：
     - `Operation`: `"generate"` | `"edit"`（有 1--16 张参考图入边自动判定为 `"edit"`，否则 `"generate"`）
     - `Prompt`: 提示词正文（超过 4 KiB 或含特殊换行时自动写入 `.tmp/prompts/<id>.txt` 并改用 `--prompt-file`，任务结束后清理该临时提示词文件）
     - `ReferencePaths`: `[]string`（1--16 张本地原图路径，对应重复 `--image`）
     - `MarkupPath`: `string`（可选，仅 Images 编辑时传 `--markup`）
     - `ParentTaskID`: `string`（上游画布节点若携带 `lingshuTaskId`，自动传入 `--parent-task`）
     - 参数严格对齐 `lingshu/docs/contracts.md`：`APIMode`（`responses`｜`images`）、`MainModel`、`Model`（默认 `auto`）、`PromptMode`（`original`｜`faithful`｜`creative`）、`AspectRatio`（11 组预设）、`Resolution`（`1K`｜`2K`｜`4K`｜GIF 专用 `auto`）、`Quality`（`auto`｜`low`｜`medium`｜`high`｜`xhigh`｜`max`）、`N`（1--4）、`OutputFormat`（`jpeg`｜`png`｜`webp`｜`gif`｜`svg`）、`Complexity`、`FrameCount`、`FrameDurationMS`、`Moderation`、`Timeout`。
   - **严禁接受像素宽高**：前端与后端接口只传 `aspectRatio` + `resolution`，不向 `lingshu` 传递已废弃的 `--size`。
   - **子进程取消与超时**：使用 `exec.CommandContext`，取消任务时先发 `SIGINT`/`SIGTERM` 等待优雅落盘，避免留下半写状态；总超时与 `--timeout` 对齐。
   - **批量逐张进度监听（Watcher）**：
     - 启动 `lingshu` 前扫描 `<dataDir>/tasks/` 已有文件集合或按时间戳定位新建的 `task-*.json`（若 `N > 1` 或任意任务均生效），每 500ms 只读解析 `tasks/<task_id>.json` 中的 `model_selection.status` 与 `attempts[]`（已完成槽位数／总张数 `N`）。
     - 通过 BeefTV 现有的 `runtime.Stages` / `runtime.Delivery` 端口把阶段推送给前端 SSE：`正在自动选模` -> `正在生成第 1/4 张` -> `正在生成第 2/4 张` -> `已落盘`。

3. **`backend/internal/lingshu/result_mapper.go`（退出码与状态机映射）**
   - 严格映射 `lingshu` 退出码：
     - **`exit 0`（成功）**：读取顶层 `outputs[].path` 与 `tasks/<task_id>.json`，将原字节文件硬链接或复制到 BeefTV 本地资源存储（`internal/asset/`，保留真实扩展名 `.jpg`/`.png`/`.webp`/`.gif`/`.svg`，**绝不缩放、裁切或转码**），并在节点元数据保存 `lingshuTaskId`、`requestModel`、`responseModel`、`mainResponseModel`、`modelSelection`、`revisedPrompts`、`usage`、`imageToolUsage`、`attempts[].diagnostics`、`notice`。
     - **`exit 2`（预检失败）**：直接标任务失败并向前端透出明确中文错误提示，归类为不可自动重试的参数错误。
     - **`exit 1`（执行失败或部分成功）**：若 `outputs` 非空（`status == "partial"`），先将已成功图片正常交付至画布节点并保留版本，再把失败序号的 `failures[]` 及 `rejected/` 路径写入任务诊断供用户排查；若无成品则标 `failed`。
     - **`exit 3`（`unknown` 结果未知）**：映射为 BeefTV 的**待人工核对状态**（复刻 `task_outcome` 中 `delivery_pending`／`unknown` 保护语义），**在数据库任务记录打标 `noAutoRetry=true`**，同时在 `POST /tasks/:id/retry` 与 `POST /tasks/:id/recover` 中对 `unknown` 任务拒绝自动重发，仅允许查看 `tasks show` 离线核对结果。

4. **`backend/internal/lingshu/store_bridge.go`（离线任务查询与原字节导出）**
   - 新增路由：
     - `GET /api/workspace/lingshu/tasks/:taskId`：调用 `lingshu tasks show <taskId> --data-dir <dir>`，给节点详情弹窗展示完整追溯信息。
     - `POST /api/workspace/lingshu/tasks/:taskId/export`：调用 `lingshu export <taskId> --data-dir <dir> [--index N] --to <dir>`，保持导出前冲突检测与拒绝覆盖语义。

#### B. 接入 BeefTV 任务执行主链路

- 修改 `backend/internal/task/worker_execution.go` 与 `backend/internal/app/task_execution.go`：
  - 当任务 `type == "canvas_image"` 且 `provider == "lingshu"`（阶段 1 起默认全部画布图片任务路由到 `lingshu`）时，绕过 `generation.RunImageTask` 与 BeefTV 渠道路由／计费／云托管逻辑，直接调度 `lingshu.Runner`。
  - 修改 `backend/internal/app/task_creation.go`：允许 `lingshu` 图片任务无需配置 BeefTV `channels` 表即可准入，在准入前先校验 `lingshu.Probe` 的 `Ready` 状态。
  - 修改 `backend/internal/handler/routes.go`：对 `lingshu` 任务的 `POST /tasks/:id/retry` 强制拦截 `status == "unknown"`。

### 1.3 前端设计与改动清单

1. **新增前端 API 服务 `web/src/services/api/lingshu.ts`**
   - 封装 `getLingshuStatus()`、`checkLingshuConfig(patch)`、`listLingshuModels()`、`getLingshuTaskDetail(taskId)`、`exportLingshuTask(taskId, index, targetDir)`。
2. **改造 `web/src/components/image-settings-panel.tsx`**
   - 替换为 `lingshu` 专属控件集：
     - 接口模式：`Responses（默认）` / `Images`
     - 模型选择：`Auto 自动选模（默认）` + 动态加载的已声明模型（显示模型支持的质量与格式标签）
     - 比例与分辨率：11 组预设比例网格（`1:1`、`4:5`、`5:4`、`3:4`、`4:3`、`2:3`、`3:2`、`9:16`、`16:9`、`9:21`、`21:9`）× `1K / 2K / 4K`
     - 质量：`auto / low / medium / high`；当模型为 `auto` 或 Flare／Sunburst 时解锁 `xhigh / max`
     - 提示词模式：`original（默认）` / `faithful` / `creative`
     - 输出格式：`jpeg（默认）` / `png` / `webp`；仅当 `api_mode == images` 且非编辑模式时开放 `gif`（显示帧数 `2..16` 与帧时长 `20..2000ms` 步长 10ms，自动锁定 `resolution=auto`）及可选 `complexity`（`low / medium / high`）；`svg` 标注「受代理服务已知限制」折叠在高级选项
     - 生成张数：`1..4`
   - 屏蔽 BeefTV 原有的 Seedream、Midjourney、透明背景开关与自由像素输入框。
3. **改造 `web/src/pages/canvas/canvas-image-generation-executor.ts`**
   - 构造 `provider: "lingshu"` 的 `POST /tasks` 负载，自动收集入边图片资源 ID 及其父节点 `lingshuTaskId`。
   - 处理 `partial`（展示已有成品 + 提示剩余槽位停止）与 `unknown`（展示黄色警示卡片，隐藏一键重试按钮，提供「查看任务记录」入口）。
4. **增强节点详情弹窗 `web/src/components/canvas/canvas-node-info-modal.tsx`**
   - 增加「灵枢任务追溯」区块：展示 `task_id`、自动选模场景与命中型号（`model_selection.scene` -> `model`）、请求／回报型号、改写提示词、主控与生图工具分项 token 用量、`completion_basis` 与 `diagnostics`。

### 1.4 阶段 1 验收标准

- **单元测试**：`backend/internal/lingshu/` 使用 mock `lingshu` 脚本完整覆盖 `exit 0`、`exit 2`、`exit 1`（含 `partial` 与 `rejected/`）、`exit 3`（确认禁止自动重试）、批量 `n=4` 进度文件解析、超长提示词 `--prompt-file` 切换与清理。
- **真实服务冒烟（仅用本地 `providers.local.json`）**：
  1. 画布新建图片节点，默认参数（`responses` + `auto` + `9:16` + `2K`）文生图成功，节点渲染原图且详情可见 `model_selection` 命中 `gpt-image-2.6-flare`。
  2. 连线 1--2 张参考图触发编辑，验证传参走 `edit` 且带 `--parent-task`，`auto` 命中 `gpt-image-2.6-sunburst`。
  3. 切换 `images` + `gif` 生成动图并可在画布内正常播放；点击原字节导出验证拒绝覆盖已存在文件。
  4. 故意制造 `0644` 权限或无效参数，确认前端准确展示预检错误，不发起远端调用。

---

## 2. 阶段 2：界面收敛为纯图片工作台与透明标注层升级（预计 2--3 天）

### 2.1 目标

将 BeefTV 的视频创作工作台收敛为干净、专注的「灵枢图片画布桌面端」，同时把 BeefTV 的内联标注弹窗升级为直通 `lingshu edit --markup` 的核心生产力特性。

### 2.2 前端路由、导航与工作区收敛

1. **路由精简（`web/src/router.tsx`、`web/src/lib/workspace-route-modules.ts`）**
   - 默认首页 `/` 直接重定向至 `/project`（项目库）或最近打开的画布项目，移除视频案例墙 `CreatePage`。
   - 仅保留 4 条主路由：`/project`（项目列表）、`/canvas/:projectId`（无限画布）、`/assets`（图片资产与生成历史）、`/settings`（灵枢配置与通用偏好）。
   - 下线 `/skills`、`/plugins`、`/p/:pluginId`、`/agents` 等扩展／技能路由。

2. **侧边栏精简（`web/src/components/layout/workspace-sidebar-nav.tsx`）**
   - 左侧导航只保留「项目」「资产」「设置」与明暗主题切换。
   - 移除账号登录／会员余额卡片（`workspace-sidebar-account.tsx`）、更新角标与技能市场入口。

3. **画布节点与工具栏白名单**
   - **创建菜单（`web/src/components/canvas/canvas-create-menu.tsx`）**：仅保留「图片生成节点」「导入本地图片」「文本提示词」「手绘画板」「版本对比」「分组框」；隐藏视频、音频、分镜表、脚本、角色音色、3D 导演台节点。
   - **图片节点工具栏（`web/src/components/canvas/canvas-image-toolbar-tools.tsx`）**：仅保留 `view`（大图查看）、`annotation`（透明层标注编辑）、`crop`（本地裁切）、`copyPrompt`（复制提示词）、`replace`（替换素材）、`resize`（比例锁定）与原图导出；隐藏视频反推、3D 机位、打光影棚、全景图、表情、超分与去字幕。
   - **画布右栏与底部栏**：默认关闭并隐藏 `CanvasAssistantSidebar`（内置视频助手）、`Timeline` 时间线面板入口与云同步指示器。

4. **资产库与设置页收敛**
   - **资产库（`web/src/pages/assets/`）**：类型筛选默认限定为图片／GIF／SVG，隐藏音频／视频标签、云空间与 Eagle 外部插件源。
   - **设置页（`web/src/pages/settings/index.tsx`）**：新增顶置「灵枢引擎（Lingshu）」主面板：
     - 可视化配置 `lingshu` 二进制路径（支持 Wails 原生文件选择器）、`providers.local.json` 路径、数据目录覆盖、当前选用 `provider_id` 下拉框。
     - 实时展示 `GET /api/workspace/lingshu/status` 绿色／红色诊断卡片（版本、连接列表、权限 `0600` 检查、一键「重新检测」与「测试在线模型列表」）。
     - 仅保留「灵枢引擎」「外观与画布偏好」「存储与导出」三个页签，移除 BeefTV 账号、余额、合作伙伴渠道、Whisper、搜索与助手偏好页签。

### 2.3 透明 PNG 标注层直通 `--markup`

- **改造文件**：`web/src/components/canvas/canvas-node-annotation-dialog.tsx` 与 `web/src/components/canvas/canvas-image-annotation-model.ts`
- **实现细节**：
  - 该组件当前已将画笔、矩形框与标注文字绘制在独立透明 `<canvas ref={canvasRef}>` 上（宽高严格对齐原图自然像素 `size.width × size.height`）。
  - 保留原有「合并导出」仅作兼容参考，新增默认主路径「**按标注层编辑（Lingshu Markup）**」：
    1. 仅导出 `canvasRef.current.toDataURL("image/png")`（纯透明背景 + 标注像素，不含底图）。
    2. 前端预校验：非空绘制、存在透明像素、尺寸与原图一致且单边／总像素不超过 `16,777,216`（与 `lingshu` 契约一致）。
    3. 上传透明 PNG 到本地临时资源并弹出简洁修改指令输入框，直接提交 `lingshu edit --api-mode images --image <原图> --markup <标注层> --prompt <指令> [--parent-task <原图taskId>]`。
    4. 生成的新图作为当前节点的下游连线节点（或新版本）落回画布，原图与标注层均留存于 `lingshu` 快照。

### 2.4 阶段 2 验收标准

- 人工打开桌面端／浏览器核对明暗主题下全部 4 个路由，确认无视频／音频／时间线／助手／登录充值残留按钮、无 404 或控制台报错。
- 在一张图片节点上使用画笔圈选局部区域并输入修改提示词，验证透明 PNG 成功传给 `lingshu edit --api-mode images --markup`，新成品回填画布且未保留红圈标注。
- 在设置页修改 `providers.local.json` 路径或切换连接，点击「检测」实时反馈状态，保存后重启应用偏好不丢失。

---

## 3. 阶段 3：后端与依赖深度瘦身及独立打包（预计 3--5 天）

### 3.1 目标

在阶段 1--2 功能稳定后，物理移除已停用的重模块与重型依赖，显著缩小二进制体积、内存占用与启动耗时，并交付可独立双击运行的 `LingshuDesktop.app`（内置捆绑 `lingshu` 二进制）。

### 3.2 后端深度瘦身清单

- **桌面壳清理（`backend/cmd/desktop/`）**：
  - 将 `wails.json` 中应用名改为 `LingshuDesktop`（协议 scheme 改为 `lingshu-desktop`），窗口标题改为 `灵枢画布`。
  - 移除 `checkout_window_*`（充值窗口）、`depth.go`（深度图）、`harness*`（DSH 桥接）、`updater*`（BeefTV 在线更新器）与 `skill_links.go`。
- **运行时清理（`backend/internal/bootstrap/runtime.go`）**：
  - 不再启动 `assistantruntime.Host`（彻底摆脱 `agent-host/` 进程）。
  - 移除 `beeftv` 商业连接、`cloudsync` / `cloudmedia` / `cloudspace`、`eagle`、`depthcapture`、`transcription`、`editing`（FFmpeg 渲染）、`plugins` / `pluginhost` / `skills` / `skillhub` 的初始化与路由注册。
  - 移除 `backend/internal/generation/` 中未使用的视频、音频与多渠道第三方图片适配器。
  - 精简 `backend/go.mod`（移除 `volc-sdk-golang`、`aws-sdk-go-v2`、`modelcontextprotocol/go-sdk` 等不再引用的重依赖后运行 `go mod tidy`）。
- **物理清理顶层目录**：移除 `agent-host/`、`plugins/`、`plugin-packages/`、`build/depth-runtime/`、`tools/depth-capture/`、`backend/cmd/beeftv/`、`backend/cmd/cloudsync-e2e/`、`backend/cmd/update-release/`。

### 3.3 前端深度瘦身清单

- 移除不再引用的重型 npm 包：`three`、`@types/three`、`three-stdlib`、`@react-three/fiber`、`@react-three/drei`、`@vidstack/react`、`@fix-webm-duration/fix`。
- 删除已下线页面目录与视频／音频／时间线／3D 导演台组件源码及对应测试，清理 `web/public/canvas/models/*.glb` 3D 模型文件。
- 运行 `bun run typecheck`、`bun run build:desktop` 与 `bun test` 验证零断引用，记录瘦身前后的 `web/dist` 与 `.app` 体积对比。

### 3.4 独立应用打包与内置 `lingshu` 绑定

- 新增 `scripts/package-lingshu-desktop-macos.sh`：
  1. 先调用同级 `../lingshu` 构建或校验 `lingshu` 目标架构二进制（`darwin/arm64`）。
  2. 使用 `.tools/bun/bun` 构建前端静态产物。
  3. 使用 `go run github.com/wailsapp/wails/v2/cmd/wails@v2.16.0 build -clean -trimpath` 生成 `LingshuDesktop.app`。
  4. 将 `lingshu` 二进制复制到 `LingshuDesktop.app/Contents/MacOS/lingshu`（`lingshu.Probe` 同步支持优先探测应用包同目录 `lingshu`），并随包附带 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES.md` 与 `providers.example.json`（绝不打入任何密钥）。
  5. 执行 `codesign --verify --deep --strict` 校验并输出到 `dist/`。

### 3.5 阶段 3 验收标准

- `cd backend && go test ./... && go vet ./...` 全部通过（全量剩余包）。
- `cd web && bun run typecheck && bun run build:desktop` 零错误通过，打包产物不含 Three.js／Vidstack chunk。
- 双击启动 `dist/LingshuDesktop.app`：无 `agent-host`、无 `ffmpeg` 依赖报错、启动即自动识别内置 `lingshu` 与用户 `providers.local.json`，完整走通一次文生图 + 标注编辑 + 导出闭环。
- 核对打包产物内含 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES.md`，且 `rg` 扫描无密钥泄露。

---

## 4. 风险与回滚策略

| 风险项 | 影响 | 应对措施 |
| --- | --- | --- |
| BeefTV 后端 `app.Service` 耦合面大，阶段 3 删包引发连锁编译错 | 延长清理周期 | 阶段 1--2 只停入口不删包，确保版本随时可用；阶段 3 按子系统逐块删除，每删一块即跑 `go test ./...` 并小步提交 |
| Wails WebView 本地图片缓存或大 GIF 渲染卡顿 | 画布预览体验下降 | 复用 BeefTV 现有本地回环资产流接口与缩略图缓存，GIF 原字节直出不做 Canvas 重采样 |
| `lingshu` 批量任务中途被用户在桌面端取消 | 可能产生远端已扣费但本地状态不明 | 取消信号透传子进程，若退出码为 `3` 或落盘停留在 `running`，统一标为 `unknown` 禁止自动重发，保留已完成的 `outputs` |
| 配置文件权限误改或路径失效 | 启动后生图预检失败 | 阶段 0 已提供 `GET /api/workspace/lingshu/status` 实时诊断；阶段 2 在顶部常驻未就绪横幅并直达设置页修复 |

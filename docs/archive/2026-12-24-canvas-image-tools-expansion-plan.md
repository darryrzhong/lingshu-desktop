# 画布图片工具补齐实施方案（宫格切分、调色、涂抹局部重绘与反推提示词）

> **状态**：已落地归档（2026-12-24）
>
> **日期**：2026-12-24
>
> **涉及仓库**：`/Users/never/projects/lingshu-desktop`（前后端一体实施，不改动 `../lingshu` 主仓）

---

## 1. 背景与已确认决策基线

当前 `lingshu-desktop` 已完成核心生图链路、透明 PNG 标注（`markup`）、独立服务商存储与文本节点 AI 润色，但图片节点悬浮工具栏在阶段 2 收敛时仅保留了 7 项基础操作（标注、裁切、复制提示词、替换图片、比例锁定、大图预览、导出原图）。

### 1.1 用户已拍板的核心决策

| 决策项 | 已定方案 |
| :--- | :--- |
| **补齐范围** | 一次性补齐 4 项图片工具：宫格切分（`split`）、调色（`colorGrade`）、涂抹局部重绘（`maskEdit`）与反推提示词（`reversePrompt`）。 |
| **反推提示词交互** | 点击「反推提示词」后，直接在图片右侧新建 1 个连线子文本节点并实时 SSE 流式写入提示词（取代 BeefTV 原版双节点手动触发流程）；默认输出中文提示词，生成后可直接连线生图或点快捷胶囊转英文／润色。 |
| **局部重绘定位与通道** | 与现有矢量「标注」工具并存互补；画笔涂抹导出「透明底 + 涂抹色块」PNG，底层统一走灵枢 Images `markup` 通道（不再使用废弃的旧版白底挖洞 `mask` 与旧渠道模型选择器），复用灵枢生图设置面板与 `unknown` 409 防重保护。 |
| **调色与宫格切分** | 纯前端本地 Canvas 运算恢复入口；调色仅保留「保存为新图片节点」，不生成已收敛的独立 `ColorGrade` 节点。 |

### 1.2 工具现状与实施定位

本次计划在**不恢复 BeefTV 遗留渠道表、不引入外部依赖、严格遵守灵枢 SDK 契约与密钥安全红线**的前提下，补齐以下 4 项高频图片创作工具：

| 工具项 | 依赖服务商 | 现状摸底 | 实施方案定位 |
| :--- | :--- | :--- | :--- |
| **宫格切分（`split`）** | 否（纯本地 Canvas） | `CanvasGridSplitPicker`、`splitImageNode` 与工具栏挂载点均仍在仓库中，仅工具定义被隐藏 | 恢复工具栏入口并补齐回归单测 |
| **调色（`colorGrade`）** | 否（纯本地 Canvas） | `CanvasNodeColorGradePanel`、`saveColorGradedImageNode` 与 overlay 挂载点均仍在仓库中，仅工具定义被隐藏 | 恢复工具栏入口，精简不适配的节点入口，补齐回归单测 |
| **局部重绘（`maskEdit`）** | 是（灵枢 Images `markup`） | `CanvasImageMaskEditor` 仍在，但旧版导出「白底挖洞」`mask` 且走已停用旧渠道 | 改造导出为「透明底 + 涂抹色块」PNG，直通现有灵枢 `markup` 编辑通道 |
| **反推提示词（`reversePrompt`）** | 是（OpenAI Vision） | 后端 `text_polish.go` 仅支持纯文本，旧版前端一次建两个节点且依赖旧 `canvas_text` 任务 | 后端新增流式多模态识图反推 SSE 接口；前端一键在图片右侧新建连线文本节点流式写入 |

---

## 2. 总体架构与交互流程

```mermaid
flowchart LR
    IMG["画布图片节点"]

    subgraph Local["纯本地 Canvas 工具（零网络请求）"]
        IMG -->|宫格切分| SPLIT["CanvasGridSplitPicker\n2x2 / 3x3 / 自定义行列"]
        SPLIT --> SPLIT_OUT["右侧生成 N 个连线子图片节点"]

        IMG -->|调色| GRADE["CanvasNodeColorGradePanel\n亮度/对比度/饱和度/色相/预设"]
        GRADE -->|实时 CSS Filter 预览| IMG
        GRADE -->|保存为新图| GRADE_OUT["右侧生成连线调色图片节点"]
    end

    subgraph LingshuMarkup["灵枢原生局部重绘（走 Images markup）"]
        IMG -->|局部重绘| MASK["CanvasImageMaskEditor\n画笔涂抹 / 橡皮擦 / 笔刷调节"]
        MASK -->|导出透明底涂抹 PNG + 修改提示词| MARKUP_API["POST /api/tasks (provider=lingshu, markupResourceId)"]
        MARKUP_API -->|lingshu/pkg/lingshu Images Edit| MASK_OUT["右侧生成连线重绘图片节点"]
    end

    subgraph VisionReverse["多模态识图反推（走已选服务商 Vision）"]
        IMG -->|反推提示词| REV_API["POST /api/workspace/lingshu/image/reverse-prompt\n(SSE 流式, image_url base64)"]
        REV_API -->|读取本地资源原字节 -> /v1/chat/completions| REV_OUT["右侧新建连线子文本节点\n实时流式写入提示词"]
        REV_OUT -->|可直接连线空框生图或继续 AI 润色| NEXT_IMG["新图片节点"]
    end
```

### 核心设计原则

1. **复用单一真源，不造第二套配置**：局部重绘复用活跃生图服务商与 `lingshu/pkg/lingshu` SDK；反推提示词复用 `<appDataDir>/lingshu-providers.json` 中已启用的文本服务商与模型记忆，遵循既有 `0600` 密钥隔离与全量脱敏红线。
2. **严格遵守灵枢 `markup` 契约**：局部重绘导出的 PNG 必须为「透明背景 + 可见涂抹笔迹」、与原图朝向后像素尺寸一致、不超过 `16,777,216` 像素与 `50 MB`、强制 `apiMode: "images"`，并完整保留 `unknown` 409 拦截与 `partial` 槽位处理。
3. **防 SSRF 与防大文件爆内存**：反推提示词接口只接受本地资源库的 `resourceId`（由后端通过 `assets` 存储层直接读取本地文件并做体积上限与 MIME 白名单校验），拒绝任意 URL 或本地文件路径参数。

---

## 3. 分模块详细设计

### 3.1 宫格切分（`split`）

**现状核实**：
- 切分组件 `web/src/components/canvas/canvas-grid-split-picker.tsx` 支持 `2×2`、`3×3`、`4×4` 等预设及自定义行列选择器。
- `web/src/components/canvas/canvas-node-toolbar.tsx` 已内置 `CanvasGridSplitPicker` 弹层渲染，且 `web/src/pages/canvas/canvas-project-overlays.tsx` 已透传 `onSplit={(node, params) => void splitImageNode(node, params)}`。
- `web/src/pages/canvas/use-canvas-image-tools.ts` 已完整实现 `splitImageNode`（本地切分 -> 上传各切块 -> 网格排版 -> 自动连线并持久化）。

**改动内容**：
1. 在 `web/src/components/canvas/canvas-image-toolbar-tools.tsx` 的 `ImageNodeActionToolId`、`LINGSHU_IMAGE_TOOLBAR_TOOL_IDS` 和 `imageToolDefinitions` 中恢复 `split` 工具定义（归入 `process` 组，位于 `crop` 之后）。
2. 检查 `canvas-node-toolbar.tsx` 中 `split` 触发 Popover 的判断逻辑，确保点击工具栏「宫格切分」能弹出 `CanvasGridSplitPicker`，选完行列后自动关闭弹层并在右侧生成对应子节点。
3. 核查并更新 `canvas-image-toolbar-tools` 相关单测中的工具 ID 白名单断言。

---

### 3.2 调色（`colorGrade`）

**现状核实**：
- 面板组件 `web/src/components/canvas/canvas-node-color-grade-panel.tsx` 已实现亮度／对比度／饱和度／色相四通道滑块、预设滤镜、按住对比原图与实时 CSS filter 预览。
- `web/src/pages/canvas/canvas-project-overlays.tsx` 已挂载 `CanvasNodeColorGradePanel` 并接入 `saveColorGradedImageNode`（本地 Canvas 渲染出 Blob -> 上传 -> 右侧生成连线子节点）。

**改动内容**：
1. 在 `web/src/components/canvas/canvas-image-toolbar-tools.tsx` 中恢复 `colorGrade` 工具定义（归入 `process` 组，位于 `split` 之后），将 `onColorGrade` 回调从兼容占位恢复为正式工具入口。
2. 核查 `CanvasNodeColorGradePanel` 中的「转为无损调色节点（`onCreateGradeNode`）」入口：若纯图片工作台已移除 `CanvasNodeType.ColorGrade` 独立节点渲染支持，则不传递 `onCreateGradeNode`（该按钮已自动条件隐藏），仅保留「保存为新图片节点」，避免产出不可编辑的孤立节点。
3. 验证深浅双主题下浮层贴合位置、Esc 关闭、切换节点时自动清理实时滤镜预览。

---

### 3.3 涂抹局部重绘（`maskEdit` -> 直通灵枢 `markup`）

**现状核实与关键差异**：
- `web/src/components/canvas/canvas-node-mask-edit-dialog.tsx`（`CanvasImageMaskEditor`）仍挂载在 `web/src/components/canvas/canvas-node.tsx` 中，提供贴合图片的画笔涂抹、橡皮擦、笔刷大小调节、重置蒙版和底部提示词输入条。
- **核心不兼容点（必须改造）**：
  1. 旧版 `buildEditMask(selectionCanvas)` 输出「全白不透明底 + 涂抹处透明挖洞」的 OpenAI 旧版 `mask` PNG；而灵枢 2.6 模型 `markup` 契约要求「**透明背景 + 涂抹处半透明/纯色可见标记**」的透明 PNG。
  2. 旧版 `CanvasImageMaskEditor` 底部使用了已停用的旧渠道 `ModelPicker`、`GenerationCostBadge` 与 `modelCompatibilityError`，会导致在灵枢原生模式下无法选模或报错拦截。
  3. 旧版 `use-canvas-image-tools.ts` 中的 `generateImageEditNode` 走的是旧的 `mask` 参数路径，未走灵枢 `markupResourceId` 与 `unknown`/`partial` 风控链路。

**改动内容**：
1. **改造 PNG 导出函数（`canvas-node-mask-edit-dialog.tsx`）**：
   - 将 `buildEditMask` 替换为 `buildLingshuMarkupMask(selectionCanvas)`：保留全透明背景（`alpha = 0`），仅将用户涂抹过的像素绘制为高辨识度半透明红色/蓝色色块（例如 `rgba(239, 68, 68, 0.55)`）并可选描边，确保：
     - 与原图像素尺寸 1:1 一致；
     - 必然同时包含透明像素与非透明涂抹像素（若全图涂满无透明像素，拦截并提示「请保留未修改区域，不要涂满整张图」）。
2. **改造底部提示词与模型设置条（`canvas-node-mask-edit-dialog.tsx`）**：
   - 移除废弃的 `ModelPicker`、`GenerationCostBadge`、`useRuntimeProtocolCatalogVersion` 与 `modelCompatibilityError` 依赖。
   - 接入灵枢 `ImageSettingsPanel`（传入 `isEditMode={true}`），并自动默认/锁定 `lingshuApiMode: "images"`；若当前选中模型未声明 `markup: true`（例如非 2.5/2.6 模型），在输入条下方给出明确提示并引导切换至支持 `markup` 的模型（如 `gpt-image-2.6-flare` / `gpt-image-2.6-sunburst` 或 `auto`）。
   - 提示词自动做轻量语义包装或直接透传用户要求（结合透明层红色涂抹区域说明，保持提示词简洁明确，不污染用户记录的原始意图）。
3. **统一复用灵枢 `markup` 提交流（`use-canvas-image-tools.ts`）**：
   - 新增/复用 `submitLingshuMarkupEdit`（支持传入用户在局部重绘面板中覆盖的 `model` / `quality` / `resolution` / `aspectRatio` 等灵枢参数，以及自定义节点标题后缀 `· 局部重绘`）。
   - 将 `canvas-node.tsx` 中 `CanvasImageMaskEditor` 的 `onConfirm` 切换为调用灵枢 `markup` 提交流，自动获得：本地原图/涂抹层上传、`parentTaskId` 关联、6 阶段进度回调、`partial` 槽位映射与 `unknown` 409 防重保护。
4. **恢复工具栏入口（`canvas-image-toolbar-tools.tsx`）**：
   - 恢复 `maskEdit` 工具项（标签「局部重绘」，归入 `process` 组，紧邻「标注」），与矢量标注形成互补：矢量标注适合框选/箭头/文字指令，局部重绘适合自由画笔涂抹区域修改。

---

### 3.4 图片反推提示词（`reversePrompt`）

#### 3.4.1 后端接口：`POST /api/workspace/lingshu/image/reverse-prompt`

**路由注册**：`backend/internal/handler/workspace_settings.go`（与 `/workspace/lingshu/text/polish` 同级，自动继承本机回环鉴权，并纳入敏感路由脱敏保护）。

**请求载荷（JSON）**：

```json
{
  "providerId": "codex-n",
  "model": "gpt-6.2-sol",
  "resourceId": "res_01...",
  "language": "zh",
  "instruction": ""
}
```

- `providerId`（可选）：留空时回退至当前激活且启用了文本能力的服务商；指定时按 ID 精确校验。
- `model`（必填）：所选文本/多模态模型 ID（长度 ≤ 256，禁止控制字符）。
- `resourceId`（必填）：画布图片节点对应的本地资源 ID，通过后端 `assets` 仓库解析为本地受控路径，**严禁接受外部 URL 或任意文件系统路径**。
- `language`（可选）：`"zh"`（默认，中文提示词）或 `"en"`（英文提示词），决定默认系统提示词倾向。
- `instruction`（可选，≤ 4000 字符）：附加反推侧重点（如「侧重光影与镜头语言」），留空则使用默认高质量生图提示词反推系统指令。

**执行流程与校验**：
1. **预检阶段（开 SSE 前返回标准 JSON 错误）**：
   - 校验 `providerId`、`model`、`resourceId`；
   - 校验服务商存在、开启了 `text_enabled` 且密钥可用（配置损坏返回 `409`，缺失返回 `404`，非法入参返回 `400`）；
   - 通过资源存储读取图片原字节，校验文件存在、大小上限（默认 `<= 20 MiB`）与合法图片 MIME（`image/png`、`image/jpeg`、`image/webp`、`image/gif`，通过 `http.DetectContentType` 二次确认，防止伪造后缀）。
2. **多模态消息构造**：
   - 将图片原字节编码为 `data:<mime>;base64,<base64>`；
   - 构造标准 OpenAI Vision `POST /v1/chat/completions` 请求体（`stream: true`）：
     ```json
     {
       "model": "gpt-6.2-sol",
       "stream": true,
       "messages": [
         { "role": "system", "content": "<反推系统提示词>" },
         {
           "role": "user",
           "content": [
             { "type": "text", "text": "<用户反推指令>" },
             { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
           ]
         }
       ]
     }
     ```
3. **流式转发与容错（复用 `text_polish.go` 底层机制）**：
   - 90 秒超时与请求断连 `ctx.Done()` 自动取消；
   - 支持标准 SSE `delta` 推送与非流式 JSON 响应兜底；
   - SSE 事件格式与 `text/polish` 保持完全一致（`delta`、`done`、`error`），便于前端复用同一套 SSE 解析器；
   - 若上游返回 400/422 且错误信息包含 `vision` / `image_url` / `multimodal` / `not supported` 等特征，转换为明确中文提示：「当前所选模型可能不支持识图，请切换支持视觉理解的模型后重试」；
   - 全程错误与日志严格调用脱敏函数，确保不泄露 `apiKey` 或 `base64` 大段原文。

#### 3.4.2 前端交互与状态流转

1. **工具栏入口（`canvas-image-toolbar-tools.tsx`）**：
   - 恢复 `reversePrompt` 工具项（标签「反推提示词」，归入 `more` 或 `process` 组，靠近「复制提示词」）。
2. **一键流式反推体验（`use-canvas-image-tools.ts` + `web/src/services/api/lingshu.ts`）**：
   - 不再沿用 BeefTV 原版「一次新建 2 个节点（固定指令节点 + 空结果节点）再让用户手动点生成」的繁琐双节点流。
   - **新交互**：
     1. 点击图片节点的「反推提示词」时，前端先确保图片已落盘拿到 `resourceId`（复用现有的 `ensureSourceImageResourceId(node)`）。
     2. 读取用户上次记住的跨服务商文本模型（若无记忆，自动拉取 `/api/workspace/lingshu/text-models` 选中首个可用模型；若未配置任何启用文本模型的服务商，弹出清晰提示并引导前往「设置 -> 服务商配置」）。
     3. 立即在图片右侧自动寻位新建 1 个连线子文本节点（标题 `<原图名> · 反推提示词`，状态 `loading`，绑定本次使用的 `providerId` 与 `model`），并通过 `POST /api/workspace/lingshu/image/reverse-prompt` SSE **实时流式写入反推正文**。
     4. 流式完成后状态置为 `success` 并自动持久化；用户可直接把这个文本节点连线到新图片空框生图，或在该文本节点下方直接用「转英文提示词 / 补全细节 / 精简提炼」继续 AI 润色。
     5. 支持运行中点击取消中止 SSE 请求；失败时在文本节点上展示脱敏后的错误原因（如模型不支持识图）并保留重试能力。

---

## 4. 文件改动清单

### 后端（Go）

- `backend/internal/lingshu/image_reverse.go`（新增）：`ImageReversePromptRequest`、参数与图片体积/MIME 校验、OpenAI Vision `image_url` 请求构造与 SSE 流式转发（复用 `text_polish.go` 的流式读取、脱敏与兜底 helper）。
- `backend/internal/lingshu/image_reverse_test.go`（新增）：覆盖正常流式识图、非流式 JSON 兜底、不支持识图报错翻译、超大图片/非法 MIME/未知 `resourceId` 拒绝、断连取消与密钥零泄露单测。
- `backend/internal/handler/workspace_settings.go`（修改）：注册 `POST /workspace/lingshu/image/reverse-prompt` 路由，注入本地资源读取回调，处理预检 `400/404/409` 与 SSE 流式写出。
- `backend/internal/handler/lingshu_settings_test.go`（修改）：补充 `/workspace/lingshu/image/reverse-prompt` 路由级集成测试（含脱敏与错误码断言）。

### 前端（React / TypeScript）

- `web/src/components/canvas/canvas-image-toolbar-tools.tsx`（修改）：将 `LINGSHU_IMAGE_TOOLBAR_TOOL_IDS` 扩展为 11 项，恢复 `maskEdit`、`split`、`colorGrade`、`reversePrompt` 工具定义与排序。
- `web/src/components/canvas/canvas-node-mask-edit-dialog.tsx`（修改）：替换 `buildEditMask` 为透明底涂抹 PNG 导出 `buildLingshuMarkupMask`；移除旧渠道 `ModelPicker` / `GenerationCostBadge`，接入灵枢 `ImageSettingsPanel`（锁定 Images 模式与 `markup` 能力提示）。
- `web/src/pages/canvas/use-canvas-image-tools.ts`（修改）：
  - 扩展 `submitLingshuMarkupEdit` 支持局部重绘参数覆写与标题定制；
  - 将 `maskEditImageNode` 切换为走 `submitLingshuMarkupEdit`；
  - 改造 `createImageReversePromptNodes` 为一键右侧新建连线文本节点 + SSE 流式反推写入（含取消与错误状态回填）。
- `web/src/pages/canvas/canvas-project-overlays.tsx`（修改）：确认 `onColorGrade`、`onMaskEdit`、`onSplit`、`onReversePrompt` 全部正确透传到工具栏，并按需收敛 `CanvasNodeColorGradePanel` 的 `onCreateGradeNode` 入口。
- `web/src/services/api/lingshu.ts`（修改）：新增 `streamLingshuImageReversePrompt`（复用 `streamLingshuTextPolish` 的 SSE 解析逻辑）。
- 定向单测文件（新增／更新）：覆盖工具栏工具集、`buildLingshuMarkupMask` 透明底 PNG 输出校验、局部重绘参数归一化与 `streamLingshuImageReversePrompt` 流式回调。

---

## 5. 分步实施顺序与验收标准

### 实施顺序

1. **步骤 1（纯本地工具恢复）**：恢复 `split`（宫格切分）与 `colorGrade`（调色）工具栏入口与回调接线，验证前端类型检查与单测。
2. **步骤 2（局部重绘接入灵枢 `markup`）**：改造 `CanvasImageMaskEditor` 透明涂抹 PNG 导出与灵枢设置面板，切换提交流至 `submitLingshuMarkupEdit`，补齐单测。
3. **步骤 3（反推提示词前后端闭环）**：实现后端 `POST /api/workspace/lingshu/image/reverse-prompt` 及 Go 单测 -> 接入前端 `streamLingshuImageReversePrompt` 与一键流式子文本节点 -> 补齐前端单测。
4. **步骤 4（全链路真实联调与视觉验收）**：
   - 后端：`cd backend && GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./internal/lingshu/... ./internal/handler/...`
   - 前端：`typecheck`、定向 `bun test` 与 `make build-web`
   - 本地 `cmd/server` + mock OpenAI（同时模拟 Images `markup` 编辑与 Vision `chat/completions` 流式识图）进行深浅双主题 Playwright 视觉实测：
     - 宫格切分（`2×2` 生成 4 个连线子节点）；
     - 调色（实时滤镜预览 + 保存为新图片节点）；
     - 局部重绘（画笔涂抹 + 验证发往后端的 `markup` PNG 含透明像素且走 Images 接口 + 生成结果节点）；
     - 反推提示词（点击按钮右侧新建连线文本节点并流式写入反推文案，再连线空框生图）。

### 风险与边界说明

- **模型识图兼容性**：OpenAI 兼容代理上不同文本模型的 Vision 支持存在差异（如纯文本模型不支持 `image_url`），方案已在后端识别常见识图报错并给出明确中文指引，由用户在文本模型列表中切换支持多模态的模型即可。
- **涂抹全图边界**：若用户用画笔将整张图涂满（无任何透明像素），会违反灵枢 `markup` 的「必须含透明像素」契约；前端在提交前做像素 alpha 预检并友好提示，避免无意义请求。
- **零线上计费验收**：开发与自动化验收全程使用本地 mock 服务，不触发用户真实代理扣费；交付后再由用户按需用真实 `codex-n` 服务商体验。

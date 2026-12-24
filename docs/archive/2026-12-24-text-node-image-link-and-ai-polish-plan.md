# 文本提示词节点连线生图与原生服务商 AI 润色实施方案

> **状态**：已归档（已于 2026-12-24 实施完成并验证，核心能力与接口已回流至 `README.md`）
>
> **日期**：2026-12-24
>
> **涉及仓库**：`/Users/never/projects/lingshu-desktop`（前后端一体实施，不改动 `../lingshu` 主仓）

---

## 1. 背景与已确认决策基线

### 1.1 现状问题核实

1. **文本节点连线到图片节点无法空框生图**：`web/src/components/canvas/canvas-node-generation.ts` 中的 `computeNodeGenerationContext` 已经会收集上游连线文本节点正文并拼入 `composedPrompt`，但 `web/src/components/canvas/canvas-node-prompt-panel-controls.tsx` 中的 `allowsEmptyPrompt` 与 `isSubmitDisabled` 仅判断了图片节点自身输入框非空或「无提示词参考图模型」，未将「已连接非空文本节点」纳入放行条件，导致生图按钮置灰。
2. **文本节点无法选择模型与润色**：当前文本节点沿用上游 BeefTV 的模型列表入口（依赖已移除的旧渠道体系），桌面端切换至独立服务商存储（`<appDataDir>/lingshu-providers.json`）后，文本节点底部模型选择器无可用项，且仍残留无意义的 `1--15` 文本份数输入。
3. **生图服务商与文本服务商可能分离**：用户配置的 OpenAI 兼容服务商里，有的侧重画图模型，有的侧重文本模型；`backend/internal/lingshu/service.go` 当前仅暴露过滤后的生图模型列表，尚无文本模型发现与流式文本润色接口。

### 1.2 用户已拍板的核心决策

| 决策项 | 已定方案 |
| :--- | :--- |
| **整体目标** | 一步到位：同时打通「纯文本节点连线直接生图」与「文本节点接入服务商模型进行生成／润色」。 |
| **润色结果落点** | 已有正文的文本节点触发润色后，**在右侧新建一个子文本节点并自动连线**，流式写入润色结果（空白文本节点首次生成则直接原地流式写入当前节点）。 |
| **文本模型与服务商选择** | 复用 `<appDataDir>/lingshu-providers.json` 已保存的全部服务商，文本模型下拉框按服务商分组展示，支持「生图用 A 服务商、文本润色用 B 服务商」，并记住上次选择。 |
| **快捷润色指令** | 文本节点润色面板内置 3 个快捷胶囊：「转英文提示词」「补全画面细节」「精简提炼」，点击即触发或填入指令。 |

---

## 2. 目标架构与交互流程

```mermaid
flowchart LR
    subgraph PureText["链路 1：纯文本提示词直接生图"]
        T1["文本节点（手写／粘贴正文）"] -->|画布连线| IMG["图片节点（输入框可留空）"]
        IMG -->|自动合并上游文本 + 补充指令| SDK["lingshu/pkg/lingshu 进程内生图"]
    end

    subgraph AIPolish["链路 2：文本节点 AI 生成／润色"]
        T2["文本节点（空白或已有正文）"] -->|下方输入框 + 跨服务商文本模型| API["POST /api/workspace/lingshu/text/polish\n(SSE 流式)"]
        API -->|OpenAI /v1/chat/completions| UP["已选服务商 BaseURL + APIKey"]
        API -->|空白节点：原地流式写入| T2
        API -->|非空节点：右侧新建并连线| T3["子文本节点（润色后提示词）"]
        T3 -->|直接连线生图| IMG
    end
```

### 设计原则

- **纯文本零门槛**：未配置任何服务商或未选文本模型时，文本节点依然可自由编辑并连线给图片节点直接生图，不阻塞主链路。
- **不新增第二套密钥存储**：复用 `<appDataDir>/lingshu-providers.json`（POSIX `0600`）与现有 `ProviderStore`、`desktopnet.Proxy` 及脱敏红线；前端全局 Store 严禁缓存明文密钥。
- **轻量直连，不碰遗留渠道表**：文本润色走独立 SSE 接口直连所选服务商的 `/v1/chat/completions`，不走遗留的 BeefTV `channel` 或重型 `canvas_text` SQLite 任务队列。

---

## 3. 后端接口与服务设计

### 3.1 文本模型发现：`GET /api/workspace/lingshu/text-models`

**用途**：拉取所有已保存服务商（或指定 `providerId`）下可用于提示词生成与润色的文本模型列表，供前端按服务商分组展示。

**请求参数**：
- `providerId`（可选 Query）：指定时仅拉取该服务商；省略时并发拉取 `ProviderStore` 中所有已配置 `apiKey` 的服务商（单服务商超时 12 秒，单个失败不阻断其他服务商返回）。

**模型过滤与排序规则**（位于 `backend/internal/lingshu/text_models.go`）：
- 复用 `engine.Models()` 发现的原始模型列表（不再过滤为生图模型）。
- 排除明确的非对话模型：
  - 已声明仅生图能力且非通用多模态对话模型（如 `dall-e-*`、`gpt-image-*`、`imagen-*`、`flux*`、`seedream*`、`wanx*`、`kolors*`、`midjourney*`、`ideogram*`、`recraft*`、`sdxl*`、`stable-diffusion*`）；
  - 语音／向量／重排／审核／视频模型（含 `embedding`、`rerank`、`whisper`、`tts`、`moderation`、`sora`、`veo`、`kling`、`vidu`、`seedance`、`minimax-video` 等关键字）。
- 按常见高质量文本模型前缀优先排序（`gpt-5` / `gpt-4` / `o3` / `o4` / `gemini-2.5` / `gemini-3` / `claude-` / `deepseek-` / `qwen` / 其他按字母序）。

**响应结构**：
```json
{
  "activeProviderId": "provider-a",
  "groups": [
    {
      "providerId": "provider-a",
      "providerName": "主服务商",
      "isActive": true,
      "ok": true,
      "models": [
        { "id": "gpt-4.1-mini", "label": "gpt-4.1-mini" },
        { "id": "gemini-2.5-flash", "label": "gemini-2.5-flash" }
      ],
      "totalDiscovered": 28,
      "filteredCount": 12
    },
    {
      "providerId": "provider-b",
      "providerName": "纯文本中转站",
      "isActive": false,
      "ok": false,
      "models": [],
      "error": "连接超时"
    }
  ]
}
```

### 3.2 流式文本生成与润色：`POST /api/workspace/lingshu/text/polish`

**用途**：使用指定服务商的文本模型，根据用户指令生成生图提示词或对已有提示词进行润色／改写／翻译，通过 SSE 实时返回文本增量。

**请求体**：
```json
{
  "providerId": "provider-b",
  "model": "gpt-4.1-mini",
  "mode": "polish",
  "currentText": "一只橘猫坐在窗台晒太阳",
  "instruction": "转英文提示词，补充电影感暖光与浅景深细节"
}
```

- `providerId`：可选，留空时回退至当前激活服务商。
- `model`：必填，目标文本模型 ID。
- `mode`：`"generate" | "polish"`；`currentText` 为空时默认按 `"generate"` 处理，非空时按 `"polish"` 处理。
- `currentText`：节点当前正文（上限 32,000 字符）。
- `instruction`：用户输入的生成主题或润色要求（必填，上限 8,000 字符）。

**上游请求拼装**（位于 `backend/internal/lingshu/text_polish.go`）：
- 按服务商 `BaseURL` 规范化拼出 OpenAI 兼容端点 `<baseURL>/chat/completions`（自动兼容末尾是否带 `/v1` 与 `/`）。
- 复用 `Service.httpTransport`（已挂载 `desktopnet.Proxy`），支持客户端断连 `ctx.Done()` 立即取消上游请求，总超时默认 90 秒。
- 携带 `stream: true` 与精炼 System Prompt：
  - `generate` 模式：角色为专业 AI 绘画提示词工程师，根据用户主题直接输出高质量、可直接用于文生图的提示词正文，不输出开场白、编号说明或 Markdown 代码块包裹。
  - `polish` 模式：角色为专业 AI 绘画提示词润色专家，基于原文严格按照用户指令改写／翻译／补细节／精简，保持核心主体意图，只输出最终可直接使用的提示词正文。

**SSE 响应事件**（`Content-Type: text/event-stream; charset=utf-8`，`Cache-Control: no-cache, no-store`）：
- `event: delta` -> `data: {"text":"..."}`（增量文本片段）
- `event: done` -> `data: {"text":"...","model":"...","providerId":"...","usage":{"promptTokens":0,"completionTokens":0,"totalTokens":0}}`
- `event: error` -> `data: {"code":"...","message":"...","httpStatus":502}`（错误文案强制经过 `redactString(..., apiKey)` 脱敏）

**预检错误（未建流前直接返回 JSON）**：
- `400`：缺少 `model` 或 `instruction`、正文超长、服务商未配置 `apiKey`。
- `404`：指定 `providerId` 不存在。
- `409`：`lingshu-providers.json` 损坏。

### 3.3 安全与日志红线

- 在 `backend/internal/handler/response.go` 与 `support_trace.go` 中确保 `/workspace/lingshu/text-models` 与 `/workspace/lingshu/text/polish` 不记录上游密钥或敏感请求头。
- 所有网络错误与上游非 2xx 响应体经过现有 `redactString` 脱敏后再返回前端。

---

## 4. 前端交互与状态设计

### 4.1 链路 1：图片节点连线文本节点 -- 空框直接生图

1. **放行提交按钮**（`web/src/components/canvas/canvas-node-prompt-panel-controls.tsx`）：
   - 在 `useCanvasNodeGenerationPreview` 中计算 `hasConnectedTextContent`（检查已连接的上游 `CanvasNodeType.Text` 节点中，是否存在 `content?.trim()` 非空的节点）。
   - `allowsEmptyPrompt` 扩展为：
     - `(mode === "image" && hasConnectedTextContent)`
     - 或原有的 `(modelAllowsEmptyPrompt && visualReferenceCount > 0)` / `audioAllowsEmptyPrompt`。
2. **明确占位文案**（`web/src/components/canvas/canvas-node-prompt-sections.tsx`）：
   - 当 `mode === "image"` 且 `hasConnectedTextContent` 为真时，空输入框 placeholder 显示：`已接入上游文本提示词，可直接生成或补充指令`。
3. **规范化合并逻辑**（`web/src/components/canvas/canvas-node-generation.ts`）：
   - 调整 `computeNodeGenerationContext` 中 `composedPrompt` 的拼接，避免 `basePrompt` 为空时出现前导空行：
     - `[upstreamText, basePrompt.trim()].filter(Boolean).join("\n\n")`（上游文本正文在前，图片节点自身补充指令在后，语义更符合「主提示词 + 微调补充」）。
   - 同时核查 `use-canvas-generation-executor.ts` 与 `canvas-image-generation-executor.ts`，确保图片节点 `prompt` 为空但 `effectivePrompt`（含上游文本）非空时，全程预检、历史记录标题与提交参数均正常通过。

### 4.2 链路 2：文本节点 AI 润色面板与新建子节点流式写入

1. **偏好持久化**（`web/src/stores/use-creation-preferences-store.ts` 或本地偏好存储）：
   - 持久化最近选中的文本模型：`{ textProviderId: string; textModel: string }`。
   - 仅存 `providerId` 与 `model` 字符串，绝不存任何密钥。
2. **前端 API 与 SSE 封装**（`web/src/services/api/lingshu.ts`）：
   - 新增 `fetchLingshuTextModels(providerId?)` 封装 `GET /api/workspace/lingshu/text-models`。
   - 新增 `streamLingshuTextPolish(payload, { signal, onDelta })` 封装 `POST /api/workspace/lingshu/text/polish` 的 `fetch` + `ReadableStream` SSE 解析，支持 `AbortController` 随时中断。
3. **文本节点下方输入框改造**（`canvas-node-prompt-panel.tsx`、`canvas-node-prompt-panel-controls.tsx`、`canvas-node-prompt-sections.tsx`）：
   - **移除无关控件**：`mode === "text"` 时移除原来的 `1--15` 文本生成份数 `InputNumber`。
   - **跨服务商分组文本模型选择器**（新增轻组件 `CanvasLingshuTextModelSelect`）：
     - 展示为分组下拉框（一级为服务商名称，标注当前激活态与异常态；二级为该服务商下的文本模型列表），支持顶部搜索过滤与手动刷新按钮。
     - 若尚未配置任何服务商，显示「配置服务商」按钮，点击跳转 `/settings`。
   - **3 个快捷润色胶囊**：
     - 仅在 `mode === "text"` 时展示于输入框上方（或紧凑工具条）：
       - `转英文提示词` -> 指令：「将这段内容翻译并润色为地道的英文 AI 绘画提示词，保留全部核心主体与氛围细节」
       - `补全画面细节` -> 指令：「基于原文补全构图、光影、材质、镜头景别与氛围细节，使其更适合 AI 生图」
       - `精简提炼` -> 指令：「去除冗余修饰，提炼为精准、紧凑、高权重的高效 AI 生图提示词」
     - 节点有正文且已选模型时，点击胶囊直接发起润色；若节点为空或未选模型，则将指令填入输入框并给出轻量提示。
   - **提交校验**：`mode === "text"` 时，需满足「输入框非空」且「已选定可用的服务商文本模型」方可点击发送；生成中按钮变为可取消／加载态。
4. **执行与新建子文本节点规则**（改造 `web/src/pages/canvas/canvas-text-generation-executor.ts` 与 `canvas-project-node-prompt.tsx`）：
   - **场景 A：空白文本节点首次生成**（`!sourceNode.metadata?.content?.trim()`）
     - 直接在当前节点原地流式写入正文（`status: "loading"` -> 逐块追加 `content` -> 完成后 `status: "success"`）。
   - **场景 B：非空文本节点润色**（`Boolean(sourceNode.metadata?.content?.trim())`）
     - 严格按已拍板决策：**保持原文本节点正文完全不变**，在右侧（`x: sourceNode.position.x + sourceNode.width + 96`，垂直对齐并避开已有同列节点重叠）**新建 1 个子文本节点**，并自动创建 `sourceNode -> childNode` 连线。
     - 子节点标题自动设为「`<原节点标题> · 润色`」（或快捷指令名，如「`文本节点 1 · 转英文`」），流式逐字渲染到子节点内。
     - 完成后节点状态置为 `success`，用户可直接从该子文本节点拉线到图片节点生图，或选中子节点继续下一轮润色。
   - **失败与取消处理**：
     - 流式中断或接口报错时，将目标子节点状态置为 `error` 并展示脱敏错误提示，原文本节点不受任何影响。

---

## 5. 分阶段实施清单

### 阶段 1：后端文本模型发现与流式润色接口

- [x] 新增 `backend/internal/lingshu/text_models.go`：实现 `ListTextModels(ctx, providerID)`、非对话模型过滤规则与常用文本模型排序。
- [x] 新增 `backend/internal/lingshu/text_polish.go`：实现 `StreamTextPolish(ctx, req, onDelta)`，直连所选服务商 `/v1/chat/completions`（`stream: true`），内置生成／润色 System Prompt 与密钥脱敏。
- [x] 在 `backend/internal/handler/workspace_settings.go` 注册 `GET /workspace/lingshu/text-models` 与 `POST /workspace/lingshu/text/polish`（SSE），确认安全日志与支持追踪屏蔽规则覆盖新路径。
- [x] 新增后端单测 `backend/internal/lingshu/text_polish_test.go` 与 handler 路由测试：覆盖多服务商分组、部分服务商超时降级、SSE 流式 delta/done/error、取消中断、坏 JSON 409 与密钥零泄露。

### 阶段 2：前端纯文本连线生图修复

- [x] 更新 `web/src/components/canvas/canvas-node-prompt-panel-controls.tsx`、`canvas-node-prompt-sections.tsx`、`canvas-node-generation.ts`：放行已连线非空文本节点的图片空框提交，更新占位提示，统一 `[upstreamText, basePrompt]` 拼接。
- [x] 补齐前端定向单测：验证「仅连线非空文本节点 -> 图片节点按钮可点且提交合并正确」「连线空文本节点 -> 仍拦截」「上游文本 + 图片补充指令 -> 正确拼接」。

### 阶段 3：前端文本节点润色面板与新建子节点流式链路

- [x] 在 `web/src/services/api/lingshu.ts` 增加 `fetchLingshuTextModels` 与 `streamLingshuTextPolish`。
- [x] 新增 `web/src/components/canvas/canvas-lingshu-text-model-select.tsx`（跨服务商分组下拉 + 搜索 + 刷新 + 偏好记忆）。
- [x] 更新 `canvas-node-prompt-panel.tsx`、`canvas-node-prompt-panel-controls.tsx`、`canvas-node-prompt-sections.tsx`：移除 `1--15` 份数输入，接入分组文本模型选择器与 3 个快捷润色胶囊。
- [x] 更新 `canvas-text-generation-executor.ts` 与 `canvas-project-node-prompt.tsx`：文本模式改走 `streamLingshuTextPolish`，实现空白原地流式生成、非空右侧新建连线子文本节点流式写入与取消／错误处理。
- [x] 补齐前端定向单测：覆盖分组选择器渲染、快捷胶囊触发、空白原地生成与非空新建子节点连线。

### 阶段 4：真实联调与视觉验收

- [x] 后端：`cd backend && GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./internal/lingshu/... ./internal/handler/...`
- [x] 前端：`.tools/bun/bun run typecheck`、定向 `bun test`、`make build-web`
- [x] 本地启动 `cmd/server` + 本地 mock OpenAI 服务（同时模拟 2 个服务商：生图模型 + 文本模型 SSE 流式响应），用 Playwright 进行深浅双主题真实交互验收并截图核对：
  1. 纯文本节点连线图片节点 -> 图片输入框留空 -> 生图按钮点亮且提交携带完整上游提示词；
  2. 文本节点下方展示跨服务商分组文本模型下拉与 3 个快捷胶囊，无 `1--15` 份数框；
  3. 已有正文的文本节点点击「转英文提示词」或输入指令 -> 右侧新建子文本节点并自动连线、流式写入完成、原节点文案保持不变；
  4. 新建的子文本节点再连线到图片节点可直接触发空框生图。

---

## 6. 风险与边界说明

- **不同服务商 `/v1/models` 返回质量不一**：部分中转站不会在 `/v1/models` 返回完整能力元数据，因此文本模型过滤采用「保守黑名单排除明显非对话模型 + 常见 LLM 优先排序」策略，避免误杀可用文本模型。
- **兼容性兜底**：若个别 OpenAI 兼容服务商在 `stream: true` 时返回非标准 SSE 或直接返回完整 JSON，后端 `StreamTextPolish` 需兼容解析标准 `choices[0].delta.content` 与非流式 `choices[0].message.content`，减少渠道适配踩坑。
- **不涉及线上计费调用**：开发与自动验收全程使用本地 mock OpenAI 服务，不消耗真实 API 额度。

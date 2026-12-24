# 服务商生图与文本模型启用管理实施方案

> **状态**：已归档（已于 2026-12-24 实施完成并验收，核心能力与接口已回流至 `README.md`）
>
> **日期**：2026-12-24
>
> **涉及仓库**：`/Users/never/projects/lingshu-desktop`（前后端一体实施，不改动 `../lingshu` 主仓）

---

## 1. 背景与已确认决策基线

### 1.1 现状问题核实

1. **画布文本模型列表过于杂乱且加载慢**：`backend/internal/lingshu/text_models.go` 中的 `ListTextModels` 每次被画布调用时，都会并发请求所有已配置 API Key 的服务商 `/models` 接口并做规则过滤。接入聚合站／中转站时往往一次性返回数十上百个对话模型，直接灌入画布文本润色下拉框（`CanvasLingshuTextModelSelect`）既难找又拖慢响应。
2. **无法按服务商区分用途与精选模型**：部分服务商仅用于生图，部分仅用于文本润色，当前缺乏服务商级别的「生图／文本能力开关」与「启用模型白名单」，导致画布选择器混杂无关服务商和大量未使用的模型。
3. **缺乏独立模型管理入口**：`web/src/pages/settings/lingshu-settings-pane.tsx` 的服务商卡片目前仅有「设为当前」「测试」「编辑」「删除」，尚无针对单个服务商筛选、搜索、勾选与手填模型的专用入口。

### 1.2 用户已拍板的核心决策

| 决策项 | 已定方案 |
| :--- | :--- |
| **管理入口位置** | 在服务商卡片操作栏新增独立按钮**「管理模型」**（位于「测试」与「编辑」之间），点击打开独立「管理模型」弹窗。 |
| **管理范围** | 按服务商分别管理**图片生成模型**与**文本模型**的启用开关与启用白名单。 |
| **版本策略** | 按**全新版本**直接实现，不做旧画布历史节点的额外兼容包袱；画布选择器只消费已启用的模型配置。 |
| **文本模型性能策略** | 服务商配置了文本模型白名单后，画布拉取文本模型列表时**直接读取本地白名单 0ms 返回**，不再请求上游 `/models`；仅在「管理模型」弹窗内拉取远端全量候选模型。 |

---

## 2. 目标架构与数据流

```mermaid
flowchart LR
    subgraph Settings["设置页：服务商卡片 -> 管理模型弹窗"]
        BTN["卡片「管理模型」按钮"] -->|打开弹窗| GETM["GET /workspace/lingshu/providers/:id/models"]
        GETM -->|拉取上游全量模型 + 读取本地开关/白名单| MODAL["双 Tab 勾选（生图模型 / 文本模型）\n支持搜索、总开关、手填模型 ID"]
        MODAL -->|保存| PUTM["PUT /workspace/lingshu/providers/:id/models"]
        PUTM -->|写入 0600 JSON| STORE["<appDataDir>/lingshu-providers.json"]
        PUTM -->|失效缓存| CACHE["清理 text-models 与 image-models 缓存"]
    end

    subgraph Canvas["画布消费"]
        STORE -->|textEnabled=false 跳过\n有白名单 0ms 本地直出| TAPI["GET /workspace/lingshu/text-models"]
        TAPI --> TSEL["文本节点模型选择器"]
        STORE -->|imageEnabled=false 返回关闭态\n有白名单保留 auto + 过滤能力| IAPI["GET /workspace/lingshu/models"]
        IAPI --> ISEL["生图设置面板"]
    end
```

### 设计原则

- **单一配置真源**：模型开关与启用白名单直接保存在 `<appDataDir>/lingshu-providers.json` 的对应服务商记录中，继续保持 POSIX `0600` 权限、不入 SQLite、不泄露密钥。
- **不影响现有 SDK 能力覆写**：保留 `ProviderRecord.Models`（`map[string]domain.Capability`）专供 `lingshu/pkg/lingshu` SDK 能力声明，新增独立字段承载 UI 启用开关与白名单。
- **三态清晰，零迁移成本**：白名单字段在 JSON 中省略（`nil`）表示「自动发现（跟随上游筛选结果）」；一旦用户保存勾选结果（非 `nil` 数组），即进入「严格白名单模式」；弹窗内随时支持一键「恢复自动发现」。

---

## 3. 存储结构与后端契约设计

### 3.1 `ProviderRecord` 与 `ProviderSummary` 字段扩展

文件：`backend/internal/lingshu/provider_store.go`

在 `ProviderRecord` 中新增 4 个可选字段（`schema_version` 保持 `ExpectedSchemaVersion` 不变）：

```go
type ProviderRecord struct {
	ID                 string                       `json:"provider_id"`
	Name               string                       `json:"name"`
	Adapter            string                       `json:"adapter"`
	BaseURL            string                       `json:"base_url"`
	APIKey             string                       `json:"api_key"`
	Models             map[string]domain.Capability `json:"models,omitempty"`
	ImageEnabled       *bool                        `json:"image_enabled,omitempty"`
	TextEnabled        *bool                        `json:"text_enabled,omitempty"`
	EnabledImageModels *[]string                    `json:"enabled_image_models,omitempty"`
	EnabledTextModels  *[]string                    `json:"enabled_text_models,omitempty"`
}
```

辅助读取方法：

- `IsImageEnabled() bool`：`ImageEnabled == nil || *ImageEnabled`（默认开启）。
- `IsTextEnabled() bool`：`TextEnabled == nil || *TextEnabled`（默认开启）。

`ProviderSummary` 同步扩展（不含任何密钥信息）：

```go
type ProviderSummary struct {
	ProviderID         string    `json:"providerId"`
	Name               string    `json:"name"`
	Adapter            string    `json:"adapter"`
	BaseURL            string    `json:"baseUrl"`
	HasAPIKey          bool      `json:"hasApiKey"`
	APIKeyMasked       string    `json:"apiKeyMasked"`
	IsActive           bool      `json:"isActive"`
	ImageEnabled       bool      `json:"imageEnabled"`
	TextEnabled        bool      `json:"textEnabled"`
	EnabledImageModels *[]string `json:"enabledImageModels,omitempty"`
	EnabledTextModels  *[]string `json:"enabledTextModels,omitempty"`
}
```

**基础编辑保护**：`ProviderStore.Update`（对应 `PUT /api/workspace/lingshu/providers/:id`）只更新 `Name`、`Adapter`、`BaseURL`、`APIKey`，必须原样保留 `ImageEnabled`、`TextEnabled`、`EnabledImageModels`、`EnabledTextModels` 与 `Models`。

### 3.2 新增接口 1：`GET /api/workspace/lingshu/providers/:id/models`

**用途**：供「管理模型」弹窗打开或点击刷新时拉取单个服务商的远端候选模型与当前已保存的模型启用配置。

**安全与路由约束**：位于 `/workspace/lingshu/providers` 路由前缀下，自动受本机回环校验（`guardLocal`）、`Cache-Control: private, no-store`、访问日志脱敏与 `SupportTracingMiddleware` 排除保护。

**响应体（`ProviderModelsSnapshot`）**：

```json
{
  "providerId": "maitang-primary",
  "providerName": "麦糖中转",
  "imageEnabled": true,
  "textEnabled": true,
  "enabledImageModels": ["gpt-image-1", "gemini-2.5-flash-image"],
  "enabledTextModels": ["gpt-4.1-mini", "claude-sonnet-4-5"],
  "discoveredImageModels": [
    { "id": "gpt-image-1", "label": "gpt-image-1", "isAuto": false, "verification": "declared" }
  ],
  "discoveredTextModels": [
    { "id": "gpt-4.1-mini", "label": "gpt-4.1-mini" }
  ],
  "totalDiscovered": 86,
  "fetchOk": true,
  "fetchError": ""
}
```

**容错策略**：

- 服务商不存在返回 `404`；配置文件损坏返回 `409`。
- 上游 `/models` 拉取超时或失败时，**仍返回 `200`**，携带本地已保存的 `imageEnabled`、`textEnabled`、`enabledImageModels`、`enabledTextModels`，并设 `fetchOk: false` 与脱敏后的 `fetchError`，不阻断用户在弹窗内开关能力或手工增删模型。

### 3.3 新增接口 2：`PUT /api/workspace/lingshu/providers/:id/models`

**用途**：保存单个服务商的生图／文本能力开关与启用模型白名单。

**请求体（`ProviderModelsUpdateInput`）**：

```json
{
  "imageEnabled": true,
  "textEnabled": true,
  "enabledImageModels": ["gpt-image-1"],
  "enabledTextModels": ["gpt-4.1-mini", "deepseek-chat"]
}
```

- 字段说明：
  - `imageEnabled` / `textEnabled`：必填布尔值（或缺省保持当前值）。
  - `enabledImageModels` / `enabledTextModels`：传 `null`（或省略）表示重置为「自动发现」；传数组表示保存严格白名单。
- 校验规则（`ProviderStore.UpdateModels`）：
  - 每个模型 ID 去首尾空白，禁止控制字符／换行，长度 `1--200`，禁止保留字 `auto`（大小写不敏感），自动按原始顺序去重（大小写不敏感去重，保留首次出现写法）。
  - 单类白名单上限 200 条（防止异常超大请求体；路由同时沿用 `http.MaxBytesReader` 限制）。
- 响应体：与现有 `lingshuProviderMutationResponse` 保持一致（`provider`、`activeProviderId`、`providers`、`status`），并调用 `settings.NotifyExternalChange()`。

### 3.4 消费端接口行为调整

#### A. `GET /api/workspace/lingshu/text-models`（`backend/internal/lingshu/text_models.go`）

对目标服务商逐一按以下优先级处理：

1. **`!rec.IsTextEnabled()`**：
   - 未指定 `providerId` 时直接跳过，不出现在返回分组中，也不发起任何网络请求。
   - 显式指定 `providerId` 时返回空分组（`ok: true`, `models: []`, `textEnabled: false`）。
2. **`rec.EnabledTextModels != nil`（已配置白名单）**：
   - **不调用上游 `engine.Models`**，直接将白名单按保存顺序映射为 `[]TextModelInfo` 返回（`ok: true`），实现画布打开 0ms 瞬开。
3. **`rec.EnabledTextModels == nil`（未配置白名单，自动发现模式）**：
   - 保持现有并发请求上游 `/models` + `filterAndSortTextModels` 逻辑不变。

#### B. `GET /api/workspace/lingshu/models`（`backend/internal/lingshu/service.go`）

`ModelsResult` 新增 `ImageEnabled bool`（`json:"imageEnabled"`，默认 `true`）：

1. **`!rec.IsImageEnabled()`**：
   - 不请求上游 `/models`，直接返回 `ImageEnabled: false` 与空 `Models: []`。
2. **`rec.EnabledImageModels == nil`（自动发现模式）**：
   - 保持现状：拉取上游 `/models`，经 `filterAndSortImageModels` 筛选，顶部附加 `AutoModelInfo()`。
3. **`rec.EnabledImageModels != nil`（白名单模式）**：
   - 顶部始终保留 `AutoModelInfo()`。
   - 若白名单为空数组 `[]`：仅返回 `[auto]`，不请求上游。
   - 若白名单非空：尝试拉取上游 `/models` 以获取各模型的 `declaredCapabilities` 与 `verification`，按白名单顺序产出对应 `ModelInfo`；对白名单中用户手填但上游未列出的自定义模型 ID，也生成基础 `ModelInfo`（`verification: "unverified"`）保留在列表中；若上游拉取失败，直接降级使用本地白名单构造 `ModelInfo` 列表，确保画布生图可用。

#### C. `POST /api/workspace/lingshu/text/polish`（`backend/internal/lingshu/text_polish.go`）

- 校验目标服务商是否已开启文本模型（`rec.IsTextEnabled()`）；若已关闭，返回 `400` 明确提示「服务商「xxx」已关闭文本模型，请先在服务商设置中启用」。

---

## 4. 前端交互与组件设计

### 4.1 API 层与类型扩展

文件：`web/src/services/api/lingshu.ts`

- 扩展 `LingshuProviderSummary` 增加 `imageEnabled`、`textEnabled`、`enabledImageModels?: string[] | null`、`enabledTextModels?: string[] | null`。
- 扩展 `LingshuModelsResponse` 增加 `imageEnabled?: boolean`。
- 新增接口方法与类型：
  - `getLingshuProviderModels(providerId: string, signal?: AbortSignal): Promise<LingshuProviderModelsSnapshot>`
  - `updateLingshuProviderModels(providerId: string, input: LingshuProviderModelsUpdateInput, signal?: AbortSignal): Promise<LingshuProviderMutationResponse>`

### 4.2 服务商卡片改造

文件：`web/src/pages/settings/lingshu-settings-pane.tsx`

- **状态摘要**：在卡片基本信息下方增加一行紧凑状态标签，一眼区分当前配置：
  - 生图状态：`生图：自动`（未设白名单）／`生图：已启用 N 个`（白名单模式）／`生图：已关闭`（总开关关闭）。
  - 文本状态：`文本：自动`／`文本：已启用 N 个`／`文本：已关闭`。
- **独立操作按钮**：在卡片操作栏「测试」与「编辑」按钮之间新增：
  - 按钮文案：**「管理模型」**，图标 `SlidersHorizontal`，`data-testid="lingshu-manage-models-btn"`。
  - 点击打开「管理模型」弹窗并传入当前 `provider`。

### 4.3 独立弹窗：`lingshu-provider-models-modal.tsx`

新建文件：`web/src/pages/settings/lingshu-provider-models-modal.tsx`

基于项目现有 `AppModal` 与 Ant Design 组件构建，保持与设置页一致的视觉风格：

1. **弹窗头部与信息条**：
   - 标题：`管理模型 · {provider.name}`。
   - 顶部工具条展示远端发现统计（如「远端共发现 86 个模型」）与「重新拉取」按钮；若 `fetchOk === false`，以 warning `Alert` 展示原因，但不阻断下方编辑与保存。
2. **双 Tab 切换**：
   - Tab 1：**图片生成模型**（展示已启用数量徽标或「自动」／「已关闭」标识）。
   - Tab 2：**文本模型**（同上）。
3. **每个 Tab 内部结构**：
   - **顶部开关行**：`Switch` 控制「启用生图模型」／「启用文本模型」；右侧提供「恢复自动发现」按钮（将白名单重置为 `null`，即跟随上游自动筛选）。
   - **当总开关关闭时**：展示简洁占位说明（关闭后该服务商不再出现在画布对应选择器中），隐藏下方列表以减少噪音。
   - **当总开关开启时**：
     - **模式提示**：清晰标明当前为「自动发现模式（画布展示全部筛选结果）」或「精选白名单模式（仅展示已勾选的 N 个模型）」。在自动发现模式下，用户一旦勾选或取消任意模型，即自动切换为精选白名单模式。
     - **搜索与批量操作行**：关键字搜索框、「仅看已启用」筛选切换、以及「全选当前结果」「清空已选」快捷按钮。
     - **手动添加模型 ID**：单行输入框 + 「添加」按钮，支持输入上游未返回的自定义模型 ID，回车或点击添加后自动勾选并置顶（校验非空、非 `auto`、去重）。
     - **可滚动模型列表**：固定高度滚动区（如 `max-h-[320px]`），已勾选模型优先展示或带清晰高亮，勾选行整行可点，展示模型 ID 及标签（自定义手填模型标「自定义」Tag）。
4. **弹窗底部**：
   - 左侧显示变更摘要（例如「生图：精选 3 个 · 文本：精选 5 个」）。
   - 右侧「取消」「保存配置」按钮；保存成功后更新服务商列表与状态，并立即触发前端模型缓存失效。

### 4.4 画布缓存联动与空态引导

- **文本模型缓存失效**：保存模型配置后（含新建／编辑／删除／激活服务商），统一调用 `queryClient.invalidateQueries({ queryKey: LINGSHU_TEXT_MODELS_QUERY_KEY })`。
- **生图模型缓存失效**：在 `web/src/components/image-settings-panel.tsx` 导出 `invalidateCachedLingshuImageModels()`（清零模块级 `cachedLingshuModels` 并递增版本号触发已挂载面板重新拉取），在保存模型配置或切换当前服务商后调用。
- **关闭态引导**：
  - `image-settings-panel.tsx`：当 `response.imageEnabled === false` 时，在模型选择器下方显示清晰提示「当前服务商已关闭生图模型」，并提供前往服务商设置的入口。
  - `canvas-lingshu-text-model-select.tsx`：当过滤后所有服务商均无可用文本模型时，保持现有的「配置服务商」引导按钮（文案提示「未启用可用文本模型，点击前往设置」）。

---

## 5. 分步实施清单

| 步骤 | 目标 | 主要涉及文件 |
| :--- | :--- | :--- |
| **Step 1** | 扩展 `ProviderRecord`、`ProviderSummary` 与 `ProviderStore.UpdateModels` 校验／持久化逻辑，保证 `Update` 保留模型配置 | `backend/internal/lingshu/provider_store.go` |
| **Step 2** | 实现 `GetProviderModels`、`ListTextModels` 本地白名单直出与开关跳过、`ListModels` 白名单过滤与关闭态、`PolishText` 开关校验 | `backend/internal/lingshu/service.go`、`text_models.go`、`text_polish.go`、`types.go` |
| **Step 3** | 注册 `GET/PUT /workspace/lingshu/providers/:id/models` 路由并补充后端单测 | `backend/internal/handler/workspace_settings.go`、`backend/internal/lingshu/provider_store_test.go`、`text_polish_test.go`、`backend/internal/handler/lingshu_settings_test.go` |
| **Step 4** | 扩展前端 API 客户端类型与请求函数，新增 `LingshuProviderModelsModal` 弹窗组件 | `web/src/services/api/lingshu.ts`、`web/src/pages/settings/lingshu-provider-models-modal.tsx` |
| **Step 5** | 服务商卡片增加状态摘要与「管理模型」按钮，打通弹窗保存与画布生图／文本模型缓存失效 | `web/src/pages/settings/lingshu-settings-pane.tsx`、`web/src/components/image-settings-panel.tsx`、`web/src/components/canvas/canvas-lingshu-text-model-select.tsx` |
| **Step 6** | 补充前端单测、运行后端测试与前端构建，启动本地环境完成视觉与交互验收 | `web/src/pages/settings/lingshu-settings-pane.test.tsx` 等 |

---

## 6. 验收标准与验证计划

### 6.1 功能验收标准

1. 服务商卡片上展示生图／文本启用状态摘要与独立「管理模型」按钮，点击后弹出双 Tab 管理弹窗并自动拉取远端模型。
2. 在弹窗内可分别开关生图／文本能力、搜索过滤模型、勾选精选白名单、手动添加自定义模型 ID，或一键恢复「自动发现」。
3. 编辑服务商名称／URL／API Key 后，已保存的模型开关与白名单不丢失。
4. 配置文本模型白名单后，画布文本模型下拉框仅展示已启用模型且响应为本地直出；关闭某服务商文本模型后，该服务商不再出现在文本下拉框中。
5. 配置生图模型白名单后，画布生图面板保留 `auto` 并仅展示白名单内的显式生图模型；关闭当前服务商生图模型后，画布给出清晰引导提示。
6. 密钥安全红线持续满足：新增接口零明文密钥回显、带 `Cache-Control: private, no-store`、不进入访问日志与支持追踪。

### 6.2 工程验证命令

- 后端静态检查与定向／全量测试：
  ```bash
  cd backend && GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./internal/lingshu/... ./internal/handler/...
  ```
- 前端单测与生产构建：
  ```bash
  make build-web
  ```
- 真实行为与视觉自检：启动本地前后端，打开设置页服务商卡片与「管理模型」弹窗，完成勾选保存并切回画布验证文本／生图下拉框即时生效。

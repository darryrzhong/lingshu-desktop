# 灵枢 SDK 导出（`lingshu/pkg/`）与桌面端原生生图服务重构方案

> **状态**：已归档（已于 2026-12-24 实施完成并验证，核心架构与接口结论已回流至 `AGENTS.md` 与 `README.md`）
>
> **日期**：2026-12-24
>
> **涉及仓库**：`/Users/never/projects/lingshu`（导出公共 Go SDK）与 `/Users/never/projects/lingshu-desktop`（接入原生 SDK、重构服务商设置、去除内嵌 CLI 二进制）

---

## 1. 背景与已确认决策基线

### 1.1 当前痛点

1. **产品边界与打包耦合**：`lingshu-desktop` 当前通过 `os/exec` 子进程调用 `lingshu` CLI，并在 `LingshuDesktop.app/Contents/MacOS/lingshu` 内嵌约 10 MB 独立二进制；两款产品服务不同场景，桌面端理应拥有自己的进程内 Go 生图服务，而不是作为 CLI 的薄壳桥梁。
2. **设置页冗余且暴露底层**：设置页同时堆叠了「只读诊断路径 + 空覆盖输入框」，将 `lingshu` 二进制路径、`providers.local.json`、`lingshuDataDir`、`0600` 权限检查与 `schema_version` 等底层实现细节直接暴露给用户。
3. **运行时隐式依赖主仓**：当前探测逻辑会自动回退查找同级 `../lingshu/config/providers.local.json` 并落盘至 `../lingshu/data`，导致开发态与独立打包态均未彻底脱离 `lingshu` 主仓。

### 1.2 用户已拍板的 4 项核心决策

| 决策项 | 已定方案 |
| :--- | :--- |
| **跨仓协同** | 在 `lingshu` 仓内导出 `pkg/`，两仓一并推进；不建第三仓库，且 `lingshu` CLI 对外契约与独立打包零破坏。 |
| **引擎形态** | `lingshu-desktop` 后端直接 `import` `lingshu/pkg/*` 进程内执行，彻底移除 `os/exec` 子进程桥接与 `.app` 内嵌 `lingshu` 二进制。 |
| **密钥存储与查看** | 密钥以普通明文 JSON 保存在桌面端私有目录 `<appDataDir>/lingshu-providers.json`（POSIX `0600` 权限，不加密，支持用户随时手工编辑）；前端密码框默认隐藏明文，点击「眼睛」按钮随时查看与编辑明文；日志、状态、列表、任务快照与错误信息严禁泄露明文密钥。 |
| **服务商初始化** | 不做 `providers.local.json` 导入功能，也不自动探测同级主仓配置；用户在设置页手动填写服务商即可。 |

---

## 2. 目标架构与边界

```mermaid
flowchart LR
    subgraph LingshuRepo["lingshu 仓库（module lingshu）"]
        PD["pkg/domain\n类型、比例预设、错误码、ProgressEvent"]
        PL["pkg/lingshu\nEngine / OfflineStore / 校验门面"]
        IA["internal/adapters + app + config + storage\n核心实现（对外不可见）"]
        IC["cmd/lingshu + internal/cli\nCLI 薄壳（契约零变更）"]
        PL --> IA
        IA --> PD
        PL --> PD
        IC --> IA
        IC --> PD
    end

    subgraph DesktopRepo["lingshu-desktop 仓库"]
        BE["backend/internal/lingshu\nProviderStore + 原生 Service + ResultMapper"]
        API["handler/workspace_settings.go\n服务商 CRUD / 激活 / 测试 / 按需查看密钥"]
        UI["web/ 设置页（纯服务商管理）\n画布生图与实时 SSE 进度"]
        DATA["<appDataDir>/\n├─ lingshu-providers.json (0600 明文)\n└─ lingshu/ (原字节任务快照)"]
        UI --> API
        API --> BE
        BE --> DATA
    end

    BE -->|Go import（进程内直接调用）| PL
    BE -->|Go import| PD
```

### 运行时目录隔离（彻底脱离 `../lingshu`）

| 运行形态 | 服务商配置文件（`0600` 明文 JSON） | 生图原字节任务快照目录 | 是否依赖 `../lingshu` |
| :--- | :--- | :--- | :--- |
| 开发态（`make dev-backend`） | `.local/dev-data/lingshu-providers.json` | `.local/dev-data/lingshu/` | 运行时零依赖（仅编译期 `go.mod replace`） |
| 独立打包态（`dist/LingshuDesktop.app`） | `<AppDataDir>/lingshu-providers.json` | `<AppDataDir>/lingshu/` | 完全零依赖，单一可执行文件独立运行 |

---

## 3. 阶段 1：`lingshu` 仓导出 `pkg/domain` 与 `pkg/lingshu`

### 3.1 目标与不变红线

- 暴露干净、最小化的 Go SDK 给桌面端和其他内部 Go 项目复用。
- `cmd/lingshu` CLI 的所有子命令、参数、`schema_version=1` JSON 输出、退出码 `0/1/2/3`、`--config` / `LINGSHU_CONFIG`、`0600` 校验以及 `make package-*` 打包脚本保持 100% 兼容。

### 3.2 目录与包改造清单

#### A. 迁移 `internal/domain/` -> `pkg/domain/`

- 迁移文件：
  - `internal/domain/types.go` -> `pkg/domain/types.go`
  - `internal/domain/creation.go` -> `pkg/domain/creation.go`
  - `internal/domain/routing.go` -> `pkg/domain/routing.go`
  - `internal/domain/creation_test.go` -> `pkg/domain/creation_test.go`
  - `internal/domain/contracts_test.go` -> `pkg/domain/contracts_test.go`（`package domain_test` 可继续合法引用同模块 `lingshu/internal/config`）
- 批量更新 import 路径（`lingshu/internal/domain` -> `lingshu/pkg/domain`）：
  - `internal/adapters/{openai,responses,routing}*.go`
  - `internal/app/{app,routing_test}.go`
  - `internal/cli/{cli,cli_test,acceptance_test,creation_test,image26_test,routing_test}.go`
  - `internal/config/{config,config_test}.go`
  - `internal/storage/{storage,media,storage_test,media_test}.go`

#### B. 在 `pkg/domain/progress.go` 新增实时进度事件定义

```go
package domain

import "time"

type ProgressKind string

const (
	ProgressTaskCreated    ProgressKind = "task_created"
	ProgressSelectingModel ProgressKind = "selecting_model"
	ProgressModelSelected  ProgressKind = "model_selected"
	ProgressSlotStarted    ProgressKind = "slot_started"
	ProgressSlotCompleted  ProgressKind = "slot_completed"
	ProgressFinished       ProgressKind = "finished"
)

type ProgressEvent struct {
	Kind             ProgressKind `json:"kind"`
	TaskID           string       `json:"task_id,omitempty"`
	Operation        string       `json:"operation,omitempty"`
	Status           string       `json:"status,omitempty"`
	Scene            string       `json:"scene,omitempty"`
	SelectedModel    string       `json:"selected_model,omitempty"`
	Slot             int          `json:"slot,omitempty"`
	TotalSlots       int          `json:"total_slots,omitempty"`
	CompletedOutputs int          `json:"completed_outputs,omitempty"`
	Timestamp        time.Time    `json:"timestamp"`
}
```

#### C. `internal/app/app.go` 最小非侵入增强

1. 在 `App` 结构体新增可选回调：`OnProgress func(domain.ProgressEvent)`（为 `nil` 时完全跳过，零开销）。
2. 将原有 `Execute(...) domain.Result` 内部拆为 `ExecuteWithTask(...) (domain.Result, *domain.Task)`：
   - `App.Execute(...)` 直接调用 `ExecuteWithTask` 并丢弃 `*domain.Task`，保证 CLI 输出的顶层 JSON 结构与现行契约逐字一致。
   - `pkg/lingshu.Engine.Execute` 调用 `ExecuteWithTask`，直接在内存中拿到完整 `*domain.Task`（含 `ModelSelection`、`Attempts`、`Usage`、`ImageToolUsage`、`Diagnostics`），免去额外读盘。
3. 在 6 个确定节点安全触发 `emitProgress`：
   - `Store.Create(&task)` 成功后：`ProgressTaskCreated`（带 `TaskID`、`TotalSlots: task.Params.N`）
   - `auto` 场景分类调用前：`ProgressSelectingModel`
   - `auto` 场景分类落盘后：`ProgressModelSelected`（带 `Scene`、`SelectedModel`、`Status`）
   - 每个 `slot` 持久化 `running` 后：`ProgressSlotStarted`（带 `Slot`、`TotalSlots`、`CompletedOutputs`）
   - 每个 `slot` 落盘后：`ProgressSlotCompleted`（带 `Slot`、`TotalSlots`、`CompletedOutputs`、`Status`）
   - `executeTask` 结束返回前：`ProgressFinished`（带最终 `Status`、`CompletedOutputs`）

#### D. `internal/adapters/openai.go` 支持注入代理 Transport

- 新增构造函数：
  ```go
  func NewOpenAIWithTransport(baseURL, key string, transport http.RoundTripper) *OpenAI
  ```
- 保留 `NewOpenAI(baseURL, key string) *OpenAI` 签名不变；两者均强制保留 `CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }` 安全边界，防止重定向泄露 `Authorization` 头。

#### E. 新增 `pkg/lingshu/` 对外 SDK 门面

1. **`pkg/lingshu/engine.go`**：
   - `ProviderSpec`：`ID`、`Name`、`BaseURL`、`Adapter`（当前支持 `"openai"`）、`APIKey`、`Models map[string]domain.Capability`（可选覆盖声明）。
   - `EngineConfig`：`Provider ProviderSpec`、`DataDir string`、`HTTPTransport http.RoundTripper`（可选）。
   - `ExecuteRequest`：`Operation`（`"generate"`｜`"edit"`）、`Prompt`、`Params domain.Params`、`ImagePaths []string`、`MarkupPath string`、`ParentTaskID string`、`Explicit map[string]string`。
   - `ExecuteOption`：`WithProgress(fn func(domain.ProgressEvent))`。
   - `ExecuteOutput`：`Result domain.Result`、`Task *domain.Task`。
   - `NewEngine(cfg EngineConfig) (*Engine, error)`：校验 `ProviderSpec`（`Adapter == "openai"`、`ValidateURL(BaseURL)`、`APIKey` 非空且不含 `\r\n`）及 `DataDir` 非空，构造内部 `adapters.OpenAI` 与 `storage.Store`。
   - `(*Engine).Models(ctx context.Context, timeout time.Duration) domain.Result`
   - `(*Engine).Execute(ctx context.Context, req ExecuteRequest, opts ...ExecuteOption) ExecuteOutput`
   - **密钥防御性脱敏**：`Engine` 返回结果前统一对 `Result.Error.Message`、`Result.Notice`、`Result.Failures[*].Error.Message` 与 `Task` 错误文本做密钥 `[REDACTED]` 清洗，杜绝上游异常文本夹带密钥。
2. **`pkg/lingshu/store.go`**：
   - `OfflineStore`、`NewOfflineStore(dataDir string) (*OfflineStore, error)`
   - `(*OfflineStore).Show(taskID string) domain.Result`
   - `(*OfflineStore).Export(taskID string, index int, targetDir string) domain.Result`
   - `InspectImage(data []byte) (domain.Image, *domain.Fault)`
3. **`pkg/lingshu/helpers.go`**：
   - `DefaultParams() domain.Params`
   - `ResolveCanvas(p *domain.Params) *domain.Fault`
   - `ValidateOptions(p domain.Params) *domain.Fault`
   - `ValidateURL(raw string) *domain.Fault`
   - `BuiltinCapabilities() map[string]domain.Capability`
   - `ValidTaskID(id string) bool`

#### F. 更新 `lingshu/Makefile`

- 将 `PACKAGES := ./cmd/... ./internal/...` 更新为 `PACKAGES := ./cmd/... ./internal/... ./pkg/...`，使 `make check` 自动覆盖 `pkg/...` 的 `go test` 与 `go vet`。

### 3.3 阶段 1 测试与验收标准

- 新增 `pkg/lingshu/engine_test.go`（纯本地 `httptest.NewServer`，零线上付费调用），覆盖：
  1. `NewEngine` 参数校验（非法 URL、空密钥、不支持 adapter、空 dataDir）。
  2. `Models` 在线列表与内置 `models.json` 能力合并。
  3. `Execute` 正常文生图、多参考图编辑、透明 PNG `markup` 编辑、`parent_task` 校验。
  4. `auto` 场景选模 + 批量 `n=3` 实时进度回调顺序验证（`task_created` -> `selecting_model` -> `model_selected` -> `slot_started(1..3)` / `slot_completed(1..3)` -> `finished`）。
  5. `partial`（第 2 张失败停止第 3 张并保留第 1 张原字节）、预检失败（`ExitCode() == 2`）、请求已发出后断流（`status == "unknown"` 且 `ExitCode() == 3`）。
  6. 密钥脱敏断言（模拟上游错误回显 key，确认 `Result` 与 `Task` 均无明文残留）。
  7. `OfflineStore.Show` 与 `OfflineStore.Export`（含目标文件已存在冲突拒绝覆盖）。
- 验收命令：
  ```bash
  cd /Users/never/projects/lingshu && make check
  ```
  全包测试通过、`go vet` 零告警、`build/lingshu` 正常构建。

---

## 4. 阶段 2：`lingshu-desktop` 后端原生接入 SDK 与独立服务商存储

### 4.1 Go 模块与工具链对齐

- 修改 `backend/go.mod`：
  - Go 版本从 `go 1.26.0` 对齐至 `go 1.27.2`（本机 `/opt/homebrew/bin/go` 为 `1.27.4`，`lingshu/.tools/go` 为 `1.27.2`）。
  - `golang.org/x/image` 升级至 `v0.47.0`（与 `lingshu/go.mod` 一致）。
  - 增加模块依赖与本地路径映射：
    ```go
    require lingshu v0.0.0

    replace lingshu => ../../lingshu
    ```
  - 执行 `go mod tidy` 校验 `go.sum` 完整且在 `GOTOOLCHAIN=local` 与 `CGO_ENABLED=1` 下编译无误。

### 4.2 桌面端独立服务商存储（`backend/internal/lingshu/provider_store.go`）

#### A. 文件位置与明文 `0600` 持久化格式

- 文件路径：`<appDataDir>/lingshu-providers.json`（与 `workspace-preferences.json` 同级）。
- 文件权限：通过 `securefile` / 临时文件原子写入并强制设置 POSIX `0600` 权限，用户可随时用任意文本编辑器打开手动修改。
- JSON 结构（与人类手动编辑友好对齐）：
  ```json
  {
    "schema_version": 1,
    "active_provider_id": "maitang-xx",
    "providers": [
      {
        "provider_id": "maitang-xx",
        "name": "Maitang XX",
        "adapter": "openai",
        "base_url": "https://api.example.com/v1",
        "api_key": "sk-xxxxxxxxxxxxxxxx",
        "models": {}
      }
    ]
  }
  ```
- **外部手改即时生效**：每次读取服务商配置时从磁盘读取并校验（文件体积极小，< 10 KB，配合 `sync.RWMutex` 保护并发写入），用户手动编辑完 JSON 文件后无需重启桌面端即可生效；若手工改坏 JSON 格式，优雅返回 `ready: false` 与明确中文错误提示，绝不崩溃、绝不覆盖用户文件。
- **绝不隐式读主仓**：当 `<appDataDir>/lingshu-providers.json` 不存在时，视为合法空列表（`providers: []`、`ready: false`），**绝不探测或读取 `../lingshu/config/providers.local.json`**。

#### B. 校验与脱敏规则

- `provider_id`：新增时可选填；留空时由 `name` 生成安全 ASCII slug（如 `openai-1` / `maitang-xx`）并在冲突时自动追加短后缀，确保唯一、仅含 `[a-zA-Z0-9._-]` 且长度 `1..64`。
- `name`：非空，trim 后长度 `1..80`。
- `adapter`：默认 `"openai"`，当前仅允许 `"openai"`。
- `base_url`：trim 末尾多余空白后调用 `pkg/lingshu.ValidateURL` 严格校验（允许 `http://` 与 `https://`，禁止内嵌 `user:pass`、query 与 fragment）。
- `api_key`：新增必填；更新时若前端传 `nil`（未修改）则保留原值，传入新值须非空且不含 `\r\n`。
- 脱敏展示 `MaskAPIKey(key)`：
  - 长度 `<= 8`：固定返回 `"••••••••"`
  - 长度 `> 8`：保留前 3 位与后 4 位，中间用 `"••••"` 替代（如 `sk-••••a9f2`）。

### 4.3 重写 `backend/internal/lingshu/`（彻底移除 CLI 子进程层）

| 文件 | 动作 | 核心职责 |
| :--- | :--- | :--- |
| `probe.go`、`probe_test.go` | **删除** | 彻底移除二进制探测、`lingshu version` 执行、外部 `providers.local.json` 探测。 |
| `proc_unix.go`、`proc_other.go` | **删除** | 彻底移除子进程组 `SIGINT/SIGTERM/SIGKILL` 控制。 |
| `runner.go`、`models.go`、`store_bridge.go` | **合并重写为 `service.go`** | 持有 `DataDir`、`ProviderStore` 与基于 `desktopnet.Proxy` 的 `http.Transport`，进程内直接调用 `pkg/lingshu.Engine` 与 `pkg/lingshu.OfflineStore`。 |
| `provider_store.go` | **新增** | `<appDataDir>/lingshu-providers.json` 读写、校验、增删改、激活切换、脱敏摘要与单条明文读取。 |
| `input.go` | **保留并轻量适配** | 保持全部画布生图参数校验、禁止像素 `size/width/height` 逻辑，转换为 `pkg/lingshu.ExecuteRequest`。 |
| `result_mapper.go` | **保留并简化输入** | 直接消费 `pkg/lingshu.ExecuteOutput`（`domain.Result` + `*domain.Task`），保留原字节无转码入库、GIF／SVG 支持、`partial` 留存与 `unknown` 态强制 `noAutoRetry: true`。 |
| `types.go` | **精简** | 删除 CLI JSON 镜像结构体（`cliResult`/`cliTask`/`cliImage`/`cliFault`），仅保留对外 DTO、`Status`、`ProviderSummary`、`ProgressUpdate` 与错误类型 `EngineError`。 |

#### 进度回调直通（消灭 500ms 轮询）

- `service.go` 调用 `engine.Execute(ctx, sdkReq, sdk.WithProgress(func(ev domain.ProgressEvent) { ... }))`：
  - `ProgressTaskCreated` -> 回填 `LingshuTaskID` 至 SQLite `ProviderRequestID`，阶段 `"已提交至灵枢生图服务"`
  - `ProgressSelectingModel` -> 阶段 `"正在自动识别场景并选择模型"`（进度 15%）
  - `ProgressModelSelected` -> 阶段 `"已选定模型：<model>"`（进度 25%）
  - `ProgressSlotStarted` -> 阶段 `"正在生成第 i/N 张图片"`（按槽位线性估算进度）
  - `ProgressSlotCompleted` -> 更新已完成输出数 `CompletedOutputs` 并通过 `deliveryPort` 实时推送进度
  - 任务取消时 `ctx` 取消直接中止进程内 HTTP 请求；若请求已发出且上游结果不可确认，严格维持 `unknown` 态与 `noAutoRetry: true`。

### 4.4 后端路由与核心编排改动清单

#### A. `backend/internal/app/lingshu_executor.go` 与 `backend/internal/app/service.go`

- 移除 `lingshuSettingsMu` / `lingshuSettingsFn` / `SetLingshuSettingsProvider`。
- 在 `Service` 上提供 `LingshuService() *lingshu.Service`（按 `s.dataDir` 延迟初始化或随 `NewService` 初始化，默认数据根目录 `<dataDir>/lingshu`，注入 `http.Transport{Proxy: desktopnet.Proxy}`）。
- `ValidateAdmission`：
  1. 检查 `s.LingshuService().Status().Ready`（未就绪时返回清晰中文提示「尚未配置可用生图服务商，请先在设置中添加服务商」）。
  2. 保持 `lingshu.ParseTaskInput` 与本地参考图／透明标注层资源归属校验。
- `runLingshuImageTask`：直接调用 `s.LingshuService().Execute(ctx, req, onProgress)`，移除临时提示词文件目录逻辑。

#### B. `backend/internal/handler/workspace_settings.go` 与 `backend/internal/handler/api.go`

全部 `/api/workspace/lingshu/*` 路由均经过 `guardLocal`（本机回环 + owner token 校验）并统一加 `Cache-Control: private, no-store`：

| 路由 | 方法 | 行为与契约 | 密钥可见性 |
| :--- | :--- | :--- | :--- |
| `/workspace/lingshu/status` | `GET` | 返回就绪态 `ready`、`activeProviderId`、`providers`（脱敏列表）、`dataDir`、`issues` | **零明文** |
| `/workspace/lingshu/providers` | `GET` | 返回 `{ activeProviderId, providers }`（每项含 `providerId`、`name`、`adapter`、`baseUrl`、`hasApiKey`、`apiKeyMasked`、`isActive`） | **零明文** |
| `/workspace/lingshu/providers` | `POST` | 新增服务商；若当前无激活服务商则自动激活；触发 `settings.updated` SSE | 响应**零明文** |
| `/workspace/lingshu/providers/:id` | `PUT` | 更新名称／协议／Base URL／可选新 API Key（不传则保留旧密钥）；触发 `settings.updated` SSE | 响应**零明文** |
| `/workspace/lingshu/providers/:id` | `DELETE` | 删除指定服务商（若删的是激活项则自动切至剩余首项或置空）；触发 `settings.updated` SSE | 响应**零明文** |
| `/workspace/lingshu/providers/:id/activate` | `POST` | 切换当前生效服务商；触发 `settings.updated` SSE | 响应**零明文** |
| `/workspace/lingshu/providers/:id/secret` | `GET` | **按需查看明文专用接口**：返回 `{ providerId, apiKey }`，供前端点击眼睛图标查看／编辑明文；显式排除在支持诊断与日志采集外 | **仅此接口按需返回明文** |
| `/workspace/lingshu/providers/test` | `POST` | 接收 `{ providerId?, baseUrl?, apiKey?, adapter?, timeout? }`（支持测已存项或测表单草稿，编辑态未填 `apiKey` 且带 `providerId` 时自动复用已存密钥），进程内调用 SDK `Models()` 返回连通结果与可用生图模型列表 | 响应与错误**零明文** |
| `/workspace/lingshu/models` | `GET` | 保持兼容：进程内查当前激活或指定 `providerId` 的在线生图模型列表（前置 `auto` 入口） | **零明文** |
| `/workspace/lingshu/tasks/:taskId` | `GET` | 保持兼容：进程内调用 `OfflineStore.Show` 返回完整任务追溯 | **零明文** |
| `/workspace/lingshu/tasks/:taskId/export` | `POST` | 保持兼容：进程内调用 `OfflineStore.Export` 原字节无覆盖导出（冲突返回 HTTP 409） | **零明文** |

- 移除 `POST /workspace/lingshu/check` 废弃路由。
- 检查 `SupportTracingMiddleware` 与请求日志中间件，确认 `/workspace/lingshu/providers/:id/secret` 与服务商写接口的请求／响应体不会被写入任何日志或诊断归档。

#### C. `backend/internal/workspacesettings/`

- `service.go` 与 `snapshot.go`：
  - 移除 `Preferences` 中的 `LingshuBinaryPath`、`LingshuConfigPath`、`LingshuDataDir`、`LingshuProviderID` 四个已废弃字段及其校验方法（旧 `workspace-preferences.json` 含这四个键时标准 `json.Unmarshal` 自动忽略，无升级破坏）。
  - `Snapshot.Lingshu` 改为从新的 `lingshu.Service.Status()` 填充。

### 4.5 阶段 2 测试与验收标准

- 新增 `backend/internal/lingshu/provider_store_test.go`：覆盖首次空文件未就绪、CRUD、自动激活／删除回退、`0600` 权限验证、外部手改文件即时生效、坏 JSON 优雅降级、脱敏格式、不回退读 `../lingshu`。
- 重写 `backend/internal/lingshu/executor_test.go`：使用 Go `httptest.NewServer` 替代假 shell 脚本，覆盖文生图、多图编辑、透明 PNG `--markup`、auto 选模、批量 n=3 实时进度回调、`partial`、`unknown`（`noAutoRetry: true`）、离线 `ShowTask`/`ExportTask` 冲突 409、日志与错误零密钥泄露。
- 更新 `backend/internal/handler/lingshu_settings_test.go`、`lingshu_stage1_test.go`、`backend/internal/app/lingshu_integration_test.go`、`backend/internal/workspacesettings/service_test.go`（补齐 `/providers` 全套 CRUD + `/secret` 权限与无缓存头验证 + `/test` 草稿测试 + `unknown` 409 `/retry` `/recover` 拦截）。
- 验收命令：
  ```bash
  cd /Users/never/projects/lingshu-desktop/backend && go vet ./... && go test -count=1 ./...
  grep -rn "os/exec" /Users/never/projects/lingshu-desktop/backend/internal/lingshu/
  ```
  预期：全包通过，且 `backend/internal/lingshu/` 下 `os/exec` 命中数为 0。

---

## 5. 阶段 3：前端服务商设置重构、打包去二进制与文档同步

### 5.1 前端 API 与状态层调整

1. **`web/src/services/api/lingshu.ts`**：
   - 更新类型：`LingshuStatus`（`ready`、`activeProviderId`、`providers`、`issues`）、`LingshuProviderSummary`（`providerId`、`name`、`adapter`、`baseUrl`、`hasApiKey`、`apiKeyMasked`、`isActive`）、`LingshuProviderInput`、`LingshuProviderTestResult`。
   - 移除 `checkLingshuConfig` 与 `LingshuSettingsPatch`。
   - 新增：`listLingshuProviders()`、`createLingshuProvider(input)`、`updateLingshuProvider(id, input)`、`deleteLingshuProvider(id)`、`activateLingshuProvider(id)`、`revealLingshuProviderSecret(id)`、`testLingshuProvider(input)`。
2. **`web/src/services/api/workspace-settings.ts` & `web/src/stores/use-workspace-settings-store.ts`**：
   - 删除 4 个已废弃的 `lingshuBinaryPath` / `lingshuConfigPath` / `lingshuDataDir` / `lingshuProviderId` 偏好字段。
   - 保留 `lingshuStatus` 与 `refreshLingshuStatus`，确保服务商变更后顶部横幅、设置页、画布参数面板模型列表自动联动刷新。
   - **安全约定**：全局 Store 绝不保存明文 `apiKey`，仅保存脱敏列表；明文密钥只存在于打开中的编辑表单局部组件 state，关闭表单即刻清空。

### 5.2 设置页重构为「服务商配置」

1. **`web/src/components/account-settings/account-settings-modal.tsx`**：
   - 侧边栏项 `id: "lingshu"` 标签由「灵枢引擎」改为「服务商配置」，右侧主标题改为「服务商配置」。
2. **`web/src/pages/settings/lingshu-settings-pane.tsx`（全新简洁界面）**：
   - **顶部状态条**：
     - 已就绪态（绿色）：展示当前激活服务商名称、Base URL 与「测试当前连接」「新增服务商」两个操作按钮。
     - 未配置态（中性／琥珀色提示）：提示「尚未配置生图服务商，添加一个 OpenAI 兼容服务商即可开始创作」，主按钮「添加服务商」。
   - **服务商卡片列表**：
     - 展示每条服务商的名称、`OpenAI 兼容` 标签、Base URL、脱敏密钥（如 `sk-ab••••xy9z`）以及「当前生效」标记。
     - 每张卡片提供 4 个直观动作：
       - **设为当前**（非激活项显示，一键切换立即生效，无需额外点「保存配置」）
       - **测试**（现场检测连通性并内联展示发现的可用生图模型数量与型号标签）
       - **编辑**（打开编辑弹窗）
       - **删除**（二次确认，防误删）
   - **新增／编辑服务商弹窗**：
     - 字段仅保留 4 项用户真正关心的配置：
       1. 服务商名称（必填，如 `Maitang XX`）
       2. 接口协议（默认 `OpenAI 兼容（openai）`）
       3. 接口地址 Base URL（必填，如 `https://api.example.com/v1`）
       4. API Key（主流密码输入框体验）：
          - **新增态**：默认 `type="password"` 隐藏明文，右侧眼睛图标可随时在 `password` / `text` 之间切换查看明文。
          - **编辑态**：默认展示脱敏掩码占位（`••••••••（未修改，点击右侧眼睛查看明文）`），不触碰直接保存则保留原密钥；用户点击右侧**眼睛图标**时，按需调用 `revealLingshuProviderSecret(id)` 拉取明文并填入输入框以明文显示，用户可直接查看、复制或修改，再次点击眼睛图标切回圆点掩码。
     - 弹窗底部按钮：「测试连接」（支持保存前先验证草稿是否可用）+「取消」+「保存」。
   - **彻底移除的底层元素**：二进制路径、配置文件路径、`lingshuDataDir`、`0600` 权限校验行、`schema_version=1`、`provider_id` 底部下拉框与多余的保存按钮。
3. **`web/src/components/layout/lingshu-ready-banner.tsx` & `web/src/pages/settings/index.tsx`**：
   - 未就绪原因提示全面去 CLI 化：优先展示后端返回的简洁中文原因，默认回退文案改为「尚未配置生图服务商，请前往设置添加并启用」。
   - 「前往设置修复」按钮文案更新为「前往配置服务商」。

### 5.3 打包脚本彻底去二进制化

修改 `scripts/package-lingshu-desktop-macos.sh`：

1. 删除原 `[1/5]` 整个编译／拷贝 `lingshu` 二进制的步骤与 `LINGSHU_REPO` / `LINGSHU_BINARY_PATH` 逻辑。
2. 删除 `cp "$STAGED_LINGSHU" "$MACOS_DIR/lingshu"` 与拷贝 `providers.example.json` 的逻辑。
3. 打包步骤收敛为 4 步：
   - `[1/4]` 本地 `.tools/bun/bun` 构建前端 `web/dist`
   - `[2/4]` Wails v2.16.0 构建 `LingshuDesktop.app`（`lingshu/pkg/*` 已经静态编译进主 Go 二进制）
   - `[3/4]` 拷贝 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES.md` 至 `Contents/Resources/`，并执行安全守卫检查：**严禁包内存在 `Contents/MacOS/lingshu`、`providers.local.json` 或 `lingshu-providers.json`**
   - `[4/4]` `codesign --force --deep --sign -` 签名并通过 `codesign --verify --deep --strict` 验收。

### 5.4 文档与项目规范同步（阶段 3 收尾）

实施验收全部通过后，按两仓规范同步更新长期文档：

- `lingshu/AGENTS.md`、`lingshu/README.md`、`lingshu/ROADMAP.md`：记录导出 `pkg/domain` 与 `pkg/lingshu` SDK 入口、验证记录。
- `lingshu-desktop/AGENTS.md`、`lingshu-desktop/README.md`、`lingshu-desktop/ROADMAP.md`：
  - 更新项目架构描述：从「子进程调用 `lingshu` CLI」改为「进程内引入 `lingshu/pkg/lingshu` Go SDK」。
  - 同步修订「密钥安全红线」条款：明确桌面端服务商配置存于自身私有目录 `<appDataDir>/lingshu-providers.json`（POSIX `0600` 明文 JSON，便于手动修改，不入 Git、不入 SQLite、不打入 `.app`）；状态接口、列表、任务快照、日志与错误零明文泄露；仅本机回环 owner 授权的按需查看端点支持前端眼睛按钮显隐明文。

### 5.5 阶段 3 前端、视觉渲染与打包验收标准

1. **前端自动化测试**：更新并运行 `web/test/lingshu-stage1.test.tsx`、`lingshu-stage2-workbench.test.tsx`、`lingshu-stage3-slimming.test.tsx`，覆盖服务商增删改、一键切换生效、眼睛图标按需查看与隐藏明文、编辑不碰密钥保持原值、草稿测试连接、未就绪横幅文案；运行 `bun run typecheck`、非浏览器全量单测与 `bun run build:desktop`。
2. **真实服务与明暗主题视觉自检**：启动本地 `cmd/server`（指向临时 `CANVAS_BACKEND_DATA_DIR`）+ 前端构建预览，使用无头浏览器在深色与浅色主题 `1440×900` 下截图并亲自读取验收：
   - 无服务商时：顶部横幅与设置页空态干净清晰，无任何路径／CLI 术语残留。
   - 手动新增服务商 -> 密码框隐藏／眼睛图标查看明文 -> 测试连接 -> 一键设为当前 -> 刷新确认持久化 -> 检查磁盘 `<dataDir>/lingshu-providers.json` 权限为 `0600` 且明文可手动编辑 -> 删除服务商。
3. **独立打包验收**：执行 `./scripts/package-lingshu-desktop-macos.sh`，核验：
   - 产出 `dist/LingshuDesktop.app`，体积较此前 55 MB 明显下降（预期约 45 MB）。
   - `codesign --verify --deep --strict dist/LingshuDesktop.app` 通过。
   - 确认包内**不存在** `Contents/MacOS/lingshu`、`providers.local.json`、`lingshu-providers.json`。
   - 独立启动 App，确认不依赖同级 `../lingshu` 目录即可正常加载服务商配置界面。

---

## 6. 显式不做项与风险缓解

### 6.1 显式不做项（防范围蔓延）

- 不实现 `providers.local.json` 导入功能（按用户要求，纯手动填写）。
- 不做密钥加密或接入系统 Keychain（按用户要求，普通明文 `0600` JSON 方便手动修改）。
- 不改变画布参数面板的 `lingshu` 生图业务契约（继续禁止像素 `--size`、保持 11 组预设比例、`auto` 六场景选模、透明 PNG `--markup` 与 `unknown` 态 `noAutoRetry` 保护）。
- 自动化验收全程使用本地 `httptest.NewServer`，不触发真实线上付费生图调用。

### 6.2 风险与缓解措施

| 风险点 | 影响 | 缓解策略 |
| :--- | :--- | :--- |
| `backend/go.mod` 本地 `replace lingshu => ../../lingshu` 与 Wails 构建兼容性 | Wails 构建时工作目录为 `backend/cmd/desktop`，相对路径若误写可能解析失败 | `replace` 定义在 `backend/go.mod` 中，Go 工具链始终相对于 `go.mod` 所在目录解析 `../../lingshu`（指向 `/Users/never/projects/lingshu`），阶段 2 与阶段 3 用 `go test` 与 `wails build` 双重实测确认。 |
| 用户手工编辑 `<appDataDir>/lingshu-providers.json` 引入语法错误 | 可能导致启动或保存覆盖用户文件 | 解析失败时仅将状态标为 `ready: false` 并透出精确解析错误提示，写操作前拒绝静默覆盖损坏文件，保护用户手写内容。 |
| 请求／诊断日志误记录明文 API Key | 安全隐患 | 核查 Gin 中间件与 `SupportTracingMiddleware`，显式屏蔽 `/workspace/lingshu/providers` 写接口与 `/secret` 接口的 body 记录；SDK 层对 `Fault.Message` 与 `Notice` 做 `[REDACTED]` 二次清洗。 |
| 回滚能力 | 跨两仓改造若中途需中止 | 严格按「阶段 1（`lingshu` 提交）-> 阶段 2（`lingshu-desktop` 后端提交）-> 阶段 3（`lingshu-desktop` 前端与打包提交）」分批提交，每阶段均可独立编译、测试与回滚。 |

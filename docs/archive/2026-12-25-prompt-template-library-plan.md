# 侧边栏提示词模板库与画布联动完整实施方案（一期 + 二期一步到位）

> **状态**：已落地归档（2026-12-25，一期 + 二期 + GitHub Actions 自动发包管线全量验收通过）
>
> **日期**：2026-12-25
>
> **涉及仓库**：`/Users/never/projects/lingshu-desktop`（前后端 + Release 模板包构建脚本 + GitHub Actions 自动发包 workflow 一体实施，不改动 `../lingshu` 主仓）

---

## 1. 背景、目标与已确认决策基线

当前 `lingshu-desktop` 侧边栏仅包含「项目」「资产」两项创作入口，用户从空白画布启动创作时缺少可视化灵感入口与可复用提示词沉淀闭环。本次方案将 **一期（Release 模板包构建与下载解压管线 + 独立 `/templates` 模板库工作台 + 高清原图详情弹窗与跨页去创作）** 与 **二期（画布编辑态模板抽屉 + 拖拽卡片落地生成／填充节点 + 节点一键存为自定义模板）** 一次性完整打通。

### 1.1 前置核查关键事实

| 核查维度 | 实测现状 | 对架构设计的影响 |
| :--- | :--- | :--- |
| **源仓库数据结构** | `freestylefly/awesome-gpt-image-2`（MIT 协议）自带结构化 `data/cases.json`（共 546 条，0 空提示词、0 空图片路径），含 `id`、`title`、`image`、`prompt`、`category`（13 类）、`styles`（19 项）、`scenes`（10 项）、`featured`、`sourceLabel`、`sourceUrl` | 打包脚本直接读取 `data/cases.json`，零脆弱 Markdown 解析；在 `THIRD_PARTY_NOTICES.md` 与压缩包内 `LICENSE.txt` 完整保留 MIT 归属声明 |
| **包体与画质矛盾** | 源仓库 `data/images/` 共 555 项，原始总计 **157.2 MB**（最大单张 5.3 MB）；当前 `dist/LingshuDesktop.app` 仅 **46 MB**、`web/dist/` 仅 **7.5 MB** | 采用「GitHub Release 压缩包按需下载解压」，桌面端安装包与 Git 仓库保持 **0 MB 膨胀**，同时用户本地可永久离线浏览原始分辨率高清图 |
| **本地网络与仓库现状** | 项目已内置 `backend/internal/desktopnet`（导出 `desktopnet.Proxy`，支持跟随系统代理／直连）；当前仓库仅配置了禁用推送的 `upstream`（BeefTV），尚未配置 `origin` | 下载器直接挂载 `desktopnet.Proxy` 复用工作区代理配置；Release 仓库 `<owner>/<repo>` 通过默认常量 + 编译期 `-ldflags` + 运行时环境变量注入（实施／发版前绑定当前项目 `origin` 仓库，绝不误指上游 BeefTV） |
| **既有后端模块边界** | `backend/internal/prompts/` 为短剧／工作流系统提示词域且带数量锁死单测；`backend/internal/asset/` 提供受控本地资源落盘能力 | 新建独立包 `backend/internal/prompttemplates/`，不污染既有 `prompts` 域；模板图「用作参考图」通过 `asset.Service` 以内容指纹幂等导入为受控 `resourceId` |
| **既有前端画布能力** | 画布已具备 `CanvasAssetTray` 底部可拉伸抽屉（含多 Tab 与 `openTabRequest` 机制）、`use-canvas-upload-dnd.ts` 自定义 `dataTransfer` 拖放管线，以及 `CanvasNavigationState` 跨页承接能力 | 二期画布抽屉、拖拽落地与跨页去创作全部复用既有基础设施，不造第二套画布框架 |
| **质量与样式守卫** | `web/scripts/check-ui-colors.ts` 禁止新增硬编码灰阶 hex／rgb；`scripts/structure-budget.mjs` 约束 `!important` 预算 | 所有新增样式一律使用 `workspace-palette` 语义 Token，严禁硬编码灰阶色值与新增 `!important` |

### 1.2 用户已拍板的核心决策清单

| 决策项 | 已定方案 |
| :--- | :--- |
| **分发与存储模式** | 采用 **当前项目 GitHub Release 附件压缩包下载 + 本地解压使用**，安装包与 Git 仓零二进制图片膨胀；使用独立固定 Tag **`prompt-templates-latest`** 承载模板包，与未来客户端版本发版（`/releases/latest`）彻底隔离；解压目录落盘 `<appDataDir>/lingshu/prompt-templates/pack/`，下载一次即永久离线可用，后续支持热更新 |
| **自动化发包方式** | 通过新增 **`.github/workflows/release-prompt-templates.yml`** 实现全自动云端拉取上游、转码打包、算 SHA-256 并挂到 `prompt-templates-latest` Release 附件，支持手动「Run workflow」与每周定时同步，**0 本地构建、0 手工上传** |
| **双层图与画质策略** | 压缩包内包含两层图：`thumbs/`（600px 宽 WebP `q=78`，~15 MB，专供瀑布流与画布小抽屉防 WebView 爆内存）+ `originals/`（**100% 原始分辨率** 高质量 WebP `q=90`，视觉无损感，总包压缩至 ~65--85 MB），点击详情弹窗、下载原图与「用作参考图」直接读取本地 `originals/` 原图，Retina 屏信息图小字依然锐利 |
| **弱网／国内下载兜底** | 复用 `desktopnet.Proxy`（系统／直连代理）+ HTTP Range 断点续传 + 实时进度／速率／取消 + SHA-256 校验 + 原子切换目录 + **支持手动导入本地 `.zip` 包**，彻底避免网络环境阻断使用 |
| **未下载时的可用性** | 个人自定义模板（新建与画布「存为模板」）**不依赖官方包**，零门槛立即可用；未安装官方包时展示清晰的下载引导卡片（含版本、案例数、包体积、一键下载与本地导入入口） |
| **UI 参考与去噪** | 参考 `meigen.ai` 的「无边框纯图 Masonry 瀑布流 + 克制 Hover 暗色底罩 + 左图右文居中详情弹窗 + 吸底三按钮」；彻底砍掉点赞数、社区头像、`@handle`、投稿积分、充值等非工具噪音 |
| **分类体系** | 将上游 13 个英文类目确定性映射为 **8 个中文主分类**（人像摄影、创意海报、品牌 Logo、信息图、插画 3D、产品电商、界面设计、场景与艺术），叠加「全部 / 我的收藏 / 我的模板」入口 |
| **「去创作」默认目标** | 在 `/templates` 独立页点击主按钮「去创作」**默认新建画布项目**（以模板标题自动命名）并直达画布；主按钮右侧附轻量下拉，可切换「添加到最近打开的项目」或任意已有项目；在画布抽屉中点击则直接作用于当前画布 |
| **「用作参考图」落点** | 后端通过 `materialize-resource` 直接读取本地解压的 `originals/` 原图，以内容 SHA-256 幂等导入 `asset.Service`，在画布创建「参考图片节点 -> 连线 -> 预填提示词与匹配比例的生图节点」 |
| **二期拖拽与沉淀闭环** | 画布底部抽屉新增「提示词模板」Tab，卡片可拖拽至空白画布精准建节点、拖至已有图片／文本节点直接覆盖提示词（进撤销栈可 `⌘Z` 恢复）、按住 `Alt` 拖放建参考图连线；图片与文本节点悬浮工具栏新增「存为模板」 |

---

## 2. 总体架构与核心数据流

```mermaid
flowchart TB
    subgraph ReleasePipeline["GitHub Actions 全自动云端构建与发布（0 手工上传）"]
        UP["awesome-gpt-image-2\ndata/cases.json + data/images/*"]
        GHA[".github/workflows/release-prompt-templates.yml\n手动 Run workflow / 每周定时触发"]
        BUILD["scripts/build-prompt-template-pack.py\n清洗映射 + 读取自然尺寸\n生成 thumbs(600px) + originals(原分辨率q90)"]
        GH["当前项目固定 Tag Release: prompt-templates-latest\n1. prompt-templates-release.json (元信息+SHA256)\n2. lingshu-prompt-templates-vX.zip (~70MB)"]
        UP --> GHA --> BUILD --> GH
    end

    subgraph Backend["Go 本地回环服务 (backend/internal/prompttemplates)"]
        PACKMGR["PackManager\ndesktopnet.Proxy + Range断点续传\nSHA256校验 + 防Zip Slip/Bomb + 原子切换"]
        LOCAL_IMPORT["本地 .zip 手动导入\n同套校验与原子解压管道"]
        PACK_DIR["<appDataDir>/lingshu/prompt-templates/pack/\nmanifest.json + thumbs/ + originals/"]
        USER_JSON["<appDataDir>/lingshu/\nprompt-templates-user.json (0600)\nfavorites + customTemplates"]
        ASSET_SVC["asset.Service\n本地受控资源库 (resourceId)"]
        API["HTTP Routes\n/api/workspace/lingshu/prompt-templates/*"]

        GH -->|检查更新 / 下载| PACKMGR --> PACK_DIR
        LOCAL_IMPORT --> PACK_DIR
        PACK_DIR --> API
        USER_JSON <--> API
        PACK_DIR -->|originals 原图幂等导入| ASSET_SVC
        API <--> ASSET_SVC
    end

    subgraph Frontend["React 19 前端（一期 + 二期一体）"]
        SIDEBAR["侧边栏「模板」入口\n/templates"]
        PAGE["PromptTemplatesPage\n包下载引导/更新条 + 分类/搜索/比例\n纯净 Masonry 瀑布流 (读 thumbs/)"]
        MODAL["PromptTemplateDetailModal\n左图右文 (直读本地 originals/ 原图)\nEsc/方向键切图 + 吸底三按钮"]
        TRAY["画布内 CanvasAssetTray\n「提示词模板」Tab (读 thumbs/) + 拖拽"]
        DND["use-canvas-upload-dnd.ts\n空白建节点 / 命中节点填提示词 / Alt参考图"]
        SAVE["画布图片 & 文本节点\n悬浮工具栏「存为模板」"]

        SIDEBAR --> PAGE --> MODAL
        MODAL -->|去创作(默认新建项目) / 用作参考图| CANVAS["/canvas/:id 无限画布"]
        TRAY <--> MODAL
        TRAY -->|拖拽 / 点击插入| DND --> CANVAS
        CANVAS --> SAVE --> API
        PAGE <--> API
        TRAY <--> API
    end
```

---

## 3. 分模块详细设计

### 3.1 Release 模板包构建与产物规范（`scripts/build-prompt-template-pack.py`）

**目标**：维护者可随时一键同步最新上游案例，产出标准压缩包与元信息索引文件，直接上传至当前项目的 GitHub Release 附件。

1. **脚本路径与 Makefile 入口**：
   - 新增 `scripts/build-prompt-template-pack.py`（纯 Python 3 标准库 + 本机 `cwebp` 或 `ffmpeg` 自动回退，零全局新依赖）。
   - 支持参数：`--pack-version <如 2026.12.25>`、`--release-repo <owner/repo>`、`--release-tag <默认 prompt-templates-latest>`、`--source-dir <可选本地 clone>`、`--out-dir dist/prompt-template-pack`、`--thumb-width 600 --thumb-quality 78 --orig-quality 90 --concurrency 6`。
   - 在 `Makefile` 新增 `build-prompt-template-pack` 目标，便于本地调试或离线验证。
2. **产出双文件规范（均自动上传至固定 Tag `prompt-templates-latest` 的 Release 附件）**：
   - **`lingshu-prompt-templates-v<version>.zip`**（使用 `ZIP_STORED` 存储模式，因为 WebP 已高度压缩，客户端解压速度提升 5--10 倍）：
     ```text
     manifest.json
     LICENSE.txt                       # 保留 awesome-gpt-image-2 MIT 许可与出处
     thumbs/case-1.webp ...            # 600px 宽，q=78，约 15 MB（列表与抽屉用）
     originals/case-1.webp ...         # 100% 原分辨率，q=90，约 55--70 MB（弹窗原图、下载、参考图用）
     ```
   - **`prompt-templates-release.json`**（客户端固定通过 `https://github.com/<owner>/<repo>/releases/download/prompt-templates-latest/prompt-templates-release.json` 拉取，避免与未来客户端版本 Release 抢占 `/releases/latest/` 指针，仅 ~400 字节）：
     ```json
     {
       "schemaVersion": 1,
       "packVersion": "2026.12.25",
       "upstreamRepo": "freestylefly/awesome-gpt-image-2",
       "upstreamRef": "<pinned-commit-sha>",
       "caseCount": 546,
       "zipFileName": "lingshu-prompt-templates-v2026.12.25.zip",
       "downloadUrl": "https://github.com/<owner>/<repo>/releases/download/prompt-templates-latest/lingshu-prompt-templates-v2026.12.25.zip",
       "sizeBytes": 75497472,
       "sha256": "<64-char-hex>",
       "publishedAt": "2026-12-25T00:00:00Z",
       "notes": "首批收录 546 条高质量生图提示词模板，含缩略图与原分辨率高清图。"
     }
     ```
3. **`manifest.json` 数据清洗与分类映射规范**：
   - 每条模板结构：
     ```json
     {
       "id": "builtin-550",
       "caseNumber": 550,
       "title": "动漫动作短片设定分镜板",
       "prompt": "...",
       "category": "illustration",
       "tags": ["Illustration", "Story", "Anime"],
       "featured": true,
       "thumbFile": "case-550.webp",
       "originalFile": "case-550.webp",
       "thumbWidth": 600,
       "thumbHeight": 800,
       "naturalWidth": 1024,
       "naturalHeight": 1365,
       "aspectRatio": "3:4",
       "sourceLabel": "@Strength04_X",
       "sourceUrl": "https://x.com/Strength04_X/status/2093726038400585925"
     }
     ```
   - **上游 13 英文类目 -> 8 中文主分类确定性映射**：
     - `Photography & Realism`、`Characters & People` -> `photography`（人像摄影）
     - `Posters & Typography` -> `poster`（创意海报）
     - `Brand & Logos` -> `brand`（品牌 Logo）
     - `Charts & Infographics`、`Documents & Publishing` -> `infographic`（信息图）
     - `Illustration & Art` -> `illustration`（插画 3D）
     - `Products & E-commerce` -> `product`（产品电商）
     - `UI & Interfaces` -> `ui`（界面设计）
     - `Architecture & Spaces`、`History & Classical Themes`、`Scenes & Storytelling`、`Other Use Cases` -> `scene`（场景与艺术）
   - **比例归一化**：按原图 `naturalWidth / naturalHeight` 匹配最近邻灵枢标准比例（`1:1`、`3:4`、`4:3`、`2:3`、`3:2`、`9:16`、`16:9`），确保瀑布流用 `thumbWidth / thumbHeight` 预占位零抖动，且「去创作」可自动预设节点比例。
   - **构建自检**：脚本打包前强制校验 546 条记录的 `thumbs/*` 与 `originals/*` 100% 存在、无 0 字节文件、合法 JSON，并输出完整体积统计与 SHA-256。
4. **GitHub Actions 全自动构建与发包（`.github/workflows/release-prompt-templates.yml`）**：
   - **触发方式**：支持 `workflow_dispatch`（GitHub Actions 页面一键手动触发，可选输入 `pack_version`、`force_rebuild`）与 `schedule`（默认每周一 04:00 UTC 自动检查上游更新）。
   - **最小权限与无感更新**：`permissions: { contents: write }`，直接使用内置 `GITHUB_TOKEN`，无需配置额外 PAT 或密钥；先比对远端 `prompt-templates-release.json` 的 `upstreamRef` 与上游 `awesome-gpt-image-2` 最新 `main` commit SHA，若上游无新增提交且未勾 `force_rebuild` 则直接跳过，零无效发版。
   - **云端执行链路**：`ubuntu-latest` 安装 `webp`（提供 `cwebp`）-> 浅克隆 `awesome-gpt-image-2`（云端直连几秒拉完）-> 运行 `python3 scripts/build-prompt-template-pack.py --release-repo "${{ github.repository }}" --release-tag prompt-templates-latest` -> 通过 `gh release` 创建或更新 `prompt-templates-latest`（标记 `--prerelease=false` 且 `--latest=false`，严禁抢占桌面端安装包 `/releases/latest` 指针），上传最新 `.zip` 与 `prompt-templates-release.json`，并自动清理该 Release 下早于最近 2 个版本的旧 `.zip` 附件防止存储堆积。
   - **CI/CD 变更确认提醒**：`.github/workflows/release-prompt-templates.yml` 属于 CI/CD 配置，将在你批准实施时按安全规范明确核对后再写入。
5. **合规更新**：在仓库 `THIRD_PARTY_NOTICES.md` 补充 `awesome-gpt-image-2`（MIT License）归属说明。

---

### 3.2 后端服务、包下载管理与 HTTP API（`backend/internal/prompttemplates/`）

新建独立领域包（严禁改动 `backend/internal/prompts/`）：

#### 3.2.1 存储布局（全部位于 `<appDataDir>/lingshu/`，零主仓依赖、不打入 `.app`）

```text
<appDataDir>/lingshu/
├── prompt-templates-user.json          # 0600 原子写：收藏 ID 列表 + 用户自定义模板
└── prompt-templates/
    ├── pack/                           # 当前生效的官方模板包（原子目录替换）
    │   ├── manifest.json
    │   ├── LICENSE.txt
    │   ├── thumbs/
    │   └── originals/
    ├── pack-meta.json                  # 已安装版本、SHA-256、安装时间、来源信息
    └── downloads/                      # 下载中临时目录（.part 断点续传文件 + 解压 staging）
```

#### 3.2.2 Release 源配置与代理复用（`config.go` + `pack_manager.go`）
- **Release 仓库注入优先级**：
  1. 环境变量 `LINGSHU_PROMPT_TEMPLATES_MANIFEST_URL`（完整覆盖，方便本地开发／私有镜像／单测）；
  2. 环境变量 `LINGSHU_PROMPT_TEMPLATES_RELEASE_REPO`（格式 `<owner>/<repo>`，默认拼出固定 Tag 地址 `https://github.com/<owner>/<repo>/releases/download/prompt-templates-latest/prompt-templates-release.json`，与桌面端发版 `/releases/latest` 隔离）；
  3. 编译期 `-ldflags` 注入的默认当前项目仓库常量（开发与打包脚本在检测到 `git remote get-url origin` 为当前项目仓库时自动注入，明确排除 `glanderness/BeefTV` 上游仓库）。
- **HTTP 客户端**：统一创建带 `Transport: &http.Transport{ Proxy: desktopnet.Proxy }` 的客户端，完整尊重应用设置中的「跟随系统代理 / 直连」模式；校验重定向目标与 `https://` 协议（仅允许 `https://` 或测试环境显式注入的本地地址），防 SSRF。
- **下载状态机（单例防重入）**：
  - 状态：`idle` / `checking` / `downloading` / `verifying` / `extracting` / `installed` / `error` / `cancelled`；
  - 实时暴露：`downloadedBytes`、`totalBytes`、`speedBytesPerSec`、`percent`、`extractProcessed`、`extractTotal`、`targetVersion`、`errorMessage`；
  - **断点续传**：若 `downloads/<zipFileName>.part` 已存在且大小 `< totalBytes`，发送 `Range: bytes=<offset>-`，服务端返回 `206 Partial Content` 时续写，返回 `200 OK` 时自动归零重下；
  - **完整性与解压安全**：
    - 下载完成后流式计算 SHA-256 与 `prompt-templates-release.json` 中的 `sha256` 逐字节比对，不匹配立即清理 `.part` 并报错；
    - Zip 解压严格防护：校验所有条目不含 `..` 或绝对路径（防 **Zip Slip**）、单文件上限 ≤ 20 MiB、总条目数 ≤ 3,000、总解压体积 ≤ 500 MiB（防 **Zip Bomb**）、仅允许 `manifest.json`、`LICENSE.txt`、`thumbs/*.webp`、`originals/*.{webp,jpg,jpeg,png}`；
    - 解压到 `downloads/stage-<nonce>/` 并校验 `manifest.json` 可解析且条目缩略图／原图完整 -> 原子替换 `pack/`（备份旧版 `pack.bak` -> rename 新版为 `pack` -> 写 `pack-meta.json` -> 删除 `pack.bak`），任一步失败自动回滚保留旧版。
- **手动本地导入 `.zip`（强兜底）**：
  - 支持用户直接上传或通过桌面文件选择器选定本地下好的 `lingshu-prompt-templates-*.zip`，走同一套防 Zip Slip／Zip Bomb／`manifest.json` 校验与原子切换逻辑，不校验外网网络即可秒装；
  - 当传入可选期望 SHA-256 时一并核对。

#### 3.2.3 原图物化与用户态存储（`store.go` + `materialize.go`）
- `store.go`：
  - 内存缓存当前 `pack/manifest.json`（包安装／升级／卸载后原子刷新缓存）；
  - 用户态 `prompt-templates-user.json` 采用 `sync.RWMutex` + 同目录临时文件 fsync + rename 原子写与 POSIX `0600` 权限；文件损坏时备份 `.corrupt` 并返回明确 409 错误避免静默覆盖。
- `materialize.go`：
  - 「用作参考图」调用时，自定义模板有 `coverResourceId` 直接复用校验；内置模板直接读取本地 `pack/originals/<originalFile>`（如缺失极少数场景回退 `pack/thumbs/<thumbFile>`），按内容 SHA-256 幂等调用既有 `asset.Service` 导入本地受控资源库，全程 **0 网络请求、毫秒级返回**，重复点击不产生冗余磁盘文件。

#### 3.2.4 HTTP API 契约（`backend/internal/handler/prompt_templates.go`，挂入 `api.go`）

| 方法与路径 | 鉴权与安全 | 功能说明 |
| :--- | :--- | :--- |
| `GET /api/workspace/lingshu/prompt-templates` | 本机回环读 | 返回 `{ packStatus, categories, favorites, builtinCount, customCount, items }`；未安装官方包时 `builtinCount=0`，但仍正常返回自定义模板与包状态 |
| `GET /api/workspace/lingshu/prompt-templates/pack/status` | 本机回环读 | 返回当前安装状态、版本号、磁盘占用、下载／解压实时进度、及最近一次检查到的远端更新信息 |
| `POST /api/workspace/lingshu/prompt-templates/pack/check-update` | 本机回环读 | 拉取 Release 的 `prompt-templates-release.json`，返回 `{ configured, latest, hasUpdate, installedVersion }` |
| `POST /api/workspace/lingshu/prompt-templates/pack/download` | `requireTrustedDesktopWritePrincipal` | 异步启动 Release 压缩包下载与解压（可选传 `manifestUrl` 自定义镜像覆盖），立即返回任务快照 |
| `POST /api/workspace/lingshu/prompt-templates/pack/cancel` | `requireTrustedDesktopWritePrincipal` | 取消进行中的下载（保留 `.part` 供下次断点续传，或传 `discardPartial: true` 清理） |
| `POST /api/workspace/lingshu/prompt-templates/pack/import` | `requireTrustedDesktopWritePrincipal` | 上传本地 `.zip` 压缩包（`multipart/form-data`，上限 300 MiB）执行安全校验与原子解压安装 |
| `DELETE /api/workspace/lingshu/prompt-templates/pack` | `requireTrustedDesktopWritePrincipal` | 卸载本地官方模板包释放磁盘空间（**保留**用户收藏与自定义模板） |
| `GET /api/workspace/lingshu/prompt-templates/media/:variant/:filename` | 本机回环读 | `:variant` 仅允许 `thumb` 或 `original`；`:filename` 严格正则 `^[a-zA-Z0-9._-]+\.(webp\|png\|jpg\|jpeg)$` 防路径穿越；设置强缓存（带 `?v=<packVersion>` 破缓存）与 `X-Content-Type-Options: nosniff` |
| `PUT /api/workspace/lingshu/prompt-templates/:id/favorite` | `requireTrustedDesktopWritePrincipal` | 幂等切换收藏状态 `{ "favorited": true \| false }` |
| `POST /api/workspace/lingshu/prompt-templates/custom` | `requireTrustedDesktopWritePrincipal` | 新建自定义模板（标题 ≤ 120 字、提示词 1--12000 字、合法分类、可选 `coverResourceId`、`aspectRatio`、`tags` ≤ 10 项） |
| `PUT /api/workspace/lingshu/prompt-templates/custom/:id` | `requireTrustedDesktopWritePrincipal` | 更新自定义模板 |
| `DELETE /api/workspace/lingshu/prompt-templates/custom/:id` | `requireTrustedDesktopWritePrincipal` | 删除自定义模板并清理对应收藏记录 |
| `POST /api/workspace/lingshu/prompt-templates/:id/materialize-resource` | `requireTrustedDesktopWritePrincipal` | 直接从本地 `originals/` 将模板原图按指纹幂等导入 `asset.Service`，返回 `{ resourceId, url, storageKey, width, height, mimeType }` |

---

### 3.3 前端数据层与包状态管理

1. **API 客户端**：新增 `web/src/services/api/prompt-templates.ts`，封装全部 13 个接口与 TanStack Query Key：
   - `PROMPT_TEMPLATES_QUERY_KEY = ["workspace", "lingshu", "prompt-templates"]`
   - `PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY = ["workspace", "lingshu", "prompt-templates", "pack-status"]`
   - 当包状态处于 `downloading` / `verifying` / `extracting` 时，前端自动以 500ms 轮询 `pack/status` 刷新进度条与网速；进入 `installed` 后立即停止轮询并自动 `invalidateQueries(PROMPT_TEMPLATES_QUERY_KEY)` 丝滑切换出完整 546 张瀑布流。
2. **统一筛选与推荐纯函数**：新增 `web/src/lib/prompt-templates/catalog-filter.ts`：
   - 关键词搜索（标题、提示词全文、中文分类、标签、编号 `#550`）；
   - 分类筛选（`all` / `favorites` / `custom` / 8 大中文主分类）；
   - 比例分组（`all` / 竖图 / 方图 / 横图）与排序（精选优先 / 最新编号）；
   - 相关推荐 `findRelatedPromptTemplates(target, all, limit = 6)`（同分类 + 标签重合 + 相似比例打分）。
3. **跨页「去创作」与默认新建项目落点**：
   - 在 `web/src/pages/canvas/canvas-navigation-focus.ts` 扩展 `CanvasNavigationState` 新增 `pendingTemplateIntent?: PendingPromptTemplateIntent`（`mode: "prompt_create" | "reference_create"`、`templateId`、`title`、`prompt`、`aspectRatio`）。
   - 在 `/templates` 独立页点击主按钮「去创作」：
     - **默认直接新建画布项目**（调用既有 `createCanvasInProjectFolder` 并以模板标题命名）-> 携带 `pendingTemplateIntent` 跳转到 `/canvas/:newId`；
     - 点击主按钮右侧小下拉菜单，可一键选择「添加到最近打开的项目」或任意已有项目（按 `updatedAt` 倒序展示最近 8 个）-> 携带同一 `pendingTemplateIntent` 跳转 `/canvas/:existingId` 并在已有画布节点右侧空白安全区落地。
   - 在 `web/src/pages/canvas/project.tsx` 加载完成（`projectLoaded === true`）后幂等消费一次 `pendingTemplateIntent` 并立即清除 `history.state` 中的一次性 intent，防止刷新重复创建节点。

---

### 3.4 前端 UI 与交互设计（一期：`/templates` 独立工作台 + 高清原图弹窗）

#### 3.4.1 侧边栏与路由挂载
- `web/src/constant/navigation-tools.ts`：新增 `templates` 工具项（`label: "模板"`，`icon: LayoutTemplate`，`section: "创作空间"`）。
- `web/src/components/layout/workspace-sidebar-nav.tsx`：`buildLingshuWorkspaceNav()` 在「项目」「资产」下方挂载「模板」入口。
- `web/src/lib/workspace-route-modules.ts` 与 `web/src/router.tsx`：注册懒加载 `/templates`。

#### 3.4.2 模板包下载引导态与包管理条（`PromptTemplatePackBanner.tsx`）
- **未安装官方包态（清爽高质感引导，不阻塞自定义模板）**：
  - 在「全部」或内置分类下展示居中精致卡片：标题「离线高清提示词模板库」、关键信息徽标（546 套精选模板 / 原分辨率高清图 / 约 70 MB / 一次下载永久离线）；
  - 主按钮：**「下载离线模板包」**（下载中切换为进度条、百分比、已下载/总大小、实时网速、以及「暂停／取消」按钮）；
  - 次按钮：**「导入本地压缩包（.zip）」**（触发原生文件选择，断网或弱网秒装）；
  - 若用户已有自定义模板，下方或切到「我的模板」照常完整展示，互不干扰。
- **已安装态（右上角低调包管理入口）**：
  - 点击右上角「模板包管理」图标／Popover：显示已安装版本号、案例数、占用磁盘大小；提供「检查更新」（有新版本时顶部露柔和提示条一键覆盖升级）、「导入本地包升级」与「卸载模板包释放空间」（带二次确认，明示保留个人模板与收藏）。

#### 3.4.3 MeiGen 风格纯净 Masonry 瀑布流（`PromptTemplateMasonry.tsx`）
- **吸顶工具栏**：左侧 8 中文分类 + 全部 / 我的收藏 / 我的模板胶囊；右侧搜索框（`/` 或 `⌘K` 聚焦）+ 比例筛选 + 排序（精选 / 最新）+ 「+ 新建模板」+ 包管理按钮。
- **瀑布流图片加载策略**：
  - 列表与抽屉统一加载 `GET .../media/thumb/<thumbFile>?v=<packVersion>`（600px WebP），配合 `manifest` 中的 `thumbWidth / thumbHeight` 精准占位（CLS = 0），搭配视口窗口化裁剪 + `loading="lazy"` + `decoding="async"`，546 张卡片滚动 60fps 零卡顿；
  - 默认纯图圆角卡片（无底栏文字）；Hover 平滑微放大 `scale-[1.02]`（遵循 `prefers-reduced-motion`），底部浮现暗色渐变遮罩：上方截断标题、左下高对比胶囊主按钮「去创作」、右下快捷图标「复制提示词」和「收藏」。

#### 3.4.4 MeiGen 同款左图右文详情弹窗（`PromptTemplateDetailModal.tsx`）
- **交互细节**：居中大模态弹窗（`role="dialog"`，`Esc` 关闭，键盘 `← / →` 直接切换当前筛选列表上一项／下一项）。
- **左侧画布预览区（约 58% 宽，直出本地高清原图）**：
  - 采用「**缩略图瞬时占位 -> 本地原图零闪切入**」策略：先复用浏览器已缓存的 `thumb` 实现 0ms 无闪烁展开，同时无缝加载本地磁盘 `GET .../media/original/<originalFile>?v=<packVersion>`（本地回环通常 < 15ms），Retina 屏放大查看信息图与海报小字清晰锐利；
  - 支持点击图片在「适应容器 / 1:1 原始像素细节查看」间切换；
  - 右上悬浮圆形图标组：下载本地原图与关闭按钮（带 `esc` 胶囊提示）；左下低调显示自然分辨率（如 `1024 × 1365 · 3:4`）与来源致谢。
- **右侧固定信息与行动栏（约 42% 宽，上下固定、中间滚动）**：
  - 头部：模板标题 + 分类／比例／风格胶囊标签 + 自定义模板「编辑 / 删除」入口；
  - 轻量操作行：收藏按钮 + 一键「复制提示词」（点击变绿色勾选「已复制」2 秒）；
  - 提示词正文区：长文本 6 行折叠 + 「展开全部 / 收起」；
  - 「更多相关模板」：2 列 6 张相关小图（读 `thumb`），点击原地切换弹窗；
  - **底部吸底行动区**（1:1 对标 MeiGen 层次）：
    - 上行全宽主按钮：**「去创作」**（`/templates` 页默认新建项目，带右侧下拉切「添加到最近／已有项目」；画布抽屉中标为「插入到当前画布」）；
    - 下行等宽双按钮：**「用作参考图」** + **「复制提示词」**。

---

### 3.5 前端画布深度联动（二期：画布抽屉 + 拖拽直出 + 节点存为模板）

#### 3.5.1 画布编辑态模板抽屉（复用 `CanvasAssetTray`）
- 在 `web/src/components/canvas/canvas-asset-tray.tsx` 的 `TrayTab` 新增 `"prompt-templates"`（显示名「提示词模板」，图标 `Sparkles`），并在 `CanvasToolbar` 增加一键唤出按钮（通过既有 `assetTrayOpenTabRequest` 打开）。
- 新增 `CanvasPromptTemplateTray.tsx`：
  - 若尚未下载官方包：顶部展示精简引导条（「下载离线模板包」直达 `/templates` 或原地启动下载），下方正常显示用户自定义模板；
  - 已安装态：紧凑搜索栏 + 横向分类胶囊 + 3--4 列迷你瀑布流（读 `thumb`），卡片支持 `draggable="true"`、点击悬浮「插入」或打开同款 `PromptTemplateDetailModal`（`mode="in-canvas"`，原图高清预览并直接落当前画布）。

#### 3.5.2 拖拽卡片到画布生成／填充节点
- 在 `web/src/lib/prompt-templates/dnd.ts` 定义 `CANVAS_PROMPT_TEMPLATE_DND_TYPE = "application/x-lingshu-prompt-template"`。
- 扩展 `web/src/pages/canvas/use-canvas-upload-dnd.ts` 的 `handleFileDragOver` 与 `handleDrop`：
  - **拖到已有 `Image` 节点上**：填充／更新该节点 `metadata.prompt`（若为空白待生图节点同步应用 `aspectRatio`），入撤销栈（可 `⌘Z` 恢复），Toast 提示；
  - **拖到已有 `Text` 节点上**：替换正文为模板提示词，入撤销栈；
  - **拖到空白画布**：在精确世界坐标 `screenToCanvas(clientX, clientY)` 创建预填提示词与匹配比例的空白生图 `Image` 节点，立即选中并聚焦提示词面板；
  - **按住 `Option / Alt` 拖到空白画布**：自动调用 `materialize-resource` 导入本地 `originals/` 原图，创建「参考图片节点 -> 连线 -> 生图节点」双节点组。

#### 3.5.3 画布节点一键「存为模板」（个人模板沉淀闭环）
- **图片节点**：在 `web/src/components/canvas/canvas-image-toolbar-tools.tsx` 的 `ImageNodeActionToolId`、`LINGSHU_IMAGE_TOOLBAR_TOOL_IDS` 与 `imageToolDefinitions` 新增 `saveAsTemplate`（标签「存为模板」，图标 `BookmarkPlus`），并同步更新 `canvas-image-toolbar-tools.test.ts` 白名单断言。
- **文本节点**：在 `web/src/components/canvas/canvas-node-toolbar.tsx` 的文本节点悬浮操作区新增「存为模板」按钮。
- **保存弹窗（`SavePromptTemplateModal.tsx`）**：
  - 图片节点自动回填标题、节点 `metadata.prompt`（为空时自动回溯上游连线文本节点正文）、本地图片 `resourceId` 封面、自然比例；文本节点自动回填标题与正文；
  - 保存后调用 `POST /api/workspace/lingshu/prompt-templates/custom`，刷新 Query 缓存，立即可在 `/templates`「我的模板」与画布抽屉中复用。

---

## 4. 关键文件改动清单

### 4.1 模板包构建脚本与文档（零二进制图入仓）

| 文件路径 | 类型 | 职责 |
| :--- | :--- | :--- |
| `scripts/build-prompt-template-pack.py` | 新增 | 从 `awesome-gpt-image-2/data/cases.json` 清洗映射并生成 Release 附件（`lingshu-prompt-templates-v*.zip` + `prompt-templates-release.json`） |
| `.github/workflows/release-prompt-templates.yml` | 新增（CI/CD） | 云端全自动拉取上游、构建模板包、更新固定 Tag `prompt-templates-latest` Release 并清理过旧附件（0 手工上传） |
| `Makefile` | 修改 | 新增 `build-prompt-template-pack` 目标 |
| `THIRD_PARTY_NOTICES.md` | 修改 | 补充 `awesome-gpt-image-2`（MIT License）归属声明 |
| `scripts/package-lingshu-desktop-macos.sh` | 修改 | 仅增加 Release 仓库 `-ldflags` 注入（若 `origin` 指向当前项目仓库），**不向 `.app` 内嵌任何模板图片** |

### 4.2 后端 Go 服务（新增／修改）

| 文件路径 | 类型 | 职责 |
| :--- | :--- | :--- |
| `backend/internal/prompttemplates/types.go` | 新增 | 模板清单、Release 元信息、下载状态快照、自定义模板与用户存储结构 |
| `backend/internal/prompttemplates/config.go` | 新增 | Release 仓库／清单 URL 解析（环境变量 > `-ldflags` > 默认占位，严格防御误指 BeefTV 上游） |
| `backend/internal/prompttemplates/pack_manager.go` | 新增 | 检查更新、`desktopnet.Proxy` 下载、Range 断点续传、SHA-256 校验、防 Zip Slip/Bomb 安全解压、原子切换、本地 `.zip` 导入与卸载 |
| `backend/internal/prompttemplates/store.go` | 新增 | 解压包清单内存缓存 + `prompt-templates-user.json`（`0600` 原子持久化与损坏备份） |
| `backend/internal/prompttemplates/materialize.go` | 新增 | 本地 `originals/` 原图按内容 SHA-256 幂等导入 `asset.Service` |
| `backend/internal/prompttemplates/pack_manager_test.go` | 新增 | 断点续传、SHA-256 篡改拒绝、Zip Slip／Zip Bomb 拦截、原子回滚、本地 `.zip` 导入与卸载单测 |
| `backend/internal/prompttemplates/store_test.go` | 新增 | 收藏幂等、自定义模板 CRUD、损坏文件容错、本地原图物化幂等单测 |
| `backend/internal/handler/prompt_templates.go` | 新增 | 13 个 HTTP 路由（含双变体 `thumb/original` 静态分发、包生命周期管理、收藏与自定义模板 CRUD、原图物化） |
| `backend/internal/handler/prompt_templates_test.go` | 新增 | 路由鉴权、路径穿越拦截、包下载／导入端到端（httptest mock Release Server）、双变体媒体与物化集成测试 |
| `backend/internal/handler/api.go` | 修改 | 在 `registerDesktopCanvasAPI` 注册 `RegisterPromptTemplateRoutes` |

### 4.3 前端 React / TypeScript（新增／修改）

| 文件路径 | 类型 | 职责 |
| :--- | :--- | :--- |
| `web/src/services/api/prompt-templates.ts` | 新增 | 模板库与模板包生命周期 API 客户端与 Query Key |
| `web/src/lib/prompt-templates/catalog-filter.ts` | 新增 | 分类／搜索／比例／排序过滤与相关模板推荐纯函数 |
| `web/src/lib/prompt-templates/dnd.ts` | 新增 | 画布模板拖拽 MIME 类型常量与载荷编解码 |
| `web/src/lib/prompt-templates/canvas-template-actions.ts` | 新增 | 画布空白生图节点／参考图连线双节点／节点覆盖填充工厂函数 |
| `web/src/lib/prompt-templates/catalog-filter.test.ts` | 新增 | 搜索、筛选、排序、推荐与拖拽载荷单测 |
| `web/src/components/prompt-templates/prompt-template-pack-banner.tsx` | 新增 | 未安装引导卡片、下载实时进度／速率／取消、本地 `.zip` 导入与包管理 Popover |
| `web/src/components/prompt-templates/prompt-template-card.tsx` | 新增 | MeiGen 风格纯净瀑布流卡片（读 `thumb`，Hover 渐变底罩 + 快捷操作 + 拖拽） |
| `web/src/components/prompt-templates/prompt-template-masonry.tsx` | 新增 | 无抖动响应式多列瀑布流与视口裁剪渲染器 |
| `web/src/components/prompt-templates/prompt-template-detail-modal.tsx` | 新增 | MeiGen 同款左图右文弹窗（缩略图占位 -> 本地 `original` 原图无缝切入、1:1 查看、`Esc`／`←/→` 切图、相关推荐、吸底三按钮） |
| `web/src/components/prompt-templates/save-prompt-template-modal.tsx` | 新增 | 新建／编辑／从画布节点保存自定义模板弹窗 |
| `web/src/components/prompt-templates/prompt-templates.css` | 新增 | 纯语义 Token 样式（亮暗双主题、零硬编码灰阶、零 `!important`） |
| `web/src/pages/templates/index.tsx` | 新增 | 侧边栏独立 `/templates` 模板库页面 |
| `web/src/components/canvas/canvas-prompt-template-tray.tsx` | 新增 | 画布底部抽屉「提示词模板」Tab（紧凑瀑布流 + 拖拽入画布） |
| `web/src/constant/navigation-tools.ts` | 修改 | 新增 `templates` 导航工具定义 |
| `web/src/components/layout/workspace-sidebar-nav.tsx` | 修改 | 侧边栏挂载「模板」入口 |
| `web/src/lib/workspace-route-modules.ts` & `web/src/router.tsx` | 修改 | 注册懒加载 `/templates` 路由 |
| `web/src/pages/canvas/canvas-navigation-focus.ts` | 修改 | `CanvasNavigationState` 扩展 `pendingTemplateIntent` |
| `web/src/pages/canvas/project.tsx` & `canvas-project-stage.tsx` | 修改 | 消费 `pendingTemplateIntent` 落地节点、连接画布抽屉 Tab 与存为模板弹窗 |
| `web/src/pages/canvas/use-canvas-upload-dnd.ts` | 修改 | 支持拖放 `CANVAS_PROMPT_TEMPLATE_DND_TYPE` 落地新建、覆盖已有节点或 `Alt` 生成参考图连线 |
| `web/src/components/canvas/canvas-asset-tray.tsx` & `canvas-toolbar.tsx` | 修改 | 托盘新增 `prompt-templates` Tab 与工具栏快捷入口 |
| `web/src/components/canvas/canvas-image-toolbar-tools.tsx` & `.test.ts` | 修改 | 图片节点悬浮工具栏新增「存为模板」及单测白名单更新 |
| `web/src/components/canvas/canvas-node-toolbar.tsx` | 修改 | 文本节点悬浮工具栏新增「存为模板」按钮 |

---

## 5. 施工顺序（分阶段检查点，一步到位交付）

1. **检查点 1 -- Release 模板包构建脚本、自动发包 Workflow 与样本包生成**：实现 `scripts/build-prompt-template-pack.py`、`.github/workflows/release-prompt-templates.yml`（随实施审批确认写入）、更新 `Makefile` 与 `THIRD_PARTY_NOTICES.md`，并在本地构建验证一份标准 `lingshu-prompt-templates-v<ver>.zip` 与 `prompt-templates-release.json` 到 `dist/` 供后续本地联调与校验。
2. **检查点 2 -- 后端包管理器与全部 API 贯通**：实现 `backend/internal/prompttemplates/*`（含 `desktopnet.Proxy` 断点续传、SHA-256、防 Zip Slip/Bomb、原子切换、本地导入、双变体媒体、原图物化）与 `handler/prompt_templates.go`，跑通全部 Go 单测与 `go vet`。
3. **检查点 3 -- 一期独立模板库工作台（`/templates`）**：完成侧边栏入口、路由、未安装下载引导／本地导入／进度条、纯净瀑布流（`thumb`）、左图右文原图详情弹窗（`original`）、收藏、自定义模板 CRUD 以及「去创作（默认新建项目 + 下拉选已有项目）/ 用作参考图 / 复制提示词」。
4. **检查点 4 -- 二期画布深度联动**：完成 `CanvasAssetTray`「提示词模板」Tab、`CanvasToolbar` 入口、`use-canvas-upload-dnd.ts` 拖拽落地（空白新建 / 覆盖已有节点提示词 / `Alt` 参考图连线）以及图片／文本节点「存为模板」闭环。
5. **检查点 5 -- 全链路验证、轻量打包与双主题视觉验收**：跑通前后端测试与静态守卫、完成本地 mock Release 下载解压 + 本地 `.zip` 导入实测、验证 `LingshuDesktop.app` 维持 ~46 MB 零膨胀，并亲自验收亮暗双主题下的全部关键界面截图。

---

## 6. 验证与验收标准

### 6.1 自动化工程验证

- **Release 模板包构建验证**：运行 `python3 scripts/build-prompt-template-pack.py`，确认产出 `lingshu-prompt-templates-v*.zip` 与 `prompt-templates-release.json`，546 条记录的 `thumbs/` 与 `originals/` 100% 完整、SHA-256 吻合、整包体积控制在约 65--85 MB。
- **后端验证**：
  ```bash
  cd backend && GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./internal/prompttemplates/... ./internal/handler/...
  ```
  覆盖：
  - Mock Release HTTP Server 下正常下载、Range 206 断点续传、取消下载、检查更新升级；
  - 篡改 SHA-256 拒绝安装且保留旧包；
  - Zip Slip（`../evil`）与 Zip Bomb（超文件数／超体积上限）安全拦截；
  - 手动上传本地 `.zip` 导入与卸载清理（保留自定义模板与收藏）；
  - 双变体媒体接口（`thumb` / `original`）防路径穿越与非法后缀拦截；
  - 本地原图物化幂等去重与写接口 `requireTrustedDesktopWritePrincipal` 鉴权拦截。
- **前端静态与单测验证**：
  ```bash
  cd web && ../.tools/bun/bun run typecheck && ../.tools/bun/bun run check:palette && ../.tools/bun/bun run test:canvas && ../.tools/bun/bun test src/lib/prompt-templates/catalog-filter.test.ts src/components/canvas/canvas-image-toolbar-tools.test.ts
  ```
- **独立打包验证**：
  ```bash
  ./scripts/package-lingshu-desktop-macos.sh
  ```
  确认 `dist/LingshuDesktop.app` 体积维持 ~46 MB（零模板图片内嵌）、不含密钥或嵌入式 `lingshu` CLI、`codesign --verify --deep --strict` 通过。

### 6.2 端到端真实行为与视觉验收（亮色 + 暗色双主题）

1. **未安装态与安装闭环**：清空本地 `prompt-templates/pack/`，打开侧边栏「模板」看到精致引导卡片；分别验证「从本地 mock Release 下载（实时进度条 + 断点续传）」与「导入本地 `.zip`」，安装完成自动刷出 546 张瀑布流；未安装时自定义模板照常可新建与使用。
2. **瀑布流性能与弹窗原图清晰度**：546 张瀑布流读 `thumb` 滚动流畅零抖动；点开信息图／海报类卡片，弹窗左侧无缝加载 `original` 原分辨率高清图，支持 1:1 细节放大、`Esc` 关闭、`← / →` 切图、提示词折叠、相关推荐切换与一键复制反馈。
3. **跨页创作闭环**：点击主按钮「去创作」默认新建画布项目并落地预填提示词与匹配比例的生图节点；通过下拉切换「添加到最近项目」在已有节点旁安全落地；点击「用作参考图」毫秒级物化本地原图并生成「参考图片节点 -> 连线 -> 生图节点」。
4. **画布抽屉与拖拽闭环**：在画布编辑器展开「提示词模板」Tab，拖拽至空白处建节点、拖拽至已有图片／文本节点覆盖提示词并可 `⌘Z` 撤销、按住 `Alt` 拖放生成参考图连线。
5. **自定义模板与卸载保护**：画布图片／文本节点「存为模板」保存后重启应用不丢失；在包管理中卸载官方包释放空间后，个人模板与收藏完整保留。

---

## 7. 风险与应对

| 风险点 | 应对措施 |
| :--- | :--- |
| **当前仓库尚未配置 `origin` remote** | 后端通过默认配置常量 + `-ldflags` + 环境变量支持动态绑定 Release 仓库，明确禁止指向 `upstream`（BeefTV）；后续推送到个人 GitHub 仓并点一次 Actions「Run workflow」即可自动生成首个 `prompt-templates-latest` Release，全程 0 手工上传 |
| **模板包与桌面端安装包发版冲突** | 模板包独立挂载于固定 Tag `prompt-templates-latest`（Actions 发包显式设置 `--latest=false`），绝不抢占桌面端版本 `/releases/latest` 指针 |
| **国内直连 GitHub Release 慢或断流** | 内置 `desktopnet.Proxy` 代理复用 + HTTP Range 断点续传 + 自定义镜像 URL 覆盖 + 一键「导入本地 `.zip`」四重兜底 |
| **恶意或损坏压缩包风险** | 下载强制验 SHA-256；解压严格拦截 Zip Slip 路径穿越、非法扩展名、超文件数与超解压体积上限（Zip Bomb）；先解压 staging 再原子替换并保留旧版回滚能力 |
| **本地原图导致瀑布流内存暴涨** | 压缩包严格拆分 `thumbs/`（600px WebP，列表与抽屉用）与 `originals/`（原分辨率，仅弹窗单张查看、下载与用作参考图），搭配视口窗口化渲染 |
| **样式违规触发 `check:palette` 报错** | 新增 CSS 全量使用 `workspace-palette` 语义 Token，严禁硬编码中间灰阶 hex／rgb 与新增 `!important` |

# 灵枢桌面端（lingshu-desktop）

面向个人与内部团队的本地图片创作画布桌面端，基于 [BeefTV](https://github.com/glanderness/BeefTV) `v3.0.3` 二次裁剪开发，仅聚焦图片生成与参考图编辑工作台；后端进程内直接引入同级仓库的 `lingshu/pkg/lingshu` Go SDK 执行全部生图任务，独立打包态不内嵌任何 `lingshu` CLI 二进制。

## 核心能力

- **进程内灵枢原生引擎**：通过 `lingshu/pkg/lingshu` Go SDK 进程内执行文生图、1--16 张多参考图编辑、`parentTaskId` 连续迭代、1--4 张批量生图（直通 6 个实时进度事件，零轮询）、Responses／Images 双模式、自动六场景选模、GIF／SVG 契约校验、透明 PNG 标注层（`markup`）、原字节无转码落盘、`tasks show` 追溯与 `export` 防覆盖导出，以及 `unknown` 态严禁自动重试保护。
- **独立服务商配置与模型启用管理**：服务商配置以人类可读明文 JSON 保存在 `<appDataDir>/lingshu-providers.json`（POSIX `0600` 权限，支持外部手工编辑即时生效，损坏时优雅降级且拒绝静默覆盖）；前端「设置 -> 服务商配置」提供新增／编辑／删除／一键设为当前／在线测试连接与「管理模型」弹窗（按服务商分别开关生图／文本能力并配置启用模型白名单，文本白名单支持本地 0ms 直出），密码框默认隐藏明文，支持点击眼睛按钮按需查显与编辑明文，全局 Store、日志、诊断与状态接口零明文泄露。
- **文本节点连线生图与 AI 润色**：支持纯文本提示词节点连线图片节点直接空框生图（自动合并上游文本与补充指令）；文本节点支持跨服务商分组选择文本模型与 3 个快捷润色胶囊，空白节点原地流式写入，非空节点自动在右侧新建连线子文本节点流式写入。
- **轻量单文件独立打包**：物理移除 `agent-host`、插件市场、3D 导演台、视频时间线、FFmpeg 编辑与云同步等重模块；`scripts/package-lingshu-desktop-macos.sh` 4 步直接产出不含 `Contents/MacOS/lingshu` 与任何凭据文件的 `dist/LingshuDesktop.app`（约 45 MB），并完成 ad-hoc 签名校验。

## 快速开始

运行前提：macOS（Apple Silicon）、本地已安装 Go 1.27.2+（实测 Go 1.27.4）、Xcode Command Line Tools，以及编译期同级源码目录 `../lingshu`（运行时零依赖）。

```bash
make bootstrap-bun
cd backend && GOTOOLCHAIN=local go vet ./... && GOTOOLCHAIN=local go test -count=1 ./...
cd .. && make build-web
./scripts/package-lingshu-desktop-macos.sh
```

本地前后端开发启动：

```bash
make dev-backend
make dev-web
```

## 服务商与数据目录说明

- 服务商配置：`<appDataDir>/lingshu-providers.json`（开发态为 `.local/dev-data/lingshu-providers.json`），POSIX `0600` 明文 JSON，可在应用内「设置 -> 服务商配置」管理，也可直接手工编辑即时生效；应用绝不探测或读取 `../lingshu/config/providers.local.json`。
- 生图任务快照与原字节资产：`<appDataDir>/lingshu/`（开发态为 `.local/dev-data/lingshu/`）。
- 主要本机接口（均受 `guardLocal` 与 `Cache-Control: private, no-store` 保护）：
  - `GET /api/workspace/lingshu/status`：脱敏就绪态与服务商列表
  - `GET/POST /api/workspace/lingshu/providers`、`PUT/DELETE /api/workspace/lingshu/providers/:id`、`POST /api/workspace/lingshu/providers/:id/activate`
  - `GET /api/workspace/lingshu/providers/:id/secret`：按需查看明文专用端点（排除在访问日志与支持追踪外）
  - `GET/PUT /api/workspace/lingshu/providers/:id/models`：拉取服务商候选模型并保存生图／文本启用开关与白名单
  - `POST /api/workspace/lingshu/providers/test`：测试已存服务商或表单草稿连通性与可用生图模型
  - `GET /api/workspace/lingshu/text-models`、`POST /api/workspace/lingshu/text/polish`：跨服务商文本模型发现与 SSE 流式提示词生成／润色

## 相关文档

- [项目规范](AGENTS.md)
- [项目进度与验证](ROADMAP.md)
- 现行阶段方案目录：`docs/plans/`（已落地历史方案归档于 `docs/archive/`）

## 许可与上游致谢

本项目基于 BeefTV `v3.0.3`（`a540cf840b56efb2013ba7a581a43605742c679b`）二次开发，仅限个人及内部团队自用。完整许可条款与上游归属声明保留于 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

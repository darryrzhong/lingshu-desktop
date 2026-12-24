import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Navigate } from "react-router";

import {
    SETTINGS_NAV_GROUPS,
    SettingsWorkspaceContent,
} from "@/components/account-settings/account-settings-modal";
import { GeneralSettingsPane } from "@/components/account-settings/general-settings-pane";
import {
    CanvasCreateMenu,
    filterCanvasCreateCommands,
    type CanvasCreateCommand,
} from "@/components/canvas/canvas-create-menu";
import {
    buildImageToolbarTools,
    LINGSHU_IMAGE_TOOLBAR_TOOL_IDS,
    type ImageToolHandlers,
} from "@/components/canvas/canvas-image-toolbar-tools";
import { resolveMediaNodeSettingsTools } from "@/components/canvas/canvas-video-toolbar-tools";
import { buildConnectionCreateMenuSpec } from "@/components/canvas/canvas-workspace-overlays";
import {
    formatLingshuNotReadyReason,
    LingshuReadyBanner,
} from "@/components/layout/lingshu-ready-banner";
import {
    buildLingshuWorkspaceNav,
    WorkspaceSidebarNav,
} from "@/components/layout/workspace-sidebar-nav";
import { addNodeMenuCommands } from "@/lib/canvas/tool-registry/definitions/add-node-menu-tools";
import {
    loadAssetsPage,
    loadCanvasPage,
    loadCanvasProjectPage,
    loadSettingsPage,
    loadTemplatesPage,
    workspaceRouteLoader,
} from "@/lib/workspace-route-modules";
import { buildAssetsCreateMenuItems } from "@/pages/assets";
import { AssetsEmptyState } from "@/pages/assets/assets-grid-cards";
import { GenerationHistorySurface } from "@/pages/assets/assets-generation-history";
import {
    isGifImageAsset,
    isSvgImageAsset,
    kindOptions,
    matchesAssetsMediaFilter,
    type LibraryAsset,
} from "@/pages/assets/assets-shared";
import { AssetsSourceSwitcher } from "@/pages/assets/assets-source-switcher";
import { CanvasTopBar } from "@/pages/canvas/canvas-project-top-bar";
import {
    applyProviderApiKeyInputChange,
    applyRevealedProviderSecret,
    createInitialProviderFormState,
    LingshuProviderFormFields,
    LingshuSettingsPane,
    ProviderTestResultPanel,
    resolveProviderApiKeyToggleAction,
    validateAndBuildProviderSubmitInput,
    validateAndBuildProviderTestInput,
} from "@/pages/settings/lingshu-settings-pane";
import {
    LINGSHU_MAIN_ROUTE_PATHS,
    workspaceRouteDefinitions,
} from "@/router";
import {
    activateLingshuProvider,
    createLingshuProvider,
    deleteLingshuProvider,
    revealLingshuProviderSecret,
    testLingshuProvider,
    updateLingshuProvider,
    type LingshuProviderSummary,
    type LingshuProviderTestResult,
    type LingshuStatus,
} from "@/services/api/lingshu";
import { apiClient } from "@/services/api/request";
import { normalizeSettingsModalSection } from "@/stores/use-settings-modal-store";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const SAMPLE_PRIMARY_PROVIDER: LingshuProviderSummary = {
    providerId: "maitang",
    name: "麦糖主线路",
    adapter: "openai",
    baseUrl: "https://api.example.invalid/v1",
    hasApiKey: true,
    apiKeyMasked: "sk-••••a9f2",
    isActive: true,
};

const SAMPLE_BACKUP_PROVIDER: LingshuProviderSummary = {
    providerId: "backup",
    name: "备用线路",
    adapter: "openai",
    baseUrl: "https://backup.example.invalid/v1",
    hasApiKey: true,
    apiKeyMasked: "sk-••••8821",
    isActive: false,
};

const READY_LINGSHU_STATUS: LingshuStatus = {
    ready: true,
    activeProviderId: "maitang",
    providers: [SAMPLE_PRIMARY_PROVIDER, SAMPLE_BACKUP_PROVIDER],
    dataDir: "/Users/test/.local/share/lingshu-desktop/lingshu",
    issues: [],
};

const EMPTY_NOT_READY_LINGSHU_STATUS: LingshuStatus = {
    ready: false,
    activeProviderId: "",
    providers: [],
    dataDir: "/Users/test/.local/share/lingshu-desktop/lingshu",
    issues: [],
};

const CORRUPT_LINGSHU_STATUS: LingshuStatus = {
    ready: false,
    activeProviderId: "",
    providers: [],
    issues: [
        {
            code: "config_corrupt",
            scope: "config",
            severity: "error",
            message: "本地服务商配置文件 JSON 格式损坏，请修正后刷新",
        },
    ],
};

function makeImageNode(overrides: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return {
        id: "img-node-1",
        type: CanvasNodeType.Image,
        title: "测试图",
        position: { x: 0, y: 0 },
        width: 512,
        height: 512,
        metadata: {
            content: "data:image/png;base64,iVBORw0KGgo=",
            prompt: "A minimal watercolor landscape",
            freeResize: false,
            locked: false,
        },
        ...overrides,
    };
}

describe("Stage 2A 路由收敛（router.tsx 与 workspace-route-modules.ts）", () => {
    test("仅保留 5 条主路由且默认 / 与已下线/未知路由全部重定向到 /project（零 404）", () => {
        expect(LINGSHU_MAIN_ROUTE_PATHS).toEqual([
            "/project",
            "/canvas/:id",
            "/assets",
            "/templates",
            "/settings",
        ]);

        const layoutRoute = workspaceRouteDefinitions[0];
        const children = layoutRoute?.children ?? [];
        const paths = children.map((child) => child.path);

        expect(paths).toContain("/");
        expect(paths).toContain("/project");
        expect(paths).toContain("/canvas/:id");
        expect(paths).toContain("/assets");
        expect(paths).toContain("/templates");
        expect(paths).toContain("/settings");
        expect(paths).toContain("*");

        // Retired routes must NOT exist as standalone routes
        for (const retired of ["/create", "/launch", "/skills", "/plugins", "/p/:pluginId", "/agents"]) {
            expect(paths).not.toContain(retired);
        }

        // `/` and `*` redirect cleanly to `/project`
        const rootRoute = children.find((child) => child.path === "/");
        expect((rootRoute?.element as { type?: unknown; props?: { to?: string } })?.type).toBe(Navigate);
        expect((rootRoute?.element as { props?: { to?: string } })?.props?.to).toBe("/project");

        const catchAllRoute = children.find((child) => child.path === "*");
        expect((catchAllRoute?.element as { type?: unknown; props?: { to?: string } })?.type).toBe(Navigate);
        expect((catchAllRoute?.element as { props?: { to?: string } })?.props?.to).toBe("/project");

        const topCatchAll = workspaceRouteDefinitions[1];
        expect(topCatchAll?.path).toBe("*");
        expect((topCatchAll?.element as { props?: { to?: string } })?.props?.to).toBe("/project");
    });

    test("workspaceRouteLoader 仅预加载收敛后的 5 个模块，屏蔽 create/skills/plugins/agents", () => {
        expect(workspaceRouteLoader("/")).toBe(loadCanvasPage);
        expect(workspaceRouteLoader("/project")).toBe(loadCanvasPage);
        expect(workspaceRouteLoader("/canvas/proj-1")).toBe(loadCanvasProjectPage);
        expect(workspaceRouteLoader("/assets")).toBe(loadAssetsPage);
        expect(workspaceRouteLoader("/templates")).toBe(loadTemplatesPage);
        expect(workspaceRouteLoader("/settings")).toBe(loadSettingsPage);

        expect(workspaceRouteLoader("/create")).toBeUndefined();
        expect(workspaceRouteLoader("/skills")).toBeUndefined();
        expect(workspaceRouteLoader("/plugins")).toBeUndefined();
        expect(workspaceRouteLoader("/p/eagle-asset-connector")).toBeUndefined();
        expect(workspaceRouteLoader("/agents")).toBeUndefined();
        expect(workspaceRouteLoader("/nonexistent")).toBeUndefined();
    });
});

describe("Stage 2A 侧边栏精简与全局灵枢未就绪横幅", () => {
    test("左侧导航仅保留「项目」「资产」「模板」「设置」与明暗主题切换，移除账号/余额/更新/技能市场", () => {
        const nav = buildLingshuWorkspaceNav();
        const items = nav.groups.flatMap((group) => group.items);
        expect(items.map((item) => ({ title: item.title, to: item.to }))).toEqual([
            { title: "项目", to: "/project" },
            { title: "资产", to: "/assets" },
            { title: "模板", to: "/templates" },
        ]);

        const html = renderToStaticMarkup(
            <MemoryRouter initialEntries={["/project"]}>
                <WorkspaceSidebarNav
                    collapsed={false}
                    onNavigate={() => {}}
                    onOpenSearch={() => {}}
                    onExpand={() => {}}
                    onCollapse={() => {}}
                />
            </MemoryRouter>,
        );

        expect(html).toContain("项目");
        expect(html).toContain("资产");
        expect(html).toContain("模板");
        expect(html).toContain('href="/templates"');
        expect(html).toContain("设置");
        expect(html).toContain('href="/settings"');
        expect(html).toContain("切换到浅色模式");

        // Removed BeefTV chrome
        expect(html).not.toContain("开始创作");
        expect(html).not.toContain("技能市场");
        expect(html).not.toContain("技能与插件");
        expect(html).not.toContain("账号与余额");
        expect(html).not.toContain("新手教程");
        expect(html).not.toContain("使用文档");
        expect(html).not.toContain("app-workspace-sidebar-account-row");
    });

    test("LingshuReadyBanner 在 ready=false 时展示去 CLI 化提示语并直达 /settings，ready=true 时隐藏", () => {
        expect(formatLingshuNotReadyReason(EMPTY_NOT_READY_LINGSHU_STATUS)).toBe(
            "尚未配置生图服务商，请前往设置添加并启用",
        );
        expect(formatLingshuNotReadyReason(CORRUPT_LINGSHU_STATUS)).toContain("JSON 格式损坏");
        expect(formatLingshuNotReadyReason(READY_LINGSHU_STATUS)).toBe("");

        const notReadyHtml = renderToStaticMarkup(
            <MemoryRouter initialEntries={["/project"]}>
                <LingshuReadyBanner statusOverride={EMPTY_NOT_READY_LINGSHU_STATUS} autoFetch={false} />
            </MemoryRouter>,
        );
        expect(notReadyHtml).toContain('data-testid="lingshu-ready-banner"');
        expect(notReadyHtml).toContain("服务商未就绪");
        expect(notReadyHtml).toContain("尚未配置生图服务商，请前往设置添加并启用");
        expect(notReadyHtml).toContain("前往配置服务商");
        expect(notReadyHtml).toContain('href="/settings?section=lingshu"');
        for (const forbidden of ["CLI", "可执行文件", "0600", "providers.local.json", "前往设置修复"]) {
            expect(notReadyHtml).not.toContain(forbidden);
        }

        const readyHtml = renderToStaticMarkup(
            <MemoryRouter initialEntries={["/project"]}>
                <LingshuReadyBanner statusOverride={READY_LINGSHU_STATUS} autoFetch={false} />
            </MemoryRouter>,
        );
        expect(readyHtml).toBe("");
    });
});

describe("Stage 2A 画布创建菜单、图片工具栏白名单与右栏/顶栏收敛", () => {
    test("创建菜单仅保留 6 项白名单并在 grid/list 布局下完整展示，过滤视频/音频/脚本/导演台/插件", () => {
        const registeredIds = addNodeMenuCommands.map((cmd) => cmd.id);
        expect(registeredIds).toEqual([
            CanvasNodeType.Image,
            CanvasNodeType.Text,
            CanvasNodeType.Drawing,
            CanvasNodeType.Compare,
            "folder",
            "upload",
        ]);
        expect(addNodeMenuCommands.map((cmd) => cmd.label)).toEqual([
            "图片生成节点",
            "文本提示词",
            "手绘画板",
            "版本对比",
            "分组框",
            "导入本地图片",
        ]);

        const mixedCommands: CanvasCreateCommand[] = [
            ...addNodeMenuCommands.map((cmd) => ({
                id: cmd.id,
                label: cmd.label,
                icon: cmd.icon,
                section: cmd.section,
                onClick: () => {},
            })),
            { id: CanvasNodeType.Video, label: "视频", icon: null, section: "node", onClick: () => {} },
            { id: CanvasNodeType.Audio, label: "音频", icon: null, section: "node", onClick: () => {} },
            { id: CanvasNodeType.Script, label: "分镜脚本", icon: null, section: "node", onClick: () => {} },
            { id: "director", label: "3D 导演片场", icon: null, section: "node", onClick: () => {} },
            { id: CanvasNodeType.BatchTable, label: "批量创作表", icon: null, section: "node", onClick: () => {} },
            { id: "project-character", label: "主体卡 / 角色卡", icon: null, section: "resource", onClick: () => {} },
        ];

        const filtered = filterCanvasCreateCommands(mixedCommands);
        expect(filtered.map((cmd) => cmd.id)).toEqual(registeredIds);

        const listHtml = renderToStaticMarkup(<CanvasCreateMenu commands={mixedCommands} layout="list" />);
        for (const label of ["图片生成节点", "导入本地图片", "文本提示词", "手绘画板", "版本对比", "分组框"]) {
            expect(listHtml).toContain(label);
        }
        for (const forbidden of ["视频", "音频", "分镜脚本", "3D 导演片场", "批量创作表", "主体卡"]) {
            expect(listHtml).not.toContain(forbidden);
        }
    });

    test("连线快捷创建菜单仅保留文本提示词与图片生成节点", () => {
        const spec = buildConnectionCreateMenuSpec(
            {
                connection: { sourceNodeId: "n1", handleType: "source" },
                position: { x: 100, y: 100 },
            },
            () => "",
            () => {},
            () => {},
        );
        expect(spec.commands.map((cmd) => cmd.id)).toEqual(["text", "image"]);
    });

    test("图片节点工具栏严格保留 12 项白名单（含原图导出与存为模板），隐藏 3D/打光/全景/表情/超分/抠图/去字幕", () => {
        const handlers: ImageToolHandlers = {
            onUpload: () => {},
            onToggleFreeResize: () => {},
            onAnnotate: () => {},
            onMaskEdit: () => {},
            onCrop: () => {},
            onSplit: () => {},
            onColorGrade: () => {},
            onViewImage: () => {},
            onCopyPrompt: () => {},
            onSaveAsTemplate: () => {},
            onExport: () => {},
            onReversePrompt: () => {},
            onAngle: () => {},
            onLighting: () => {},
            onDirectorStage: () => {},
            onPanorama: () => {},
            onEmotion: () => {},
            onUpscale: () => {},
            onSuperResolve: () => {},
        };
        const tools = buildImageToolbarTools(makeImageNode(), handlers);
        const ids = tools.map((tool) => tool.id);
        expect(ids.sort()).toEqual([...LINGSHU_IMAGE_TOOLBAR_TOOL_IDS].sort());

        for (const forbidden of [
            "angle",
            "lighting",
            "directorStage",
            "panorama",
            "emotion",
            "portraitTexture",
            "upscale",
            "superResolve",
            "matting",
            "layerSplit",
            "subtitleErase",
        ]) {
            expect(ids).not.toContain(forbidden);
        }

        const settingsTools = resolveMediaNodeSettingsTools(tools, "image");
        expect(settingsTools.map((tool) => tool.id)).toEqual(["copyPrompt", "replace", "resize"]);
    });

    test("CanvasTopBar 默认隐藏剪辑（Timeline）、Agent 助手与云同步入口", () => {
        const html = renderToStaticMarkup(
            <MemoryRouter initialEntries={["/canvas/proj-1"]}>
                <CanvasTopBar
                    versionsOpen={false}
                    onToggleVersions={() => {}}
                    onOpenTimeline={undefined}
                    onOpenCloudSync={undefined}
                    onToggleAssistant={undefined}
                    title="测试画布"
                    titleDraft="测试画布"
                    isTitleEditing={false}
                    onTitleDraftChange={() => {}}
                    onStartTitleEditing={() => {}}
                    onFinishTitleEditing={() => {}}
                    onCancelTitleEditing={() => {}}
                    onEnterFocusMode={() => {}}
                />
            </MemoryRouter>,
        );
        expect(html).toContain("版本记录");
        expect(html).not.toContain("canvas-topbar-timeline-button");
        expect(html).not.toContain("canvas-topbar-agent-button");
        expect(html).not.toContain("canvas-topbar-cloud-sync-button");
    });
});

describe("Stage 2A 资产页纯图片/GIF/SVG 收敛", () => {
    test("资产类型筛选限定为图片/GIF/SVG，隐藏视频、音频、主体卡、3D 模型与 Eagle 外部插件源", () => {
        expect(kindOptions.map((opt) => opt.value)).toEqual(["image", "gif", "svg"]);
        expect(kindOptions.map((opt) => opt.label)).not.toContain("视频");
        expect(kindOptions.map((opt) => opt.label)).not.toContain("音频");

        const baseMeta = { createdAt: "2026-12-24T00:00:00Z", updatedAt: "2026-12-24T00:00:00Z" };
        const pngAsset: LibraryAsset = {
            ...baseMeta,
            id: "a1",
            kind: "image",
            title: "poster.png",
            data: { dataUrl: "data:image/png;base64,aa", width: 100, height: 100, bytes: 10, mimeType: "image/png" },
        };
        const gifAsset: LibraryAsset = {
            ...baseMeta,
            id: "a2",
            kind: "image",
            title: "cat.gif",
            data: { dataUrl: "data:image/gif;base64,bb", width: 100, height: 100, bytes: 10, mimeType: "image/gif" },
        };
        const svgAsset: LibraryAsset = {
            ...baseMeta,
            id: "a3",
            kind: "image",
            title: "icon.svg",
            data: { dataUrl: "data:image/svg+xml;base64,cc", width: 100, height: 100, bytes: 10, mimeType: "image/svg+xml" },
        };
        const videoAsset: LibraryAsset = {
            ...baseMeta,
            id: "a4",
            kind: "video",
            title: "clip.mp4",
            data: { url: "/clip.mp4", bytes: 100, mimeType: "video/mp4" },
        };
        const audioAsset: LibraryAsset = {
            ...baseMeta,
            id: "a5",
            kind: "audio",
            title: "voice.mp3",
            data: { url: "/voice.mp3", bytes: 50, mimeType: "audio/mpeg" },
        };

        expect(isGifImageAsset(gifAsset)).toBe(true);
        expect(isSvgImageAsset(svgAsset)).toBe(true);
        expect(matchesAssetsMediaFilter(pngAsset, "image")).toBe(true);
        expect(matchesAssetsMediaFilter(gifAsset, "image")).toBe(true);
        expect(matchesAssetsMediaFilter(svgAsset, "image")).toBe(true);
        expect(matchesAssetsMediaFilter(gifAsset, "gif")).toBe(true);
        expect(matchesAssetsMediaFilter(pngAsset, "gif")).toBe(false);
        expect(matchesAssetsMediaFilter(svgAsset, "svg")).toBe(true);
        expect(matchesAssetsMediaFilter(videoAsset, "image")).toBe(false);
        expect(matchesAssetsMediaFilter(audioAsset, "image")).toBe(false);

        const createItems = buildAssetsCreateMenuItems(() => {}, () => {});
        expect(createItems.map((item) => item.key)).toEqual(["image", "import", "folder"]);

        const emptyStateHtml = renderToStaticMarkup(
            <AssetsEmptyState onImport={() => {}} onCreateEntity={() => {}} />,
        );
        expect(emptyStateHtml).toContain("上传图片");
        expect(emptyStateHtml).not.toContain("新建角色卡");

        const switcherHtml = renderToStaticMarkup(
            <AssetsSourceSwitcher
                activeTab="personal"
                generationHistoryCount={2}
                libraryTotal={3}
                onSelectHistory={() => {}}
                onSelectPersonal={() => {}}
                onSelectMount={() => {}}
            />,
        );
        expect(switcherHtml).toContain("个人资产库");
        expect(switcherHtml).toContain("生成历史");
        expect(switcherHtml).not.toContain("外部素材库");
        expect(switcherHtml).not.toContain("Eagle");
        expect(switcherHtml).not.toContain("云空间");

        const historyHtml = renderToStaticMarkup(
            <GenerationHistorySurface
                assets={[
                    { ...pngAsset, metadata: { generated: true } },
                    { ...videoAsset, metadata: { generated: true } },
                    { ...audioAsset, metadata: { generated: true } },
                ]}
                generatedTotal={1}
                generatedKindCounts={{ image: 1, video: 1, audio: 1 }}
                libraryTotal={1}
                onSelectPersonal={() => {}}
                onSaveToLibrary={() => {}}
                onDownload={() => {}}
                onDelete={async () => true}
            />,
        );
        expect(historyHtml).toContain("图片 / GIF / SVG");
        expect(historyHtml).not.toContain("clip.mp4");
        expect(historyHtml).not.toContain("voice.mp3");
    });
});

describe("Stage 3 设置页 3 页签收敛与原生服务商配置面板", () => {
    test("设置页仅保留「服务商配置」「外观与画布偏好」「存储与导出」3 个页签，屏蔽旧 BeefTV 页签", () => {
        const navItems = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);
        expect(navItems.map((item) => ({ id: item.id, label: item.label }))).toEqual([
            { id: "lingshu", label: "服务商配置" },
            { id: "general", label: "外观与画布偏好" },
            { id: "storage", label: "存储与导出" },
        ]);

        // Legacy sections fall back cleanly to lingshu
        expect(normalizeSettingsModalSection("account")).toBe("lingshu");
        expect(normalizeSettingsModalSection("channels")).toBe("lingshu");
        expect(normalizeSettingsModalSection("models")).toBe("lingshu");
        expect(normalizeSettingsModalSection("mcp")).toBe("lingshu");
        expect(normalizeSettingsModalSection("prompts")).toBe("lingshu");
        expect(normalizeSettingsModalSection("general")).toBe("general");
        expect(normalizeSettingsModalSection("storage")).toBe("storage");

        const modalHtml = renderToStaticMarkup(
            <SettingsWorkspaceContent active="lingshu" onSelect={() => {}} showShortcut={false} />,
        );
        expect(modalHtml).toContain("<h2>服务商配置</h2>");
        expect(modalHtml).toContain("外观与画布偏好");
        expect(modalHtml).toContain("存储与导出");
        for (const forbidden of [
            "灵枢引擎",
            "账号与余额",
            "模型与渠道",
            "提示词偏好",
            "MCP",
            "问题诊断",
            "快捷键",
        ]) {
            expect(modalHtml).not.toContain(forbidden);
        }

        const generalHtml = renderToStaticMarkup(<GeneralSettingsPane active={false} />);
        expect(generalHtml).toContain("外观主题");
        expect(generalHtml).toContain("滚轮交互模式");
        expect(generalHtml).toContain("默认显示节点连线");
        expect(generalHtml).not.toContain("视频默认生成声音");
        expect(generalHtml).not.toContain("本地 Whisper");
        expect(generalHtml).not.toContain("内置助手默认放行方式");
        expect(generalHtml).not.toContain("首页展示精选案例");
        expect(generalHtml).not.toContain("视频预览缓存");
    });

    test("LingshuSettingsPane 渲染已就绪与未配置空态、服务商卡片与脱敏密钥，彻底移除 CLI 与底层路径术语", () => {
        const readyHtml = renderToStaticMarkup(
            <LingshuSettingsPane initialStatus={READY_LINGSHU_STATUS} autoFetch={false} />,
        );
        expect(readyHtml).toContain('data-testid="lingshu-status-bar"');
        expect(readyHtml).toContain('data-status="ready"');
        expect(readyHtml).toContain("已就绪 · 麦糖主线路");
        expect(readyHtml).toContain("测试当前连接");
        expect(readyHtml).toContain("新增服务商");
        expect(readyHtml).toContain("麦糖主线路");
        expect(readyHtml).toContain("备用线路");
        expect(readyHtml).toContain("OpenAI 兼容");
        expect(readyHtml).toContain("当前生效");
        expect(readyHtml).toContain("sk-••••a9f2");
        expect(readyHtml).toContain("sk-••••8821");
        expect(readyHtml).toContain("设为当前");
        expect(readyHtml).toContain("测试");
        expect(readyHtml).toContain("编辑");
        expect(readyHtml).toContain("删除");

        // Must never expose CLI / path / permission / schema internals
        for (const forbidden of [
            "二进制路径",
            "可执行文件",
            "配置文件路径",
            "providers.local.json",
            "lingshuDataDir",
            "0600",
            "schema_version",
            "provider_id",
            "CLI",
        ]) {
            expect(readyHtml).not.toContain(forbidden);
        }

        const emptyHtml = renderToStaticMarkup(
            <LingshuSettingsPane initialStatus={EMPTY_NOT_READY_LINGSHU_STATUS} autoFetch={false} />,
        );
        expect(emptyHtml).toContain('data-status="not-ready"');
        expect(emptyHtml).toContain("尚未配置生图服务商");
        expect(emptyHtml).toContain("添加一个 OpenAI 兼容服务商即可开始创作");
        expect(emptyHtml).toContain("添加服务商");
        expect(emptyHtml).toContain('data-testid="lingshu-provider-empty"');
        for (const forbidden of ["二进制", "providers.local.json", "0600", "schema_version", "CLI"]) {
            expect(emptyHtml).not.toContain(forbidden);
        }
    });

    test("ProviderTestResultPanel 准确内联展示可用生图模型数、型号标签、过滤数与失败原因", () => {
        const okResult: LingshuProviderTestResult = {
            ok: true,
            providerId: "maitang",
            baseUrl: "https://api.example.invalid/v1",
            latencyMs: 142,
            totalDiscovered: 5,
            filteredCount: 3,
            models: [
                {
                    id: "gpt-image-2.6-flare",
                    declaredCapabilities: { generate: true, edit: true, markup: true },
                },
                {
                    id: "gpt-image-2",
                    declaredCapabilities: { generate: true, edit: true, markup: false },
                },
            ],
        };
        const okHtml = renderToStaticMarkup(<ProviderTestResultPanel result={okResult} />);
        expect(okHtml).toContain('data-ok="true"');
        expect(okHtml).toContain("发现 2 个可用生图模型");
        expect(okHtml).toContain("已自动过滤 3 个非生图模型");
        expect(okHtml).toContain("142 ms");
        expect(okHtml).toContain("gpt-image-2.6-flare · markup");
        expect(okHtml).toContain("gpt-image-2");
        expect(okHtml).not.toContain("schema_version");

        const failResult: LingshuProviderTestResult = {
            ok: false,
            baseUrl: "https://api.example.invalid/v1",
            latencyMs: 85,
            totalDiscovered: 0,
            filteredCount: 0,
            models: [],
            httpStatus: 401,
            error: "鉴权失败，请检查 API Key",
        };
        const failHtml = renderToStaticMarkup(<ProviderTestResultPanel result={failResult} />);
        expect(failHtml).toContain('data-ok="false"');
        expect(failHtml).toContain("连接测试失败（HTTP 401）");
        expect(failHtml).toContain("鉴权失败，请检查 API Key");
    });

    test("新增/编辑弹窗表单状态机：新增本地显隐、编辑默认掩码不触碰保原值、点眼睛按需拉明文与再隐藏、草稿测试", () => {
        // 1. Create mode: default password hidden, eye toggles locally, validates & submits apiKey
        const createInit = createInitialProviderFormState(null);
        expect(createInit.mode).toBe("create");
        expect(createInit.apiKeyVisible).toBe(false);
        expect(resolveProviderApiKeyToggleAction(createInit)).toEqual({
            kind: "toggle_local",
            nextVisible: true,
        });

        const createDraft = applyProviderApiKeyInputChange(
            {
                ...createInit,
                name: "新服务商",
                baseUrl: "https://new.example.invalid/v1",
            },
            "sk-draft-secret-1111",
        );
        const createTestBuilt = validateAndBuildProviderTestInput(createDraft);
        expect(createTestBuilt).toEqual({
            ok: true,
            input: {
                adapter: "openai",
                baseUrl: "https://new.example.invalid/v1",
                apiKey: "sk-draft-secret-1111",
            },
        });
        const createSubmitBuilt = validateAndBuildProviderSubmitInput(createDraft);
        expect(createSubmitBuilt).toEqual({
            ok: true,
            input: {
                name: "新服务商",
                adapter: "openai",
                baseUrl: "https://new.example.invalid/v1",
                apiKey: "sk-draft-secret-1111",
            },
        });

        // 2. Edit mode: opens with masked placeholder, untouched save omits apiKey to preserve original value
        const editInit = createInitialProviderFormState(SAMPLE_PRIMARY_PROVIDER);
        expect(editInit.mode).toBe("edit");
        expect(editInit.apiKey).toBe("");
        expect(editInit.apiKeyVisible).toBe(false);
        expect(editInit.secretLoaded).toBe(false);
        expect(editInit.secretDirty).toBe(false);

        const editMaskedHtml = renderToStaticMarkup(
            <LingshuProviderFormFields
                state={editInit}
                onChangeName={() => {}}
                onChangeAdapter={() => {}}
                onChangeBaseUrl={() => {}}
                onChangeApiKey={() => {}}
                onToggleApiKeyVisibility={() => {}}
            />,
        );
        expect(editMaskedHtml).toContain('type="password"');
        expect(editMaskedHtml).toContain("••••••••（未修改，点击右侧眼睛查看明文）");
        expect(editMaskedHtml).toContain('data-testid="lingshu-apikey-toggle"');
        expect(editMaskedHtml).toContain('aria-label="显示明文 API Key"');

        const editNameOnly = { ...editInit, name: "麦糖主线路改名", baseUrl: "https://api2.example.invalid/v1" };
        const editUntouchedSubmit = validateAndBuildProviderSubmitInput(editNameOnly);
        expect(editUntouchedSubmit).toEqual({
            ok: true,
            input: {
                name: "麦糖主线路改名",
                adapter: "openai",
                baseUrl: "https://api2.example.invalid/v1",
            },
        });
        if (editUntouchedSubmit.ok) {
            expect("apiKey" in editUntouchedSubmit.input).toBe(false);
        }
        const editUntouchedTest = validateAndBuildProviderTestInput(editNameOnly);
        expect(editUntouchedTest).toEqual({
            ok: true,
            input: {
                providerId: "maitang",
                adapter: "openai",
                baseUrl: "https://api2.example.invalid/v1",
            },
        });
        if (editUntouchedTest.ok) {
            expect("apiKey" in editUntouchedTest.input).toBe(false);
        }

        // 3. Edit mode eye click -> requests fetch_secret -> shows plaintext -> second click hides back to password
        expect(resolveProviderApiKeyToggleAction(editInit)).toEqual({
            kind: "fetch_secret",
            providerId: "maitang",
        });
        const editRevealed = applyRevealedProviderSecret(editInit, "sk-live-plaintext-9988");
        expect(editRevealed.apiKey).toBe("sk-live-plaintext-9988");
        expect(editRevealed.apiKeyVisible).toBe(true);
        expect(editRevealed.secretLoaded).toBe(true);
        expect(editRevealed.secretDirty).toBe(false);

        const editRevealedHtml = renderToStaticMarkup(
            <LingshuProviderFormFields
                state={editRevealed}
                onChangeName={() => {}}
                onChangeAdapter={() => {}}
                onChangeBaseUrl={() => {}}
                onChangeApiKey={() => {}}
                onToggleApiKeyVisibility={() => {}}
            />,
        );
        expect(editRevealedHtml).toContain('type="text"');
        expect(editRevealedHtml).toContain('value="sk-live-plaintext-9988"');
        expect(editRevealedHtml).toContain('aria-label="隐藏 API Key"');

        // Second click toggles locally back to masked password without re-fetching
        expect(resolveProviderApiKeyToggleAction(editRevealed)).toEqual({
            kind: "toggle_local",
            nextVisible: false,
        });

        // Saving after only viewing (without modifying) still omits apiKey
        const revealedUntouchedSubmit = validateAndBuildProviderSubmitInput(editRevealed);
        expect(revealedUntouchedSubmit.ok).toBe(true);
        if (revealedUntouchedSubmit.ok) {
            expect("apiKey" in revealedUntouchedSubmit.input).toBe(false);
        }

        // Modifying revealed key sends the new key on save & test; clearing it fails validation
        const editModified = applyProviderApiKeyInputChange(editRevealed, "sk-live-rotated-7766");
        expect(editModified.secretDirty).toBe(true);
        expect(validateAndBuildProviderSubmitInput(editModified)).toEqual({
            ok: true,
            input: {
                name: "麦糖主线路",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
                apiKey: "sk-live-rotated-7766",
            },
        });
        expect(validateAndBuildProviderTestInput(editModified)).toEqual({
            ok: true,
            input: {
                providerId: "maitang",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
                apiKey: "sk-live-rotated-7766",
            },
        });

        const editCleared = applyProviderApiKeyInputChange(editRevealed, "");
        expect(validateAndBuildProviderSubmitInput(editCleared)).toEqual({
            ok: false,
            error: "API Key 不能为空",
        });
    });

    test("服务商 CRUD、一键激活、草稿测试、按需读取明文与全局 Store 零明文红线", async () => {
        const prevStoreState = useWorkspaceSettingsStore.getState();
        const savedStoreSnapshot = {
            loaded: prevStoreState.loaded,
            revision: prevStoreState.revision,
            preferences: { ...prevStoreState.preferences },
            autoDownload: prevStoreState.autoDownload,
            backendAutoDownload: prevStoreState.backendAutoDownload,
            snapshot: prevStoreState.snapshot,
            lingshuStatus: prevStoreState.lingshuStatus,
            failedSettings: new Set(prevStoreState.failedSettings),
        };
        const calls: Array<{ method?: string; url?: string; data?: unknown }> = [];
        const originalRequest = apiClient.request.bind(apiClient);
        const secretVault = new Map<string, string>();
        let activeId = "";
        let providers: LingshuProviderSummary[] = [];

        const makeStatus = (): LingshuStatus => ({
            ready: Boolean(activeId && providers.some((p) => p.providerId === activeId)),
            activeProviderId: activeId,
            providers: providers.map((p) => ({ ...p, isActive: p.providerId === activeId })),
            issues: [],
        });

        (apiClient as unknown as { request: (cfg: Record<string, unknown>) => Promise<unknown> }).request = async (cfg) => {
            const method = String(cfg.method || "GET").toUpperCase();
            const url = String(cfg.url || "");
            calls.push({ method, url, data: cfg.data });

            if (method === "GET" && url === "/workspace/lingshu/status") {
                return { status: 200, headers: {}, data: { code: 0, msg: "ok", data: makeStatus() } };
            }
            if (method === "POST" && url === "/workspace/lingshu/providers/test") {
                const body = (cfg.data || {}) as { baseUrl?: string; providerId?: string };
                return {
                    status: 200,
                    headers: {},
                    data: {
                        code: 0,
                        msg: "ok",
                        data: {
                            ok: true,
                            providerId: body.providerId,
                            baseUrl: body.baseUrl || "https://api.example.invalid/v1",
                            latencyMs: 96,
                            totalDiscovered: 4,
                            filteredCount: 2,
                            models: [
                                { id: "gpt-image-2.6-flare", declaredCapabilities: { generate: true, edit: true, markup: true } },
                                { id: "gpt-image-2", declaredCapabilities: { generate: true, edit: true } },
                            ],
                        },
                    },
                };
            }
            if (method === "POST" && url === "/workspace/lingshu/providers") {
                const body = (cfg.data || {}) as { name: string; adapter?: string; baseUrl: string; apiKey: string };
                const id = `prov-${providers.length + 1}`;
                secretVault.set(id, body.apiKey);
                if (!activeId) activeId = id;
                const created: LingshuProviderSummary = {
                    providerId: id,
                    name: body.name,
                    adapter: body.adapter || "openai",
                    baseUrl: body.baseUrl,
                    hasApiKey: true,
                    apiKeyMasked: "sk-••••9999",
                    isActive: activeId === id,
                };
                providers = [...providers, created];
                const status = makeStatus();
                return {
                    status: 200,
                    headers: {},
                    data: {
                        code: 0,
                        msg: "ok",
                        data: { provider: created, activeProviderId: activeId, providers: status.providers, status },
                    },
                };
            }
            if (method === "POST" && url.startsWith("/workspace/lingshu/providers/") && url.endsWith("/activate")) {
                const id = url.slice("/workspace/lingshu/providers/".length, -"/activate".length);
                activeId = id;
                const status = makeStatus();
                return {
                    status: 200,
                    headers: {},
                    data: {
                        code: 0,
                        msg: "ok",
                        data: {
                            provider: status.providers.find((p) => p.providerId === id),
                            activeProviderId: activeId,
                            providers: status.providers,
                            status,
                        },
                    },
                };
            }
            if (method === "GET" && url.startsWith("/workspace/lingshu/providers/") && url.endsWith("/secret")) {
                const id = url.slice("/workspace/lingshu/providers/".length, -"/secret".length);
                return {
                    status: 200,
                    headers: {},
                    data: { code: 0, msg: "ok", data: { providerId: id, apiKey: secretVault.get(id) || "" } },
                };
            }
            if (method === "PUT" && url.startsWith("/workspace/lingshu/providers/")) {
                const id = url.slice("/workspace/lingshu/providers/".length);
                const body = (cfg.data || {}) as { name: string; adapter?: string; baseUrl: string; apiKey?: string };
                if (body.apiKey !== undefined) {
                    secretVault.set(id, body.apiKey);
                }
                providers = providers.map((p) =>
                    p.providerId === id
                        ? { ...p, name: body.name, adapter: body.adapter || "openai", baseUrl: body.baseUrl }
                        : p,
                );
                const status = makeStatus();
                return {
                    status: 200,
                    headers: {},
                    data: {
                        code: 0,
                        msg: "ok",
                        data: {
                            provider: status.providers.find((p) => p.providerId === id),
                            activeProviderId: activeId,
                            providers: status.providers,
                            status,
                        },
                    },
                };
            }
            if (method === "DELETE" && url.startsWith("/workspace/lingshu/providers/")) {
                const id = url.slice("/workspace/lingshu/providers/".length);
                secretVault.delete(id);
                providers = providers.filter((p) => p.providerId !== id);
                if (activeId === id) {
                    activeId = providers[0]?.providerId || "";
                }
                const status = makeStatus();
                return {
                    status: 200,
                    headers: {},
                    data: {
                        code: 0,
                        msg: "ok",
                        data: {
                            deletedProviderId: id,
                            activeProviderId: activeId,
                            providers: status.providers,
                            status,
                        },
                    },
                };
            }
            throw new Error(`Unexpected request: ${method} ${url}`);
        };

        try {
            // 1. Initial empty status -> ready=false
            const initial = await useWorkspaceSettingsStore.getState().refreshLingshuStatus();
            expect(initial?.ready).toBe(false);
            expect(initial?.providers).toEqual([]);

            // 2. Test draft connection before creating
            const draftTest = await testLingshuProvider({
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
                apiKey: "sk-super-secret-primary-9999",
            });
            expect(draftTest.ok).toBe(true);
            expect(draftTest.models.map((m) => m.id)).toEqual(["gpt-image-2.6-flare", "gpt-image-2"]);
            expect(draftTest.filteredCount).toBe(2);

            // 3. Create first provider -> auto-activates & store becomes ready
            const created1 = await createLingshuProvider({
                name: "麦糖主线路",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
                apiKey: "sk-super-secret-primary-9999",
            });
            useWorkspaceSettingsStore.getState().setLingshuStatus(created1.status);
            expect(useWorkspaceSettingsStore.getState().lingshuStatus?.ready).toBe(true);
            expect(useWorkspaceSettingsStore.getState().lingshuStatus?.activeProviderId).toBe("prov-1");

            // 4. Create second provider & one-click activate
            const created2 = await createLingshuProvider({
                name: "备用线路",
                adapter: "openai",
                baseUrl: "https://backup.example.invalid/v1",
                apiKey: "sk-super-secret-backup-8888",
            });
            useWorkspaceSettingsStore.getState().setLingshuStatus(created2.status);
            const activated = await activateLingshuProvider("prov-2");
            useWorkspaceSettingsStore.getState().setLingshuStatus(activated.status);
            expect(useWorkspaceSettingsStore.getState().lingshuStatus?.activeProviderId).toBe("prov-2");

            // 5. Reveal secret on demand & update name without touching apiKey (preserves original secret)
            const secret = await revealLingshuProviderSecret("prov-2");
            expect(secret.apiKey).toBe("sk-super-secret-backup-8888");

            const updated = await updateLingshuProvider("prov-2", {
                name: "备用线路（主用）",
                adapter: "openai",
                baseUrl: "https://backup.example.invalid/v1",
            });
            useWorkspaceSettingsStore.getState().setLingshuStatus(updated.status);
            expect(secretVault.get("prov-2")).toBe("sk-super-secret-backup-8888");

            // 6. Delete active provider falls back cleanly to remaining provider
            const deleted = await deleteLingshuProvider("prov-2");
            useWorkspaceSettingsStore.getState().setLingshuStatus(deleted.status);
            expect(useWorkspaceSettingsStore.getState().lingshuStatus?.activeProviderId).toBe("prov-1");
            expect(useWorkspaceSettingsStore.getState().lingshuStatus?.providers.map((p) => p.providerId)).toEqual(["prov-1"]);

            // 7. Security redline: global store NEVER holds plaintext apiKey or legacy CLI preference keys
            const storeSerialized = JSON.stringify({
                preferences: useWorkspaceSettingsStore.getState().preferences,
                lingshuStatus: useWorkspaceSettingsStore.getState().lingshuStatus,
            });
            expect(storeSerialized).not.toContain("sk-super-secret-primary-9999");
            expect(storeSerialized).not.toContain("sk-super-secret-backup-8888");
            for (const legacyKey of ["lingshuBinaryPath", "lingshuConfigPath", "lingshuDataDir", "lingshuProviderId"]) {
                expect(legacyKey in useWorkspaceSettingsStore.getState().preferences).toBe(false);
            }
        } finally {
            apiClient.request = originalRequest;
            useWorkspaceSettingsStore.setState(savedStoreSnapshot);
        }

        expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
            "GET /workspace/lingshu/status",
            "POST /workspace/lingshu/providers/test",
            "POST /workspace/lingshu/providers",
            "POST /workspace/lingshu/providers",
            "POST /workspace/lingshu/providers/prov-2/activate",
            "GET /workspace/lingshu/providers/prov-2/secret",
            "PUT /workspace/lingshu/providers/prov-2",
            "DELETE /workspace/lingshu/providers/prov-2",
        ]);
    });
});

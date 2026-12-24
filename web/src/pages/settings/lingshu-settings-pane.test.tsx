import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CanvasLingshuTextModelSelect } from "@/components/canvas/canvas-lingshu-text-model-select";
import {
    invalidateCachedLingshuImageModels,
    resetCachedLingshuModelsForTest,
} from "@/components/image-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    addCustomProviderModel,
    buildProviderModelDisplayList,
    createInitialProviderModelsDraft,
    formatProviderModelsSummary,
    formatProviderModelsTabBadge,
    selectAllVisibleProviderModels,
    toggleProviderModelSelection,
    validateCustomModelId,
} from "@/pages/settings/lingshu-provider-models-modal";
import {
    formatProviderModelStatusTag,
    LingshuSettingsPane,
} from "@/pages/settings/lingshu-settings-pane";
import {
    getLingshuProviderModels,
    toLingshuModelOptions,
    updateLingshuProviderModels,
    type LingshuModelsResponse,
    type LingshuProviderSummary,
    type LingshuStatus,
} from "@/services/api/lingshu";
import { apiClient } from "@/services/api/request";

const PROVIDER_AUTO: LingshuProviderSummary = {
    providerId: "maitang-primary",
    name: "麦糖主线路",
    adapter: "openai",
    baseUrl: "https://api.example.invalid/v1",
    hasApiKey: true,
    apiKeyMasked: "sk-••••a9f2",
    isActive: true,
    imageEnabled: true,
    textEnabled: true,
    enabledImageModels: null,
    enabledTextModels: null,
};

const PROVIDER_WHITELIST: LingshuProviderSummary = {
    providerId: "backup-line",
    name: "备用中转",
    adapter: "openai",
    baseUrl: "https://backup.example.invalid/v1",
    hasApiKey: true,
    apiKeyMasked: "sk-••••8821",
    isActive: false,
    imageEnabled: true,
    textEnabled: true,
    enabledImageModels: ["gpt-image-1", "gemini-2.5-flash-image"],
    enabledTextModels: ["gpt-4.1-mini", "claude-sonnet-4-5", "deepseek-chat"],
};

const PROVIDER_DISABLED: LingshuProviderSummary = {
    providerId: "text-only",
    name: "纯文本线路",
    adapter: "openai",
    baseUrl: "https://text.example.invalid/v1",
    hasApiKey: true,
    apiKeyMasked: "sk-••••3344",
    isActive: false,
    imageEnabled: false,
    textEnabled: false,
    enabledImageModels: null,
    enabledTextModels: null,
};

describe("服务商模型启用管理：API 契约与模型映射", () => {
    test("getLingshuProviderModels 与 updateLingshuProviderModels 路由与请求体符合契约", async () => {
        const calls: Array<{ method?: string; url?: string; data?: unknown }> = [];
        const originalRequest = apiClient.request.bind(apiClient);
        (apiClient as unknown as { request: (cfg: Record<string, unknown>) => Promise<unknown> }).request = async (cfg) => {
            calls.push({
                method: cfg.method as string | undefined,
                url: cfg.url as string | undefined,
                data: cfg.data,
            });
            return {
                status: 200,
                headers: {},
                data: {
                    code: 0,
                    msg: "ok",
                    data: {
                        providerId: "maitang-primary",
                        providerName: "麦糖主线路",
                        imageEnabled: true,
                        textEnabled: true,
                        discoveredImageModels: [],
                        discoveredTextModels: [],
                        totalDiscovered: 0,
                        fetchOk: true,
                        providers: [],
                        activeProviderId: "maitang-primary",
                    },
                },
            };
        };

        try {
            await getLingshuProviderModels("maitang-primary");
            await updateLingshuProviderModels("maitang-primary", {
                imageEnabled: true,
                textEnabled: false,
                enabledImageModels: ["gpt-image-1"],
                enabledTextModels: null,
            });
        } finally {
            apiClient.request = originalRequest;
        }

        assert.deepEqual(calls, [
            {
                method: "get",
                url: "/workspace/lingshu/providers/maitang-primary/models",
                data: undefined,
            },
            {
                method: "put",
                url: "/workspace/lingshu/providers/maitang-primary/models",
                data: {
                    imageEnabled: true,
                    textEnabled: false,
                    enabledImageModels: ["gpt-image-1"],
                    enabledTextModels: null,
                },
            },
        ]);
    });

    test("toLingshuModelOptions 保留白名单中自定义 unverified 生图模型并继续过滤 not_verified 非生图模型", () => {
        const response: LingshuModelsResponse = {
            schemaVersion: 1,
            providerId: "maitang-primary",
            defaultModel: "auto",
            imageEnabled: true,
            models: [
                { id: "auto", isAuto: true, verification: "auto_router" },
                { id: "my-custom-image-model", verification: "unverified" },
                { id: "codex-non-image", verification: "not_verified" },
            ],
        };
        const options = toLingshuModelOptions(response);
        assert.deepEqual(options.map((item) => item.id), ["auto", "my-custom-image-model"]);
    });
});

describe("服务商卡片状态标签与「管理模型」按钮", () => {
    test("formatProviderModelStatusTag 正确格式化自动、精选白名单与已关闭三态", () => {
        assert.deepEqual(formatProviderModelStatusTag("image", true, null), { text: "生图：自动", tone: "auto" });
        assert.deepEqual(formatProviderModelStatusTag("image", true, ["gpt-image-1", "flux"]), {
            text: "生图：已启用 2 个",
            tone: "whitelist",
        });
        assert.deepEqual(formatProviderModelStatusTag("image", false, ["gpt-image-1"]), {
            text: "生图：已关闭",
            tone: "disabled",
        });
        assert.deepEqual(formatProviderModelStatusTag("text", true, undefined), { text: "文本：自动", tone: "auto" });
        assert.deepEqual(formatProviderModelStatusTag("text", true, []), { text: "文本：已启用 0 个", tone: "whitelist" });
        assert.deepEqual(formatProviderModelStatusTag("text", false, null), { text: "文本：已关闭", tone: "disabled" });
    });

    test("LingshuSettingsPane 卡片展示生图/文本状态摘要，并在「测试」与「编辑」间渲染「管理模型」按钮", () => {
        const status: LingshuStatus = {
            ready: true,
            activeProviderId: PROVIDER_AUTO.providerId,
            providers: [PROVIDER_AUTO, PROVIDER_WHITELIST, PROVIDER_DISABLED],
        };
        const html = renderToStaticMarkup(<LingshuSettingsPane initialStatus={status} autoFetch={false} />);

        assert.ok(html.includes('data-testid="lingshu-provider-model-summary"'));
        assert.ok(html.includes("生图：自动"));
        assert.ok(html.includes("文本：自动"));
        assert.ok(html.includes("生图：已启用 2 个"));
        assert.ok(html.includes("文本：已启用 3 个"));
        assert.ok(html.includes("生图：已关闭"));
        assert.ok(html.includes("文本：已关闭"));
        assert.ok(html.includes('data-testid="lingshu-manage-models-btn"'));
        assert.ok(html.includes("管理模型"));

        const testBtnIdx = html.indexOf('data-testid="lingshu-test-provider-btn"');
        const manageBtnIdx = html.indexOf('data-testid="lingshu-manage-models-btn"');
        const editBtnIdx = html.indexOf('data-testid="lingshu-edit-provider-btn"');
        assert.ok(testBtnIdx > -1);
        assert.ok(manageBtnIdx > testBtnIdx);
        assert.ok(editBtnIdx > manageBtnIdx);
    });
});

describe("管理模型弹窗状态逻辑与校验", () => {
    test("createInitialProviderModelsDraft 支持从远端快照或本地摘要初始化并去重过滤 auto", () => {
        const draftFromProvider = createInitialProviderModelsDraft(PROVIDER_WHITELIST);
        assert.deepEqual(draftFromProvider, {
            imageEnabled: true,
            textEnabled: true,
            enabledImageModels: ["gpt-image-1", "gemini-2.5-flash-image"],
            enabledTextModels: ["gpt-4.1-mini", "claude-sonnet-4-5", "deepseek-chat"],
        });

        const draftFromSnapshot = createInitialProviderModelsDraft(PROVIDER_AUTO, {
            providerId: PROVIDER_AUTO.providerId,
            providerName: PROVIDER_AUTO.name,
            imageEnabled: true,
            textEnabled: false,
            enabledImageModels: ["auto", "gpt-image-1", "GPT-IMAGE-1", "  "],
            enabledTextModels: null,
            discoveredImageModels: [],
            discoveredTextModels: [],
            totalDiscovered: 0,
            fetchOk: false,
            fetchError: "upstream timeout",
        });
        assert.deepEqual(draftFromSnapshot, {
            imageEnabled: true,
            textEnabled: false,
            enabledImageModels: ["gpt-image-1"],
            enabledTextModels: null,
        });
    });

    test("toggleProviderModelSelection 在自动发现模式下点击模型自动切入精选白名单", () => {
        const discovered = ["gpt-4.1-mini", "claude-sonnet-4-5", "deepseek-chat"];
        // 自动发现（null）下取消一个模型 -> 切入白名单并保留其余模型
        const afterUncheck = toggleProviderModelSelection(null, "claude-sonnet-4-5", discovered);
        assert.deepEqual(afterUncheck, ["gpt-4.1-mini", "deepseek-chat"]);

        // 白名单下再次勾选 -> 加回白名单
        const afterRecheck = toggleProviderModelSelection(afterUncheck, "claude-sonnet-4-5", discovered);
        assert.deepEqual(afterRecheck, ["gpt-4.1-mini", "deepseek-chat", "claude-sonnet-4-5"]);

        // 大小写不敏感移除
        const afterCaseRemove = toggleProviderModelSelection(afterRecheck, "GPT-4.1-MINI", discovered);
        assert.deepEqual(afterCaseRemove, ["deepseek-chat", "claude-sonnet-4-5"]);
    });

    test("validateCustomModelId 校验非空、控制字符、长度、保留字 auto 与去重", () => {
        const existing = ["gpt-4.1-mini", "deepseek-chat"];
        assert.equal(validateCustomModelId("   ", existing).ok, false);
        assert.equal(validateCustomModelId("bad\nmodel", existing).ok, false);
        assert.equal(validateCustomModelId("a".repeat(201), existing).ok, false);
        assert.equal(validateCustomModelId("auto", existing).ok, false);
        assert.equal(validateCustomModelId("AUTO", existing).ok, false);
        assert.equal(validateCustomModelId("GPT-4.1-MINI", existing).ok, false);
        assert.deepEqual(validateCustomModelId("  my-custom-model  ", existing), {
            ok: true,
            id: "my-custom-model",
        });
    });

    test("addCustomProviderModel 与 selectAllVisibleProviderModels 正确处理置顶勾选与批量全选", () => {
        assert.deepEqual(addCustomProviderModel(null, "custom-v1", ["gpt-image-1"]), ["custom-v1", "gpt-image-1"]);
        assert.deepEqual(addCustomProviderModel(["gpt-image-1"], "custom-v1", ["gpt-image-1"]), [
            "custom-v1",
            "gpt-image-1",
        ]);
        assert.deepEqual(selectAllVisibleProviderModels(["m-a"], ["m-b", "m-c"]), ["m-a", "m-b", "m-c"]);
        assert.deepEqual(selectAllVisibleProviderModels(null, ["m-b", "m-c"]), ["m-b", "m-c"]);
    });

    test("buildProviderModelDisplayList 将手填自定义模型置顶标记「自定义」，并支持搜索与仅看已启用筛选", () => {
        const list = buildProviderModelDisplayList({
            discovered: [
                { id: "auto", isAuto: true },
                { id: "gpt-image-1", declaredCapabilities: { generate: true, markup: true } },
                { id: "flux-pro", declaredCapabilities: { generate: true } },
            ],
            enabledWhitelist: ["saved-custom", "gpt-image-1"],
            sessionCustomIds: ["new-custom"],
            searchQuery: "",
            onlyEnabled: false,
        });
        assert.deepEqual(
            list.map((item) => ({ id: item.id, isCustom: item.isCustom, checked: item.checked })),
            [
                { id: "new-custom", isCustom: true, checked: false },
                { id: "saved-custom", isCustom: true, checked: true },
                { id: "gpt-image-1", isCustom: false, checked: true },
                { id: "flux-pro", isCustom: false, checked: false },
            ],
        );
        assert.equal(list[2]?.hasMarkup, true);

        const onlyEnabledList = buildProviderModelDisplayList({
            discovered: [
                { id: "gpt-image-1" },
                { id: "flux-pro" },
            ],
            enabledWhitelist: ["gpt-image-1"],
            sessionCustomIds: [],
            searchQuery: "",
            onlyEnabled: true,
        });
        assert.deepEqual(onlyEnabledList.map((item) => item.id), ["gpt-image-1"]);

        const searchedList = buildProviderModelDisplayList({
            discovered: [
                { id: "gpt-4.1-mini" },
                { id: "claude-sonnet-4-5" },
            ],
            enabledWhitelist: null,
            sessionCustomIds: [],
            searchQuery: "claude",
            onlyEnabled: false,
        });
        assert.deepEqual(searchedList.map((item) => item.id), ["claude-sonnet-4-5"]);
        assert.equal(searchedList[0]?.checked, true);
    });

    test("formatProviderModelsTabBadge 与 formatProviderModelsSummary 准确输出各状态文案", () => {
        assert.equal(formatProviderModelsTabBadge(false, null), "已关闭");
        assert.equal(formatProviderModelsTabBadge(true, null), "自动");
        assert.equal(formatProviderModelsTabBadge(true, ["a", "b"]), "已选 2");

        assert.equal(
            formatProviderModelsSummary({
                imageEnabled: true,
                textEnabled: true,
                enabledImageModels: ["gpt-image-1"],
                enabledTextModels: null,
            }),
            "生图：精选 1 个 · 文本：自动",
        );
        assert.equal(
            formatProviderModelsSummary({
                imageEnabled: false,
                textEnabled: false,
                enabledImageModels: null,
                enabledTextModels: null,
            }),
            "生图：已关闭 · 文本：已关闭",
        );
    });
});

describe("画布缓存失效与空态引导", () => {
    test("invalidateCachedLingshuImageModels 可安全执行不抛错", () => {
        assert.doesNotThrow(() => invalidateCachedLingshuImageModels());
        assert.doesNotThrow(() => resetCachedLingshuModelsForTest());
    });

    test("CanvasLingshuTextModelSelect 在无可用文本模型时提示「未启用可用文本模型，点击前往设置」", () => {
        const emptyGroupsHtml = renderToStaticMarkup(
            <CanvasLingshuTextModelSelect
                value={null}
                groups={[]}
                loading={false}
                theme={canvasThemes.dark}
                onChange={() => {}}
                onRefresh={() => {}}
            />,
        );
        assert.ok(emptyGroupsHtml.includes("lingshu-text-configure-providers-btn"));
        assert.ok(emptyGroupsHtml.includes("未启用可用文本模型，点击前往设置"));
        assert.ok(emptyGroupsHtml.includes("配置服务商"));

        const zeroModelsGroupHtml = renderToStaticMarkup(
            <CanvasLingshuTextModelSelect
                value={null}
                groups={[
                    {
                        providerId: "p1",
                        providerName: "白名单为空线路",
                        isActive: true,
                        ok: true,
                        models: [],
                    },
                ]}
                loading={false}
                theme={canvasThemes.dark}
                onChange={() => {}}
                onRefresh={() => {}}
            />,
        );
        assert.ok(zeroModelsGroupHtml.includes("lingshu-text-configure-providers-btn"));
        assert.ok(zeroModelsGroupHtml.includes("未启用可用文本模型，点击前往设置"));
    });
});

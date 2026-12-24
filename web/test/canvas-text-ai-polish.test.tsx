import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
    CanvasLingshuTextModelSelect,
    resolveSelectedLingshuTextModel,
} from "@/components/canvas/canvas-lingshu-text-model-select";
import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
import { TEXT_QUICK_POLISH_PILLS } from "@/components/canvas/canvas-node-prompt-sections";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    buildPolishChildTitle,
    executeLingshuTextPolish,
    findTextPolishChildPosition,
} from "@/pages/canvas/canvas-text-generation-executor";
import {
    fetchLingshuTextModels,
    streamLingshuTextPolish,
    type LingshuTextModelGroup,
} from "@/services/api/lingshu";
import { apiClient, ApiError } from "@/services/api/request";
import { defaultConfig } from "@/stores/use-config-store";
import {
    normalizeCreationComposerPreferences,
    useCreationPreferencesStore,
} from "@/stores/use-creation-preferences-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const sampleGroups: LingshuTextModelGroup[] = [
    {
        providerId: "provider-a",
        providerName: "主服务商",
        isActive: true,
        ok: true,
        models: [
            { id: "gpt-4.1-mini", label: "gpt-4.1-mini" },
            { id: "gemini-2.5-flash", label: "gemini-2.5-flash" },
        ],
    },
    {
        providerId: "provider-b",
        providerName: "纯文本中转站",
        isActive: false,
        ok: true,
        models: [{ id: "deepseek-chat", label: "deepseek-chat" }],
    },
    {
        providerId: "provider-c",
        providerName: "异常服务商",
        isActive: false,
        ok: false,
        models: [],
        error: "连接超时",
    },
];

function makeTextNode(id: string, overrides: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Text,
        title: "文本节点 1",
        position: { x: 100, y: 200 },
        width: 280,
        height: 160,
        metadata: {
            content: "",
            prompt: "",
            composerContent: "",
            status: "idle",
        },
        ...overrides,
    };
}

function makeSseResponse(chunks: string[], status = 200): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
        },
    });
    return new Response(stream, {
        status,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    });
}

describe("Stage 3: Lingshu text models API & SSE polish streaming", () => {
    test("fetchLingshuTextModels queries /workspace/lingshu/text-models with optional providerId", async () => {
        const originalRequest = apiClient.request;
        let capturedConfig: Record<string, unknown> | undefined;
        apiClient.request = (async (config: Record<string, unknown>) => {
            capturedConfig = config;
            return {
                status: 200,
                data: {
                    code: 0,
                    msg: "ok",
                    data: {
                        activeProviderId: "provider-a",
                        groups: sampleGroups,
                    },
                },
            };
        }) as typeof apiClient.request;

        try {
            const res = await fetchLingshuTextModels("provider-b");
            expect(capturedConfig?.url).toBe("/workspace/lingshu/text-models");
            expect(capturedConfig?.params).toEqual({ providerId: "provider-b" });
            expect(res.activeProviderId).toBe("provider-a");
            expect(res.groups).toHaveLength(3);
        } finally {
            apiClient.request = originalRequest;
        }
    });

    test("streamLingshuTextPolish parses delta + done SSE events and calls onDelta", async () => {
        const deltas: Array<{ delta: string; accumulated: string }> = [];
        const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
            const parsedBody = JSON.parse(String(init?.body || "{}"));
            expect(parsedBody).toEqual({
                providerId: "provider-b",
                model: "deepseek-chat",
                mode: "polish",
                currentText: "一只橘猫",
                instruction: "转英文",
            });
            return makeSseResponse([
                'event: delta\ndata: {"text":"An orange "}\n\n',
                'event: delta\ndata: {"text":"tabby cat"}\n\n',
                'event: done\ndata: {"text":"An orange tabby cat","model":"deepseek-chat","providerId":"provider-b","usage":{"promptTokens":10,"completionTokens":5,"totalTokens":15}}\n\n',
            ]);
        }) as typeof fetch;

        const result = await streamLingshuTextPolish(
            {
                providerId: "provider-b",
                model: "deepseek-chat",
                currentText: "一只橘猫",
                instruction: "转英文",
            },
            {
                fetchImpl: mockFetch,
                onDelta: (delta, accumulated) => deltas.push({ delta, accumulated }),
            },
        );

        expect(deltas).toEqual([
            { delta: "An orange ", accumulated: "An orange " },
            { delta: "tabby cat", accumulated: "An orange tabby cat" },
        ]);
        expect(result.text).toBe("An orange tabby cat");
        expect(result.usage?.totalTokens).toBe(15);
    });

    test("streamLingshuTextPolish surfaces SSE error event and HTTP 409 pre-stream error", async () => {
        const errorSseFetch = (async () =>
            makeSseResponse(['event: error\ndata: {"code":"upstream_error","message":"上游限流","httpStatus":429}\n\n'])) as typeof fetch;

        await expect(
            streamLingshuTextPolish(
                { model: "gpt-4.1-mini", instruction: "润色" },
                { fetchImpl: errorSseFetch },
            ),
        ).rejects.toThrow("上游限流");

        const http409Fetch = (async () =>
            new Response(JSON.stringify({ code: 409, msg: "lingshu-providers.json 损坏" }), {
                status: 409,
                headers: { "Content-Type": "application/json" },
            })) as typeof fetch;

        try {
            await streamLingshuTextPolish(
                { model: "gpt-4.1-mini", instruction: "润色" },
                { fetchImpl: http409Fetch },
            );
            expect.unreachable("should have thrown ApiError");
        } catch (err) {
            expect(err).toBeInstanceOf(ApiError);
            expect((err as ApiError).status).toBe(409);
            expect((err as ApiError).message).toBe("lingshu-providers.json 损坏");
        }
    });
});

describe("Stage 3: text model preference, resolution & prompt panel UI", () => {
    test("preferences store persists textProviderId + textModel without secrets", () => {
        useCreationPreferencesStore.getState().rememberTextModel({
            textProviderId: "provider-b",
            textModel: "deepseek-chat",
        });
        const prefs = useCreationPreferencesStore.getState().preferences;
        expect(prefs.textProviderId).toBe("provider-b");
        expect(prefs.textModel).toBe("deepseek-chat");

        const normalized = normalizeCreationComposerPreferences({
            textProviderId: "provider-b",
            textModel: "deepseek-chat",
            apiKey: "sk-should-not-exist",
        });
        expect(normalized.textProviderId).toBe("provider-b");
        expect(normalized.textModel).toBe("deepseek-chat");
        expect("apiKey" in normalized).toBe(false);
    });

    test("resolveSelectedLingshuTextModel prioritizes node -> saved -> active -> first ok", () => {
        expect(
            resolveSelectedLingshuTextModel(
                sampleGroups,
                "provider-a",
                { providerId: "provider-b", model: "deepseek-chat" },
                { providerId: "provider-a", model: "gemini-2.5-flash" },
            ),
        ).toEqual({ providerId: "provider-b", model: "deepseek-chat" });

        expect(
            resolveSelectedLingshuTextModel(
                sampleGroups,
                "provider-a",
                { providerId: "provider-c", model: "bad" },
                { providerId: "provider-a", model: "gemini-2.5-flash" },
            ),
        ).toEqual({ providerId: "provider-a", model: "gemini-2.5-flash" });

        expect(resolveSelectedLingshuTextModel(sampleGroups, "provider-a", null, null)).toEqual({
            providerId: "provider-a",
            model: "gpt-4.1-mini",
        });

        expect(resolveSelectedLingshuTextModel([sampleGroups[2]!], "provider-c", null, null)).toBeNull();
    });

    test("CanvasLingshuTextModelSelect shows 配置服务商 when no providers exist", () => {
        const html = renderToStaticMarkup(
            createElement(CanvasLingshuTextModelSelect, {
                value: null,
                groups: [],
                loading: false,
                theme: canvasThemes.dark,
                onChange: () => {},
                onRefresh: () => {},
            }),
        );
        expect(html).toContain("配置服务商");
        expect(html).toContain("lingshu-text-configure-providers-btn");
    });

    test("text mode prompt panel omits 1--15 count input, renders 3 quick polish pills and text model select", () => {
        const node = makeTextNode("text-1", {
            metadata: { content: "一只橘猫坐在窗台", prompt: "转英文", composerContent: "转英文", status: "success" },
        });
        const html = renderToStaticMarkup(
            createElement(
                QueryClientProvider,
                { client: new QueryClient() },
                createElement(CanvasNodePromptPanel, {
                    config: defaultConfig,
                    projectId: "proj-stage3",
                    node,
                    textModelGroupsOverride: sampleGroups,
                    textActiveProviderIdOverride: "provider-a",
                    isRunning: false,
                    onPromptChange: () => {},
                    onConfigChange: () => {},
                    onGenerate: () => {},
                }),
            ),
        );

        expect(html).not.toContain("文本生成份数");
        expect(html).toContain("lingshu-text-model-select-trigger");
        for (const pill of TEXT_QUICK_POLISH_PILLS) {
            expect(html).toContain(pill.label);
        }
        const submitMatch = html.match(/<button[^>]*canvas-node-composer-submit[^>]*>/);
        expect(submitMatch).not.toBeNull();
        expect(submitMatch![0]).not.toContain("disabled");
    });

    test("text mode prompt panel disables submit when no text model is available and shows stop button while running", () => {
        const node = makeTextNode("text-1", {
            metadata: { content: "一只橘猫", prompt: "润色一下", composerContent: "润色一下", status: "success" },
        });
        const noModelHtml = renderToStaticMarkup(
            createElement(
                QueryClientProvider,
                { client: new QueryClient() },
                createElement(CanvasNodePromptPanel, {
                    config: defaultConfig,
                    projectId: "proj-stage3",
                    node,
                    textModelGroupsOverride: [],
                    isRunning: false,
                    onPromptChange: () => {},
                    onConfigChange: () => {},
                    onGenerate: () => {},
                }),
            ),
        );
        const disabledSubmit = noModelHtml.match(/<button[^>]*canvas-node-composer-submit[^>]*>/);
        expect(disabledSubmit?.[0]).toContain("disabled");
        expect(noModelHtml).toContain("配置服务商");

        const runningHtml = renderToStaticMarkup(
            createElement(
                QueryClientProvider,
                { client: new QueryClient() },
                createElement(CanvasNodePromptPanel, {
                    config: defaultConfig,
                    projectId: "proj-stage3",
                    node,
                    textModelGroupsOverride: sampleGroups,
                    textActiveProviderIdOverride: "provider-a",
                    isRunning: true,
                    onPromptChange: () => {},
                    onConfigChange: () => {},
                    onGenerate: () => {},
                    onCancel: () => {},
                }),
            ),
        );
        expect(runningHtml).toContain("停止生成");
        const stopMatch = runningHtml.match(/<button[^>]*canvas-node-composer-submit[^>]*>/);
        expect(stopMatch?.[0]).not.toContain("disabled");
    });
});

describe("Stage 3: executeLingshuTextPolish in-place vs child node streaming", () => {
    test("empty text node streams directly in-place without creating a child node", async () => {
        const source = makeTextNode("text-empty", {
            metadata: { content: "", prompt: "", status: "idle" },
        });
        const nodesRef = { current: [source] };
        const connectionsRef = { current: [] as CanvasConnection[] };
        const setNodes = (updater: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => {
            nodesRef.current = typeof updater === "function" ? updater(nodesRef.current) : updater;
        };
        const setConnections = (updater: CanvasConnection[] | ((prev: CanvasConnection[]) => CanvasConnection[])) => {
            connectionsRef.current = typeof updater === "function" ? updater(connectionsRef.current) : updater;
        };

        const seenStatuses: string[] = [];
        const result = await executeLingshuTextPolish({
            projectId: "",
            sourceNodeId: "text-empty",
            instruction: "写一个海边日落提示词",
            providerId: "provider-a",
            model: "gpt-4.1-mini",
            nodesRef,
            connectionsRef,
            setNodes,
            setConnections,
            startGenerationRequest: (_t, _o, _r, ctrl) => ctrl ?? new AbortController(),
            finishGenerationRequest: () => {},
            streamPolish: async (payload, opts) => {
                expect(payload.mode).toBe("generate");
                expect(payload.currentText).toBe("");
                seenStatuses.push(nodesRef.current[0]!.metadata?.status || "");
                opts?.onDelta?.("Golden sunset ", "Golden sunset ");
                expect(nodesRef.current[0]!.metadata?.content).toBe("Golden sunset ");
                opts?.onDelta?.("over the ocean", "Golden sunset over the ocean");
                return { text: "Golden sunset over the ocean", model: payload.model, providerId: payload.providerId };
            },
        });

        expect(result?.createdChild).toBe(false);
        expect(seenStatuses).toEqual(["loading"]);
        expect(nodesRef.current).toHaveLength(1);
        expect(connectionsRef.current).toHaveLength(0);
        expect(nodesRef.current[0]!.metadata?.status).toBe("success");
        expect(nodesRef.current[0]!.metadata?.content).toBe("Golden sunset over the ocean");
    });

    test("non-empty text node creates child node to the right, auto-connects, avoids overlap, and preserves source", async () => {
        const source = makeTextNode("text-src", {
            title: "镜头草稿",
            position: { x: 100, y: 200 },
            width: 280,
            height: 160,
            metadata: { content: "一只橘猫坐在窗台晒太阳", status: "success" },
        });
        const existingRight = makeTextNode("text-existing-right", {
            position: { x: 476, y: 200 },
            width: 280,
            height: 160,
            metadata: { content: "已有同列节点", status: "success" },
        });
        const nodesRef = { current: [source, existingRight] };
        const connectionsRef = { current: [] as CanvasConnection[] };
        const setNodes = (updater: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => {
            nodesRef.current = typeof updater === "function" ? updater(nodesRef.current) : updater;
        };
        const setConnections = (updater: CanvasConnection[] | ((prev: CanvasConnection[]) => CanvasConnection[])) => {
            connectionsRef.current = typeof updater === "function" ? updater(connectionsRef.current) : updater;
        };

        let seq = 0;
        const result = await executeLingshuTextPolish({
            projectId: "",
            sourceNodeId: "text-src",
            instruction: "转英文提示词",
            providerId: "provider-b",
            model: "deepseek-chat",
            titleSuffix: "转英文",
            nodesRef,
            connectionsRef,
            setNodes,
            setConnections,
            startGenerationRequest: (_t, _o, _r, ctrl) => ctrl ?? new AbortController(),
            finishGenerationRequest: () => {},
            createId: () => `gen-${++seq}`,
            streamPolish: async (payload, opts) => {
                expect(payload.mode).toBe("polish");
                expect(payload.currentText).toBe("一只橘猫坐在窗台晒太阳");
                opts?.onDelta?.("An orange cat ", "An orange cat ");
                opts?.onDelta?.("sunbathing on a windowsill", "An orange cat sunbathing on a windowsill");
                return {
                    text: "An orange cat sunbathing on a windowsill",
                    model: "deepseek-chat",
                    providerId: "provider-b",
                };
            },
        });

        expect(result?.createdChild).toBe(true);
        expect(nodesRef.current).toHaveLength(3);
        const untouchedSource = nodesRef.current.find((n) => n.id === "text-src")!;
        expect(untouchedSource.metadata?.content).toBe("一只橘猫坐在窗台晒太阳");
        expect(untouchedSource.metadata?.status).toBe("success");

        const child = nodesRef.current.find((n) => n.id === result!.targetNodeId)!;
        expect(child.title).toBe("镜头草稿 · 转英文");
        expect(child.position.x).toBe(100 + 280 + 96);
        expect(child.position.y).toBe(200 + 160 + 24);
        expect(child.metadata?.status).toBe("success");
        expect(child.metadata?.content).toBe("An orange cat sunbathing on a windowsill");

        expect(connectionsRef.current).toHaveLength(1);
        expect(connectionsRef.current[0]).toMatchObject({
            fromNodeId: "text-src",
            toNodeId: child.id,
        });
    });

    test("error or cancel marks child node error and never corrupts source node", async () => {
        const source = makeTextNode("text-src", {
            title: "原稿",
            metadata: { content: "重要原文内容", status: "success" },
        });
        const nodesRef = { current: [source] };
        const connectionsRef = { current: [] as CanvasConnection[] };
        const setNodes = (updater: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => {
            nodesRef.current = typeof updater === "function" ? updater(nodesRef.current) : updater;
        };
        const setConnections = (updater: CanvasConnection[] | ((prev: CanvasConnection[]) => CanvasConnection[])) => {
            connectionsRef.current = typeof updater === "function" ? updater(connectionsRef.current) : updater;
        };
        const errors: string[] = [];

        const result = await executeLingshuTextPolish({
            projectId: "",
            sourceNodeId: "text-src",
            instruction: "精简提炼",
            providerId: "provider-a",
            model: "gpt-4.1-mini",
            nodesRef,
            connectionsRef,
            setNodes,
            setConnections,
            startGenerationRequest: (_t, _o, _r, ctrl) => ctrl ?? new AbortController(),
            finishGenerationRequest: () => {},
            showError: (msg) => errors.push(msg),
            streamPolish: async () => {
                throw new Error("上游连接超时");
            },
        });

        expect(result).toBeNull();
        expect(errors).toEqual(["上游连接超时"]);
        const untouchedSource = nodesRef.current.find((n) => n.id === "text-src")!;
        expect(untouchedSource.metadata?.content).toBe("重要原文内容");
        expect(untouchedSource.metadata?.status).toBe("success");

        const child = nodesRef.current.find((n) => n.id !== "text-src")!;
        expect(child.title).toBe(buildPolishChildTitle("原稿"));
        expect(child.metadata?.status).toBe("error");
        expect(child.metadata?.errorDetails).toBe("上游连接超时");
    });

    test("findTextPolishChildPosition aligns right at +96px when clear", () => {
        const source = makeTextNode("src", { position: { x: 50, y: 80 }, width: 300, height: 150 });
        const pos = findTextPolishChildPosition([source], source, { width: 300, height: 150 });
        expect(pos).toEqual({ x: 50 + 300 + 96, y: 80 });
    });
});

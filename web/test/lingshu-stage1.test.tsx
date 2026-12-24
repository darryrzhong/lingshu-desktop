import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { CanvasNodeErrorContent } from "@/components/canvas/canvas-node-error-content";
import { CanvasNodeGenerationProgress } from "@/components/canvas/canvas-node-generation-progress";
import { LingshuTaskTraceSection, formatLingshuExportError, formatLingshuUsageSummary } from "@/components/canvas/lingshu-task-trace-section";
import { canvasThemes } from "@/lib/canvas-theme";
import { buildGenerationConfig, preferredMediaGeneratorMetadata } from "@/lib/canvas/canvas-generation-config";
import { canvasNodeFailureView } from "@/lib/canvas/canvas-node-failure-view";
import {
    formatLingshuSettingsSummary,
    LINGSHU_ASPECT_RATIOS,
    LINGSHU_AUTO_MODEL_OPTION,
    normalizeLingshuImageSettings,
    validateLingshuImageSettings,
    type LingshuModelOption,
} from "@/lib/lingshu-image-settings";
import {
    canReloadCanvasNodeResource,
    isNodeRegenerateBlocked,
    isRetrievableActive,
    isTaskActiveInPanel,
    lingshuUnknownTaskOutcome,
    readTaskOutcome,
} from "@/lib/task-outcome";
import {
    collectLingshuParentTaskId,
    resolveLingshuTaskSlots,
} from "@/pages/canvas/canvas-image-generation-executor";
import { buildLingshuCreateTaskInput, parseBackendGenerationResult } from "@/services/api/generation-task";
import {
    activateLingshuProvider,
    buildLingshuTaskTraceFromResult,
    buildLingshuTaskTraceFromShow,
    createLingshuProvider,
    deleteLingshuProvider,
    exportLingshuTask,
    getLingshuStatus,
    getLingshuTaskDetail,
    listLingshuModels,
    listLingshuProviders,
    parseLingshuTaskResult,
    revealLingshuProviderSecret,
    testLingshuProvider,
    toLingshuModelOptions,
    updateLingshuProvider,
    type LingshuModelsResponse,
    type LingshuTaskShowResponse,
} from "@/services/api/lingshu";
import { apiClient, ApiError } from "@/services/api/request";
import { isActiveGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const sampleModels: LingshuModelOption[] = [
    LINGSHU_AUTO_MODEL_OPTION,
    {
        id: "gpt-image-2.6-flare",
        label: "gpt-image-2.6-flare",
        qualities: ["auto", "low", "medium", "high", "xhigh", "max"],
        formats: ["png", "jpeg", "webp", "svg", "gif"],
        complexities: ["low", "medium", "high"],
        markup: true,
        maxImages: 4,
        maxInputs: 16,
    },
    {
        id: "gpt-image-2",
        label: "gpt-image-2",
        qualities: ["auto", "low", "medium", "high"],
        formats: ["png", "jpeg", "webp"],
        markup: false,
        maxImages: 4,
        maxInputs: 16,
    },
];

function makeLingshuConfig(overrides: Partial<AiConfig> = {}): AiConfig {
    return {
        ...defaultConfig,
        model: "auto",
        ...overrides,
    };
}

describe("Lingshu API 模型映射与任务追溯解析", () => {
    test("HTTP 封装路由、查询参数与请求体严格匹配后端服务商与任务契约", async () => {
        const calls: Array<{ method?: string; url?: string; data?: unknown; params?: unknown; timeout?: number }> = [];
        const originalRequest = apiClient.request.bind(apiClient);
        (apiClient as unknown as { request: (cfg: Record<string, unknown>) => Promise<unknown> }).request = async (cfg) => {
            calls.push({
                method: cfg.method as string | undefined,
                url: cfg.url as string | undefined,
                data: cfg.data,
                params: cfg.params,
                timeout: cfg.timeout as number | undefined,
            });
            return { status: 200, headers: {}, data: { code: 0, msg: "ok", data: { ok: true, models: [], outputs: [], providers: [] } } };
        };
        try {
            await getLingshuStatus();
            await listLingshuProviders();
            await createLingshuProvider({
                name: "麦糖主线路",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
                apiKey: "sk-create-123456",
            });
            await updateLingshuProvider("maitang", {
                name: "麦糖主线路（新）",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
            });
            await updateLingshuProvider("maitang", {
                name: "麦糖主线路（改密钥）",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
                apiKey: "sk-updated-999999",
            });
            await activateLingshuProvider("maitang");
            await revealLingshuProviderSecret("maitang");
            await testLingshuProvider({
                providerId: "maitang",
                adapter: "openai",
                baseUrl: "https://api.example.invalid/v1",
            });
            await deleteLingshuProvider("maitang");
            await listLingshuModels({ providerId: "maitang", timeout: "30s" });
            await getLingshuTaskDetail("task-xyz");
            await exportLingshuTask("task-xyz", 2, "/tmp/exports");
            await exportLingshuTask("task-xyz", undefined, "/tmp/exports-all");
        } finally {
            apiClient.request = originalRequest;
        }
        expect(calls.map((c) => `${c.method?.toUpperCase()} ${c.url}`)).toEqual([
            "GET /workspace/lingshu/status",
            "GET /workspace/lingshu/providers",
            "POST /workspace/lingshu/providers",
            "PUT /workspace/lingshu/providers/maitang",
            "PUT /workspace/lingshu/providers/maitang",
            "POST /workspace/lingshu/providers/maitang/activate",
            "GET /workspace/lingshu/providers/maitang/secret",
            "POST /workspace/lingshu/providers/test",
            "DELETE /workspace/lingshu/providers/maitang",
            "GET /workspace/lingshu/models",
            "GET /workspace/lingshu/tasks/task-xyz",
            "POST /workspace/lingshu/tasks/task-xyz/export",
            "POST /workspace/lingshu/tasks/task-xyz/export",
        ]);
        expect(calls[2]?.data).toEqual({
            name: "麦糖主线路",
            adapter: "openai",
            baseUrl: "https://api.example.invalid/v1",
            apiKey: "sk-create-123456",
        });
        expect(calls[3]?.data).toEqual({
            name: "麦糖主线路（新）",
            adapter: "openai",
            baseUrl: "https://api.example.invalid/v1",
        });
        expect("apiKey" in (calls[3]?.data as Record<string, unknown>)).toBe(false);
        expect(calls[4]?.data).toEqual({
            name: "麦糖主线路（改密钥）",
            adapter: "openai",
            baseUrl: "https://api.example.invalid/v1",
            apiKey: "sk-updated-999999",
        });
        expect(calls[7]?.data).toEqual({
            providerId: "maitang",
            adapter: "openai",
            baseUrl: "https://api.example.invalid/v1",
        });
        expect(calls[9]?.params).toEqual({ providerId: "maitang", timeout: "30s" });
        expect(calls[11]?.data).toEqual({ targetDir: "/tmp/exports", index: 2 });
        expect(calls[12]?.data).toEqual({ targetDir: "/tmp/exports-all" });
    });

    test("toLingshuModelOptions 始终将 auto 置于首位，过滤非生图模型并按主力型号排序", () => {
        const response: LingshuModelsResponse = {
            schemaVersion: 1,
            providerId: "maitang",
            defaultModel: "auto",
            models: [
                {
                    id: "codex-auto-review",
                    isAuto: false,
                    verification: "not_verified",
                },
                {
                    id: "gpt-4o-audio-preview",
                    isAuto: false,
                    verification: "not_verified",
                    declaredCapabilities: {
                        generate: false,
                        edit: false,
                    },
                },
                {
                    id: "gpt-5.4",
                    isAuto: false,
                    verification: "not_verified",
                },
                {
                    id: "gpt-image-2",
                    isAuto: false,
                    verification: "not_verified",
                    declaredCapabilities: {
                        generate: true,
                        edit: true,
                        qualities: ["auto", "low", "medium", "high"],
                        formats: ["png", "jpeg", "webp"],
                        markup: false,
                        maxImages: 4,
                        maxInputs: 16,
                    },
                },
                {
                    id: "gpt-image-2.6-flare",
                    isAuto: false,
                    verification: "not_verified",
                    declaredCapabilities: {
                        generate: true,
                        edit: true,
                        qualities: ["auto", "low", "medium", "high", "xhigh", "max"],
                        formats: ["png", "jpeg", "webp", "svg", "gif"],
                        complexities: ["low", "medium", "high"],
                        markup: true,
                        maxImages: 4,
                        maxInputs: 16,
                    },
                },
                {
                    id: "auto",
                    label: "Auto 自动选模",
                    isAuto: true,
                    verification: "auto_router",
                },
            ],
        };
        const options = toLingshuModelOptions(response);
        expect(options.map((item) => item.id)).toEqual(["auto", "gpt-image-2.6-flare", "gpt-image-2"]);
        expect(options[0]?.isAuto).toBe(true);
        expect(options[1]?.qualities).toContain("xhigh");
        expect(options[1]?.formats).toContain("gif");
        expect(options[1]?.markup).toBe(true);
    });

    test("parseLingshuTaskResult 与 buildLingshuTaskTraceFromShow 完整提取追溯字段", () => {
        const show: LingshuTaskShowResponse = {
            schemaVersion: 1,
            command: "tasks show",
            status: "succeeded",
            taskId: "task-abc123",
            notice: "proxy returned jpeg",
            task: {
                taskId: "task-abc123",
                operation: "generate",
                status: "succeeded",
                providerId: "maitang",
                requestModel: "gpt-image-2.6-flare",
                responseModel: "gpt-image-2.6-flare",
                mainResponseModel: "gpt-6.1-sol",
                modelSelection: {
                    status: "succeeded",
                    scene: "text_to_image",
                    model: "gpt-image-2.6-flare",
                    mainModel: "gpt-6.1-sol",
                },
                usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
                imageToolUsage: { inputTokens: 50, outputTokens: 200, totalTokens: 250 },
                attempts: [
                    {
                        index: 1,
                        status: "succeeded",
                        completionBasis: "decoded_image_within_5_percent_aspect_ratio",
                        revisedPrompts: ["A sunlit origami bird, 9:16 portrait."],
                        diagnostics: [{ code: "stream_eof", message: "ended after image", requestId: "req-9" }],
                    },
                ],
            },
        };
        const trace = buildLingshuTaskTraceFromShow(show);
        expect(trace.taskId).toBe("task-abc123");
        expect(trace.modelSelection?.scene).toBe("text_to_image");
        expect(trace.modelSelection?.model).toBe("gpt-image-2.6-flare");
        expect(trace.revisedPrompts).toEqual(["A sunlit origami bird, 9:16 portrait."]);
        expect(trace.completionBasis).toEqual(["decoded_image_within_5_percent_aspect_ratio"]);
        expect(trace.diagnostics?.[0]?.code).toBe("stream_eof");
        expect(formatLingshuUsageSummary(trace.usage)).toBe("输入 120 · 输出 30 · 总计 150");
        expect(formatLingshuUsageSummary(trace.imageToolUsage)).toBe("输入 50 · 输出 200 · 总计 250");
    });

    test("formatLingshuExportError 识别 HTTP 409 与 already exists 拒绝覆盖语义", () => {
        const err409 = new ApiError("destination file already exists", { status: 409 });
        expect(formatLingshuExportError(err409)).toContain("导出已拒绝");
        expect(formatLingshuExportError(err409)).toContain("不覆盖已有文件");
        const errStorage = new Error("export failed without replacement: already exists");
        expect(formatLingshuExportError(errStorage)).toContain("不覆盖已有文件");
    });
});

describe("Lingshu ImageSettingsPanel 与参数校验", () => {
    test("默认 Responses 模式展示 11 组预设比例、1K/2K/4K、Auto、xhigh/max，不含 Seedream/Midjourney/透明背景/像素输入", () => {
        const html = renderToStaticMarkup(
            <ImageSettingsPanel
                config={makeLingshuConfig()}
                models={sampleModels}
                theme={canvasThemes.dark}
                onConfigChange={() => {}}
            />,
        );
        expect(html).toContain('data-testid="lingshu-model-select"');
        expect(html).toContain('data-testid="lingshu-advanced-settings"');
        expect(html).not.toContain('open="" data-testid="lingshu-advanced-settings"');
        expect(html).toContain("Responses（默认）");
        expect(html).toContain("Images");
        expect(html).toContain("Auto 自动选模（默认）");
        expect(html).toContain("gpt-image-2.6-flare");
        for (const ratio of LINGSHU_ASPECT_RATIOS) expect(html).toContain(ratio);
        for (const tier of ["1K", "2K", "4K"]) expect(html).toContain(tier);
        for (const q of ["auto", "low", "medium", "high", "xhigh", "max"]) expect(html).toContain(q);
        for (const pm of ["original（默认）", "faithful", "creative"]) expect(html).toContain(pm);
        expect(html).toContain("受代理服务已知限制");
        // Responses 模式下 GIF 不可直接启用
        expect(html).not.toContain('aria-label="GIF 帧数"');
        // 已彻底移除旧 BeefTV 控件
        expect(html).not.toContain("透明背景");
        expect(html).not.toContain("自定义比例 / 尺寸");
        expect(html).not.toContain("关联组图上限");
        expect(html).not.toContain("Seedream");
        expect(html).not.toContain("Midjourney");
    });

    test("buildGenerationConfig 与 preferredMediaGeneratorMetadata 完整保留灵枢 xhigh/max 质量与 4:5/5:4/9:21 比例", () => {
        const baseConfig = makeLingshuConfig({ channels: [] });
        for (const model of ["auto", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst"]) {
            for (const quality of ["xhigh", "max"]) {
                const node: CanvasNodeData = {
                    id: `node-${model}-${quality}`,
                    type: CanvasNodeType.Image,
                    title: "生图节点",
                    position: { x: 0, y: 0 },
                    width: 400,
                    height: 400,
                    metadata: { model, quality, size: "4:5", lingshuAspectRatio: "4:5", count: 2 },
                };
                const built = buildGenerationConfig(baseConfig, node, "image");
                expect(built.quality).toBe(quality);
                expect(built.size).toBe("4:5");
                expect(built.lingshuAspectRatio).toBe("4:5");
                expect(built.count).toBe("2");
            }
        }
        // gpt-image-2 不支持 xhigh/max，仍自动回退 high
        const img2Node: CanvasNodeData = {
            id: "node-img2",
            type: CanvasNodeType.Image,
            title: "生图节点",
            position: { x: 0, y: 0 },
            width: 400,
            height: 400,
            metadata: { model: "gpt-image-2", quality: "xhigh" },
        };
        expect(buildGenerationConfig(baseConfig, img2Node, "image").quality).toBe("high");

        const prefMeta = preferredMediaGeneratorMetadata(baseConfig, "image", {
            model: "auto",
            quality: "max",
            size: "9:21",
        });
        expect(prefMeta.quality).toBe("max");
        expect(prefMeta.size).toBe("9:21");
    });

    test("gpt-image-2 自动隐藏 xhigh/max 并将不兼容质量回退为 high", () => {
        const normalized = normalizeLingshuImageSettings(
            makeLingshuConfig({ model: "gpt-image-2", quality: "xhigh" }),
            { models: sampleModels },
        );
        expect(normalized.allowedQualities).toEqual(["auto", "low", "medium", "high"]);
        expect(normalized.quality).toBe("high");
        const html = renderToStaticMarkup(
            <ImageSettingsPanel
                config={makeLingshuConfig({ model: "gpt-image-2", quality: "xhigh" })}
                models={sampleModels}
                theme={canvasThemes.dark}
                onConfigChange={() => {}}
            />,
        );
        expect(html).not.toContain(">xhigh<");
        expect(html).not.toContain(">max<");
    });

    test("GIF 仅在 apiMode=images 且非编辑模式下开放，锁定 resolution=auto 并渲染帧参数", () => {
        // Responses 模式或编辑模式都强制回退为 jpeg，且 resolution 不锁定 auto
        const inResponses = normalizeLingshuImageSettings(
            makeLingshuConfig({ lingshuApiMode: "responses", outputFormat: "gif" }),
            { isEditMode: false, models: sampleModels },
        );
        expect(inResponses.gifAllowed).toBe(false);
        expect(inResponses.outputFormat).toBe("jpeg");
        expect(inResponses.resolution).toBe("2K");

        const inEdit = normalizeLingshuImageSettings(
            makeLingshuConfig({ lingshuApiMode: "images", outputFormat: "gif" }),
            { isEditMode: true, models: sampleModels },
        );
        expect(inEdit.gifAllowed).toBe(false);
        expect(inEdit.outputFormat).toBe("jpeg");
        expect(inEdit.resolutionLockedAuto).toBe(false);

        // Images + 非编辑模式允许 GIF，自动锁定 resolution=auto
        const validGif = normalizeLingshuImageSettings(
            makeLingshuConfig({
                lingshuApiMode: "images",
                outputFormat: "gif",
                lingshuResolution: "4K",
                lingshuFrameCount: 12,
                lingshuFrameDurationMs: 155,
            }),
            { isEditMode: false, models: sampleModels },
        );
        expect(validGif.gifAllowed).toBe(true);
        expect(validGif.outputFormat).toBe("gif");
        expect(validGif.resolution).toBe("auto");
        expect(validGif.resolutionLockedAuto).toBe(true);
        expect(validGif.frameCount).toBe(12);
        expect(validGif.frameDurationMs).toBe(160); // 10ms 步长对齐
        expect(formatLingshuSettingsSummary(validGif)).toContain("auto");
        expect(formatLingshuSettingsSummary(validGif)).toContain("GIF");

        const gifHtml = renderToStaticMarkup(
            <ImageSettingsPanel
                config={makeLingshuConfig({ lingshuApiMode: "images", outputFormat: "gif", lingshuFrameCount: 10, lingshuFrameDurationMs: 200 })}
                isEditMode={false}
                models={sampleModels}
                theme={canvasThemes.dark}
                onConfigChange={() => {}}
            />,
        );
        expect(gifHtml).toContain('open="" data-testid="lingshu-advanced-settings"');
        expect(gifHtml).toContain("GIF 锁定 auto");
        expect(gifHtml).toContain('aria-label="GIF 帧数"');
        expect(gifHtml).toContain('aria-label="GIF 帧时长"');
    });

    test("SVG 仅允许 Images 非编辑生成且保持 1K/2K/4K 分辨率（绝不锁定 auto）", () => {
        const svgInEdit = normalizeLingshuImageSettings(
            makeLingshuConfig({ lingshuApiMode: "images", outputFormat: "svg" }),
            { isEditMode: true, models: sampleModels },
        );
        expect(svgInEdit.svgAllowed).toBe(false);
        expect(svgInEdit.outputFormat).toBe("jpeg");

        const svgInImages = normalizeLingshuImageSettings(
            makeLingshuConfig({ lingshuApiMode: "images", outputFormat: "svg", lingshuResolution: "2K" }),
            { isEditMode: false, models: sampleModels },
        );
        expect(svgInImages.svgAllowed).toBe(true);
        expect(svgInImages.outputFormat).toBe("svg");
        expect(svgInImages.resolution).toBe("2K");
        expect(svgInImages.resolutionLockedAuto).toBe(false);
        expect(validateLingshuImageSettings(svgInImages, { isEditMode: false })).toEqual([]);
    });
});

describe("Lingshu 执行器负载构造、parentTaskId、partial 与 unknown 语义", () => {
    test("buildLingshuCreateTaskInput 严格对齐契约 #6/#7：无像素 size、非 GIF 省略帧参数、空 complexity 省略、generate 省略 parentTaskId", () => {
        const genTask = buildLingshuCreateTaskInput({
            projectId: "proj-1",
            prompt: "画一只折纸飞鸟",
            config: makeLingshuConfig({
                model: "auto",
                lingshuApiMode: "responses",
                lingshuAspectRatio: "16:9",
                lingshuResolution: "2K",
                quality: "high",
                outputFormat: "jpeg",
                lingshuPromptMode: "faithful",
                lingshuComplexity: "",
                count: "2",
            }),
            referenceImages: [],
            parentTaskId: "task-should-not-leak-in-generate",
            metadata: { nodeId: "node-1" },
        });
        expect(genTask.provider).toBe("lingshu");
        expect(genTask.type).toBe("canvas_image");
        expect(genTask.operation).toBe("generate");
        const lingshu = (genTask.input as Record<string, any>).lingshu;
        expect(lingshu.apiMode).toBe("responses");
        expect(lingshu.aspectRatio).toBe("16:9");
        expect(lingshu.resolution).toBe("2K");
        expect(lingshu.n).toBe(2);
        expect(lingshu.outputFormat).toBe("jpeg");
        expect("size" in lingshu).toBe(false);
        expect("width" in lingshu).toBe(false);
        expect("height" in lingshu).toBe(false);
        expect("frameCount" in lingshu).toBe(false);
        expect("frameDurationMs" in lingshu).toBe(false);
        expect("complexity" in lingshu).toBe(false);
        expect("parentTaskId" in lingshu).toBe(false);

        // 编辑模式自动带 resourceId 与 parentTaskId
        const editTask = buildLingshuCreateTaskInput({
            projectId: "proj-1",
            prompt: "把背景改成夜晚",
            config: makeLingshuConfig({
                lingshuApiMode: "images",
                lingshuAspectRatio: "9:16",
                lingshuResolution: "2K",
                outputFormat: "gif", // 编辑模式下自动回退 jpeg
                lingshuComplexity: "high",
            }),
            referenceImages: [{ storageKey: "resource:res-100", url: "/api/resources/res-100/file" }],
            parentTaskId: "task-parent-001",
            metadata: { nodeId: "node-2" },
        });
        expect(editTask.operation).toBe("edit");
        const editLingshu = (editTask.input as Record<string, any>).lingshu;
        expect(editLingshu.outputFormat).toBe("jpeg");
        expect(editLingshu.complexity).toBe("high");
        expect(editLingshu.parentTaskId).toBe("task-parent-001");
        expect((editTask.input as Record<string, any>).referenceImages).toEqual([
            { resourceId: "res-100", storageKey: "resource:res-100", url: "/api/resources/res-100/file" },
        ]);

        // GIF 生成发送 resolution=auto 与 frameCount/frameDurationMs
        const gifTask = buildLingshuCreateTaskInput({
            projectId: "proj-1",
            prompt: "霓虹闪烁像素猫",
            config: makeLingshuConfig({
                lingshuApiMode: "images",
                outputFormat: "gif",
                lingshuFrameCount: 8,
                lingshuFrameDurationMs: 150,
            }),
            referenceImages: [],
        });
        const gifLingshu = (gifTask.input as Record<string, any>).lingshu;
        expect(gifLingshu.outputFormat).toBe("gif");
        expect(gifLingshu.resolution).toBe("auto");
        expect(gifLingshu.frameCount).toBe(8);
        expect(gifLingshu.frameDurationMs).toBe(150);
    });

    test("collectLingshuParentTaskId 仅在有参考图时收集上游节点的 lingshuTaskId", () => {
        const upstreamNode: CanvasNodeData = {
            id: "img-parent",
            type: CanvasNodeType.Image,
            title: "上游图",
            position: { x: 0, y: 0 },
            width: 300,
            height: 400,
            metadata: { lingshuTaskId: "task-upstream-777" },
        };
        expect(collectLingshuParentTaskId([], [upstreamNode])).toBeUndefined();
        expect(collectLingshuParentTaskId([{ id: "img-parent" }], [upstreamNode])).toBe("task-upstream-777");
    });

    test("partial 任务交付已成功槽位并对剩余槽位输出诊断与 batch_stopped", () => {
        const partialTask: GenerationTask = {
            id: "bt-1",
            type: "canvas_image",
            provider: "lingshu",
            providerRequestId: "task-partial-01",
            status: "succeeded",
            stage: "部分成功（已交付 1/3 张）",
            errorCode: "lingshu_partial",
            error: "第 2 张响应无效，已停止后续槽位",
            prompt: "测试批量",
            attempts: 1,
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:01:00Z",
            outcome: { phase: "ready", regenerate: "allowed", reason: "partial_ready" },
            resultJson: JSON.stringify({
                provider: "lingshu",
                lingshuStatus: "partial",
                lingshuTaskId: "task-partial-01",
                images: [{ index: 1, resourceId: "res-1", storageKey: "resource:res-1", mimeType: "image/jpeg", width: 1152, height: 2048 }],
                failures: [
                    {
                        index: 2,
                        error: { code: "aspect_ratio_mismatch", message: "比例不符" },
                        receivedImage: { index: 2, path: "rejected/task-partial-01/02.png", format: "png", width: 1024, height: 1024 },
                    },
                ],
            }),
        };
        const parsed = parseBackendGenerationResult(partialTask);
        expect(parsed.images?.[0]?.storageKey).toBe("resource:res-1");
        const slots = resolveLingshuTaskSlots(partialTask, ["c1", "c2", "c3"]);
        expect(slots.isPartial).toBe(true);
        expect(slots.isUnknown).toBe(false);
        expect(slots.succeededTargetIds).toEqual(["c1"]);
        expect(slots.failedSlots.map((s) => s.targetId)).toEqual(["c2", "c3"]);
        expect(slots.failedSlots[0]?.message).toContain("rejected/task-partial-01/02.png");
        expect(slots.failedSlots[1]?.code).toBe("batch_stopped");
    });

    test("unknown 状态停止轮询、禁止自动/一键重试、渲染黄色警示卡片并提供「查看任务记录」", () => {
        const unknownTask: GenerationTask = {
            id: "bt-unknown",
            type: "canvas_image",
            provider: "lingshu",
            providerRequestId: "task-unknown-99",
            status: "unknown",
            stage: "待人工核对（结果未知）",
            errorCode: "lingshu_unknown",
            noAutoRetry: true,
            error: "远端请求可能已处理，但本地无法确认结果；严禁自动重试，请查看灵枢任务记录人工核对。",
            prompt: "测试未知态",
            attempts: 1,
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:01:00Z",
            outcome: lingshuUnknownTaskOutcome(),
            resultJson: JSON.stringify({
                provider: "lingshu",
                lingshuStatus: "unknown",
                lingshuTaskId: "task-unknown-99",
                noAutoRetry: true,
            }),
        };
        expect(isActiveGenerationTask(unknownTask)).toBe(false);
        expect(isTaskActiveInPanel(unknownTask)).toBe(false);
        const outcome = readTaskOutcome(unknownTask);
        expect(outcome?.reason).toBe("unknown_manual_review");
        expect(outcome?.regenerate).toBe("blocked");
        expect(isRetrievableActive(outcome, unknownTask.stage, unknownTask)).toBe(false);

        const unknownNode: CanvasNodeData = {
            id: "node-u",
            type: CanvasNodeType.Image,
            title: "未知态节点",
            position: { x: 0, y: 0 },
            width: 360,
            height: 480,
            metadata: {
                status: "error",
                taskId: "bt-unknown",
                taskStatus: "unknown",
                taskProvider: "lingshu",
                lingshuTaskId: "task-unknown-99",
                lingshuStatus: "unknown",
                lingshuNoAutoRetry: true,
                generationErrorCode: "lingshu_unknown",
                taskOutcome: lingshuUnknownTaskOutcome(),
                errorDetails: unknownTask.error,
            },
        };
        expect(isNodeRegenerateBlocked(unknownNode.metadata)).toBe(true);
        expect(canReloadCanvasNodeResource(unknownNode)).toBe(false);
        const view = canvasNodeFailureView(unknownNode);
        expect(view.retryBlocked).toBe(true);
        expect(view.needsRecovery).toBe(false);

        const html = renderToStaticMarkup(
            <CanvasNodeErrorContent
                node={unknownNode}
                theme={canvasThemes.dark}
                onRetry={() => {}}
                onReloadResource={() => {}}
                onOpenTaskDetails={() => {}}
            />,
        );
        expect(html).toContain("is-tone-warning");
        expect(html).toContain("查看任务记录");
        expect(html).not.toContain("重新生成");
        expect(html).not.toContain("继续取回");
    });

    test("exit 2 预检失败（lingshu_preflight + noAutoRetry=true）不误判为 unknown，允许用户修复参数后重新生成", () => {
        const preflightNode: CanvasNodeData = {
            id: "node-preflight",
            type: CanvasNodeType.Image,
            title: "预检失败节点",
            position: { x: 0, y: 0 },
            width: 360,
            height: 480,
            metadata: {
                status: "error",
                taskId: "bt-preflight",
                taskStatus: "failed",
                taskStage: "请求尚未提交",
                taskProvider: "lingshu",
                lingshuNoAutoRetry: true,
                generationErrorCode: "lingshu_preflight",
                taskErrorCode: "lingshu_preflight",
                taskOutcome: { phase: "failed", regenerate: "allowed", reason: "not_charged" },
                errorDetails: "服务商接口地址格式无效，请检查 Base URL",
            },
        };
        expect(isNodeRegenerateBlocked(preflightNode.metadata)).toBe(false);
        expect(canReloadCanvasNodeResource(preflightNode)).toBe(false);
        const view = canvasNodeFailureView(preflightNode);
        expect(view.retryBlocked).toBe(false);

        const html = renderToStaticMarkup(
            <CanvasNodeErrorContent
                node={preflightNode}
                theme={canvasThemes.dark}
                onRetry={() => {}}
                onReloadResource={() => {}}
                onOpenTaskDetails={() => {}}
            />,
        );
        expect(html).not.toContain("is-tone-warning");
        expect(html).not.toContain("查看任务记录");
        expect(html).toContain("重新生成");
    });

    test("CanvasNodeGenerationProgress 渲染灵枢 SSE 阶段标题（如正在自动选模 / 正在生成第 2/4 张）", () => {
        const runningNode: CanvasNodeData = {
            id: "node-run",
            type: CanvasNodeType.Image,
            title: "生图中",
            position: { x: 0, y: 0 },
            width: 320,
            height: 420,
            metadata: {
                status: "loading",
                taskId: "bt-run",
                taskProvider: "lingshu",
                taskStatus: "running",
                taskStage: "正在生成第 2/4 张",
                taskProgress: 55,
                taskCreatedAt: new Date().toISOString(),
            },
        };
        const html = renderToStaticMarkup(
            <CanvasNodeGenerationProgress node={runningNode} theme={canvasThemes.dark} />,
        );
        expect(html).toContain("正在生成第 2/4 张");
        expect(html).toContain("55%");
    });
});

describe("LingshuTaskTraceSection（灵枢任务追溯与原字节导出）", () => {
    test("完整渲染 task_id、自动选模场景->型号、三类模型、改写提示词、分项用量、成功依据、诊断与导出控件", () => {
        const rawPayload = JSON.stringify({
            provider: "lingshu",
            lingshuStatus: "succeeded",
            lingshuTaskId: "task-trace-001",
            requestModel: "gpt-image-2.6-flare",
            responseModel: "gpt-image-2.6-flare-resp",
            mainResponseModel: "gpt-6.1-sol",
            modelSelection: {
                status: "succeeded",
                scene: "style_reference",
                model: "gpt-image-2.6-flare",
            },
            revisedPrompts: ["Warm editorial poster in 9:16."],
            usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
            imageToolUsage: { inputTokens: 40, outputTokens: 160, totalTokens: 200 },
            attempts: [
                {
                    index: 1,
                    status: "succeeded",
                    completionBasis: "decoded_image_within_5_percent_aspect_ratio",
                    diagnostics: [{ code: "stream_warning", message: "minor trailing bytes", requestId: "req-42" }],
                },
            ],
            notice: "actual format jpeg",
        });
        const trace = buildLingshuTaskTraceFromResult(parseLingshuTaskResult(rawPayload));
        const node: CanvasNodeData = {
            id: "node-trace",
            type: CanvasNodeType.Image,
            title: "成品图",
            position: { x: 0, y: 0 },
            width: 320,
            height: 480,
            metadata: {
                lingshuTaskId: "task-trace-001",
                lingshuOutputIndex: 1,
                lingshuTrace: trace,
            },
        };
        const html = renderToStaticMarkup(
            <LingshuTaskTraceSection node={node} autoFetch={false} />,
        );
        expect(html).toContain("灵枢任务追溯");
        expect(html).toContain("task-trace-001");
        expect(html).toContain("style_reference -&gt; gpt-image-2.6-flare");
        expect(html).toContain("gpt-image-2.6-flare-resp");
        expect(html).toContain("gpt-6.1-sol");
        expect(html).toContain("Warm editorial poster in 9:16.");
        expect(html).toContain("输入 80 · 输出 20 · 总计 100");
        expect(html).toContain("输入 40 · 输出 160 · 总计 200");
        expect(html).toContain("decoded_image_within_5_percent_aspect_ratio");
        expect(html).toContain("stream_warning");
        expect(html).toContain("原字节导出");
    });
});

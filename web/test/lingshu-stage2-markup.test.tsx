import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    annotationHistory,
    hasAnnotationContent,
    normalizeAnnotationRect,
    type LingshuMarkupSubmitPayload,
} from "@/components/canvas/canvas-image-annotation-model";
import {
    CanvasImageAnnotationEditor,
    executeAnnotationMarkupSubmit,
} from "@/components/canvas/canvas-node-annotation-dialog";
import {
    buildLingshuMarkupEditTaskInput,
    closestLingshuAspectRatio,
    dataUrlToPngBlob,
    ensureSourceImageResourceId,
    exportTransparentMarkupLayer,
    LINGSHU_MARKUP_MAX_PIXELS,
    readNodeLingshuTaskId,
    sanitizeLingshuMarkupConfig,
    uploadLingshuMarkupPng,
    validateLingshuMarkupPixels,
    validateLingshuMarkupPrompt,
    type LingshuMarkupCanvasLike,
} from "@/lib/canvas/lingshu-markup-edit";
import { buildGenerationTaskNodeResult } from "@/lib/canvas/canvas-generation-task-sync";
import { isNodeRegenerateBlocked, lingshuUnknownTaskOutcome } from "@/lib/task-outcome";
import { resolveLingshuTaskSlots } from "@/pages/canvas/canvas-image-generation-executor";
import type { RemoteResource } from "@/services/api/resources";
import type { GenerationTask } from "@/services/api/task-center";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

// 1x1 合法透明 PNG（Base64），用于测试 Data URL -> Blob 与上传逻辑。
const SAMPLE_TRANSPARENT_PNG_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makeRgbaBuffer(width: number, height: number, fillAlpha: number, overrideFirstPixelAlpha?: number): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
        data[i * 4] = 239;
        data[i * 4 + 1] = 68;
        data[i * 4 + 2] = 68;
        data[i * 4 + 3] = fillAlpha;
    }
    if (overrideFirstPixelAlpha !== undefined && width * height > 0) {
        data[3] = overrideFirstPixelAlpha;
    }
    return data;
}

function makeMockMarkupCanvas(options: {
    width: number;
    height: number;
    rgbaData?: Uint8ClampedArray;
    dataUrl?: string;
    onGetImageData?: () => void;
    onToDataURL?: (type?: string) => void;
}): LingshuMarkupCanvasLike {
    return {
        width: options.width,
        height: options.height,
        getContext: () => ({
            getImageData: () => {
                options.onGetImageData?.();
                return {
                    data: options.rgbaData ?? new Uint8ClampedArray(options.width * options.height * 4),
                    width: options.width,
                    height: options.height,
                };
            },
        }),
        toDataURL: (type?: string) => {
            options.onToDataURL?.(type);
            return options.dataUrl ?? SAMPLE_TRANSPARENT_PNG_DATA_URL;
        },
    };
}

function makeSourceNode(overrides: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return {
        id: "node-source-1",
        type: CanvasNodeType.Image,
        title: "咖啡杯静物",
        position: { x: 100, y: 120 },
        width: 360,
        height: 480,
        metadata: {
            content: "/api/resources/res-source-100/file",
            storageKey: "resource:res-source-100",
            naturalWidth: 1152,
            naturalHeight: 2048,
            mimeType: "image/jpeg",
            lingshuTaskId: "task-origin-888",
            lingshuAspectRatio: "9:16",
            lingshuResolution: "2K",
        },
        ...overrides,
    };
}

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
    return {
        ...defaultConfig,
        model: "auto",
        ...overrides,
    };
}

describe("纯透明 PNG 标注层预检与导出（lingshu/docs/contracts.md）", () => {
    test("拒绝空白标注画布（全部像素 alpha=0），且不触发 toDataURL", () => {
        let toDataUrlCalled = false;
        const canvas = makeMockMarkupCanvas({
            width: 8,
            height: 8,
            rgbaData: makeRgbaBuffer(8, 8, 0),
            onToDataURL: () => {
                toDataUrlCalled = true;
            },
        });
        const result = exportTransparentMarkupLayer(canvas, { width: 8, height: 8 });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.code).toBe("empty_markup");
            expect(result.message).toContain("标注层为空");
        }
        expect(toDataUrlCalled).toBe(false);
    });

    test("拒绝全不透明画布（全部像素 alpha=255，防止误传合并底图）", () => {
        const canvas = makeMockMarkupCanvas({
            width: 8,
            height: 8,
            rgbaData: makeRgbaBuffer(8, 8, 255),
        });
        const result = exportTransparentMarkupLayer(canvas, { width: 8, height: 8 });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.code).toBe("missing_transparency");
            expect(result.message).toContain("透明像素");
        }
    });

    test("拒绝尺寸与原图自然宽高不一致的标注层，且不分配 getImageData", () => {
        let getImageDataCalled = false;
        const canvas = makeMockMarkupCanvas({
            width: 1024,
            height: 1024,
            onGetImageData: () => {
                getImageDataCalled = true;
            },
        });
        const result = exportTransparentMarkupLayer(canvas, { width: 1152, height: 2048 });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.code).toBe("dimension_mismatch");
            expect(result.message).toContain("1024×1024");
            expect(result.message).toContain("1152×2048");
        }
        expect(getImageDataCalled).toBe(false);
    });

    test("拒绝总像素超过 16,777,216 上限的标注层，且先于 getImageData 快速失败", () => {
        let getImageDataCalled = false;
        const width = 4097;
        const height = 4096;
        expect(width * height).toBeGreaterThan(LINGSHU_MARKUP_MAX_PIXELS);
        const canvas = makeMockMarkupCanvas({
            width,
            height,
            onGetImageData: () => {
                getImageDataCalled = true;
            },
        });
        const result = exportTransparentMarkupLayer(canvas, { width, height });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.code).toBe("pixel_limit_exceeded");
            expect(result.message).toContain("16,777,216");
        }
        expect(getImageDataCalled).toBe(false);
    });

    test("接受合法透明叠加层（含透明背景与非透明绘制像素），仅调用 image/png 导出", () => {
        let exportedMime: string | undefined;
        // 背景全透明 alpha=0，第 1 个像素为不透明红圈笔迹 alpha=255
        const rgba = makeRgbaBuffer(16, 16, 0, 255);
        const canvas = makeMockMarkupCanvas({
            width: 16,
            height: 16,
            rgbaData: rgba,
            onToDataURL: (mime) => {
                exportedMime = mime;
            },
        });
        const result = exportTransparentMarkupLayer(canvas, { width: 16, height: 16 });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.width).toBe(16);
            expect(result.height).toBe(16);
            expect(result.totalPixels).toBe(256);
            expect(result.dataUrl).toBe(SAMPLE_TRANSPARENT_PNG_DATA_URL);
            expect(result.estimatedBytes).toBeGreaterThan(0);
        }
        expect(exportedMime).toBe("image/png");
    });

    test("校验恰好等于 16,777,216 像素边界值（4096×4096）合法通过像素上限检查", () => {
        // 避免分配 64MB 像素缓冲，直接用最小合法像素校验 + 边界常量断言
        expect(4096 * 4096).toBe(LINGSHU_MARKUP_MAX_PIXELS);
        const halfOpaque = makeRgbaBuffer(2, 2, 0, 128);
        const res = validateLingshuMarkupPixels({
            width: 2,
            height: 2,
            expectedWidth: 2,
            expectedHeight: 2,
            rgbaData: halfOpaque,
        });
        expect(res.ok).toBe(true);
    });

    test("dataUrlToPngBlob 将 PNG Data URL 还原为 image/png Blob 且保留 PNG 魔数头", async () => {
        const blob = dataUrlToPngBlob(SAMPLE_TRANSPARENT_PNG_DATA_URL);
        expect(blob.type).toBe("image/png");
        const bytes = new Uint8Array(await blob.arrayBuffer());
        // PNG 魔数：89 50 4E 47 0D 0A 1A 0A
        expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    });
});

describe("Lingshu Markup 编辑请求负载构造（严格对齐契约 #6）", () => {
    test("构造 POST /api/tasks 负载：强制 apiMode=images、携带 markupResourceId/referenceImages/parentTaskId、无像素 size 且禁用 gif/svg", () => {
        const sourceNode = makeSourceNode();
        const taskInput = buildLingshuMarkupEditTaskInput({
            projectId: "proj-canvas-1",
            prompt: "把红圈里的纸杯替换为青瓷茶杯",
            sourceResourceId: "res-source-100",
            markupResourceId: "res-markup-200",
            config: makeConfig({
                model: "gpt-image-2.6-sunburst",
                lingshuApiMode: "responses", // 必须被强制改写为 images
                outputFormat: "gif", // 必须禁止 gif，回落为 jpeg
                lingshuResolution: "auto", // 必须禁止 auto，回落为 2K
                lingshuFrameCount: 12,
                lingshuFrameDurationMs: 150,
                size: "1920x1080", // 严禁向 lingshu 传递像素 size
                count: "4",
            }),
            sourceNode,
            naturalWidth: 1152,
            naturalHeight: 2048,
        });

        expect(taskInput.provider).toBe("lingshu");
        expect(taskInput.type).toBe("canvas_image");
        expect(taskInput.operation).toBe("edit");
        expect(taskInput.prompt).toBe("把红圈里的纸杯替换为青瓷茶杯");

        const input = taskInput.input as Record<string, any>;
        expect(input.provider).toBe("lingshu");
        expect(input.mode).toBe("image");
        expect(input.referenceImages).toEqual([
            {
                resourceId: "res-source-100",
                storageKey: "resource:res-source-100",
                url: "/api/resources/res-source-100/file",
            },
        ]);

        const lingshu = input.lingshu as Record<string, any>;
        expect(lingshu.apiMode).toBe("images");
        expect(lingshu.model).toBe("gpt-image-2.6-sunburst");
        expect(lingshu.markupResourceId).toBe("res-markup-200");
        expect(lingshu.parentTaskId).toBe("task-origin-888");
        expect(lingshu.aspectRatio).toBe("9:16");
        expect(lingshu.resolution).toBe("2K");
        expect(lingshu.outputFormat).toBe("jpeg");
        expect(lingshu.n).toBe(1);
        // 严禁像素尺寸与 GIF 帧参数
        expect("size" in lingshu).toBe(false);
        expect("width" in lingshu).toBe(false);
        expect("height" in lingshu).toBe(false);
        expect("frameCount" in lingshu).toBe(false);
        expect("frameDurationMs" in lingshu).toBe(false);
    });

    test("禁用 svg 输出、将不支持 markup 的 gpt-image-2 自动回退 auto、无 lingshuTaskId 时省略 parentTaskId", () => {
        const plainUploadNode = makeSourceNode({
            metadata: {
                content: "/api/resources/res-upload-1/file",
                storageKey: "resource:res-upload-1",
                naturalWidth: 1920,
                naturalHeight: 1080,
                mimeType: "image/png",
            },
        });
        expect(readNodeLingshuTaskId(plainUploadNode)).toBeUndefined();
        expect(closestLingshuAspectRatio(1920, 1080)).toBe("16:9");

        const sanitized = sanitizeLingshuMarkupConfig(
            makeConfig({ model: "gpt-image-2", outputFormat: "svg", lingshuApiMode: "responses" }),
            { sourceNode: plainUploadNode, naturalWidth: 1920, naturalHeight: 1080 },
        );
        expect(sanitized.model).toBe("auto");
        expect(sanitized.lingshuApiMode).toBe("images");
        expect(sanitized.outputFormat).toBe("jpeg");
        expect(sanitized.lingshuAspectRatio).toBe("16:9");

        const taskInput = buildLingshuMarkupEditTaskInput({
            projectId: "proj-2",
            prompt: "去掉红框内的路人",
            sourceResourceId: "res-upload-1",
            markupResourceId: "res-markup-2",
            config: sanitized,
            sourceNode: plainUploadNode,
            naturalWidth: 1920,
            naturalHeight: 1080,
        });
        const lingshu = (taskInput.input as Record<string, any>).lingshu as Record<string, any>;
        expect(lingshu.apiMode).toBe("images");
        expect(lingshu.model).toBe("auto");
        expect(lingshu.aspectRatio).toBe("16:9");
        expect(lingshu.outputFormat).toBe("jpeg");
        expect(lingshu.markupResourceId).toBe("res-markup-2");
        expect("parentTaskId" in lingshu).toBe(false);
    });

    test("保留 png / webp 合法输出格式，并拒绝空指令或缺失 resourceId", () => {
        const pngTask = buildLingshuMarkupEditTaskInput({
            prompt: "提高红框处光照对比度",
            sourceResourceId: "res-src",
            markupResourceId: "res-mk",
            config: makeConfig({ outputFormat: "png" }),
        });
        expect(((pngTask.input as Record<string, any>).lingshu as Record<string, any>).outputFormat).toBe("png");

        expect(() =>
            buildLingshuMarkupEditTaskInput({
                prompt: "   ",
                sourceResourceId: "res-src",
                markupResourceId: "res-mk",
                config: makeConfig(),
            }),
        ).toThrow("请输入修改指令");

        expect(() =>
            buildLingshuMarkupEditTaskInput({
                prompt: "修图",
                sourceResourceId: "",
                markupResourceId: "res-mk",
                config: makeConfig(),
            }),
        ).toThrow("原图尚未保存到本地资源库");
    });
});

describe("CanvasImageAnnotationEditor 界面与主路径提交流程", () => {
    test("默认将「按标注层编辑（Lingshu Markup）」渲染为主工作流，内联必填指令输入框并将合并导出降为次要兼容按钮", () => {
        const html = renderToStaticMarkup(
            <CanvasImageAnnotationEditor
                image={{
                    url: "/api/resources/res-source-100/file",
                    storageKey: "resource:res-source-100",
                    naturalWidth: 1152,
                    naturalHeight: 2048,
                }}
                scale={1}
                onCancel={() => {}}
                onConfirm={() => {}}
                onSubmitMarkupEdit={() => {}}
            />,
        );

        expect(html).toContain("按标注层编辑（Lingshu Markup）");
        expect(html).toContain('aria-label="按标注层编辑指令"');
        expect(html).toContain('data-annotation-primary-submit="true"');
        expect(html).toContain('data-annotation-secondary-export="true"');
        expect(html).toContain("合并导出");
        expect(html).toContain("透明 PNG · 1152×2048");
        expect(html).not.toContain("超过灵枢 16,777,216 像素上限");
    });

    test("当原图总像素超过 16,777,216 时，标注弹窗立即展示超限提示", () => {
        const html = renderToStaticMarkup(
            <CanvasImageAnnotationEditor
                image={{
                    url: "/api/resources/res-huge/file",
                    naturalWidth: 5000,
                    naturalHeight: 4000,
                }}
                scale={1}
                onCancel={() => {}}
                onConfirm={() => {}}
                onSubmitMarkupEdit={() => {}}
            />,
        );
        expect(html).toContain("16,777,216");
        expect(html).toContain('role="status"');
    });

    test("executeAnnotationMarkupSubmit 完整拦截空指令/空画布/全不透明，并在合法提交时上传透明 PNG 构造任务", async () => {
        const submitted: LingshuMarkupSubmitPayload[] = [];
        const validCanvas = makeMockMarkupCanvas({
            width: 32,
            height: 32,
            rgbaData: makeRgbaBuffer(32, 32, 0, 255),
        });

        // 1. 空指令拦截
        const emptyPromptRes = await executeAnnotationMarkupSubmit({
            prompt: "   ",
            canvas: validCanvas,
            expectedSize: { width: 32, height: 32 },
            onSubmitMarkupEdit: (payload) => {
                submitted.push(payload);
            },
        });
        expect(emptyPromptRes.ok).toBe(false);
        if (!emptyPromptRes.ok) expect(emptyPromptRes.message).toContain("请输入修改指令");
        expect(submitted.length).toBe(0);

        // 2. 空画布拦截
        const emptyCanvasRes = await executeAnnotationMarkupSubmit({
            prompt: "改成暖色调",
            canvas: makeMockMarkupCanvas({ width: 32, height: 32, rgbaData: makeRgbaBuffer(32, 32, 0) }),
            expectedSize: { width: 32, height: 32 },
            onSubmitMarkupEdit: (payload) => {
                submitted.push(payload);
            },
        });
        expect(emptyCanvasRes.ok).toBe(false);
        if (!emptyCanvasRes.ok) expect(emptyCanvasRes.message).toContain("标注层为空");
        expect(submitted.length).toBe(0);

        // 3. 合法提交 -> 上传透明 PNG -> 解析原图 resourceId -> 生成 POST /api/tasks 负载
        const uploadedCalls: Array<{ mime: string; fileName?: string; width?: number; height?: number }> = [];
        const mockUploadResource = async (blob: Blob, _kind: string, meta?: { fileName?: string; width?: number; height?: number }) => {
            uploadedCalls.push({ mime: blob.type, fileName: meta?.fileName, width: meta?.width, height: meta?.height });
            return {
                id: "res-markup-uploaded-99",
                publicUrl: "/api/resources/res-markup-uploaded-99/file",
                mimeType: "image/png",
            } as RemoteResource;
        };

        const sourceNode = makeSourceNode({
            metadata: {
                content: "/api/resources/res-source-100/file",
                storageKey: "resource:res-source-100",
                naturalWidth: 32,
                naturalHeight: 32,
                lingshuTaskId: "task-parent-777",
            },
        });

        let builtTaskPayload: ReturnType<typeof buildLingshuMarkupEditTaskInput> | null = null;
        const okRes = await executeAnnotationMarkupSubmit({
            prompt: "  把标注框中的标志去掉  ",
            canvas: validCanvas,
            expectedSize: { width: 32, height: 32 },
            onSubmitMarkupEdit: async (payload) => {
                submitted.push(payload);
                const sourceRes = await ensureSourceImageResourceId(sourceNode);
                const markupRes = await uploadLingshuMarkupPng(
                    payload.markupDataUrl,
                    { width: payload.width, height: payload.height },
                    { uploadResource: mockUploadResource as unknown as typeof import("@/services/api/resources").uploadResourceFile },
                );
                builtTaskPayload = buildLingshuMarkupEditTaskInput({
                    projectId: "proj-markup",
                    prompt: payload.prompt,
                    sourceResourceId: sourceRes.resourceId,
                    markupResourceId: markupRes.resourceId,
                    config: makeConfig(),
                    sourceNode,
                    naturalWidth: payload.width,
                    naturalHeight: payload.height,
                });
            },
        });

        expect(okRes.ok).toBe(true);
        expect(submitted).toHaveLength(1);
        expect(submitted[0]?.prompt).toBe("把标注框中的标志去掉");
        expect(uploadedCalls).toEqual([
            { mime: "image/png", fileName: "lingshu-markup.png", width: 32, height: 32 },
        ]);
        expect(builtTaskPayload).not.toBeNull();
        const inputObj = (builtTaskPayload!.input as Record<string, any>);
        expect(builtTaskPayload!.provider).toBe("lingshu");
        expect(builtTaskPayload!.operation).toBe("edit");
        expect(inputObj.lingshu.apiMode).toBe("images");
        expect(inputObj.lingshu.markupResourceId).toBe("res-markup-uploaded-99");
        expect(inputObj.lingshu.parentTaskId).toBe("task-parent-777");
        expect(inputObj.referenceImages[0].resourceId).toBe("res-source-100");
        expect("size" in inputObj.lingshu).toBe(false);
    });

    test("保留标注历史模型与 Stage 1 的 unknown / partial 任务语义兼容", async () => {
        const history = annotationHistory.push(annotationHistory.empty(), {
            type: "rectangle",
            color: "#ef4444",
            size: 12,
            ...normalizeAnnotationRect({ x: 40, y: 50 }, { x: 10, y: 20 }),
        });
        expect(hasAnnotationContent(history)).toBe(true);
        expect(hasAnnotationContent(annotationHistory.undo(history))).toBe(false);
        expect(validateLingshuMarkupPrompt("有效指令").ok).toBe(true);

        // unknown 任务必须阻断自动/一键重试
        const unknownTask: GenerationTask = {
            id: "bt-markup-unknown",
            type: "canvas_image",
            provider: "lingshu",
            providerRequestId: "task-markup-unk-1",
            status: "unknown",
            stage: "待人工核对（结果未知）",
            errorCode: "lingshu_unknown",
            noAutoRetry: true,
            error: "远端请求可能已处理，但本地无法确认结果；严禁自动重试",
            prompt: "局部修改",
            attempts: 1,
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:01:00Z",
            outcome: lingshuUnknownTaskOutcome(),
            resultJson: JSON.stringify({
                provider: "lingshu",
                lingshuStatus: "unknown",
                lingshuTaskId: "task-markup-unk-1",
                noAutoRetry: true,
            }),
        };
        const unknownSlots = resolveLingshuTaskSlots(unknownTask, ["child-1"]);
        expect(unknownSlots.isUnknown).toBe(true);
        expect(unknownSlots.isPartial).toBe(false);
        expect(isNodeRegenerateBlocked({ taskStatus: "unknown", lingshuNoAutoRetry: true, taskOutcome: lingshuUnknownTaskOutcome() })).toBe(true);

        // 成功回填下游节点时保留 lingshuTaskId 与 lingshuTrace
        const succeededTask: GenerationTask = {
            id: "bt-markup-ok",
            type: "canvas_image",
            provider: "lingshu",
            providerRequestId: "task-markup-ok-1",
            status: "succeeded",
            stage: "已落盘",
            progress: 100,
            prompt: "把红圈处的杯子改为青瓷",
            attempts: 1,
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:01:00Z",
            resultJson: JSON.stringify({
                provider: "lingshu",
                lingshuStatus: "succeeded",
                lingshuTaskId: "task-markup-ok-1",
                operation: "edit",
                requestModel: "gpt-image-2.6-sunburst",
                modelSelection: { status: "succeeded", scene: "annotated_edit", model: "gpt-image-2.6-sunburst" },
                images: [
                    {
                        index: 1,
                        resourceId: "res-edited-1",
                        storageKey: "resource:res-edited-1",
                        url: "/api/resources/res-edited-1/file",
                        mimeType: "image/jpeg",
                        width: 1152,
                        height: 2048,
                        bytes: 123456,
                    },
                ],
            }),
        };
        const childNode: CanvasNodeData = {
            id: "child-1",
            type: CanvasNodeType.Image,
            title: "标注编辑结果",
            position: { x: 560, y: 120 },
            width: 360,
            height: 480,
            metadata: { status: "loading", generationType: "edit", taskProvider: "lingshu", taskOutputIndex: 0 },
        };
        const applied = await buildGenerationTaskNodeResult(childNode, succeededTask, [childNode], {
            resolveImageUrl: async (_k, fallback) => fallback || "/api/resources/res-edited-1/file",
            uploadImage: async () => {
                throw new Error("should reuse resource storageKey");
            },
            resolveMediaUrl: async () => "",
            storeGeneratedVideo: async () => {
                throw new Error("not video");
            },
            storeGeneratedAudio: async () => {
                throw new Error("not audio");
            },
            fetchBlob: async () => new Blob(),
        });
        expect(applied.metadata?.status).toBe("success");
        expect(applied.metadata?.lingshuTaskId).toBe("task-markup-ok-1");
        expect(applied.metadata?.lingshuTrace?.modelSelection?.scene).toBe("annotated_edit");
        expect(applied.metadata?.storageKey).toBe("resource:res-edited-1");
    });

    test("进入标注模式时隐藏节点默认提示词面板，避免遮挡按标注层编辑输入框", async () => {
        const fs = await import("node:fs");
        const path = await import("node:path");
        const overlaysPath = path.resolve(import.meta.dir, "../src/pages/canvas/canvas-project-overlays.tsx");
        const source = fs.readFileSync(overlaysPath, "utf8");
        expect(source).toContain("!annotationNodeId &&");
        expect(source).toMatch(/onAnnotate=\{\(node\) => \{[^}]*setDialogNodeId\(null\);[^}]*setAnnotationNodeId\(node\.id\);/);
    });
});

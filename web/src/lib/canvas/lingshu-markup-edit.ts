import {
    LINGSHU_ASPECT_RATIOS,
    normalizeLingshuImageSettings,
    normalizeLingshuStandardResolution,
    stripChannelModelPrefix,
    type LingshuAspectRatio,
    type LingshuOutputFormat,
} from "@/lib/lingshu-image-settings";
import { buildLingshuCreateTaskInput } from "@/services/api/generation-task";
import {
    ownedResourceIdFromMediaRef,
    resourceFileUrl,
    resourceIdFromStorageKey,
    resourceStorageKey,
    uploadResourceFile,
} from "@/services/api/resources";
import type { CreateTaskInput } from "@/services/api/task-center";
import { imageToDataUrl } from "@/services/image-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";

/** lingshu/docs/contracts.md: 首图与标注层各不超过 16,777,216 像素 */
export const LINGSHU_MARKUP_MAX_PIXELS = 16_777_216;
/** lingshu/docs/contracts.md: 标注文件不超过 50 MB */
export const LINGSHU_MARKUP_MAX_BYTES = 50 * 1024 * 1024;
/** lingshu/docs/contracts.md: 提示词 1~32000 个有效 UTF-8 字符 */
export const LINGSHU_MARKUP_PROMPT_MAX_CHARS = 32_000;

export type LingshuMarkupValidationErrorCode =
    | "invalid_source_dimensions"
    | "invalid_canvas_dimensions"
    | "dimension_mismatch"
    | "pixel_limit_exceeded"
    | "invalid_pixel_data"
    | "empty_markup"
    | "missing_transparency"
    | "invalid_png_data_url"
    | "file_size_exceeded"
    | "empty_prompt"
    | "prompt_too_long";

export type LingshuMarkupValidationResult =
    | {
          ok: true;
          width: number;
          height: number;
          totalPixels: number;
      }
    | {
          ok: false;
          code: LingshuMarkupValidationErrorCode;
          message: string;
      };

export type LingshuMarkupExportResult =
    | {
          ok: true;
          dataUrl: string;
          width: number;
          height: number;
          totalPixels: number;
          estimatedBytes: number;
      }
    | {
          ok: false;
          code: LingshuMarkupValidationErrorCode;
          message: string;
      };

export type LingshuMarkupCanvasLike = {
    width: number;
    height: number;
    getContext: (contextId: "2d") => {
        getImageData: (sx: number, sy: number, sw: number, sh: number) => {
            data: Uint8ClampedArray | Uint8Array;
            width?: number;
            height?: number;
        };
    } | null;
    toDataURL: (type?: string) => string;
};

export function validateLingshuMarkupPrompt(
    rawPrompt: string,
): { ok: true; prompt: string } | { ok: false; code: "empty_prompt" | "prompt_too_long"; message: string } {
    const prompt = String(rawPrompt ?? "").trim();
    if (!prompt) {
        return {
            ok: false,
            code: "empty_prompt",
            message: "请输入修改指令，说明需要如何按标注区域编辑图片",
        };
    }
    if (Array.from(prompt).length > LINGSHU_MARKUP_PROMPT_MAX_CHARS) {
        return {
            ok: false,
            code: "prompt_too_long",
            message: `修改指令超过 ${LINGSHU_MARKUP_PROMPT_MAX_CHARS.toLocaleString("en-US")} 字符上限，请精简后再提交`,
        };
    }
    return { ok: true, prompt };
}

export function validateLingshuMarkupDimensions(
    width: number,
    height: number,
    expectedWidth: number,
    expectedHeight: number,
): LingshuMarkupValidationResult {
    if (!Number.isInteger(expectedWidth) || !Number.isInteger(expectedHeight) || expectedWidth <= 0 || expectedHeight <= 0) {
        return {
            ok: false,
            code: "invalid_source_dimensions",
            message: "原图自然尺寸尚未加载完成或无效，请稍后重试",
        };
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        return {
            ok: false,
            code: "invalid_canvas_dimensions",
            message: "标注画布尺寸无效，请重新打开标注编辑器",
        };
    }
    if (width !== expectedWidth || height !== expectedHeight) {
        return {
            ok: false,
            code: "dimension_mismatch",
            message: `标注层尺寸（${width}×${height}）与原图自然尺寸（${expectedWidth}×${expectedHeight}）不一致，无法提交灵枢标注编辑`,
        };
    }
    const totalPixels = width * height;
    if (totalPixels > LINGSHU_MARKUP_MAX_PIXELS) {
        return {
            ok: false,
            code: "pixel_limit_exceeded",
            message: `图片总像素（${totalPixels.toLocaleString("en-US")}）超过灵枢标注层上限（16,777,216 像素），请先缩小图片尺寸后再标注编辑`,
        };
    }
    return { ok: true, width, height, totalPixels };
}

export function validateLingshuMarkupPixels(input: {
    width: number;
    height: number;
    expectedWidth: number;
    expectedHeight: number;
    rgbaData: Uint8ClampedArray | Uint8Array;
}): LingshuMarkupValidationResult {
    const dimCheck = validateLingshuMarkupDimensions(
        input.width,
        input.height,
        input.expectedWidth,
        input.expectedHeight,
    );
    if (!dimCheck.ok) return dimCheck;

    const expectedByteLength = dimCheck.totalPixels * 4;
    if (!input.rgbaData || input.rgbaData.length < expectedByteLength) {
        return {
            ok: false,
            code: "invalid_pixel_data",
            message: "标注层像素数据不完整，无法校验透明通道",
        };
    }

    let hasDrawnPixel = false;
    let hasTransparentPixel = false;
    for (let offset = 3; offset < expectedByteLength; offset += 4) {
        const alpha = input.rgbaData[offset]!;
        if (alpha > 0) hasDrawnPixel = true;
        if (alpha < 255) hasTransparentPixel = true;
        if (hasDrawnPixel && hasTransparentPixel) break;
    }

    if (!hasDrawnPixel) {
        return {
            ok: false,
            code: "empty_markup",
            message: "标注层为空，请先使用画笔、矩形或文字在图片上标注需要修改的区域",
        };
    }
    if (!hasTransparentPixel) {
        return {
            ok: false,
            code: "missing_transparency",
            message: "标注层必须包含透明像素（当前整张画布均为不透明），请勿将底图合并进标注层",
        };
    }

    return dimCheck;
}

export function validateLingshuMarkupCanvas(
    canvas: LingshuMarkupCanvasLike | null | undefined,
    expectedSize: { width: number; height: number },
): LingshuMarkupValidationResult {
    if (!canvas) {
        return {
            ok: false,
            code: "invalid_canvas_dimensions",
            message: "标注画布尚未就绪，请稍后重试",
        };
    }
    // 先校验尺寸与像素上限，避免在超限画布上分配巨大 ImageData 缓冲区。
    const dimCheck = validateLingshuMarkupDimensions(
        canvas.width,
        canvas.height,
        expectedSize.width,
        expectedSize.height,
    );
    if (!dimCheck.ok) return dimCheck;

    const context = canvas.getContext("2d");
    if (!context) {
        return {
            ok: false,
            code: "invalid_pixel_data",
            message: "无法读取标注画布 2D 上下文，请重试",
        };
    }
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    return validateLingshuMarkupPixels({
        width: canvas.width,
        height: canvas.height,
        expectedWidth: expectedSize.width,
        expectedHeight: expectedSize.height,
        rgbaData: imageData.data,
    });
}

export function estimateDataUrlByteLength(dataUrl: string): number {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx < 0) return 0;
    const header = dataUrl.slice(0, commaIdx).toLowerCase();
    const body = dataUrl.slice(commaIdx + 1).trim();
    if (!header.includes(";base64")) {
        return new TextEncoder().encode(decodeURIComponent(body)).length;
    }
    const cleaned = body.replace(/\s+/g, "");
    const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

/**
 * 仅导出纯透明标注层 `<canvas>` 为 PNG Data URL（绝不合并原图底图），并执行客户端预检。
 */
export function exportTransparentMarkupLayer(
    canvas: LingshuMarkupCanvasLike | null | undefined,
    expectedSize: { width: number; height: number },
): LingshuMarkupExportResult {
    const validation = validateLingshuMarkupCanvas(canvas, expectedSize);
    if (!validation.ok) return validation;

    const dataUrl = canvas!.toDataURL("image/png");
    if (!dataUrl || !dataUrl.startsWith("data:image/png")) {
        return {
            ok: false,
            code: "invalid_png_data_url",
            message: "透明标注层导出失败：仅支持 PNG 格式",
        };
    }
    const estimatedBytes = estimateDataUrlByteLength(dataUrl);
    if (estimatedBytes <= 0) {
        return {
            ok: false,
            code: "invalid_png_data_url",
            message: "透明标注层导出数据为空，请重试",
        };
    }
    if (estimatedBytes > LINGSHU_MARKUP_MAX_BYTES) {
        return {
            ok: false,
            code: "file_size_exceeded",
            message: "透明标注层 PNG 体积超过 50 MB 上限，请简化标注内容后重试",
        };
    }
    return {
        ok: true,
        dataUrl,
        width: validation.width,
        height: validation.height,
        totalPixels: validation.totalPixels,
        estimatedBytes,
    };
}

export function dataUrlToPngBlob(dataUrl: string): Blob {
    const commaIdx = dataUrl.indexOf(",");
    if (!dataUrl.startsWith("data:image/png") || commaIdx < 0) {
        throw new Error("透明标注层必须为 PNG Data URL");
    }
    const base64 = dataUrl.slice(commaIdx + 1).trim();
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: "image/png" });
}

export function dataUrlToBlob(dataUrl: string, fallbackMime = "image/png"): Blob {
    const commaIdx = dataUrl.indexOf(",");
    if (!dataUrl.startsWith("data:") || commaIdx < 0) {
        throw new Error("无效的图片 Data URL");
    }
    const header = dataUrl.slice(5, commaIdx);
    const mimeMatch = header.match(/^([^;]+)/);
    const mimeType = mimeMatch?.[1]?.trim() || fallbackMime;
    const body = dataUrl.slice(commaIdx + 1).trim();
    if (!header.toLowerCase().includes(";base64")) {
        return new Blob([decodeURIComponent(body)], { type: mimeType });
    }
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
}

export function closestLingshuAspectRatio(width?: number, height?: number): LingshuAspectRatio | undefined {
    if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return undefined;
    }
    const target = width / height;
    let best: LingshuAspectRatio = "1:1";
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const ratio of LINGSHU_ASPECT_RATIOS) {
        const [wStr, hStr] = ratio.split(":");
        const presetRatio = Number(wStr) / Number(hStr);
        const delta = Math.abs(Math.log(target / presetRatio));
        if (delta < bestDelta) {
            bestDelta = delta;
            best = ratio;
        }
    }
    return best;
}

export function readNodeLingshuTaskId(node?: Pick<CanvasNodeData, "metadata"> | null): string | undefined {
    const metadata = node?.metadata;
    if (!metadata) return undefined;
    const explicit = metadata.lingshuTaskId?.trim();
    if (explicit) return explicit;
    const traceId = metadata.lingshuTrace?.taskId?.trim();
    if (traceId) return traceId;
    if (metadata.taskProvider === "lingshu" && metadata.taskProviderRequestId?.trim()) {
        return metadata.taskProviderRequestId.trim();
    }
    return undefined;
}

const MARKUP_ALLOWED_FORMATS = new Set<LingshuOutputFormat>(["jpeg", "png", "webp"]);
const ASPECT_RATIO_SET = new Set<string>(LINGSHU_ASPECT_RATIOS);

/**
 * 为 `lingshu edit --api-mode images --markup` 构造严格合规的配置：
 * - 强制 `apiMode: "images"`
 * - 禁止 `gif` / `svg` 输出与 GIF 帧参数
 * - 禁止像素宽高 `size`，使用预设比例与 1K/2K/4K 分辨率
 * - 若当前配置模型为不支持 markup 的 `gpt-image-2`，自动回落 `auto`
 */
export function sanitizeLingshuMarkupConfig(
    config: AiConfig,
    options?: {
        sourceNode?: Pick<CanvasNodeData, "metadata" | "width" | "height">;
        naturalWidth?: number;
        naturalHeight?: number;
        preferConfigOverrides?: boolean;
    },
): AiConfig {
    const preferConfig = Boolean(options?.preferConfigOverrides);
    const rawModel = stripChannelModelPrefix(config.model || options?.sourceNode?.metadata?.model);
    const effectiveModel = !rawModel || rawModel.toLowerCase() === "gpt-image-2" ? "auto" : rawModel;
    const rawFormat = String(
        (preferConfig ? config.outputFormat : undefined) ||
            config.outputFormat ||
            options?.sourceNode?.metadata?.outputFormat ||
            "jpeg",
    )
        .trim()
        .toLowerCase();
    const safeFormat: "jpeg" | "png" | "webp" =
        rawFormat === "jpg"
            ? "jpeg"
            : MARKUP_ALLOWED_FORMATS.has(rawFormat as LingshuOutputFormat)
              ? (rawFormat as "jpeg" | "png" | "webp")
              : "jpeg";

    const configRatio = config.lingshuAspectRatio?.trim();
    const nodeRatio = options?.sourceNode?.metadata?.lingshuAspectRatio?.trim();
    const measuredRatio = closestLingshuAspectRatio(
        options?.naturalWidth ?? options?.sourceNode?.metadata?.naturalWidth,
        options?.naturalHeight ?? options?.sourceNode?.metadata?.naturalHeight,
    );
    const preferredAspectRatio =
        (preferConfig && configRatio && ASPECT_RATIO_SET.has(configRatio)
            ? (configRatio as LingshuAspectRatio)
            : undefined) ??
        (nodeRatio && ASPECT_RATIO_SET.has(nodeRatio) ? (nodeRatio as LingshuAspectRatio) : undefined) ??
        measuredRatio ??
        normalizeLingshuImageSettings(config, { isEditMode: true }).aspectRatio;

    const preferredResolution = normalizeLingshuStandardResolution(
        preferConfig
            ? config.lingshuResolution || options?.sourceNode?.metadata?.lingshuResolution
            : options?.sourceNode?.metadata?.lingshuResolution || config.lingshuResolution,
    );

    const normalized = normalizeLingshuImageSettings(
        {
            ...config,
            model: effectiveModel,
            lingshuApiMode: "images",
            lingshuAspectRatio: preferredAspectRatio,
            lingshuResolution: preferredResolution,
            outputFormat: safeFormat,
            count: "1",
        },
        { isEditMode: true },
    );

    return {
        ...config,
        model: normalized.model,
        imageModel: normalized.model,
        size: normalized.aspectRatio,
        quality: normalized.quality,
        outputFormat: safeFormat,
        count: "1",
        transparentBackground: "false",
        lingshuApiMode: "images",
        lingshuAspectRatio: normalized.aspectRatio,
        lingshuResolution: preferredResolution,
        lingshuPromptMode: normalized.promptMode,
        lingshuComplexity: normalized.complexity,
        lingshuFrameCount: undefined,
        lingshuFrameDurationMs: undefined,
        lingshuMainModel: normalized.mainModel,
        lingshuModeration: normalized.moderation,
    };
}

function normalizeCleanResourceId(raw: string): string {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) return "";
    return resourceIdFromStorageKey(trimmed) || ownedResourceIdFromMediaRef(trimmed, trimmed) || trimmed;
}

export type BuildLingshuMarkupEditTaskInputOptions = {
    projectId?: string;
    prompt: string;
    sourceResourceId: string;
    markupResourceId: string;
    parentTaskId?: string;
    config: AiConfig;
    sourceNode?: Pick<CanvasNodeData, "id" | "metadata" | "width" | "height">;
    naturalWidth?: number;
    naturalHeight?: number;
    clientOperationId?: string;
    metadata?: Record<string, unknown>;
};

export function buildLingshuMarkupEditTaskInput(
    options: BuildLingshuMarkupEditTaskInputOptions,
): CreateTaskInput {
    const promptCheck = validateLingshuMarkupPrompt(options.prompt);
    if (!promptCheck.ok) {
        throw new Error(promptCheck.message);
    }
    const sourceResourceId = normalizeCleanResourceId(options.sourceResourceId);
    if (!sourceResourceId) {
        throw new Error("原图尚未保存到本地资源库，无法提交灵枢标注编辑");
    }
    const markupResourceId = normalizeCleanResourceId(options.markupResourceId);
    if (!markupResourceId) {
        throw new Error("透明标注层尚未上传成功，无法提交灵枢标注编辑");
    }

    const parentTaskId = options.parentTaskId?.trim() || readNodeLingshuTaskId(options.sourceNode) || undefined;
    const sanitizedConfig = sanitizeLingshuMarkupConfig(options.config, {
        sourceNode: options.sourceNode,
        naturalWidth: options.naturalWidth,
        naturalHeight: options.naturalHeight,
    });

    const sourceReference: Pick<ReferenceImage, "storageKey" | "url"> & { resourceId: string } = {
        resourceId: sourceResourceId,
        storageKey: resourceStorageKey(sourceResourceId),
        url: resourceFileUrl(sourceResourceId),
    };

    return buildLingshuCreateTaskInput({
        projectId: options.projectId,
        prompt: promptCheck.prompt,
        config: sanitizedConfig,
        referenceImages: [sourceReference],
        markupResourceId,
        parentTaskId,
        clientOperationId: options.clientOperationId,
        metadata: {
            source: "canvas",
            edit: "lingshu-markup",
            ...(options.sourceNode?.id ? { sourceNodeId: options.sourceNode.id } : {}),
            ...(options.metadata || {}),
            markupResourceId,
            ...(parentTaskId ? { parentTaskId } : {}),
        },
    });
}

export type UploadedLingshuResource = {
    resourceId: string;
    storageKey: string;
    url: string;
};

export async function uploadLingshuMarkupPng(
    markupDataUrl: string,
    dimensions: { width: number; height: number },
    deps?: { uploadResource?: typeof uploadResourceFile },
): Promise<UploadedLingshuResource> {
    const blob = dataUrlToPngBlob(markupDataUrl);
    const uploader = deps?.uploadResource ?? uploadResourceFile;
    const resource = await uploader(blob, "image", {
        fileName: "lingshu-markup.png",
        width: dimensions.width,
        height: dimensions.height,
        silent: true,
    });
    if (!resource?.id) {
        throw new Error("透明标注层上传未返回有效资源 ID");
    }
    return {
        resourceId: resource.id,
        storageKey: resourceStorageKey(resource.id),
        url: resource.publicUrl || resourceFileUrl(resource.id),
    };
}

export async function ensureSourceImageResourceId(
    node: Pick<CanvasNodeData, "id" | "metadata">,
    deps?: {
        uploadResource?: typeof uploadResourceFile;
        loadDataUrl?: typeof imageToDataUrl;
    },
): Promise<UploadedLingshuResource> {
    const existingId = ownedResourceIdFromMediaRef(node.metadata?.storageKey, node.metadata?.content);
    if (existingId) {
        return {
            resourceId: existingId,
            storageKey: resourceStorageKey(existingId),
            url: resourceFileUrl(existingId),
        };
    }
    const loader = deps?.loadDataUrl ?? imageToDataUrl;
    const dataUrl = await loader({
        url: node.metadata?.content || "",
        storageKey: node.metadata?.storageKey,
    });
    if (!dataUrl) {
        throw new Error("原图读取失败，请重新导入后再进行标注编辑");
    }
    const blob = dataUrlToBlob(dataUrl, node.metadata?.mimeType || "image/png");
    const uploader = deps?.uploadResource ?? uploadResourceFile;
    const resource = await uploader(blob, "image", {
        fileName: `source-${node.id}.png`,
        width: node.metadata?.naturalWidth,
        height: node.metadata?.naturalHeight,
        silent: true,
    });
    if (!resource?.id) {
        throw new Error("原图上传未返回有效资源 ID");
    }
    return {
        resourceId: resource.id,
        storageKey: resourceStorageKey(resource.id),
        url: resource.publicUrl || resourceFileUrl(resource.id),
    };
}

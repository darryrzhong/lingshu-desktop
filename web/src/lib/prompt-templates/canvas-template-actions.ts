import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { newCanvasMediaGeneratorMetadata } from "@/lib/canvas/canvas-generation-config";
import { findNonOverlappingNodeCenter } from "@/lib/canvas/canvas-layout";
import { hasMediaResource, mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { canvasNodeResourceId } from "@/lib/canvas/canvas-resource-id";
import { getCanvasNodesBounds } from "@/lib/canvas/canvas-viewport";
import { createClientId } from "@/lib/client-id";
import {
    LINGSHU_ASPECT_RATIOS,
    normalizeLingshuAspectRatio,
    type LingshuAspectRatio,
} from "@/lib/lingshu-image-settings";
import type { MaterializedPromptTemplateResource } from "@/services/api/prompt-templates";
import { resourceFileUrl } from "@/services/api/resources";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";

const REFERENCE_PAIR_GAP_X = 120;
const EXISTING_CANVAS_SAFE_GAP_X = 120;
const GENERIC_NODE_TITLES = new Set(["图片", "文本节点", "素材图片", "New Generation", "Image", "Text"]);

const STANDARD_RATIO_CANDIDATES: ReadonlyArray<{ ratio: LingshuAspectRatio; value: number }> = [
    { ratio: "1:1", value: 1 },
    { ratio: "3:4", value: 3 / 4 },
    { ratio: "4:3", value: 4 / 3 },
    { ratio: "2:3", value: 2 / 3 },
    { ratio: "3:2", value: 3 / 2 },
    { ratio: "9:16", value: 9 / 16 },
    { ratio: "16:9", value: 16 / 9 },
];

export type SavePromptTemplateDraft = {
    title: string;
    prompt: string;
    category?: string;
    aspectRatio?: LingshuAspectRatio;
    coverResourceId?: string;
    coverPreviewUrl?: string;
    tags?: string[];
};

export function normalizeTemplateAspectRatio(raw?: string | null): LingshuAspectRatio | undefined {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return undefined;
    if ((LINGSHU_ASPECT_RATIOS as readonly string[]).includes(trimmed)) {
        return trimmed as LingshuAspectRatio;
    }
    const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*[:xX]\s*(\d+(?:\.\d+)?)$/);
    if (!match) return undefined;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
    return nearestStandardAspectRatio(width, height);
}

export function nearestStandardAspectRatio(width?: number, height?: number): LingshuAspectRatio | undefined {
    if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return undefined;
    }
    const target = width / height;
    let best = STANDARD_RATIO_CANDIDATES[0];
    let bestDistance = Math.abs(Math.log(target / best.value));
    for (let i = 1; i < STANDARD_RATIO_CANDIDATES.length; i += 1) {
        const candidate = STANDARD_RATIO_CANDIDATES[i];
        const dist = Math.abs(Math.log(target / candidate.value));
        if (dist < bestDistance) {
            best = candidate;
            bestDistance = dist;
        }
    }
    return best.ratio;
}

/**
 * Resolve insertion center for template-created nodes.
 * - On an empty canvas: returns `fallbackCenter` directly.
 * - On a non-empty canvas: picks a safe non-overlapping slot to the right of existing nodes.
 */
export function resolveTemplateInsertPosition(
    existingNodes: readonly CanvasNodeData[],
    fallbackCenter: Position,
    size: { width: number; height: number },
): Position {
    if (existingNodes.length === 0) {
        return fallbackCenter;
    }
    const bounds = getCanvasNodesBounds([...existingNodes]);
    const preferredCenter: Position = bounds
        ? {
              x: bounds.right + EXISTING_CANVAS_SAFE_GAP_X + size.width / 2,
              y: bounds.top + size.height / 2,
          }
        : fallbackCenter;
    return findNonOverlappingNodeCenter(preferredCenter, size, [...existingNodes], 36);
}

export function createPromptTemplateImageNode(input: {
    title?: string;
    prompt: string;
    aspectRatio?: string;
    position: Position;
    config?: AiConfig;
}): CanvasNodeData {
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const ratio = normalizeTemplateAspectRatio(input.aspectRatio);
    const sized = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) ?? spec : spec;
    const prompt = input.prompt.trim();
    const title = input.title?.trim() || "图片";
    const resolvedConfig = input.config ?? defaultConfig;

    const metadata = newCanvasMediaGeneratorMetadata(
        resolvedConfig,
        "image",
        {
            content: "",
            status: "idle",
            prompt,
            composerContent: prompt,
            generationMode: "image",
            generationType: "generation",
            ...(ratio ? { lingshuAspectRatio: ratio, size: ratio } : {}),
        },
        ratio,
    );

    const node = createCanvasNode(CanvasNodeType.Image, input.position, metadata);
    return {
        ...node,
        title,
        width: sized.width,
        height: sized.height,
        position: {
            x: input.position.x - sized.width / 2,
            y: input.position.y - sized.height / 2,
        },
    };
}

export function createPromptTemplateReferenceChain(input: {
    title?: string;
    prompt: string;
    aspectRatio?: string;
    position: Position;
    config?: AiConfig;
    resource: MaterializedPromptTemplateResource;
}): {
    referenceNode: CanvasNodeData;
    generationNode: CanvasNodeData;
    connection: CanvasConnection;
} {
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const ratio =
        normalizeTemplateAspectRatio(input.aspectRatio) ??
        nearestStandardAspectRatio(input.resource.width, input.resource.height) ??
        normalizeLingshuAspectRatio(input.aspectRatio);
    const refSize = fitNodeSize(
        input.resource.width && input.resource.width > 0 ? input.resource.width : spec.width,
        input.resource.height && input.resource.height > 0 ? input.resource.height : spec.height,
    );
    const genSize = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) ?? spec : spec;
    const totalWidth = refSize.width + REFERENCE_PAIR_GAP_X + genSize.width;
    const originX = input.position.x - totalWidth / 2;
    const centerY = input.position.y;

    const prompt = input.prompt.trim();
    const cleanTitle = input.title?.trim() || "参考图";
    const resolvedConfig = input.config ?? defaultConfig;
    const resolvedUrl = input.resource.url?.trim() || resourceFileUrl(input.resource.resourceId);
    const resolvedStorageKey = input.resource.storageKey?.trim() || `resource:${input.resource.resourceId}`;

    const refCenter: Position = {
        x: originX + refSize.width / 2,
        y: centerY,
    };
    const genCenter: Position = {
        x: originX + refSize.width + REFERENCE_PAIR_GAP_X + genSize.width / 2,
        y: centerY,
    };

    const rawRefNode = createCanvasNode(
        CanvasNodeType.Image,
        refCenter,
        mediaResultMetadata("library", {
            content: resolvedUrl,
            storageKey: resolvedStorageKey,
            status: "success",
            naturalWidth: input.resource.width || undefined,
            naturalHeight: input.resource.height || undefined,
            mimeType: input.resource.mimeType || "image/webp",
            prompt,
        }),
    );
    const referenceNode: CanvasNodeData = {
        ...rawRefNode,
        title: `${cleanTitle} · 参考图`,
        width: refSize.width,
        height: refSize.height,
        position: {
            x: refCenter.x - refSize.width / 2,
            y: refCenter.y - refSize.height / 2,
        },
    };

    const genMetadata = newCanvasMediaGeneratorMetadata(
        resolvedConfig,
        "image",
        {
            content: "",
            status: "idle",
            prompt,
            composerContent: prompt,
            generationMode: "image",
            generationType: "edit",
            ...(ratio ? { lingshuAspectRatio: ratio, size: ratio } : {}),
        },
        ratio,
    );
    const rawGenNode = createCanvasNode(CanvasNodeType.Image, genCenter, genMetadata);
    const generationNode: CanvasNodeData = {
        ...rawGenNode,
        title: cleanTitle,
        width: genSize.width,
        height: genSize.height,
        position: {
            x: genCenter.x - genSize.width / 2,
            y: genCenter.y - genSize.height / 2,
        },
    };

    const connection: CanvasConnection = {
        id: `tpl-ref-${createClientId()}`,
        fromNodeId: referenceNode.id,
        toNodeId: generationNode.id,
    };

    return {
        referenceNode,
        generationNode,
        connection,
    };
}

export function applyPromptTemplateToImageNode(
    node: CanvasNodeData,
    input: { prompt: string; aspectRatio?: string },
): CanvasNodeData {
    const prompt = input.prompt.trim();
    if (!prompt || node.type !== CanvasNodeType.Image) return node;

    const isBlankWaiting = !hasMediaResource(node) && node.metadata?.status !== "loading";
    const ratio = isBlankWaiting ? normalizeTemplateAspectRatio(input.aspectRatio) : undefined;
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const resized = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) : null;

    const nextWidth = resized ? resized.width : node.width;
    const nextHeight = resized ? resized.height : node.height;
    const nextPosition: Position = resized
        ? {
              x: node.position.x + node.width / 2 - nextWidth / 2,
              y: node.position.y + node.height / 2 - nextHeight / 2,
          }
        : node.position;

    return {
        ...node,
        width: nextWidth,
        height: nextHeight,
        position: nextPosition,
        updatedAt: new Date().toISOString(),
        metadata: {
            ...node.metadata,
            prompt,
            composerContent: prompt,
            promptTemplateOperation: undefined,
            promptTemplateVariables: undefined,
            ...(ratio ? { lingshuAspectRatio: ratio, size: ratio } : {}),
        },
    };
}

export function applyPromptTemplateToTextNode(
    node: CanvasNodeData,
    input: { prompt: string },
): CanvasNodeData {
    const prompt = input.prompt.trim();
    if (!prompt || node.type !== CanvasNodeType.Text) return node;

    return {
        ...node,
        updatedAt: new Date().toISOString(),
        metadata: {
            ...node.metadata,
            content: prompt,
            prompt,
            composerContent: prompt,
            richText: undefined,
            status: "success",
        },
    };
}

function deriveDraftTitle(nodeTitle: string | undefined, prompt: string): string {
    const cleanTitle = (nodeTitle || "").trim();
    if (cleanTitle && !GENERIC_NODE_TITLES.has(cleanTitle)) {
        return cleanTitle.slice(0, 120);
    }
    const firstLine = prompt
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
    return firstLine ? firstLine.slice(0, 40) : "";
}

export function extractTemplateDraftFromCanvasNode(
    node: CanvasNodeData,
    allNodes: readonly CanvasNodeData[],
    connections: readonly CanvasConnection[],
): SavePromptTemplateDraft {
    if (node.type === CanvasNodeType.Text) {
        const prompt = (
            node.metadata?.content ||
            node.metadata?.composerContent ||
            node.metadata?.prompt ||
            ""
        ).trim();
        return {
            title: deriveDraftTitle(node.title, prompt),
            prompt,
        };
    }

    let prompt = (node.metadata?.composerContent || node.metadata?.prompt || "").trim();
    if (!prompt) {
        const nodeById = new Map(allNodes.map((item) => [item.id, item]));
        const upstreamTexts: string[] = [];
        for (const edge of connections) {
            if (edge.toNodeId !== node.id) continue;
            const source = nodeById.get(edge.fromNodeId);
            if (!source || source.type !== CanvasNodeType.Text) continue;
            const text = (source.metadata?.content || source.metadata?.composerContent || source.metadata?.prompt || "").trim();
            if (text) upstreamTexts.push(text);
        }
        prompt = upstreamTexts.join("\n\n");
    }

    const coverResourceId = canvasNodeResourceId(node) || undefined;
    const coverPreviewUrl =
        (coverResourceId ? resourceFileUrl(coverResourceId) : undefined) ||
        node.metadata?.previewContent ||
        node.metadata?.content ||
        undefined;
    const aspectRatio =
        normalizeTemplateAspectRatio(node.metadata?.lingshuAspectRatio) ??
        normalizeTemplateAspectRatio(node.metadata?.size) ??
        nearestStandardAspectRatio(node.metadata?.naturalWidth || node.width, node.metadata?.naturalHeight || node.height);

    return {
        title: deriveDraftTitle(node.title, prompt),
        prompt,
        aspectRatio,
        coverResourceId,
        coverPreviewUrl,
    };
}

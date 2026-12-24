import type { ReactNode } from "react";
import { BookmarkPlus, Brush, Copy, Crop, Download, LayoutGrid, Lock, LockOpen, Maximize2, Palette, PencilLine, Sparkles, Upload } from "lucide-react";

import type { ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import type { CanvasNodeData } from "@/types/canvas";
import type { NodeToolbarGroup } from "@/lib/canvas/tool-registry";
import type { CanvasWorkflowContribution } from "@/lib/canvas/workflow-capability";

export type ImageNodeActionToolId =
    | "view"
    | "annotation"
    | "maskEdit"
    | "crop"
    | "split"
    | "colorGrade"
    | "reversePrompt"
    | "copyPrompt"
    | "saveAsTemplate"
    | "replace"
    | "resize"
    | "export";

export const LINGSHU_IMAGE_TOOLBAR_TOOL_IDS: readonly ImageNodeActionToolId[] = [
    "view",
    "annotation",
    "maskEdit",
    "crop",
    "split",
    "colorGrade",
    "reversePrompt",
    "copyPrompt",
    "saveAsTemplate",
    "replace",
    "resize",
    "export",
] as const;

export type ImageToolHandlers = {
    onUpload: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onCopyPrompt: (node: CanvasNodeData) => void;
    onSaveAsTemplate?: (node: CanvasNodeData) => void;
    onExport?: (node: CanvasNodeData) => void;
    onColorGrade?: (node: CanvasNodeData) => void;
    onMaskEdit?: (node: CanvasNodeData) => void;
    onSplit?: (node: CanvasNodeData, params: ImageSplitParams) => void;
    onReversePrompt?: (node: CanvasNodeData) => void;
    // Retained as optional compatibility callbacks during Stage 2 convergence (hidden from toolbar).
    onEmotion?: (node: CanvasNodeData) => void;
    onPortraitTexture?: (node: CanvasNodeData) => void;
    onMatting?: (node: CanvasNodeData) => void;
    onLayerSplit?: (node: CanvasNodeData) => void;
    onUpscale?: (node: CanvasNodeData) => void;
    onSuperResolve?: (node: CanvasNodeData) => void;
    onAngle?: (node: CanvasNodeData) => void;
    onLighting?: (node: CanvasNodeData) => void;
    onDirectorStage?: (node: CanvasNodeData) => void;
    onPanorama?: (node: CanvasNodeData) => void;
};

type ImageToolDefinition = {
    workflow?: CanvasWorkflowContribution;
    id: ImageNodeActionToolId;
    label: string | ((node: CanvasNodeData) => string);
    icon: (node: CanvasNodeData) => ReactNode;
    group: NodeToolbarGroup;
    order: number;
    section?: string;
    description?: string;
    active?: (node: CanvasNodeData) => boolean;
    disabled?: (node: CanvasNodeData) => boolean;
    run: (node: CanvasNodeData, handlers: ImageToolHandlers) => void;
};

const imageToolDefinitions: ImageToolDefinition[] = [
    {
        id: "annotation",
        workflow: { mode: "manual", reason: "透明层标注编辑，直通 Lingshu --markup" },
        section: "基础编辑",
        description: "透明层标注编辑（Lingshu Markup）",
        label: "标注",
        icon: () => <PencilLine className="size-3.5" />,
        group: "process",
        order: 10,
        run: (node, handlers) => handlers.onAnnotate(node),
    },
    {
        id: "maskEdit",
        workflow: { mode: "manual", reason: "画笔涂抹局部重绘，直通 Lingshu --markup" },
        section: "基础编辑",
        description: "自由画笔涂抹局部区域重绘（Lingshu Markup）",
        label: "局部重绘",
        icon: () => <Brush className="size-3.5" />,
        group: "process",
        order: 15,
        run: (node, handlers) => handlers.onMaskEdit?.(node),
    },
    {
        id: "crop",
        workflow: { operationId: "image.crop", outputType: "image" },
        label: "裁切",
        section: "基础编辑",
        description: "本地裁切保留所选区域",
        icon: () => <Crop className="size-3.5" />,
        group: "process",
        order: 20,
        run: (node, handlers) => handlers.onCrop(node),
    },
    {
        id: "colorGrade",
        workflow: { mode: "manual", reason: "本地实时调色并保存为新图片节点" },
        label: "调色",
        section: "基础编辑",
        description: "调节亮度、对比度、饱和度与色相并保存新图",
        icon: () => <Palette className="size-3.5" />,
        group: "process",
        order: 25,
        run: (node, handlers) => handlers.onColorGrade?.(node),
    },
    {
        id: "split",
        workflow: { operationId: "image.split", outputType: "image" },
        label: "宫格切分",
        section: "图片工具",
        description: "按 2×2 / 3×3 / 自定义行列切分为多个连线子节点",
        icon: () => <LayoutGrid className="size-3.5" />,
        group: "process",
        order: 30,
        run: (node, handlers) => handlers.onSplit?.(node, { rows: 2, columns: 2 }),
    },
    {
        id: "reversePrompt",
        workflow: { mode: "manual", reason: "多模态识图反推生图提示词" },
        label: "反推提示词",
        section: "图片工具",
        description: "识图反推生图提示词并流式写入连线文本节点",
        icon: () => <Sparkles className="size-3.5" />,
        group: "process",
        order: 35,
        run: (node, handlers) => handlers.onReversePrompt?.(node),
    },
    {
        id: "copyPrompt",
        section: "生成信息",
        label: "复制提示词",
        icon: () => <Copy className="size-3.5" />,
        group: "more",
        order: 40,
        run: (node, handlers) => handlers.onCopyPrompt(node),
    },
    {
        id: "saveAsTemplate",
        section: "生成信息",
        label: "存为模板",
        description: "保存当前图片与提示词为可复用模板",
        icon: () => <BookmarkPlus className="size-3.5" />,
        group: "workspace",
        order: 42,
        run: (node, handlers) => handlers.onSaveAsTemplate?.(node),
    },
    {
        id: "replace",
        label: "替换图片",
        icon: () => <Upload className="size-3.5" />,
        group: "more",
        section: "素材",
        order: 45,
        run: (node, handlers) => handlers.onUpload(node),
    },
    {
        id: "resize",
        label: (node) => (node.metadata?.freeResize ? "锁定宽高比" : "解除宽高比锁定"),
        section: "节点管理",
        active: (node) => !node.metadata?.freeResize,
        disabled: (node) => Boolean(node.metadata?.locked),
        icon: (node) => (node.metadata?.freeResize ? <LockOpen className="size-3.5" /> : <Lock className="size-3.5" />),
        group: "more",
        order: 70,
        run: (node, handlers) => handlers.onToggleFreeResize(node),
    },
    {
        id: "view",
        label: "大图预览",
        icon: () => <Maximize2 className="size-3.5" />,
        group: "utility",
        order: 10,
        run: (node, handlers) => handlers.onViewImage(node),
    },
    {
        id: "export",
        label: "导出原图",
        icon: () => <Download className="size-3.5" />,
        group: "utility",
        order: 20,
        run: (node, handlers) => handlers.onExport?.(node),
    },
];

export function buildImageToolbarTools(node: CanvasNodeData, handlers: ImageToolHandlers) {
    return imageToolDefinitions
        .filter((tool) => {
            if (tool.id === "export") return Boolean(handlers.onExport);
            if (tool.id === "colorGrade") return Boolean(handlers.onColorGrade);
            if (tool.id === "maskEdit") return Boolean(handlers.onMaskEdit);
            if (tool.id === "split") return Boolean(handlers.onSplit);
            if (tool.id === "reversePrompt") return Boolean(handlers.onReversePrompt);
            if (tool.id === "saveAsTemplate") return Boolean(handlers.onSaveAsTemplate);
            return true;
        })
        .map((tool) => ({
            id: tool.id,
            label: resolveToolText(tool.label, node),
            icon: tool.icon(node),
            group: tool.group,
            order: tool.order,
            section: tool.section,
            description: tool.description,
            active: tool.active?.(node),
            disabled: tool.disabled?.(node),
            onClick: () => tool.run(node, handlers),
        }));
}

export function listImageWorkflowTools(node: CanvasNodeData) {
    return imageToolDefinitions
        .filter((tool) => tool.workflow)
        .map((tool) => ({
            id: `image.${tool.id}`,
            label: resolveToolText(tool.label, node),
            icon: tool.icon(node),
            workflow: tool.workflow || { mode: "manual" as const },
            description: tool.description,
        }));
}

function resolveToolText(value: string | ((node: CanvasNodeData) => string), node: CanvasNodeData) {
    return typeof value === "function" ? value(node) : value;
}

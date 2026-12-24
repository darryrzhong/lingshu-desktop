import { Folder, UploadCloud } from "lucide-react";

import { getNodeIcon } from "@/lib/canvas/node-registry";
import { registerAddNodeMenuCommands, type AddNodeMenuCommand } from "@/lib/canvas/tool-registry";
import { CanvasNodeType } from "@/types/canvas";

/** 灵枢纯图片工作台创建菜单命令（严格白名单：图片生成、导入本地图片、文本提示词、手绘画板、版本对比、分组框）。 */
function nodeCommand(
    type: CanvasNodeType,
    label: string,
    rest: Omit<AddNodeMenuCommand, "id" | "label" | "icon" | "section">,
): AddNodeMenuCommand {
    return { id: type, label, icon: getNodeIcon(type), section: "node", ...rest };
}

export const addNodeMenuCommands: AddNodeMenuCommand[] = [
    // 创作节点
    nodeCommand(CanvasNodeType.Image, "图片生成节点", {
        defaultOrder: 10,
        run: (ctx) => ctx.handlers.onAddImage(),
    }),
    nodeCommand(CanvasNodeType.Text, "文本提示词", {
        defaultOrder: 20,
        run: (ctx) => ctx.handlers.onAddText(),
    }),
    nodeCommand(CanvasNodeType.Drawing, "手绘画板", {
        defaultOrder: 30,
        run: (ctx) => ctx.handlers.onAddDrawing(),
    }),
    nodeCommand(CanvasNodeType.Compare, "版本对比", {
        defaultOrder: 40,
        run: (ctx) => ctx.handlers.onAddExtensionNode(CanvasNodeType.Compare),
    }),
    {
        id: "folder",
        label: "分组框",
        icon: <Folder />,
        section: "node",
        defaultOrder: 50,
        run: (ctx) => ctx.handlers.onAddFolder(),
    },
    // 导入资源
    {
        id: "upload",
        label: "导入本地图片",
        icon: <UploadCloud />,
        section: "resource",
        defaultOrder: 10,
        run: (ctx) => ctx.handlers.onUpload(),
    },
];

registerAddNodeMenuCommands(addNodeMenuCommands);

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CanvasImageCropEditor,
    computeCropBarViewportShift,
    moveImageCrop,
    resizeImageCrop,
} from "../src/components/canvas/canvas-node-crop-dialog";
import { canvasThemes } from "../src/lib/canvas-theme";

describe("CanvasImageCropEditor", () => {
    test("keeps moved and resized selections inside the image", () => {
        const moved = moveImageCrop({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, 0.5, -0.5);
        expect(moved.x).toBeCloseTo(0.2);
        expect({ ...moved, x: 0.2 }).toEqual({ x: 0.2, y: 0, width: 0.8, height: 0.8 });
        expect(resizeImageCrop({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, -0.5, -0.5, "nw")).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    });

    test("renders the image crop controls inline inside the original node with theme tokens", () => {
        const html = renderToStaticMarkup(<CanvasImageCropEditor imageUrl="data:image/png;base64,AAAA" imageDimensions={{ width: 1200, height: 800 }} onCancel={() => {}} onConfirm={() => {}} />);

        expect(html).toContain('data-image-crop-inline="true"');
        expect(html).toContain('aria-label="图片裁切选区"');
        expect(html).toContain('aria-label="取消裁切"');
        expect(html).toContain('aria-label="确认裁切"');
        expect(html).toContain("960 × 640");
        expect(html).toContain(canvasThemes.dark.toolbar.panel);
        expect(html).toContain(canvasThemes.dark.accent.primary);
        expect(html).toContain(canvasThemes.dark.accent.onPrimary);
        expect(html).not.toContain("ant-modal");
        expect(html).not.toContain("fixed inset-0");
    });

    test("lifts the crop confirm bar above the bottom dock when tall nodes near the viewport bottom", () => {
        const stageRect = { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 };

        // 正常居中且底部空间充足：不偏移
        const centered = computeCropBarViewportShift({
            stageRect,
            rootRect: { left: 520, top: 120, right: 920, bottom: 520, width: 400, height: 400 },
            barWidth: 180,
            barHeight: 44,
        });
        expect(centered).toEqual({ shiftX: 0, shiftY: 0 });

        // 9:16 高图底部延伸到底栏区域（y=860）：浮条自然 top=872 > maxTop=768，抬升 -104px
        const nearBottom = computeCropBarViewportShift({
            stageRect,
            rootRect: { left: 560, top: 80, right: 880, bottom: 860, width: 320, height: 780 },
            barWidth: 180,
            barHeight: 44,
        });
        expect(nearBottom).toEqual({ shiftX: 0, shiftY: -104 });

        // 贴近左边缘且超底：同时向右收进并向上抬升
        const nearBottomLeft = computeCropBarViewportShift({
            stageRect,
            rootRect: { left: -40, top: 120, right: 100, bottom: 920, width: 140, height: 800 },
            barWidth: 180,
            barHeight: 44,
        });
        expect(nearBottomLeft.shiftX).toBeGreaterThan(0);
        expect(nearBottomLeft.shiftY).toBe(-164);

        // 极窄视口：不产生 NaN，居中对齐视口
        const narrowStage = computeCropBarViewportShift({
            stageRect: { left: 0, top: 0, right: 140, bottom: 120, width: 140, height: 120 },
            rootRect: { left: 10, top: 20, right: 130, bottom: 200, width: 120, height: 180 },
            barWidth: 180,
            barHeight: 44,
        });
        expect(Number.isFinite(narrowStage.shiftX)).toBe(true);
        expect(narrowStage.shiftY).toBe(-200);
    });

    test("hides the prompt panel and node toolbar when entering crop mode", async () => {
        const fs = await import("node:fs");
        const path = await import("node:path");
        const overlaysPath = path.resolve(import.meta.dir, "../src/pages/canvas/canvas-project-overlays.tsx");
        const source = fs.readFileSync(overlaysPath, "utf8");
        expect(source).toContain("!cropNodeId &&");
        expect(source).toContain("annotationNodeId || cropNodeId ||");
        expect(source).toMatch(/onCrop=\{\(node\) => \{[^}]*setDialogNodeId\(null\);[^}]*setAnnotationNodeId\(null\);[^}]*setCropNodeId\(node\.id\);/);
    });
});

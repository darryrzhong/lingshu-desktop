import assert from "node:assert/strict";
import test from "node:test";

import { sanitizeLingshuMarkupConfig } from "@/lib/canvas/lingshu-markup-edit";
import type { LingshuModelOption } from "@/lib/lingshu-image-settings";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import {
    buildLingshuMarkupMaskPixels,
    isLingshuModelUnsupportedForMarkup,
    resolveInitialLingshuMaskEditConfig,
    resolveMaskEditCursor,
} from "./canvas-node-mask-edit-dialog";

test("buildLingshuMarkupMaskPixels exports transparent background + visible translucent red brush strokes", () => {
    const src = new Uint8ClampedArray([
        0, 0, 0, 255,
        0, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
    ]);
    const result = buildLingshuMarkupMaskPixels(src, 2, 2);
    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.paintedPixels, 1);
    assert.equal(result.transparentPixels, 3);
    assert.equal(result.rgba[0], 239);
    assert.equal(result.rgba[1], 68);
    assert.equal(result.rgba[2], 68);
    assert.ok(result.rgba[3]! > 0 && result.rgba[3]! < 255);
    assert.equal(result.rgba[7], 0);
    assert.equal(result.rgba[11], 0);
    assert.equal(result.rgba[15], 0);
});

test("buildLingshuMarkupMaskPixels rejects empty mask canvas", () => {
    const empty = new Uint8ClampedArray(2 * 2 * 4);
    const result = buildLingshuMarkupMaskPixels(empty, 2, 2);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "empty_markup");
});

test("buildLingshuMarkupMaskPixels rejects fully painted mask with no transparent pixels remaining", () => {
    const full = new Uint8ClampedArray([
        0, 0, 0, 255,
        0, 0, 0, 255,
        0, 0, 0, 255,
        0, 0, 0, 255,
    ]);
    const result = buildLingshuMarkupMaskPixels(full, 2, 2);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "missing_transparency");
    assert.ok(result.message.includes("保留未修改区域"));
});

test("resolveInitialLingshuMaskEditConfig locks Images mode and falls back from unsupported gpt-image-2", () => {
    const base: AiConfig = {
        ...defaultConfig,
        model: "gpt-image-2",
        imageModel: "gpt-image-2",
        lingshuApiMode: "responses",
        outputFormat: "gif",
        count: "4",
    };
    const resolved = resolveInitialLingshuMaskEditConfig(base, "gpt-image-2", { width: 1920, height: 1080 });
    assert.equal(resolved.lingshuApiMode, "images");
    assert.equal(resolved.model, "auto");
    assert.equal(resolved.count, "1");
    assert.equal(resolved.outputFormat, "jpeg");
    assert.equal(resolved.lingshuAspectRatio, "16:9");
});

test("sanitizeLingshuMarkupConfig honors explicit config overrides when preferConfigOverrides is true", () => {
    const merged: AiConfig = {
        ...defaultConfig,
        model: "gpt-image-2.6-flare",
        lingshuApiMode: "responses",
        lingshuAspectRatio: "16:9",
        lingshuResolution: "2K",
        outputFormat: "png",
        quality: "xhigh",
    };
    const sanitized = sanitizeLingshuMarkupConfig(merged, {
        sourceNode: {
            width: 320,
            height: 320,
            metadata: {
                lingshuAspectRatio: "1:1",
                lingshuResolution: "1K",
                outputFormat: "jpeg",
            },
        },
        naturalWidth: 1024,
        naturalHeight: 1024,
        preferConfigOverrides: true,
    });
    assert.equal(sanitized.lingshuApiMode, "images");
    assert.equal(sanitized.model, "gpt-image-2.6-flare");
    assert.equal(sanitized.lingshuAspectRatio, "16:9");
    assert.equal(sanitized.lingshuResolution, "2K");
    assert.equal(sanitized.outputFormat, "png");
    assert.equal(sanitized.count, "1");
});

test("isLingshuModelUnsupportedForMarkup detects models that do not declare markup support", () => {
    const models: LingshuModelOption[] = [
        { id: "auto", label: "Auto", isAuto: true, qualities: ["high"], formats: ["jpeg"], markup: true },
        { id: "gpt-image-2.6-flare", label: "Flare", qualities: ["high"], formats: ["jpeg"], markup: true },
        { id: "custom-no-markup", label: "Legacy", qualities: ["high"], formats: ["jpeg"], markup: false },
    ];
    assert.equal(isLingshuModelUnsupportedForMarkup("auto", models), false);
    assert.equal(isLingshuModelUnsupportedForMarkup("gpt-image-2.6-flare", models), false);
    assert.equal(isLingshuModelUnsupportedForMarkup("gpt-image-2", models), true);
    assert.equal(isLingshuModelUnsupportedForMarkup("custom-no-markup", models), true);
});

test("resolveMaskEditCursor returns distinct SVG icon cursors for paint and erase modes", () => {
    const paintCursor = resolveMaskEditCursor("paint");
    const eraseCursor = resolveMaskEditCursor("erase");
    assert.ok(paintCursor.startsWith('url("data:image/svg+xml,'));
    assert.ok(eraseCursor.startsWith('url("data:image/svg+xml,'));
    assert.notEqual(paintCursor, eraseCursor);
    assert.ok(paintCursor.endsWith(", crosshair"));
    assert.ok(eraseCursor.endsWith(", cell"));
});

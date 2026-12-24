import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";

import { WorkspaceBrandLink } from "@/components/layout/workspace-brand-link";
import {
    brandStudioLabel,
    DEFAULT_PUBLIC_APPEARANCE,
    normalizePublicAppearance,
    useAppearanceStore,
} from "@/stores/use-appearance-store";

const WEB_ROOT = resolve(import.meta.dir, "..");

describe("Stage 3B 前端物理瘦身与灵枢品牌化", () => {
    test("web/index.html 使用灵枢画布标题、图标与纯图片工作台描述", () => {
        const html = readFileSync(resolve(WEB_ROOT, "index.html"), "utf8");
        expect(html).toContain("<title>灵枢画布</title>");
        expect(html).toContain("Lingshu Desktop");
        expect(html).toContain('href="/lingshu-logo.svg"');
        expect(html).not.toContain("<title>BeefTV</title>");
        expect(html).not.toContain("beef-logo.png");
    });

    test("默认外观与品牌组件使用「灵枢画布」并在未配置旧 BeefTV 返回时自动回退", () => {
        expect(DEFAULT_PUBLIC_APPEARANCE.brandName).toBe("灵枢画布");
        expect(DEFAULT_PUBLIC_APPEARANCE.brandSlug).toBe("lingshu-desktop");
        expect(DEFAULT_PUBLIC_APPEARANCE.seoTitle).toBe("灵枢画布");
        expect(DEFAULT_PUBLIC_APPEARANCE.logoUrl).toBe("/lingshu-logo.svg");
        expect(DEFAULT_PUBLIC_APPEARANCE.darkLogoUrl).toBe("/lingshu-logo.svg");
        expect(brandStudioLabel(DEFAULT_PUBLIC_APPEARANCE)).toBe("LINGSHU DESKTOP");
        const loaderCss = readFileSync(resolve(WEB_ROOT, "src/styles/globals/shell/route-and-fullscreen-loaders.css"), "utf8");
        expect(loaderCss).toContain("/lingshu-mark-mask.svg");
        expect(loaderCss).not.toContain("beef-logo.png");

        const legacyUnconfigured = normalizePublicAppearance({
            brandName: "BeefTV",
            brandSlug: "beeftv",
            seoTitle: "BeefTV",
            seoDescription: "BeefTV，本地优先的开源 AI 视频创作工作台。",
            configured: false,
        });
        expect(legacyUnconfigured.brandName).toBe("灵枢画布");
        expect(legacyUnconfigured.brandSlug).toBe("lingshu-desktop");
        expect(legacyUnconfigured.seoTitle).toBe("灵枢画布");

        const customConfigured = normalizePublicAppearance({
            brandName: "内部设计工坊",
            brandSlug: "design-lab",
            configured: true,
        });
        expect(customConfigured.brandName).toBe("内部设计工坊");
        expect(customConfigured.brandSlug).toBe("design-lab");

        const prev = useAppearanceStore.getState().appearance;
        useAppearanceStore.setState({ appearance: DEFAULT_PUBLIC_APPEARANCE });
        try {
            const markup = renderToStaticMarkup(
                <MemoryRouter>
                    <WorkspaceBrandLink className="brand-link" showWordmark />
                </MemoryRouter>,
            );
            expect(markup).toContain("灵枢画布");
            expect(markup).not.toContain("BeefTV");
        } finally {
            useAppearanceStore.setState({ appearance: prev });
        }
    });

    test("package.json 已移除全部 3D / 视频播放器 / Shiki 重型无用依赖及 Vidstack patch", () => {
        const pkg = JSON.parse(readFileSync(resolve(WEB_ROOT, "package.json"), "utf8")) as {
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
            patchedDependencies?: Record<string, string>;
        };
        const allDeps = {
            ...(pkg.dependencies ?? {}),
            ...(pkg.devDependencies ?? {}),
        };
        for (const removed of [
            "three",
            "@types/three",
            "three-stdlib",
            "@react-three/fiber",
            "@react-three/drei",
            "@vidstack/react",
            "@fix-webm-duration/fix",
            "shiki",
        ]) {
            expect(allDeps[removed]).toBeUndefined();
        }
        expect(Object.keys(pkg.patchedDependencies ?? {}).some((k) => k.includes("vidstack"))).toBe(false);
    });

    test("3D 模型文件与已下线重模块源码目录均已物理删除", () => {
        for (const rel of [
            "public/canvas/models",
            "src/pages/create",
            "src/pages/skills",
            "src/pages/plugins",
            "src/pages/agents",
            "src/pages/extensions",
            "src/pages/dev",
            "src/components/canvas/director-v2",
            "src/lib/director-v2",
            "src/components/cloud-sync",
            "src/components/ai",
            "src/components/video-player.tsx",
            "src/components/canvas/nodes/panorama-node.tsx",
            "src/components/canvas/canvas-timeline-dialog.tsx",
            "src/components/canvas/canvas-node-lighting-dialog.tsx",
            "src/pages/canvas/canvas-assistant-sidebar.tsx",
        ]) {
            expect(existsSync(resolve(WEB_ROOT, rel))).toBe(false);
        }
    });
});

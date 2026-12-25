import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { markSecondaryDesktopWindow } from "@/lib/desktop-shell";
import {
    promptTemplateMediaUrl,
    resolvePromptTemplateApiUrl,
    resolvePromptTemplateOriginalUrl,
    resolvePromptTemplateThumbUrl,
} from "@/services/api/prompt-templates";
import { apiBaseURL, configureApiRuntime } from "@/services/api/request";

const originalWindow = globalThis.window;
const originalApiBaseURL = apiBaseURL;

function setMockWindowLocation(location: { protocol: string; hostname: string; host: string }) {
    Object.defineProperty(globalThis, "window", {
        value: { location },
        configurable: true,
        writable: true,
    });
}

afterEach(() => {
    markSecondaryDesktopWindow(false);
    configureApiRuntime(originalApiBaseURL);
    if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
    } else {
        Object.defineProperty(globalThis, "window", {
            value: originalWindow,
            configurable: true,
            writable: true,
        });
    }
});

describe("prompt template media URL resolution", () => {
    test("uses same-origin /api inside Wails desktop shell even when apiBaseURL is loopback", () => {
        setMockWindowLocation({ protocol: "wails:", hostname: "wails", host: "wails" });
        configureApiRuntime("http://127.0.0.1:43123/api", "desktop-launch-token");

        assert.equal(
            resolvePromptTemplateApiUrl("/api/workspace/lingshu/prompt-templates/media/thumb/case-1.webp?v=2026.12.24"),
            "/api/workspace/lingshu/prompt-templates/media/thumb/case-1.webp?v=2026.12.24",
        );
        assert.equal(
            promptTemplateMediaUrl("original", "case-1.webp", "2026.12.24"),
            "/api/workspace/lingshu/prompt-templates/media/original/case-1.webp?v=2026.12.24",
        );
        assert.equal(
            resolvePromptTemplateThumbUrl({ thumbUrl: "", thumbFile: "case-1.webp" }, "2026.12.24"),
            "/api/workspace/lingshu/prompt-templates/media/thumb/case-1.webp?v=2026.12.24",
        );
        assert.equal(
            resolvePromptTemplateThumbUrl({ thumbUrl: "", coverResourceId: "res-123" }),
            "/api/resources/res-123/file",
        );
    });

    test("uses same-origin /api inside secondary desktop workspace windows", () => {
        setMockWindowLocation({ protocol: "http:", hostname: "127.0.0.1", host: "127.0.0.1:52001" });
        markSecondaryDesktopWindow(true);
        configureApiRuntime("http://127.0.0.1:43123/api", "desktop-launch-token");

        assert.equal(
            resolvePromptTemplateOriginalUrl(
                {
                    thumbUrl: "/api/workspace/lingshu/prompt-templates/media/thumb/case-2.webp?v=1",
                    originalUrl: "/api/workspace/lingshu/prompt-templates/media/original/case-2.webp?v=1",
                },
                "1",
            ),
            "/api/workspace/lingshu/prompt-templates/media/original/case-2.webp?v=1",
        );
    });

    test("uses configured apiBaseURL in non-desktop browser environments", () => {
        setMockWindowLocation({ protocol: "http:", hostname: "localhost", host: "localhost:3000" });
        configureApiRuntime("http://127.0.0.1:8080/api");

        assert.equal(
            resolvePromptTemplateApiUrl("/api/workspace/lingshu/prompt-templates/media/thumb/case-3.webp"),
            "http://127.0.0.1:8080/api/workspace/lingshu/prompt-templates/media/thumb/case-3.webp",
        );
        assert.equal(
            promptTemplateMediaUrl("thumb", "case-3.webp", "1"),
            "http://127.0.0.1:8080/api/workspace/lingshu/prompt-templates/media/thumb/case-3.webp?v=1",
        );
    });

    test("preserves absolute/data/blob URLs and handles empty input", () => {
        setMockWindowLocation({ protocol: "wails:", hostname: "wails", host: "wails" });
        configureApiRuntime("http://127.0.0.1:43123/api", "desktop-launch-token");

        assert.equal(resolvePromptTemplateApiUrl("https://cdn.example.com/a.webp"), "https://cdn.example.com/a.webp");
        assert.equal(resolvePromptTemplateApiUrl("data:image/png;base64,abc"), "data:image/png;base64,abc");
        assert.equal(resolvePromptTemplateApiUrl("blob:wails://wails/123"), "blob:wails://wails/123");
        assert.equal(resolvePromptTemplateApiUrl(""), "");
        assert.equal(resolvePromptTemplateApiUrl(null), "");
    });
});

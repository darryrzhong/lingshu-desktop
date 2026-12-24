import type { PromptTemplateCategoryId, PromptTemplateItem } from "@/services/api/prompt-templates";

export type PromptTemplateCategoryFilter = "all" | "favorites" | "custom" | PromptTemplateCategoryId;
export type PromptTemplateOrientation = "portrait" | "square" | "landscape";
export type PromptTemplateOrientationFilter = "all" | PromptTemplateOrientation;
export type PromptTemplateSortMode = "featured" | "newest";

export type PromptTemplateFilterOptions = {
    query?: string;
    category?: PromptTemplateCategoryFilter;
    orientation?: PromptTemplateOrientationFilter;
    sort?: PromptTemplateSortMode;
};

export const PROMPT_TEMPLATE_CATEGORIES: ReadonlyArray<{ id: PromptTemplateCategoryId; label: string }> = [
    { id: "photography", label: "人像摄影" },
    { id: "poster", label: "创意海报" },
    { id: "brand", label: "品牌 Logo" },
    { id: "infographic", label: "信息图" },
    { id: "illustration", label: "插画 3D" },
    { id: "product", label: "产品电商" },
    { id: "ui", label: "界面设计" },
    { id: "scene", label: "场景与艺术" },
];

export const PROMPT_TEMPLATE_CATEGORY_LABELS: Readonly<Record<PromptTemplateCategoryId, string>> = {
    photography: "人像摄影",
    poster: "创意海报",
    brand: "品牌 Logo",
    infographic: "信息图",
    illustration: "插画 3D",
    product: "产品电商",
    ui: "界面设计",
    scene: "场景与艺术",
};

export const PROMPT_TEMPLATE_ASPECT_RATIO_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
    { value: "", label: "自动" },
    { value: "1:1", label: "1:1 方图" },
    { value: "3:4", label: "3:4 竖图" },
    { value: "4:3", label: "4:3 横图" },
    { value: "2:3", label: "2:3 竖图" },
    { value: "3:2", label: "3:2 横图" },
    { value: "9:16", label: "9:16 竖屏" },
    { value: "16:9", label: "16:9 横屏" },
];

export function getPromptTemplateCategoryLabel(category: string): string {
    return PROMPT_TEMPLATE_CATEGORY_LABELS[category as PromptTemplateCategoryId] || category;
}

export function getPromptTemplateAspectValue(
    item: Pick<PromptTemplateItem, "aspectRatio" | "thumbWidth" | "thumbHeight" | "naturalWidth" | "naturalHeight">,
): number {
    if (item.thumbWidth && item.thumbHeight && item.thumbWidth > 0 && item.thumbHeight > 0) {
        return item.thumbWidth / item.thumbHeight;
    }
    if (item.naturalWidth && item.naturalHeight && item.naturalWidth > 0 && item.naturalHeight > 0) {
        return item.naturalWidth / item.naturalHeight;
    }
    const raw = (item.aspectRatio || "").trim();
    const match = raw.match(/^(\d+(?:\.\d+)?)\s*[:xX]\s*(\d+(?:\.\d+)?)$/);
    if (match) {
        const w = Number(match[1]);
        const h = Number(match[2]);
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
            return w / h;
        }
    }
    return 1;
}

export function getPromptTemplateOrientation(
    item: Pick<PromptTemplateItem, "aspectRatio" | "thumbWidth" | "thumbHeight" | "naturalWidth" | "naturalHeight">,
): PromptTemplateOrientation {
    const ratio = getPromptTemplateAspectValue(item);
    if (ratio < 0.92) return "portrait";
    if (ratio > 1.08) return "landscape";
    return "square";
}

export function matchesPromptTemplateQuery(item: PromptTemplateItem, rawQuery: string): boolean {
    const trimmed = rawQuery.trim().toLowerCase();
    if (!trimmed) return true;

    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;

    const categoryLabel = getPromptTemplateCategoryLabel(item.category).toLowerCase();
    const title = (item.title || "").toLowerCase();
    const prompt = (item.prompt || "").toLowerCase();
    const category = (item.category || "").toLowerCase();
    const tags = (item.tags || []).map((tag) => tag.toLowerCase());
    const sourceLabel = (item.sourceLabel || "").toLowerCase();
    const caseNumStr = typeof item.caseNumber === "number" && item.caseNumber > 0 ? String(item.caseNumber) : "";
    const caseHashStr = caseNumStr ? `#${caseNumStr}` : "";

    return tokens.every((token) => {
        if (caseHashStr && (token === caseHashStr || (token.startsWith("#") && caseHashStr === token))) {
            return true;
        }
        if (caseNumStr && token === caseNumStr) {
            return true;
        }
        if (title.includes(token)) return true;
        if (prompt.includes(token)) return true;
        if (categoryLabel.includes(token) || category.includes(token)) return true;
        if (sourceLabel && sourceLabel.includes(token)) return true;
        return tags.some((tag) => tag.includes(token));
    });
}

function compareByNewest(a: PromptTemplateItem, b: PromptTemplateItem): number {
    if (a.source === "custom" && b.source === "custom") {
        const timeA = Date.parse(a.updatedAt || a.createdAt || "") || 0;
        const timeB = Date.parse(b.updatedAt || b.createdAt || "") || 0;
        if (timeA !== timeB) return timeB - timeA;
        return b.id.localeCompare(a.id);
    }
    if (a.source === "custom" && b.source !== "custom") return -1;
    if (a.source !== "custom" && b.source === "custom") return 1;
    const numA = a.caseNumber ?? 0;
    const numB = b.caseNumber ?? 0;
    if (numA !== numB) return numB - numA;
    return b.id.localeCompare(a.id);
}

function compareByFeatured(a: PromptTemplateItem, b: PromptTemplateItem): number {
    if (a.source === "custom" && b.source !== "custom") return -1;
    if (a.source !== "custom" && b.source === "custom") return 1;
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    return compareByNewest(a, b);
}

export function filterPromptTemplates(
    items: readonly PromptTemplateItem[],
    options: PromptTemplateFilterOptions = {},
): PromptTemplateItem[] {
    const category = options.category ?? "all";
    const orientation = options.orientation ?? "all";
    const sort = options.sort ?? "featured";
    const query = options.query ?? "";

    const filtered = items.filter((item) => {
        if (category === "favorites") {
            if (!item.favorited) return false;
        } else if (category === "custom") {
            if (item.source !== "custom") return false;
        } else if (category !== "all") {
            if (item.category !== category) return false;
        }

        if (orientation !== "all") {
            if (getPromptTemplateOrientation(item) !== orientation) return false;
        }

        if (query.trim()) {
            if (!matchesPromptTemplateQuery(item, query)) return false;
        }

        return true;
    });

    return filtered.sort(sort === "newest" ? compareByNewest : compareByFeatured);
}

export function findRelatedPromptTemplates(
    target: PromptTemplateItem,
    allItems: readonly PromptTemplateItem[],
    limit = 6,
): PromptTemplateItem[] {
    if (limit <= 0) return [];
    const targetTags = new Set((target.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean));
    const targetRatio = getPromptTemplateAspectValue(target);
    const targetOrientation = getPromptTemplateOrientation(target);

    const scored: Array<{ item: PromptTemplateItem; score: number }> = [];
    for (const candidate of allItems) {
        if (candidate.id === target.id) continue;
        let score = 0;

        if (candidate.category === target.category) {
            score += 40;
        }

        if (targetTags.size > 0 && candidate.tags?.length) {
            let sharedTags = 0;
            for (const tag of candidate.tags) {
                if (targetTags.has(tag.trim().toLowerCase())) sharedTags += 1;
            }
            score += sharedTags * 14;
        }

        const candidateOrientation = getPromptTemplateOrientation(candidate);
        if (candidateOrientation === targetOrientation) {
            score += 8;
        }
        const candidateRatio = getPromptTemplateAspectValue(candidate);
        const ratioDelta = Math.abs(Math.log(Math.max(0.1, candidateRatio) / Math.max(0.1, targetRatio)));
        if (ratioDelta < 0.12) {
            score += 6;
        } else if (ratioDelta < 0.25) {
            score += 3;
        }

        if (candidate.featured) {
            score += 3;
        }
        if (candidate.thumbUrl) {
            score += 2;
        }

        scored.push({ item: candidate, score });
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return compareByFeatured(a.item, b.item);
    });

    return scored.slice(0, limit).map((entry) => entry.item);
}

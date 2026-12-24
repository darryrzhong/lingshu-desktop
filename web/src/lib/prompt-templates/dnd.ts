import type { PromptTemplateItem } from "@/services/api/prompt-templates";

export const CANVAS_PROMPT_TEMPLATE_DND_TYPE = "application/x-lingshu-prompt-template";

export type PromptTemplateDndPayload = {
    templateId: string;
    title: string;
    prompt: string;
    aspectRatio?: string;
    category?: string;
    source?: "builtin" | "custom";
    coverResourceId?: string;
    thumbUrl?: string;
    naturalWidth?: number;
    naturalHeight?: number;
};

export type PromptTemplateDragPayload = PromptTemplateDndPayload;

export function toPromptTemplateDndPayload(
    item: PromptTemplateItem | PromptTemplateDndPayload,
): PromptTemplateDndPayload {
    const templateId = "templateId" in item ? item.templateId : item.id;
    return {
        templateId,
        title: item.title,
        prompt: item.prompt,
        ...(item.aspectRatio ? { aspectRatio: item.aspectRatio } : {}),
        ...(item.category ? { category: item.category } : {}),
        ...(item.source ? { source: item.source } : {}),
        ...(item.coverResourceId ? { coverResourceId: item.coverResourceId } : {}),
        ...(item.thumbUrl ? { thumbUrl: item.thumbUrl } : {}),
        ...(typeof item.naturalWidth === "number" && item.naturalWidth > 0 ? { naturalWidth: item.naturalWidth } : {}),
        ...(typeof item.naturalHeight === "number" && item.naturalHeight > 0 ? { naturalHeight: item.naturalHeight } : {}),
    };
}

export function serializePromptTemplateDragPayload(
    item: PromptTemplateItem | PromptTemplateDndPayload,
): string {
    return JSON.stringify(toPromptTemplateDndPayload(item));
}

export function parsePromptTemplateDndPayload(raw: string): PromptTemplateDndPayload | null {
    if (!raw || typeof raw !== "string") return null;
    try {
        const parsed = JSON.parse(raw) as Partial<PromptTemplateDndPayload> | null;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        const templateId = typeof parsed.templateId === "string" ? parsed.templateId.trim() : "";
        const prompt = typeof parsed.prompt === "string" ? parsed.prompt : "";
        if (!templateId || !prompt.trim()) return null;
        const title = typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "提示词模板";
        const aspectRatio = typeof parsed.aspectRatio === "string" && parsed.aspectRatio.trim() ? parsed.aspectRatio.trim() : undefined;
        const category = typeof parsed.category === "string" && parsed.category.trim() ? parsed.category.trim() : undefined;
        const source = parsed.source === "builtin" || parsed.source === "custom" ? parsed.source : undefined;
        const coverResourceId = typeof parsed.coverResourceId === "string" && parsed.coverResourceId.trim() ? parsed.coverResourceId.trim() : undefined;
        const thumbUrl = typeof parsed.thumbUrl === "string" && parsed.thumbUrl.trim() ? parsed.thumbUrl.trim() : undefined;
        const naturalWidth = typeof parsed.naturalWidth === "number" && Number.isFinite(parsed.naturalWidth) && parsed.naturalWidth > 0 ? parsed.naturalWidth : undefined;
        const naturalHeight = typeof parsed.naturalHeight === "number" && Number.isFinite(parsed.naturalHeight) && parsed.naturalHeight > 0 ? parsed.naturalHeight : undefined;
        return {
            templateId,
            title,
            prompt,
            ...(aspectRatio ? { aspectRatio } : {}),
            ...(category ? { category } : {}),
            ...(source ? { source } : {}),
            ...(coverResourceId ? { coverResourceId } : {}),
            ...(thumbUrl ? { thumbUrl } : {}),
            ...(naturalWidth ? { naturalWidth } : {}),
            ...(naturalHeight ? { naturalHeight } : {}),
        };
    } catch {
        return null;
    }
}

export const parsePromptTemplateDragPayload = parsePromptTemplateDndPayload;

export function hasPromptTemplateDragData(
    dataTransfer: Pick<DataTransfer, "types"> | null | undefined,
): boolean {
    if (!dataTransfer?.types) return false;
    return Array.from(dataTransfer.types).includes(CANVAS_PROMPT_TEMPLATE_DND_TYPE);
}

export function writePromptTemplateDragData(
    dataTransfer: Pick<DataTransfer, "setData" | "effectAllowed">,
    item: PromptTemplateItem | PromptTemplateDndPayload,
): void {
    const payload = toPromptTemplateDndPayload(item);
    dataTransfer.effectAllowed = "copy";
    dataTransfer.setData(CANVAS_PROMPT_TEMPLATE_DND_TYPE, JSON.stringify(payload));
    dataTransfer.setData("text/plain", payload.prompt);
}

export const setPromptTemplateDragData = writePromptTemplateDragData;

export function readPromptTemplateDragData(
    dataTransfer: Pick<DataTransfer, "getData"> | null | undefined,
): PromptTemplateDndPayload | null {
    if (!dataTransfer) return null;
    const raw = dataTransfer.getData(CANVAS_PROMPT_TEMPLATE_DND_TYPE);
    return parsePromptTemplateDndPayload(raw);
}

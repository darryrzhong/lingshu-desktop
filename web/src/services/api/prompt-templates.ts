import { isManagedDesktopWindowOrigin } from "@/lib/desktop-shell";
import { apiBaseURL, http } from "@/services/api/request";

export const PROMPT_TEMPLATES_QUERY_KEY = ["workspace", "lingshu", "prompt-templates"] as const;
export const PROMPT_TEMPLATE_PACK_STATUS_QUERY_KEY = ["workspace", "lingshu", "prompt-templates", "pack-status"] as const;

export type PromptTemplateCategoryId =
    | "photography"
    | "poster"
    | "brand"
    | "infographic"
    | "illustration"
    | "product"
    | "ui"
    | "scene";

export type PromptTemplatePackState =
    | "idle"
    | "checking"
    | "downloading"
    | "verifying"
    | "extracting"
    | "installed"
    | "error"
    | "cancelled";

export type PromptTemplateReleaseManifest = {
    schemaVersion: number;
    packVersion: string;
    upstreamRepo: string;
    upstreamRef: string;
    caseCount: number;
    zipFileName: string;
    downloadUrl: string;
    sizeBytes: number;
    sha256: string;
    publishedAt: string;
    notes: string;
};

export type PromptTemplatePackStatus = {
    state: PromptTemplatePackState;
    installed: boolean;
    configured: boolean;
    releaseRepo: string;
    manifestUrl: string;
    installedVersion: string;
    installedAt: string;
    installedSha256: string;
    installedSource: "release" | "local-import" | "";
    caseCount: number;
    diskBytes: number;
    downloadedBytes: number;
    totalBytes: number;
    speedBytesPerSec: number;
    percent: number;
    extractProcessed: number;
    extractTotal: number;
    targetVersion: string;
    hasPartialDownload: boolean;
    errorMessage: string;
    latest?: PromptTemplateReleaseManifest | null;
    hasUpdate: boolean;
    lastCheckedAt?: string;
};

export type PackStatusSnapshot = PromptTemplatePackStatus;

export type PromptTemplateItem = {
    id: string;
    source: "builtin" | "custom";
    caseNumber?: number;
    title: string;
    prompt: string;
    category: PromptTemplateCategoryId;
    tags: string[];
    featured: boolean;
    favorited: boolean;
    thumbUrl: string;
    originalUrl: string;
    thumbFile?: string;
    originalFile?: string;
    coverResourceId?: string;
    thumbWidth?: number;
    thumbHeight?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    aspectRatio: string;
    sourceLabel?: string;
    sourceUrl?: string;
    createdAt?: string;
    updatedAt?: string;
};

export type PromptTemplateCategorySummary = {
    id: PromptTemplateCategoryId;
    label: string;
    count: number;
};

export type PromptTemplatesCatalogResponse = {
    packStatus: PromptTemplatePackStatus;
    categories: PromptTemplateCategorySummary[];
    favorites: string[];
    builtinCount: number;
    customCount: number;
    items: PromptTemplateItem[];
};

export type CheckPromptTemplatePackUpdateResponse = {
    configured: boolean;
    latest: PromptTemplateReleaseManifest | null;
    hasUpdate: boolean;
    installedVersion: string;
};

export type TogglePromptTemplateFavoriteResponse = {
    id: string;
    favorited: boolean;
    favorites: string[];
};

export type CustomPromptTemplateInput = {
    title: string;
    prompt: string;
    category: PromptTemplateCategoryId;
    tags?: string[];
    aspectRatio?: string;
    coverResourceId?: string;
};

export type CustomPromptTemplateMutationResponse = {
    item: PromptTemplateItem;
};

export type DeleteCustomPromptTemplateResponse = {
    deletedId: string;
    favorites: string[];
};

export type MaterializedPromptTemplateResource = {
    resourceId: string;
    url: string;
    storageKey: string;
    width: number;
    height: number;
    mimeType: string;
    deduplicated: boolean;
};

const PROMPT_TEMPLATES_BASE = "/workspace/lingshu/prompt-templates";
const PROMPT_TEMPLATES_LIST_TIMEOUT_MS = 20_000;
const PROMPT_TEMPLATES_PACK_OP_TIMEOUT_MS = 30_000;
const PROMPT_TEMPLATES_IMPORT_TIMEOUT_MS = 300_000;

export function isPromptTemplatePackBusy(state?: PromptTemplatePackState | null): boolean {
    return state === "checking" || state === "downloading" || state === "verifying" || state === "extracting";
}

/**
 * Resolve the API prefix for native `<img>` and same-origin media fetches.
 * Inside Wails desktop windows (`wails://`, `wails.localhost`, or secondary
 * workspace windows), native media elements cannot attach `X-Desktop-Token` to
 * cross-origin loopback URLs (`http://127.0.0.1:<port>/api/...`), so they must
 * use same-origin `/api` where Go's desktop asset proxy injects the token.
 */
function promptTemplateApiBase(): string {
    if (typeof window !== "undefined" && isManagedDesktopWindowOrigin(window.location)) {
        return "/api";
    }
    return String(apiBaseURL || "/api").replace(/\/+$/, "");
}

/**
 * Resolve backend-relative `/api/...` paths so `<img>` and media downloads work
 * identically in Vite dev proxy, Web mode, and Wails desktop runtime.
 */
export function resolvePromptTemplateApiUrl(rawUrl?: string | null): string {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return "";
    if (/^(?:https?:|data:|blob:)/i.test(trimmed)) return trimmed;
    const base = promptTemplateApiBase();
    if (trimmed === "/api") return base;
    if (trimmed.startsWith("/api/")) return `${base}${trimmed.slice(4)}`;
    if (trimmed.startsWith("/")) return `${base}${trimmed}`;
    return trimmed;
}

export function promptTemplateMediaUrl(
    variant: "thumb" | "original",
    filename: string,
    packVersion?: string,
): string {
    const cleanFile = filename.trim();
    if (!cleanFile) return "";
    const base = promptTemplateApiBase();
    const suffix = packVersion?.trim() ? `?v=${encodeURIComponent(packVersion.trim())}` : "";
    return `${base}${PROMPT_TEMPLATES_BASE}/media/${variant}/${encodeURIComponent(cleanFile)}${suffix}`;
}

export function resolvePromptTemplateThumbUrl(
    item: Pick<PromptTemplateItem, "thumbUrl" | "thumbFile" | "coverResourceId">,
    packVersion?: string,
): string {
    if (item.thumbUrl?.trim()) {
        return resolvePromptTemplateApiUrl(item.thumbUrl);
    }
    if (item.thumbFile?.trim()) {
        return promptTemplateMediaUrl("thumb", item.thumbFile, packVersion);
    }
    if (item.coverResourceId?.trim()) {
        return resolvePromptTemplateApiUrl(`/api/resources/${encodeURIComponent(item.coverResourceId.trim())}/file`);
    }
    return "";
}

export function resolvePromptTemplateOriginalUrl(
    item: Pick<PromptTemplateItem, "originalUrl" | "originalFile" | "thumbUrl" | "thumbFile" | "coverResourceId">,
    packVersion?: string,
): string {
    if (item.originalUrl?.trim()) {
        return resolvePromptTemplateApiUrl(item.originalUrl);
    }
    if (item.originalFile?.trim()) {
        return promptTemplateMediaUrl("original", item.originalFile, packVersion);
    }
    return resolvePromptTemplateThumbUrl(item, packVersion);
}

function normalizePromptTemplateItem(item: PromptTemplateItem, packVersion?: string): PromptTemplateItem {
    return {
        ...item,
        tags: Array.isArray(item.tags) ? item.tags : [],
        thumbUrl: resolvePromptTemplateThumbUrl(item, packVersion),
        originalUrl: resolvePromptTemplateOriginalUrl(item, packVersion),
    };
}

export async function listPromptTemplates(signal?: AbortSignal): Promise<PromptTemplatesCatalogResponse> {
    const data = await http.get<PromptTemplatesCatalogResponse>(PROMPT_TEMPLATES_BASE, {
        signal,
        timeout: PROMPT_TEMPLATES_LIST_TIMEOUT_MS,
    });
    const packVersion = data.packStatus?.installedVersion;
    return {
        ...data,
        categories: Array.isArray(data.categories) ? data.categories : [],
        favorites: Array.isArray(data.favorites) ? data.favorites : [],
        items: Array.isArray(data.items)
            ? data.items.map((item) => normalizePromptTemplateItem(item, packVersion))
            : [],
    };
}

export function getPromptTemplatePackStatus(signal?: AbortSignal): Promise<PromptTemplatePackStatus> {
    return http.get<PromptTemplatePackStatus>(`${PROMPT_TEMPLATES_BASE}/pack/status`, {
        signal,
        timeout: 10_000,
    });
}

export function checkPromptTemplatePackUpdate(
    input?: { manifestUrl?: string },
    signal?: AbortSignal,
): Promise<CheckPromptTemplatePackUpdateResponse> {
    return http.post<CheckPromptTemplatePackUpdateResponse>(
        `${PROMPT_TEMPLATES_BASE}/pack/check-update`,
        input?.manifestUrl ? { manifestUrl: input.manifestUrl.trim() } : {},
        {
            signal,
            timeout: PROMPT_TEMPLATES_PACK_OP_TIMEOUT_MS,
        },
    );
}

export function startPromptTemplatePackDownload(
    input?: { manifestUrl?: string },
    signal?: AbortSignal,
): Promise<PromptTemplatePackStatus> {
    return http.post<PromptTemplatePackStatus>(
        `${PROMPT_TEMPLATES_BASE}/pack/download`,
        input?.manifestUrl ? { manifestUrl: input.manifestUrl.trim() } : {},
        {
            signal,
            timeout: PROMPT_TEMPLATES_PACK_OP_TIMEOUT_MS,
        },
    );
}

export function cancelPromptTemplatePackDownload(
    input?: { discardPartial?: boolean },
    signal?: AbortSignal,
): Promise<PromptTemplatePackStatus> {
    return http.post<PromptTemplatePackStatus>(
        `${PROMPT_TEMPLATES_BASE}/pack/cancel`,
        input?.discardPartial ? { discardPartial: true } : {},
        {
            signal,
            timeout: 15_000,
        },
    );
}

export function importPromptTemplatePack(
    file: File,
    options?: {
        expectedSha256?: string;
        signal?: AbortSignal;
        onUploadProgress?: (percent: number) => void;
    },
): Promise<PromptTemplatePackStatus> {
    const form = new FormData();
    form.append("file", file);
    if (options?.expectedSha256?.trim()) {
        form.append("expectedSha256", options.expectedSha256.trim());
    }
    return http.post<PromptTemplatePackStatus>(`${PROMPT_TEMPLATES_BASE}/pack/import`, form, {
        signal: options?.signal,
        timeout: PROMPT_TEMPLATES_IMPORT_TIMEOUT_MS,
        onUploadProgress: options?.onUploadProgress
            ? (event) => {
                  if (event.total && event.total > 0) {
                      options.onUploadProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
                  }
              }
            : undefined,
    });
}

export function uninstallPromptTemplatePack(signal?: AbortSignal): Promise<PromptTemplatePackStatus> {
    return http.delete<PromptTemplatePackStatus>(`${PROMPT_TEMPLATES_BASE}/pack`, {
        signal,
        timeout: PROMPT_TEMPLATES_PACK_OP_TIMEOUT_MS,
    });
}

export function togglePromptTemplateFavorite(
    id: string,
    favorited: boolean,
    signal?: AbortSignal,
): Promise<TogglePromptTemplateFavoriteResponse> {
    return http.put<TogglePromptTemplateFavoriteResponse>(
        `${PROMPT_TEMPLATES_BASE}/${encodeURIComponent(id.trim())}/favorite`,
        { favorited },
        {
            signal,
            timeout: 15_000,
        },
    );
}

export async function createCustomPromptTemplate(
    input: CustomPromptTemplateInput,
    signal?: AbortSignal,
): Promise<CustomPromptTemplateMutationResponse> {
    const res = await http.post<CustomPromptTemplateMutationResponse>(
        `${PROMPT_TEMPLATES_BASE}/custom`,
        {
            title: input.title.trim(),
            prompt: input.prompt.trim(),
            category: input.category,
            tags: (input.tags || []).map((t) => t.trim()).filter(Boolean).slice(0, 10),
            ...(input.aspectRatio?.trim() ? { aspectRatio: input.aspectRatio.trim() } : {}),
            ...(input.coverResourceId?.trim() ? { coverResourceId: input.coverResourceId.trim() } : {}),
        },
        {
            signal,
            timeout: 15_000,
        },
    );
    return { item: normalizePromptTemplateItem(res.item) };
}

export async function updateCustomPromptTemplate(
    id: string,
    input: CustomPromptTemplateInput,
    signal?: AbortSignal,
): Promise<CustomPromptTemplateMutationResponse> {
    const res = await http.put<CustomPromptTemplateMutationResponse>(
        `${PROMPT_TEMPLATES_BASE}/custom/${encodeURIComponent(id.trim())}`,
        {
            title: input.title.trim(),
            prompt: input.prompt.trim(),
            category: input.category,
            tags: (input.tags || []).map((t) => t.trim()).filter(Boolean).slice(0, 10),
            aspectRatio: input.aspectRatio?.trim() || "",
            coverResourceId: input.coverResourceId?.trim() || "",
        },
        {
            signal,
            timeout: 15_000,
        },
    );
    return { item: normalizePromptTemplateItem(res.item) };
}

export function deleteCustomPromptTemplate(
    id: string,
    signal?: AbortSignal,
): Promise<DeleteCustomPromptTemplateResponse> {
    return http.delete<DeleteCustomPromptTemplateResponse>(
        `${PROMPT_TEMPLATES_BASE}/custom/${encodeURIComponent(id.trim())}`,
        {
            signal,
            timeout: 15_000,
        },
    );
}

export async function materializePromptTemplateResource(
    id: string,
    signal?: AbortSignal,
): Promise<MaterializedPromptTemplateResource> {
    const res = await http.post<MaterializedPromptTemplateResource>(
        `${PROMPT_TEMPLATES_BASE}/${encodeURIComponent(id.trim())}/materialize-resource`,
        {},
        {
            signal,
            timeout: PROMPT_TEMPLATES_PACK_OP_TIMEOUT_MS,
        },
    );
    return {
        ...res,
        url: resolvePromptTemplateApiUrl(res.url),
    };
}

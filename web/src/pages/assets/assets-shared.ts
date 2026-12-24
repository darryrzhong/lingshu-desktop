import { AudioLines, Box, Clapperboard, FileText, Image as ImageIcon, UserRound, type LucideIcon } from "lucide-react";

import { assetCategoryLabel } from "@/lib/asset-category";
import { entityAssetSearchText } from "@/lib/entity-card";
import type { Asset } from "@/stores/use-asset-store";

export type LibraryAsset = Asset;

export type AssetsMediaFilter = "image" | "gif" | "svg";
export type GenerationHistoryKind = "all" | "image";
export type AssetFolderFilter = "all" | "uncategorized" | string;
export type AssetSortOrder = "updated_desc" | "updated_asc" | "name_asc";

export const kindOptions: Array<{ label: string; value: AssetsMediaFilter }> = [
    { label: "全部图片", value: "image" },
    { label: "GIF 动图", value: "gif" },
    { label: "SVG 矢量", value: "svg" },
];

export const ASSET_HISTORY_PAGE_SIZE = 40;

export const assetKindIcons: Record<LibraryAsset["kind"], LucideIcon> = {
    text: FileText,
    image: ImageIcon,
    video: Clapperboard,
    audio: AudioLines,
    model: Box,
    entity: UserRound,
};

export function isLingshuImageAsset(asset: LibraryAsset): boolean {
    return asset.kind === "image";
}

export function isGifImageAsset(asset: LibraryAsset): boolean {
    if (asset.kind !== "image") return false;
    const mime = (asset.data?.mimeType || "").toLowerCase();
    const title = (asset.title || "").toLowerCase();
    const dataUrl = (asset.data?.dataUrl || "").toLowerCase();
    return mime.includes("gif") || /\.gif(?:$|[?#])/.test(title) || /\.gif(?:$|[?#])/.test(dataUrl);
}

export function isSvgImageAsset(asset: LibraryAsset): boolean {
    if (asset.kind !== "image") return false;
    const mime = (asset.data?.mimeType || "").toLowerCase();
    const title = (asset.title || "").toLowerCase();
    const dataUrl = (asset.data?.dataUrl || "").toLowerCase();
    return mime.includes("svg") || /\.svg(?:$|[?#])/.test(title) || /\.svg(?:$|[?#])/.test(dataUrl);
}

export function matchesAssetsMediaFilter(asset: LibraryAsset, filter: AssetsMediaFilter): boolean {
    if (!isLingshuImageAsset(asset)) return false;
    if (filter === "gif") return isGifImageAsset(asset);
    if (filter === "svg") return isSvgImageAsset(asset);
    return true;
}

export function assetSearchText(asset: LibraryAsset) {
    if (asset.kind === "entity") return entityAssetSearchText(asset);
    const meta = [typeof asset.metadata?.projectName === "string" ? asset.metadata.projectName : "", typeof asset.metadata?.prompt === "string" ? asset.metadata.prompt : "", ...(asset.tags || [])];
    return [asset.title, asset.source || "", asset.note || "", assetCategoryLabel(asset.category), asset.kind === "text" ? asset.data.content : asset.data.mimeType, ...meta].join(" ").toLowerCase();
}

export function assetCountMap<T extends { label: string; value: string }>(
    options: T[],
    remote: Record<string, number> | undefined,
    fallback: LibraryAsset[],
    valueOf: (asset: LibraryAsset) => string,
) {
    const result = new Map<string, number>();
    const imageAssets = fallback.filter(isLingshuImageAsset);
    options.forEach((option) => {
        if (option.value === "image") {
            result.set(option.value, remote ? (remote.image || 0) : imageAssets.length);
            return;
        }
        if (option.value === "gif") {
            result.set(option.value, imageAssets.filter(isGifImageAsset).length);
            return;
        }
        if (option.value === "svg") {
            result.set(option.value, imageAssets.filter(isSvgImageAsset).length);
            return;
        }
        if (remote) result.set(option.value, option.value === "all" ? options.reduce((sum, item) => item.value === "all" ? sum : sum + (remote[item.value] || 0), 0) : remote[option.value] || 0);
        else result.set(option.value, option.value === "all" ? fallback.length : fallback.filter((asset) => valueOf(asset) === option.value).length);
    });
    return result;
}

export function formatAssetTime(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "-" : date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

export function historyDay(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "未知日期" : date.toISOString().slice(0, 10);
}

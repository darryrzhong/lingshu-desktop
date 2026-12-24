import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, RefreshCw, Search, Settings, AlertCircle } from "lucide-react";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { canvasPopoverLayer, notifyCanvasPopoverOpen, subscribeCanvasPopoverOpen } from "@/lib/canvas/canvas-popover-layer";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { navigateToSettings } from "@/lib/settings-navigation";
import { fetchLingshuTextModels, type LingshuTextModelGroup, type LingshuTextModelsResponse } from "@/services/api/lingshu";

export type LingshuTextModelSelection = {
    providerId: string;
    model: string;
};

export const LINGSHU_TEXT_MODELS_QUERY_KEY = ["lingshu-text-models"] as const;

export function useLingshuTextModels(enabled = true) {
    return useQuery<LingshuTextModelsResponse>({
        queryKey: LINGSHU_TEXT_MODELS_QUERY_KEY,
        queryFn: ({ signal }) => fetchLingshuTextModels(undefined, signal),
        enabled,
        staleTime: 60_000,
        retry: false,
    });
}

function groupHasModel(group: LingshuTextModelGroup | undefined, modelId: string): boolean {
    if (!group || !group.ok || !modelId) return false;
    return group.models.some((item) => item.id === modelId);
}

export function resolveSelectedLingshuTextModel(
    groups: readonly LingshuTextModelGroup[],
    activeProviderId?: string,
    nodeSelection?: Partial<LingshuTextModelSelection> | null,
    savedSelection?: Partial<LingshuTextModelSelection> | null,
): LingshuTextModelSelection | null {
    if (!groups.length) return null;
    const byProvider = new Map(groups.map((group) => [group.providerId, group]));

    const candidates = [nodeSelection, savedSelection];
    for (const candidate of candidates) {
        const providerId = candidate?.providerId?.trim();
        const model = candidate?.model?.trim();
        if (providerId && model && groupHasModel(byProvider.get(providerId), model)) {
            return { providerId, model };
        }
    }

    const activeGroup =
        (activeProviderId ? byProvider.get(activeProviderId) : undefined) ??
        groups.find((group) => group.isActive);
    if (activeGroup?.ok && activeGroup.models.length > 0) {
        return { providerId: activeGroup.providerId, model: activeGroup.models[0]!.id };
    }

    const firstAvailable = groups.find((group) => group.ok && group.models.length > 0);
    if (firstAvailable) {
        return { providerId: firstAvailable.providerId, model: firstAvailable.models[0]!.id };
    }
    return null;
}

export type CanvasLingshuTextModelSelectProps = {
    value: LingshuTextModelSelection | null;
    groups: LingshuTextModelGroup[];
    loading?: boolean;
    error?: string;
    theme: CanvasTheme;
    onChange: (selection: LingshuTextModelSelection) => void;
    onRefresh: () => void;
    onConfigureProviders?: () => void;
};

export function CanvasLingshuTextModelSelect({
    value,
    groups,
    loading = false,
    error,
    theme,
    onChange,
    onRefresh,
    onConfigureProviders,
}: CanvasLingshuTextModelSelectProps) {
    const id = useId();
    const anchorRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [open, setOpen] = useState(false);
    const [anchorRect, setAnchorRect] = useState<DOMRect>();
    const [query, setQuery] = useState("");

    const openSettings = () => {
        setOpen(false);
        if (onConfigureProviders) {
            onConfigureProviders();
        } else {
            navigateToSettings({ section: "lingshu", continueCreation: true });
        }
    };

    const closeFromEffect = useEffectEvent((restoreFocus = false) => {
        if (restoreFocus) anchorRef.current?.querySelector("button")?.focus({ preventScroll: true });
        setOpen(false);
    });

    useEffect(() => {
        const anchor = anchorRef.current;
        if (!open || !anchor) return;
        const syncPosition = () => setAnchorRect(anchor.getBoundingClientRect());
        const onOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node) || anchor.contains(target) || panelRef.current?.contains(target)) return;
            closeFromEffect();
        };
        const onEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            closeFromEffect(true);
        };
        const observer = new ResizeObserver(syncPosition);
        observer.observe(anchor);
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", onOutsidePointer, true);
        document.addEventListener("keydown", onEscape, true);
        const unsubscribe = subscribeCanvasPopoverOpen(id, () => closeFromEffect());
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", onOutsidePointer, true);
            document.removeEventListener("keydown", onEscape, true);
            unsubscribe();
        };
    }, [id, open]);

    useEffect(() => {
        if (open) {
            requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
        } else {
            setQuery("");
        }
    }, [open]);

    const selectedGroup = useMemo(
        () => (value ? groups.find((group) => group.providerId === value.providerId) : undefined),
        [groups, value],
    );
    const selectedModelItem = useMemo(
        () => (value && selectedGroup ? selectedGroup.models.find((item) => item.id === value.model) : undefined),
        [selectedGroup, value],
    );

    const filteredGroups = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return groups;
        return groups
            .map((group) => {
                const providerMatches = group.providerName.toLowerCase().includes(q) || group.providerId.toLowerCase().includes(q);
                if (providerMatches) return group;
                const matchedModels = group.models.filter(
                    (model) => model.id.toLowerCase().includes(q) || (model.label || "").toLowerCase().includes(q),
                );
                return matchedModels.length ? { ...group, models: matchedModels } : null;
            })
            .filter((group): group is LingshuTextModelGroup => Boolean(group));
    }, [groups, query]);

    const allGroupsEmpty =
        groups.length === 0 || groups.every((group) => group.ok && group.models.length === 0);

    if (!loading && allGroupsEmpty) {
        return (
            <button
                type="button"
                data-testid="lingshu-text-configure-providers-btn"
                className="canvas-composer-model-picker flex !h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium transition-colors"
                style={{ color: theme.node.text }}
                aria-label="未启用可用文本模型，点击前往设置"
                title={error || "未启用可用文本模型，点击前往设置"}
                onClick={openSettings}
            >
                <Settings className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">配置服务商</span>
            </button>
        );
    }

    const triggerLabel = value
        ? `${selectedGroup?.providerName ? `${selectedGroup.providerName} · ` : ""}${selectedModelItem?.label || value.model}`
        : loading
          ? "正在加载文本模型…"
          : "选择文本模型";

    const toggleOpen = () => {
        if (open) {
            setOpen(false);
        } else if (anchorRef.current) {
            notifyCanvasPopoverOpen(id);
            setAnchorRect(anchorRef.current.getBoundingClientRect());
            setOpen(true);
        }
    };

    return (
        <>
            <span ref={anchorRef} className="inline-flex min-w-0 max-w-full">
                <button
                    type="button"
                    data-testid="lingshu-text-model-select-trigger"
                    className="canvas-composer-model-picker flex !h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium transition-colors"
                    style={{ color: value ? theme.node.text : theme.node.muted }}
                    aria-expanded={open}
                    aria-controls={open ? id : undefined}
                    aria-label={`文本模型：${triggerLabel}`}
                    title={triggerLabel}
                    onClick={toggleOpen}
                >
                    <span className="truncate">{triggerLabel}</span>
                    <ChevronDown className={`size-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
                </button>
            </span>

            {open && anchorRect
                ? createPortal(
                      <div
                          id={id}
                          ref={panelRef}
                          data-testid="lingshu-text-model-select-popover"
                          data-canvas-settings-popover
                          className="aceternity-floating-panel backdrop-blur-2xl"
                          style={{
                              ...dropdownPosition(anchorRect),
                              position: "fixed",
                              zIndex: canvasPopoverLayer(anchorRef.current),
                              background: theme.canvas.background,
                              border: `1px solid ${theme.toolbar.border}`,
                              borderRadius: 10,
                              boxShadow: `0 20px 60px ${theme.spatial.shadow}`,
                              color: theme.node.text,
                              display: "flex",
                              flexDirection: "column",
                              overflow: "hidden",
                          }}
                          onPointerDown={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                      >
                          <div
                              className="flex items-center gap-1.5 border-b px-2.5 py-2"
                              style={{ borderColor: theme.toolbar.border }}
                          >
                              <Search className="size-3.5 shrink-0" style={{ color: theme.node.muted }} aria-hidden="true" />
                              <input
                                  ref={searchInputRef}
                                  type="text"
                                  value={query}
                                  onChange={(event) => setQuery(event.target.value)}
                                  placeholder="搜索服务商或模型…"
                                  aria-label="搜索文本模型"
                                  className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:opacity-50"
                                  style={{ color: theme.node.text }}
                              />
                              <button
                                  type="button"
                                  data-testid="lingshu-text-model-refresh-btn"
                                  className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md transition-colors hover:opacity-80"
                                  style={{ color: theme.node.muted, background: theme.toolbar.itemHover }}
                                  aria-label="刷新文本模型列表"
                                  title="刷新文本模型列表"
                                  disabled={loading}
                                  onClick={() => onRefresh()}
                              >
                                  <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
                              </button>
                          </div>

                          <div className="thin-scrollbar flex-1 space-y-2 overflow-y-auto p-2">
                              {error ? (
                                  <div
                                      className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs"
                                      style={{ background: theme.toolbar.itemHover, color: theme.accent.danger }}
                                  >
                                      <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                                      <span className="break-words">{error}</span>
                                  </div>
                              ) : null}

                              {filteredGroups.length === 0 ? (
                                  <div className="px-2 py-4 text-center text-xs" style={{ color: theme.node.muted }}>
                                      {loading ? "正在拉取各服务商文本模型…" : query.trim() ? "没有匹配的模型" : "暂无可用文本模型"}
                                  </div>
                              ) : (
                                  filteredGroups.map((group) => (
                                      <div key={group.providerId} className="space-y-1">
                                          <div className="flex items-center justify-between gap-2 px-1.5 py-0.5 text-[11px] font-medium">
                                              <span className="truncate" style={{ color: theme.node.muted }}>
                                                  {group.providerName || group.providerId}
                                              </span>
                                              <span className="flex shrink-0 items-center gap-1">
                                                  {group.isActive ? (
                                                      <span
                                                          className="rounded px-1.5 py-0.5 text-[10px]"
                                                          style={{
                                                              background: theme.toolbar.activeBg,
                                                              color: theme.toolbar.activeText,
                                                          }}
                                                      >
                                                          当前激活
                                                      </span>
                                                  ) : null}
                                                  {!group.ok ? (
                                                      <span
                                                          className="rounded px-1.5 py-0.5 text-[10px]"
                                                          style={{
                                                              background: theme.toolbar.itemHover,
                                                              color: theme.accent.danger,
                                                          }}
                                                          title={group.error || "连接异常"}
                                                      >
                                                          异常
                                                      </span>
                                                  ) : null}
                                              </span>
                                          </div>

                                          {!group.ok ? (
                                              <div
                                                  className="rounded-md px-2 py-1.5 text-[11px]"
                                                  style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}
                                              >
                                                  {group.error || "连接失败，请检查服务商配置"}
                                              </div>
                                          ) : group.models.length === 0 ? (
                                              <div
                                                  className="px-2 py-1 text-[11px]"
                                                  style={{ color: theme.node.muted }}
                                              >
                                                  暂无可用文本模型
                                              </div>
                                          ) : (
                                              <div className="space-y-0.5">
                                                  {group.models.map((item) => {
                                                      const selected =
                                                          value?.providerId === group.providerId && value?.model === item.id;
                                                      return (
                                                          <button
                                                              key={`${group.providerId}::${item.id}`}
                                                              type="button"
                                                              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors"
                                                              style={{
                                                                  background: selected ? theme.toolbar.activeBg : "transparent",
                                                                  color: selected ? theme.toolbar.activeText : theme.node.text,
                                                              }}
                                                              onClick={() => {
                                                                  onChange({ providerId: group.providerId, model: item.id });
                                                                  setOpen(false);
                                                              }}
                                                          >
                                                              <span className="truncate">{item.label || item.id}</span>
                                                              {selected ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                                                          </button>
                                                      );
                                                  })}
                                              </div>
                                          )}
                                      </div>
                                  ))
                              )}
                          </div>

                          <div
                              className="flex items-center justify-between border-t px-2.5 py-1.5"
                              style={{ borderColor: theme.toolbar.border }}
                          >
                              <button
                                  type="button"
                                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium transition-opacity hover:opacity-80"
                                  style={{ color: theme.node.muted }}
                                  onClick={openSettings}
                              >
                                  <Settings className="size-3" aria-hidden="true" />
                                  <span>配置服务商</span>
                              </button>
                              <span className="text-[10px]" style={{ color: theme.node.faint }}>
                                  支持跨服务商选模
                              </span>
                          </div>
                      </div>,
                      document.body,
                  )
                : null}
        </>
    );
}

function dropdownPosition(anchor: DOMRect) {
    const gap = 8;
    const margin = 12;
    const width = Math.min(312, Math.max(220, window.innerWidth - margin * 2));
    const left = Math.max(margin, Math.min(window.innerWidth - width - margin, anchor.left));
    const aboveEdge = Math.max(margin, Math.min(window.innerHeight - margin, anchor.top - gap));
    const belowEdge = Math.max(margin, Math.min(window.innerHeight - margin, anchor.bottom + gap));
    const above = aboveEdge - margin;
    const below = window.innerHeight - margin - belowEdge;
    const placeAbove = above >= 320 || above >= below;
    return {
        width,
        left,
        ...(placeAbove
            ? { bottom: window.innerHeight - aboveEdge, maxHeight: Math.min(360, above) }
            : { top: belowEdge, maxHeight: Math.min(360, below) }),
    };
}

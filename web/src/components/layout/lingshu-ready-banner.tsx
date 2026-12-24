import { AlertTriangle, Settings } from "lucide-react";
import { useEffect } from "react";
import { Link } from "react-router";

import { getLingshuStatus, type LingshuStatus } from "@/services/api/lingshu";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";

export function formatLingshuNotReadyReason(status: LingshuStatus | null | undefined): string {
    if (!status || status.ready) return "";
    const firstErrorIssue = status.issues?.find((issue) => issue.severity === "error" && issue.message?.trim());
    if (firstErrorIssue?.message) return firstErrorIssue.message.trim();
    const firstWarningIssue = status.issues?.find((issue) => issue.message?.trim());
    if (firstWarningIssue?.message) return firstWarningIssue.message.trim();
    if (!status.providers || status.providers.length === 0) {
        return "尚未配置生图服务商，请前往设置添加并启用";
    }
    if (!status.activeProviderId?.trim()) {
        return "已添加服务商但尚未启用，请前往设置选择当前生效服务商";
    }
    return "尚未配置生图服务商，请前往设置添加并启用";
}

export type LingshuReadyBannerProps = {
    statusOverride?: LingshuStatus | null;
    autoFetch?: boolean;
    onOpenSettings?: () => void;
};

export function LingshuReadyBanner({
    statusOverride,
    autoFetch = true,
    onOpenSettings,
}: LingshuReadyBannerProps) {
    const storeStatus = useWorkspaceSettingsStore((state) => state.lingshuStatus);
    const setLingshuStatus = useWorkspaceSettingsStore((state) => state.setLingshuStatus);
    const effectiveStatus = statusOverride !== undefined ? statusOverride : storeStatus;

    useEffect(() => {
        if (!autoFetch || statusOverride !== undefined) return;
        const controller = new AbortController();
        void getLingshuStatus(controller.signal)
            .then((next) => {
                if (!controller.signal.aborted) {
                    setLingshuStatus(next);
                }
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [autoFetch, setLingshuStatus, statusOverride]);

    if (!effectiveStatus || effectiveStatus.ready) {
        return null;
    }

    const reason = formatLingshuNotReadyReason(effectiveStatus);

    return (
        <div
            role="alert"
            aria-live="polite"
            data-testid="lingshu-ready-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2 text-xs text-amber-950 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-100"
        >
            <div className="flex min-w-0 flex-1 items-center gap-2">
                <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <span className="font-semibold shrink-0">服务商未就绪</span>
                <span className="min-w-0 truncate opacity-90" title={reason}>
                    {reason}
                </span>
            </div>
            {onOpenSettings ? (
                <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-amber-600/30 bg-amber-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-700 dark:border-amber-400/30 dark:bg-amber-500 dark:text-zinc-950 dark:hover:bg-amber-400"
                >
                    <Settings className="size-3.5" aria-hidden="true" />
                    <span>前往配置服务商</span>
                </button>
            ) : (
                <Link
                    to="/settings?section=lingshu"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-amber-600/30 bg-amber-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-700 dark:border-amber-400/30 dark:bg-amber-500 dark:text-zinc-950 dark:hover:bg-amber-400"
                >
                    <Settings className="size-3.5" aria-hidden="true" />
                    <span>前往配置服务商</span>
                </Link>
            )}
        </div>
    );
}

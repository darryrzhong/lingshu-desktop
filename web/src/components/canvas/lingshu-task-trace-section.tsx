import { useEffect, useMemo, useState } from "react";
import { Download, RefreshCw } from "lucide-react";

import { AppModal } from "@/components/ui/product/app-modal";
import { ApiError } from "@/services/api/request";
import {
    buildLingshuTaskTraceFromShow,
    exportLingshuTask,
    getLingshuTaskDetail,
    type LingshuTaskShowResponse,
    type LingshuTaskTrace,
    type LingshuTokenUsage,
} from "@/services/api/lingshu";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

export function formatLingshuUsageSummary(usage?: LingshuTokenUsage | null): string {
    if (!usage) return "";
    const input = usage.inputTokens ?? usage.input_tokens;
    const output = usage.outputTokens ?? usage.output_tokens;
    const reasoning = usage.reasoningTokens ?? usage.reasoning_tokens;
    const total = usage.totalTokens ?? usage.total_tokens;
    const parts: string[] = [];
    if (typeof input === "number") parts.push(`输入 ${input}`);
    if (typeof output === "number") parts.push(`输出 ${output}`);
    if (typeof reasoning === "number" && reasoning > 0) parts.push(`推理 ${reasoning}`);
    if (typeof total === "number") parts.push(`总计 ${total}`);
    return parts.join(" · ");
}

export function resolveNodeLingshuTaskId(node?: CanvasNodeData | null): string {
    if (!node?.metadata) return "";
    const direct = node.metadata.lingshuTaskId?.trim();
    if (direct) return direct;
    const fromTrace = node.metadata.lingshuTrace?.taskId?.trim();
    if (fromTrace) return fromTrace;
    if (node.metadata.taskProvider === "lingshu" && node.metadata.taskProviderRequestId?.trim()) {
        return node.metadata.taskProviderRequestId.trim();
    }
    return "";
}

export function mergeLingshuTrace(
    cached?: LingshuTaskTrace | null,
    remote?: LingshuTaskShowResponse | null,
    fallbackTaskId?: string,
): LingshuTaskTrace | null {
    const fromRemote = remote ? buildLingshuTaskTraceFromShow(remote) : null;
    if (!cached && !fromRemote) {
        return fallbackTaskId ? { taskId: fallbackTaskId } : null;
    }
    if (!fromRemote) return cached ?? null;
    if (!cached) return fromRemote;
    return {
        ...cached,
        ...fromRemote,
        taskId: fromRemote.taskId || cached.taskId || fallbackTaskId || "",
        revisedPrompts: fromRemote.revisedPrompts?.length ? fromRemote.revisedPrompts : cached.revisedPrompts,
        completionBasis: fromRemote.completionBasis?.length ? fromRemote.completionBasis : cached.completionBasis,
        diagnostics: fromRemote.diagnostics?.length ? fromRemote.diagnostics : cached.diagnostics,
        attempts: fromRemote.attempts?.length ? fromRemote.attempts : cached.attempts,
        failures: fromRemote.failures?.length ? fromRemote.failures : cached.failures,
        modelSelection: fromRemote.modelSelection ?? cached.modelSelection,
        usage: fromRemote.usage ?? cached.usage,
        imageToolUsage: fromRemote.imageToolUsage ?? cached.imageToolUsage,
        notice: fromRemote.notice || cached.notice,
        outputIndex: cached.outputIndex,
    };
}

export function formatLingshuExportError(error: unknown): string {
    if (error instanceof ApiError) {
        if (error.status === 409 || /already exists|without replacement|拒绝覆盖/i.test(error.message)) {
            return `导出已拒绝：目标目录已存在同名文件（不覆盖已有文件）。${error.message}`;
        }
        return error.message;
    }
    if (error instanceof Error) {
        if (/already exists|without replacement/i.test(error.message)) {
            return `导出已拒绝：目标目录已存在同名文件（不覆盖已有文件）。${error.message}`;
        }
        return error.message;
    }
    return "原字节导出失败";
}

export function LingshuTaskTraceSection({
    node,
    taskId: explicitTaskId,
    cachedTrace,
    readOnly = false,
    autoFetch = true,
    fetchDetail = getLingshuTaskDetail,
    exportTask = exportLingshuTask,
}: {
    node?: CanvasNodeData | null;
    taskId?: string;
    cachedTrace?: LingshuTaskTrace | null;
    readOnly?: boolean;
    autoFetch?: boolean;
    fetchDetail?: typeof getLingshuTaskDetail;
    exportTask?: typeof exportLingshuTask;
}) {
    const resolvedTaskId = explicitTaskId?.trim() || resolveNodeLingshuTaskId(node);
    const baseTrace = cachedTrace ?? node?.metadata?.lingshuTrace ?? null;
    const defaultOutputIndex = node?.metadata?.lingshuOutputIndex ?? baseTrace?.outputIndex;

    const [detail, setDetail] = useState<LingshuTaskShowResponse | null>(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [exportDir, setExportDir] = useState("");
    const [exportIndex, setExportIndex] = useState<string>(defaultOutputIndex ? String(defaultOutputIndex) : "");
    const [exporting, setExporting] = useState(false);
    const [exportResult, setExportResult] = useState<string[]>([]);
    const [exportError, setExportError] = useState("");

    useEffect(() => {
        setDetail(null);
        setLoadError("");
        setExportResult([]);
        setExportError("");
        setExportIndex(defaultOutputIndex ? String(defaultOutputIndex) : "");
    }, [defaultOutputIndex, resolvedTaskId]);

    useEffect(() => {
        if (!autoFetch || !resolvedTaskId) return;
        const controller = new AbortController();
        setLoading(true);
        setLoadError("");
        void fetchDetail(resolvedTaskId, controller.signal)
            .then((response) => {
                if (!controller.signal.aborted) setDetail(response);
            })
            .catch((error) => {
                if (controller.signal.aborted) return;
                setLoadError(error instanceof Error ? error.message : "无法读取灵枢离线任务记录");
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [autoFetch, fetchDetail, resolvedTaskId]);

    const trace = useMemo(
        () => mergeLingshuTrace(baseTrace, detail, resolvedTaskId),
        [baseTrace, detail, resolvedTaskId],
    );

    if (!resolvedTaskId && !trace) return null;

    const handleRefresh = async () => {
        if (!resolvedTaskId || loading) return;
        setLoading(true);
        setLoadError("");
        try {
            const response = await fetchDetail(resolvedTaskId);
            setDetail(response);
        } catch (error) {
            setLoadError(error instanceof Error ? error.message : "刷新灵枢任务记录失败");
        } finally {
            setLoading(false);
        }
    };

    const handleExport = async () => {
        if (!resolvedTaskId || exporting) return;
        const trimmedDir = exportDir.trim();
        if (!trimmedDir) {
            setExportError("请先填写导出目标目录的绝对路径");
            return;
        }
        const parsedIndex = exportIndex.trim() ? Number(exportIndex.trim()) : undefined;
        if (parsedIndex !== undefined && (!Number.isInteger(parsedIndex) || parsedIndex < 1)) {
            setExportError("导出序号必须为正整数，留空则导出全部");
            return;
        }
        setExporting(true);
        setExportError("");
        setExportResult([]);
        try {
            const response = await exportTask(resolvedTaskId, parsedIndex, trimmedDir);
            setExportResult((response.outputs || []).map((item) => item.path).filter(Boolean));
        } catch (error) {
            setExportError(formatLingshuExportError(error));
        } finally {
            setExporting(false);
        }
    };

    const selection = trace?.modelSelection;
    const selectionSummary = selection
        ? [selection.scene, selection.model ? `-> ${selection.model}` : "", selection.status ? `（${selection.status}）` : ""]
              .filter(Boolean)
              .join(" ")
        : "";
    const mainUsageText = formatLingshuUsageSummary(trace?.usage);
    const toolUsageText = formatLingshuUsageSummary(trace?.imageToolUsage);
    const completionBasisText = trace?.completionBasis?.join("、") || "";
    const diagnostics = trace?.diagnostics || [];
    const failures = trace?.failures || [];
    const revisedPrompts = trace?.revisedPrompts || [];

    return (
        <section className="lingshu-trace-section" aria-label="灵枢任务追溯">
            <div className="lingshu-trace-header">
                <h3>灵枢任务追溯</h3>
                {resolvedTaskId ? (
                    <button
                        type="button"
                        className="lingshu-trace-action-btn"
                        disabled={loading}
                        onClick={() => void handleRefresh()}
                    >
                        <RefreshCw className={`size-3${loading ? " animate-spin" : ""}`} aria-hidden />
                        <span>{loading ? "读取中…" : "刷新记录"}</span>
                    </button>
                ) : null}
            </div>

            {loadError ? (
                <p className="lingshu-trace-notice is-warning" role="status">
                    离线任务记录读取提示：{loadError}
                </p>
            ) : null}

            <dl className="inspector-facts">
                {trace?.taskId ? (
                    <div>
                        <dt>任务 ID</dt>
                        <dd>{trace.taskId}</dd>
                    </div>
                ) : null}
                {trace?.status ? (
                    <div>
                        <dt>灵枢状态</dt>
                        <dd>{trace.status}</dd>
                    </div>
                ) : null}
                {selectionSummary ? (
                    <div>
                        <dt>自动选模</dt>
                        <dd>{selectionSummary}</dd>
                    </div>
                ) : null}
                {trace?.requestModel ? (
                    <div>
                        <dt>请求模型</dt>
                        <dd>{trace.requestModel}</dd>
                    </div>
                ) : null}
                {trace?.responseModel ? (
                    <div>
                        <dt>回报模型</dt>
                        <dd>{trace.responseModel}</dd>
                    </div>
                ) : null}
                {trace?.mainResponseModel ? (
                    <div>
                        <dt>主控模型</dt>
                        <dd>{trace.mainResponseModel}</dd>
                    </div>
                ) : null}
                {mainUsageText ? (
                    <div>
                        <dt>主控用量</dt>
                        <dd>{mainUsageText}</dd>
                    </div>
                ) : null}
                {toolUsageText ? (
                    <div>
                        <dt>生图工具用量</dt>
                        <dd>{toolUsageText}</dd>
                    </div>
                ) : null}
                {completionBasisText ? (
                    <div>
                        <dt>成功依据</dt>
                        <dd>{completionBasisText}</dd>
                    </div>
                ) : null}
            </dl>

            {revisedPrompts.length > 0 ? (
                <div className="lingshu-trace-block">
                    <div className="lingshu-trace-subtitle">改写提示词（revisedPrompts）</div>
                    {revisedPrompts.map((item, idx) => (
                        <p key={`${idx}-${item.slice(0, 24)}`} className="inspector-text">
                            {item}
                        </p>
                    ))}
                </div>
            ) : null}

            {diagnostics.length > 0 ? (
                <div className="lingshu-trace-block">
                    <div className="lingshu-trace-subtitle">诊断信息（diagnostics）</div>
                    <ul className="lingshu-trace-list">
                        {diagnostics.map((diag, idx) => (
                            <li key={`${idx}-${diag.code || "diag"}`}>
                                {[diag.code, diag.message, diag.requestId ? `req=${diag.requestId}` : ""]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {failures.length > 0 ? (
                <div className="lingshu-trace-block">
                    <div className="lingshu-trace-subtitle">失败槽位与拒收原件</div>
                    <ul className="lingshu-trace-list">
                        {failures.map((failure, idx) => (
                            <li key={`${idx}-${failure.index}`}>
                                第 {failure.index} 张：{failure.error?.code ? `[${failure.error.code}] ` : ""}
                                {failure.error?.message || "生成失败"}
                                {failure.receivedImage?.path ? `（拒收路径：${failure.receivedImage.path}）` : ""}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {trace?.notice ? (
                <p className="lingshu-trace-notice" role="status">
                    {trace.notice}
                </p>
            ) : null}

            {!readOnly && resolvedTaskId ? (
                <div className="lingshu-trace-export">
                    <div className="lingshu-trace-subtitle">原字节导出（拒绝覆盖已有文件）</div>
                    <form
                        className="lingshu-trace-export-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void handleExport();
                        }}
                    >
                        <input
                            aria-label="导出目标目录"
                            placeholder="输入目标目录绝对路径，如 /Users/never/Exports"
                            value={exportDir}
                            onChange={(event) => setExportDir(event.target.value)}
                        />
                        <input
                            aria-label="导出序号"
                            className="lingshu-trace-export-index"
                            placeholder="序号(空=全部)"
                            value={exportIndex}
                            onChange={(event) => setExportIndex(event.target.value)}
                        />
                        <button type="submit" disabled={exporting || !exportDir.trim()}>
                            <Download className="size-3" aria-hidden />
                            <span>{exporting ? "导出中…" : "原字节导出"}</span>
                        </button>
                    </form>
                    {exportError ? (
                        <p className="lingshu-trace-notice is-error" role="alert">
                            {exportError}
                        </p>
                    ) : null}
                    {exportResult.length > 0 ? (
                        <p className="lingshu-trace-notice is-success" role="status">
                            已导出：{exportResult.join("、")}
                        </p>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}

export function LingshuTaskRecordModal({
    open,
    onClose,
    node,
    taskId,
    readOnly = false,
}: {
    open: boolean;
    onClose: () => void;
    node?: CanvasNodeData | null;
    taskId?: string;
    readOnly?: boolean;
}) {
    const activeTheme = useActiveTheme();
    const resolvedId = taskId?.trim() || resolveNodeLingshuTaskId(node);

    return (
        <AppModal
            flush
            className={`canvas-node-info-modal app-palette-${activeTheme}`}
            title={
                <div className="inspector-title">
                    <span>灵枢任务记录</span>
                    {resolvedId ? <span className="inspector-name">{resolvedId}</span> : null}
                </div>
            }
            open={open}
            footer={null}
            onCancel={onClose}
            width="min(640px, calc(100vw - 24px))"
        >
            <div className="inspector-body thin-scrollbar" data-canvas-wheel-scroll>
                {open ? (
                    <LingshuTaskTraceSection node={node} taskId={resolvedId} readOnly={readOnly} />
                ) : null}
            </div>
        </AppModal>
    );
}

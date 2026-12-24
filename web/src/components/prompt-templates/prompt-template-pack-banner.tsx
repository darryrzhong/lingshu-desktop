import { Popover } from "antd";
import {
    AlertCircle,
    CheckCircle2,
    Download,
    FolderArchive,
    HardDrive,
    Package,
    RefreshCw,
    Sparkles,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import { useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import {
    isPromptTemplatePackBusy,
    type PromptTemplatePackStatus,
} from "@/services/api/prompt-templates";
import "./prompt-templates.css";

export function formatPackBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatPackSpeed(bytesPerSec: number): string {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
    return `${formatPackBytes(bytesPerSec)}/s`;
}

function packProgressStageLabel(status: PromptTemplatePackStatus, uploadPercent: number | null): string {
    if (uploadPercent !== null) {
        return uploadPercent < 100 ? `正在上传并导入本地模板包 (${uploadPercent}%)...` : "正在校验并解压本地模板包...";
    }
    switch (status.state) {
        case "checking":
            return "正在检查远端模板包清单...";
        case "downloading":
            return status.targetVersion
                ? `正在下载模板包 v${status.targetVersion}...`
                : "正在下载离线高清模板包...";
        case "verifying":
            return "正在校验 SHA-256 完整性...";
        case "extracting":
            return status.extractTotal > 0
                ? `正在解压本地资源 (${status.extractProcessed}/${status.extractTotal})...`
                : "正在解压本地高清资源...";
        default:
            return "正在处理模板包...";
    }
}

function packProgressPercent(status: PromptTemplatePackStatus, uploadPercent: number | null): number {
    if (uploadPercent !== null) return Math.max(0, Math.min(100, uploadPercent));
    if (status.state === "extracting" && status.extractTotal > 0) {
        return Math.min(100, Math.round((status.extractProcessed / status.extractTotal) * 100));
    }
    if (status.state === "verifying") return 100;
    return Math.max(0, Math.min(100, Math.round(status.percent || 0)));
}

export type PromptTemplatePackOnboardingCardProps = {
    packStatus: PromptTemplatePackStatus;
    importing?: boolean;
    uploadPercent?: number | null;
    checkingUpdate?: boolean;
    onStartDownload: (manifestUrl?: string) => void;
    onCancelDownload: () => void;
    onImportFile: (file: File) => void;
};

export function PromptTemplatePackOnboardingCard({
    packStatus,
    importing = false,
    uploadPercent = null,
    onStartDownload,
    onCancelDownload,
    onImportFile,
}: PromptTemplatePackOnboardingCardProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const busy = isPromptTemplatePackBusy(packStatus.state) || importing;
    const percent = packProgressPercent(packStatus, uploadPercent);
    const speedText = formatPackSpeed(packStatus.speedBytesPerSec);
    const latestCaseCount = packStatus.latest?.caseCount || 546;
    const latestSizeLabel = packStatus.latest?.sizeBytes
        ? `约 ${formatPackBytes(packStatus.latest.sizeBytes)}`
        : "约 70 MB";

    const canDownloadOnline = Boolean(packStatus.configured || packStatus.manifestUrl || packStatus.latest?.downloadUrl);

    return (
        <section className="pt-onboarding-card" aria-label="离线高清提示词模板库安装引导">
            <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                data-testid="prompt-template-pack-import-input"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) onImportFile(file);
                }}
            />

            <div className="pt-onboarding-header">
                <div className="pt-onboarding-icon-wrap" aria-hidden="true">
                    <Sparkles className="size-5" />
                </div>
                <div className="min-w-0 flex-1">
                    <h2 className="pt-onboarding-title">离线高清提示词模板库</h2>
                    <p className="pt-onboarding-desc">
                        按需下载官方精选视觉模板包，含缩略图与原分辨率高清图；一次下载永久离线可用，不膨胀安装包体积。你的个人「我的模板」无需下载即可随时创建与使用。
                    </p>
                </div>
            </div>

            <div className="pt-onboarding-badges">
                <span className="pt-onboarding-badge">
                    <Package className="size-3.5" />
                    <span>{latestCaseCount} 套精选模板</span>
                </span>
                <span className="pt-onboarding-badge">
                    <CheckCircle2 className="size-3.5" />
                    <span>原分辨率高清图</span>
                </span>
                <span className="pt-onboarding-badge">
                    <HardDrive className="size-3.5" />
                    <span>{latestSizeLabel}</span>
                </span>
                <span className="pt-onboarding-badge">
                    <FolderArchive className="size-3.5" />
                    <span>一次下载永久离线</span>
                </span>
                {packStatus.latest?.packVersion ? (
                    <span className="pt-onboarding-badge">v{packStatus.latest.packVersion}</span>
                ) : null}
            </div>

            {busy ? (
                <div className="pt-onboarding-progress" role="status" aria-live="polite">
                    <div className="pt-onboarding-progress-head">
                        <span>{packProgressStageLabel(packStatus, uploadPercent)}</span>
                        <span className="tabular-nums font-medium">{percent}%</span>
                    </div>
                    <div className="pt-progress-track">
                        <div className="pt-progress-bar" style={{ width: `${percent}%` }} />
                    </div>
                    <div className="pt-onboarding-progress-meta">
                        <span>
                            {packStatus.totalBytes > 0
                                ? `${formatPackBytes(packStatus.downloadedBytes)} / ${formatPackBytes(packStatus.totalBytes)}`
                                : packStatus.state === "extracting" && packStatus.extractTotal > 0
                                  ? `已解压 ${packStatus.extractProcessed} / ${packStatus.extractTotal} 项`
                                  : "准备中..."}
                        </span>
                        <span>{speedText}</span>
                    </div>
                </div>
            ) : null}

            {packStatus.state === "error" && packStatus.errorMessage ? (
                <div className="pt-onboarding-error" role="alert">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" />
                    <div>
                        <div>{packStatus.errorMessage}</div>
                        <div className="mt-1 opacity-80">
                            可重试在线下载（自动沿用应用代理设置），或直接导入本地 `.zip` 模板压缩包。
                        </div>
                    </div>
                </div>
            ) : null}

            {packStatus.state === "cancelled" ? (
                <div className="text-xs text-foreground/60">
                    下载已暂停{packStatus.hasPartialDownload ? "，已保留断点文件，点击下方按钮即可断点续传。" : "。"}
                </div>
            ) : null}

            <div className="pt-onboarding-actions">
                {busy ? (
                    !importing ? (
                        <button
                            type="button"
                            className="pt-control-btn"
                            onClick={onCancelDownload}
                        >
                            <X className="size-4" />
                            <span>暂停 / 取消下载</span>
                        </button>
                    ) : null
                ) : (
                    <>
                        <button
                            type="button"
                            className="pt-control-btn pt-control-btn-primary"
                            disabled={!canDownloadOnline}
                            title={
                                canDownloadOnline
                                    ? "从 Release 下载离线高清模板包"
                                    : "当前构建未配置远端模板包地址，请导入本地 .zip 模板包"
                            }
                            onClick={() => onStartDownload()}
                        >
                            <Download className="size-4" />
                            <span>{packStatus.hasPartialDownload ? "继续下载模板包" : "下载离线模板包"}</span>
                        </button>
                        <button
                            type="button"
                            className="pt-control-btn"
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <Upload className="size-4" />
                            <span>导入本地压缩包（.zip）</span>
                        </button>
                    </>
                )}
            </div>
        </section>
    );
}

export type PromptTemplatePackUpdateBannerProps = {
    packStatus: PromptTemplatePackStatus;
    importing?: boolean;
    uploadPercent?: number | null;
    onStartDownload: (manifestUrl?: string) => void;
    onCancelDownload: () => void;
};

export function PromptTemplatePackUpdateBanner({
    packStatus,
    importing = false,
    uploadPercent = null,
    onStartDownload,
    onCancelDownload,
}: PromptTemplatePackUpdateBannerProps) {
    const busy = isPromptTemplatePackBusy(packStatus.state) || importing;
    const hasUpdate = Boolean(packStatus.installed && packStatus.hasUpdate && packStatus.latest);
    const hasError = Boolean(packStatus.installed && packStatus.state === "error" && packStatus.errorMessage);

    if (!busy && !hasUpdate && !hasError) return null;

    const percent = packProgressPercent(packStatus, uploadPercent);
    const speedText = formatPackSpeed(packStatus.speedBytesPerSec);

    if (busy) {
        return (
            <div className="pt-update-strip" role="status" aria-live="polite">
                <div className="pt-update-strip-left flex-1">
                    <RefreshCw className="size-4 shrink-0 animate-spin" />
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2 text-xs font-medium">
                            <span className="truncate">{packProgressStageLabel(packStatus, uploadPercent)}</span>
                            <span className="tabular-nums">
                                {percent}%{speedText ? ` · ${speedText}` : ""}
                            </span>
                        </div>
                        <div className="pt-progress-track mt-1.5">
                            <div className="pt-progress-bar" style={{ width: `${percent}%` }} />
                        </div>
                    </div>
                </div>
                {!importing ? (
                    <button type="button" className="pt-control-btn" onClick={onCancelDownload}>
                        <X className="size-3.5" />
                        <span>取消</span>
                    </button>
                ) : null}
            </div>
        );
    }

    if (hasError) {
        return (
            <div className="pt-onboarding-error" role="alert">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <span className="flex-1">{packStatus.errorMessage}</span>
                {packStatus.configured ? (
                    <button type="button" className="pt-control-btn" onClick={() => onStartDownload()}>
                        重试
                    </button>
                ) : null}
            </div>
        );
    }

    return (
        <div className="pt-update-strip">
            <div className="pt-update-strip-left">
                <span className="pt-control-dot pt-control-dot-update" aria-hidden="true" />
                <span>
                    发现新版模板包 <strong>v{packStatus.latest!.packVersion}</strong>
                    {packStatus.latest!.caseCount ? `（共 ${packStatus.latest!.caseCount} 套）` : ""}
                    {packStatus.latest!.notes ? ` -- ${packStatus.latest!.notes}` : ""}
                </span>
            </div>
            <div className="pt-update-strip-actions">
                <button
                    type="button"
                    className="pt-control-btn pt-control-btn-primary"
                    onClick={() => onStartDownload()}
                >
                    <Download className="size-3.5" />
                    <span>一键升级</span>
                </button>
            </div>
        </div>
    );
}

export type PromptTemplatePackManagerPopoverProps = {
    packStatus: PromptTemplatePackStatus;
    checkingUpdate?: boolean;
    importing?: boolean;
    uninstalling?: boolean;
    onCheckUpdate: () => void;
    onStartDownload: (manifestUrl?: string) => void;
    onImportFile: (file: File) => void;
    onUninstallPack: () => Promise<void>;
};

export function PromptTemplatePackManagerPopover({
    packStatus,
    checkingUpdate = false,
    importing = false,
    uninstalling = false,
    onCheckUpdate,
    onStartDownload,
    onImportFile,
    onUninstallPack,
}: PromptTemplatePackManagerPopoverProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const [confirmUninstallOpen, setConfirmUninstallOpen] = useState(false);

    const busy = isPromptTemplatePackBusy(packStatus.state) || importing || uninstalling;
    const canCheckOnline = Boolean(packStatus.configured || packStatus.manifestUrl);

    const content = (
        <div className="pt-pack-popover">
            <div className="pt-pack-popover-header">
                <span className="pt-pack-popover-title">离线模板包管理</span>
                <span className="pt-pack-popover-tag">
                    {packStatus.installed ? `v${packStatus.installedVersion || "已安装"}` : "未安装"}
                </span>
            </div>

            {packStatus.installed ? (
                <div className="pt-pack-popover-stats">
                    <div className="pt-pack-stat">
                        <span className="pt-pack-stat-label">模板数量</span>
                        <span className="pt-pack-stat-value">{packStatus.caseCount} 套</span>
                    </div>
                    <div className="pt-pack-stat">
                        <span className="pt-pack-stat-label">磁盘占用</span>
                        <span className="pt-pack-stat-value">{formatPackBytes(packStatus.diskBytes)}</span>
                    </div>
                </div>
            ) : (
                <div className="text-xs leading-relaxed text-foreground/65">
                    尚未安装官方离线模板包。在线下载或本地导入 `.zip` 后即可离线浏览全部高清模板。
                </div>
            )}

            <div className="pt-pack-popover-actions">
                {packStatus.hasUpdate && packStatus.latest ? (
                    <button
                        type="button"
                        className="pt-pack-popover-btn pt-pack-popover-btn-primary"
                        disabled={busy}
                        onClick={() => {
                            setPopoverOpen(false);
                            onStartDownload();
                        }}
                    >
                        <Download className="size-3.5" />
                        <span>升级至 v{packStatus.latest.packVersion}</span>
                    </button>
                ) : null}

                <button
                    type="button"
                    className="pt-pack-popover-btn"
                    disabled={busy || checkingUpdate || !canCheckOnline}
                    title={canCheckOnline ? "检查远端 Release 是否有新版模板包" : "未配置远端模板包地址"}
                    onClick={() => onCheckUpdate()}
                >
                    <RefreshCw className={`size-3.5${checkingUpdate ? " animate-spin" : ""}`} />
                    <span>{checkingUpdate ? "检查中..." : "检查更新"}</span>
                </button>

                <button
                    type="button"
                    className="pt-pack-popover-btn"
                    disabled={busy}
                    onClick={() => {
                        setPopoverOpen(false);
                        fileInputRef.current?.click();
                    }}
                >
                    <Upload className="size-3.5" />
                    <span>{packStatus.installed ? "导入本地包升级（.zip）" : "导入本地压缩包（.zip）"}</span>
                </button>

                {packStatus.installed ? (
                    <button
                        type="button"
                        className="pt-pack-popover-btn pt-pack-popover-btn-danger"
                        disabled={busy}
                        onClick={() => {
                            setPopoverOpen(false);
                            setConfirmUninstallOpen(true);
                        }}
                    >
                        <Trash2 className="size-3.5" />
                        <span>卸载模板包释放空间</span>
                    </button>
                ) : null}
            </div>
        </div>
    );

    return (
        <>
            <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                data-testid="prompt-template-pack-popover-import-input"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) onImportFile(file);
                }}
            />

            <Popover
                open={popoverOpen}
                onOpenChange={setPopoverOpen}
                trigger="click"
                placement="bottomRight"
                content={content}
            >
                <button
                    type="button"
                    className="pt-control-btn"
                    aria-label="模板包管理"
                    title="管理离线模板包版本、更新与磁盘占用"
                >
                    <Package className="size-3.5" />
                    <span>模板包</span>
                    {packStatus.installed ? (
                        <span
                            className={`pt-control-dot${packStatus.hasUpdate ? " pt-control-dot-update" : ""}`}
                            aria-hidden="true"
                        />
                    ) : null}
                </button>
            </Popover>

            <AppModal
                variant="confirm"
                open={confirmUninstallOpen}
                title="卸载本地官方模板包？"
                okText="确认卸载"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={uninstalling}
                closable={!uninstalling}
                keyboard={!uninstalling}
                maskClosable={!uninstalling}
                onCancel={() => {
                    if (!uninstalling) setConfirmUninstallOpen(false);
                }}
                onOk={async () => {
                    await onUninstallPack();
                    setConfirmUninstallOpen(false);
                }}
            >
                <p className="text-sm leading-relaxed text-foreground/70">
                    将删除本地已解压的官方模板包（释放约 {formatPackBytes(packStatus.diskBytes)} 磁盘空间）。
                </p>
                <p className="mt-2 text-sm leading-relaxed text-foreground/70">
                    你的「我的收藏」与「我的模板」会完整保留，随时可重新在线下载或导入本地 `.zip` 恢复。
                </p>
            </AppModal>
        </>
    );
}

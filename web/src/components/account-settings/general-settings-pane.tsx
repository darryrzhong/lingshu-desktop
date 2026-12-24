import { useEffect, useId, useState } from "react";
import { App, Button, Segmented, Select, Slider, Switch } from "antd";
import { Check, Volume2 } from "lucide-react";

import { useNetworkProxySetting } from "@/hooks/use-network-proxy-setting";
import { useCanvasMemoryMode, type CanvasMemoryMode } from "@/lib/canvas/canvas-memory-policy";
import type { CanvasWheelBehavior } from "@/lib/canvas/canvas-wheel";
import {
    getTaskCompletionSoundEnabled,
    getTaskCompletionSoundPreset,
    getTaskCompletionSoundVolume,
    normalizeTaskCompletionSoundVolume,
    onTaskCompletionSoundChange,
    playTaskCompletionChime,
    TASK_COMPLETION_SOUND_PRESETS,
    type TaskCompletionSoundPreset,
} from "@/lib/task-completion-sound";
import {
    NETWORK_PROXY_OPTIONS,
    networkProxyDescription,
    networkProxySavedNotice,
    type NetworkProxyMode,
} from "@/services/api/network-proxy";
import { normalizeCloseWindowBehavior, type CloseWindowBehavior } from "@/services/api/workspace-settings";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useThemeStore, type ThemePreference } from "@/stores/use-theme-store";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { ConcurrencyRow } from "./concurrency-row";
import "./account-settings.css";
import "./general-settings-pane.css";

const themes = [
    { label: "浅色", value: "light" },
    { label: "深色", value: "dark" },
    { label: "跟随系统", value: "system" },
] as const;

function AppearanceControl({ value, onChange }: { value: ThemePreference; onChange: (theme: ThemePreference) => void }) {
    const name = useId();

    return (
        <div className="account-appearance-control general-themes" role="radiogroup" aria-label="外观模式">
            {themes.map((theme) => (
                <label key={theme.value} className="general-theme-choice">
                    <input type="radio" name={name} value={theme.value} checked={value === theme.value} onChange={() => onChange(theme.value)} />
                    <span className="general-theme-preview" data-theme-preview={theme.value} aria-hidden="true">
                        <span className="general-theme-window" />
                        {value === theme.value && <Check size={14} strokeWidth={2.5} />}
                    </span>
                    {theme.label}
                </label>
            ))}
        </div>
    );
}

export function GeneralSettingsPane({ active = true }: { active?: boolean }) {
    const webMode = isWebWorkspaceMode();
    const { message } = App.useApp();
    const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getTaskCompletionSoundEnabled());
    const [soundPreset, setSoundPreset] = useState<TaskCompletionSoundPreset>(() => getTaskCompletionSoundPreset());
    const [soundVolume, setSoundVolume] = useState<number>(() => getTaskCompletionSoundVolume());
    const [memoryMode, setMemoryMode] = useCanvasMemoryMode();
    const failed = useWorkspaceSettingsStore((state) => state.failedSettings);
    const theme = useThemeStore((state) => state.preference);
    const canvasMinimap = useWorkspaceSettingsStore((state) => state.preferences.canvasMinimap);
    const canvasSnapToGrid = useWorkspaceSettingsStore((state) => state.preferences.canvasSnapToGrid);
    const canvasShowConnections = useWorkspaceSettingsStore((state) => state.preferences.canvasShowConnections);
    const canvasWheelBehavior = useWorkspaceSettingsStore((state) => state.preferences.canvasWheelBehavior);
    const closeWindowBehavior = useWorkspaceSettingsStore((state) =>
        normalizeCloseWindowBehavior(state.preferences.closeWindowBehavior),
    );
    const platformKind = (() => {
        if (typeof navigator === "undefined") return "other";
        const ua = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
        if (/mac/i.test(ua)) return "mac";
        if (/win/i.test(ua)) return "windows";
        return "linux";
    })();
    const proxyMode = useWorkspaceSettingsStore((state) => state.snapshot?.networkProxy?.mode);
    const updateWorkspaceSettings = useWorkspaceSettingsStore((state) => state.updateSettings);

    const {
        status: proxyStatus,
        loading: proxyLoading,
        saving: proxySaving,
        error: proxyError,
        refresh: refreshProxy,
        saveMode: saveProxyMode,
    } = useNetworkProxySetting(active && !webMode, proxyMode);

    useEffect(() => onTaskCompletionSoundChange(() => {
        setSoundEnabled(getTaskCompletionSoundEnabled());
        setSoundPreset(getTaskCompletionSoundPreset());
        setSoundVolume(getTaskCompletionSoundVolume());
    }), []);

    const handleProxyModeChange = async (mode: NetworkProxyMode) => {
        if (proxyStatus?.mode === mode || proxySaving) return;
        const next = await saveProxyMode(mode);
        if (next) {
            message.success(networkProxySavedNotice(mode, next.assistantRestartPending));
        }
    };

    return (
        <div className="general-settings">
            <section className="general-group" aria-label="外观与提示音">
                <div className="account-setting-row">
                    <div>
                        <h3>外观主题</h3>
                        {failed.has("theme") && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                    </div>
                    <AppearanceControl
                        value={theme}
                        onChange={(value) => {
                            void updateWorkspaceSettings({ theme: value });
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>任务完成提示音</h3>
                        {(failed.has("taskCompletionSound") || failed.has("taskCompletionSoundPreset") || failed.has("taskCompletionSoundVolume")) && (
                            <p role="alert" className="account-setting-error">保存失败，请重试</p>
                        )}
                    </div>
                    <div className="account-sound-stack">
                        <div className="account-sound-controls">
                            <Select
                                className="account-sound-select"
                                aria-label="提示音样式"
                                value={soundPreset}
                                options={TASK_COMPLETION_SOUND_PRESETS.map((item) => ({
                                    value: item.value,
                                    label: item.label,
                                    title: item.description,
                                }))}
                                onChange={(value) => {
                                    const next = value as TaskCompletionSoundPreset;
                                    setSoundPreset(next);
                                    playTaskCompletionChime({ force: true, preset: next, volume: soundVolume });
                                    void updateWorkspaceSettings({ taskCompletionSoundPreset: next }).then((saved) => {
                                        if (!saved) setSoundPreset(getTaskCompletionSoundPreset());
                                    });
                                }}
                            />
                            <Button
                                aria-label="试听提示音"
                                disabled={soundVolume === 0}
                                title={soundVolume === 0 ? "当前音量为 0%（静音），调高音量后可试听" : undefined}
                                icon={<Volume2 size={14} strokeWidth={1.8} aria-hidden="true" />}
                                onClick={() => playTaskCompletionChime({ force: true, preset: soundPreset, volume: soundVolume })}
                            >
                                试听
                            </Button>
                            <Switch
                                checked={soundEnabled}
                                aria-label="任务完成提示音"
                                onChange={(checked) => {
                                    setSoundEnabled(checked);
                                    void updateWorkspaceSettings({ taskCompletionSound: checked }).then((saved) => {
                                        if (!saved) {
                                            setSoundEnabled(useWorkspaceSettingsStore.getState().preferences.taskCompletionSound);
                                            return;
                                        }
                                        if (checked) {
                                            playTaskCompletionChime({
                                                force: true,
                                                preset: saved.preferences.taskCompletionSoundPreset ?? getTaskCompletionSoundPreset(),
                                                volume: saved.preferences.taskCompletionSoundVolume ?? getTaskCompletionSoundVolume(),
                                            });
                                        }
                                    });
                                }}
                            />
                        </div>
                        <div className="account-sound-volume-row">
                            <span className="account-sound-volume-label">音量</span>
                            <Slider
                                className="account-sound-volume-slider"
                                min={0}
                                max={100}
                                step={5}
                                value={soundVolume}
                                ariaLabelForHandle="提示音音量"
                                ariaValueTextFormatterForHandle={(value) => (value === 0 ? "静音" : `${value ?? 0}%`)}
                                tooltip={{ formatter: (value) => (value === 0 ? "静音" : `${value ?? 0}%`) }}
                                onChange={(value) => setSoundVolume(normalizeTaskCompletionSoundVolume(value))}
                                onChangeComplete={(value) => {
                                    const next = normalizeTaskCompletionSoundVolume(value);
                                    setSoundVolume(next);
                                    if (next > 0) {
                                        playTaskCompletionChime({ force: true, preset: soundPreset, volume: next });
                                    }
                                    void updateWorkspaceSettings({ taskCompletionSoundVolume: next }).then((saved) => {
                                        if (!saved) setSoundVolume(getTaskCompletionSoundVolume());
                                    });
                                }}
                            />
                            <span className="account-sound-volume-value">{soundVolume}%</span>
                        </div>
                    </div>
                </div>
            </section>

            <section className="general-group" aria-label="画布交互偏好">
                <div className="account-setting-row">
                    <div>
                        <h3>滚轮交互模式</h3>
                    </div>
                    <Segmented<CanvasWheelBehavior>
                        className="account-appearance-control"
                        aria-label="滚轮交互模式"
                        value={canvasWheelBehavior}
                        options={[
                            { label: "自动", value: "auto" },
                            { label: "缩放", value: "zoom" },
                            { label: "平移", value: "pan" },
                        ]}
                        onChange={(value) => {
                            void updateWorkspaceSettings({ canvasWheelBehavior: value });
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>默认显示节点连线</h3>
                    </div>
                    <Switch
                        checked={canvasShowConnections}
                        aria-label="默认显示节点连线"
                        onChange={(checked) => {
                            void updateWorkspaceSettings({ canvasShowConnections: checked });
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>对齐网格吸附</h3>
                    </div>
                    <Switch
                        checked={canvasSnapToGrid}
                        aria-label="对齐网格吸附"
                        onChange={(checked) => {
                            void updateWorkspaceSettings({ canvasSnapToGrid: checked });
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>显示画布小地图</h3>
                    </div>
                    <Switch
                        checked={canvasMinimap}
                        aria-label="显示画布小地图"
                        onChange={(checked) => {
                            void updateWorkspaceSettings({ canvasMinimap: checked });
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <h3 aria-description="降低预览清晰度可节省显存">画布显存与预览模式</h3>
                    <Segmented<CanvasMemoryMode>
                        className="account-appearance-control"
                        aria-label="画布显存与预览模式"
                        value={memoryMode}
                        options={[
                            { label: "正常", value: "normal", title: "根据画布缩放自动调整预览清晰度" },
                            { label: "低内存", value: "low-memory", title: "最高 512px 预览" },
                            { label: "安全模式", value: "thumbnail-only", title: "仅加载 256px 缩略图" },
                        ]}
                        onChange={setMemoryMode}
                    />
                </div>
            </section>

            {!webMode ? (
                <section className="general-group" aria-label="桌面与网络">
                    <div className="account-setting-row">
                        <div>
                            <h3>关闭主窗口时</h3>
                            {failed.has("closeWindowBehavior") && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                        </div>
                        <Segmented
                            className="account-appearance-control"
                            aria-label="关闭主窗口时"
                            value={closeWindowBehavior}
                            options={[
                                {
                                    label: platformKind === "mac" ? "保留后台运行" : platformKind === "windows" ? "最小化到托盘" : "最小化窗口",
                                    value: "tray",
                                },
                                { label: "直接退出", value: "quit" },
                            ]}
                            onChange={(value) => {
                                void updateWorkspaceSettings({ closeWindowBehavior: value as CloseWindowBehavior });
                            }}
                        />
                    </div>
                    <ConcurrencyRow setting="taskWorkerConcurrency" />
                    <div className="account-setting-row">
                        <div>
                            <h3 aria-description={networkProxyDescription(proxyStatus, proxyLoading, Boolean(proxyError))}>
                                网络代理
                            </h3>
                            {proxyStatus?.mode === "system" && (proxyStatus.autoConfigOnly || proxyStatus.effectiveMode !== "system") ? (
                                <p role="status">{networkProxyDescription(proxyStatus, false, false)}</p>
                            ) : null}
                            {proxyError ? (
                                <p role="alert" className="account-setting-error">{proxyError}</p>
                            ) : null}
                        </div>
                        {!proxyStatus && proxyError ? (
                            <Button loading={proxyLoading} onClick={() => void refreshProxy()}>重试</Button>
                        ) : (
                            <Segmented
                                className="account-proxy-control"
                                aria-label="网络代理"
                                value={proxyStatus?.mode ?? "direct"}
                                disabled={proxyLoading || proxySaving || !proxyStatus}
                                options={NETWORK_PROXY_OPTIONS}
                                onChange={(value) => void handleProxyModeChange(value as NetworkProxyMode)}
                            />
                        )}
                    </div>
                </section>
            ) : null}
        </div>
    );
}

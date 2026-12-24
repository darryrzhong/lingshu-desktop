import { ImageSettingsPanel, type LingshuImageSettingKey } from "@/components/image-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { formatLingshuSettingsSummary, normalizeLingshuImageSettings } from "@/lib/lingshu-image-settings";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasGenerationSettingsPopover, type CanvasSettingsPlacement } from "./canvas-generation-settings-portal";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onImageControlsChange?: (controls: Record<string, string | number | boolean>) => void;
    onMissingConfig?: () => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    placement?: CanvasSettingsPlacement;
    autoAdjustOverflow?: boolean;
    showCount?: boolean;
    isEditMode?: boolean;
    summaryOverride?: string;
};

export function CanvasImageSettingsPopover({
    config,
    onConfigChange,
    onImageControlsChange,
    onOpenChange,
    buttonClassName,
    placement = "topLeft",
    showCount = true,
    isEditMode = false,
    summaryOverride,
}: CanvasImageSettingsPopoverProps) {
    const theme = canvasThemes[useActiveTheme()];
    const normalized = normalizeLingshuImageSettings(config, { isEditMode });
    const summary = summaryOverride || formatLingshuSettingsSummary(normalized, showCount);

    return (
        <CanvasGenerationSettingsPopover
            summary={summary}
            theme={theme}
            placement={placement}
            buttonClassName={buttonClassName}
            onOpenChange={onOpenChange}
        >
            <ImageSettingsPanel
                showTitle={false}
                config={config}
                isEditMode={isEditMode}
                onConfigChange={(key: LingshuImageSettingKey, value: string) => onConfigChange(key as keyof AiConfig, value)}
                onImageControlsChange={onImageControlsChange}
                theme={theme}
                showCount={showCount}
                className="space-y-3"
            />
        </CanvasGenerationSettingsPopover>
    );
}

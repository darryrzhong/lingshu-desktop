import { App, Button } from "antd";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";

import type { CanvasNodeGraphContextValue } from "@/components/canvas/canvas-node-graph-context";
import { CanvasUploadModal } from "@/components/canvas/canvas-upload-modal";
import { CanvasOverlayLayerProvider } from "@/components/canvas/canvas-overlay-layer";
import { CanvasStagePortalProvider, type CanvasStagePortalValue } from "@/components/canvas/canvas-stage-portal";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { DEFAULT_DRAWING_ENGINE } from "@/lib/canvas/canvas-drawing-engine";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { getContextResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import {
    createPromptTemplateImageNode,
    createPromptTemplateReferenceChain,
    normalizeTemplateAspectRatio,
    resolveTemplateInsertPosition,
} from "@/lib/prompt-templates/canvas-template-actions";
import { materializePromptTemplateResource } from "@/services/api/prompt-templates";
import { isLocalWorkspaceMode } from "@/services/workspace-mode";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasThemeScope } from "@/stores/canvas/use-canvas-theme-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { useWorkspaceMultiProjectStore } from "@/stores/use-workspace-multi-project-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasWorkspaceMode } from "@/types/canvas";
import { parseCanvasNavigationState, shouldAutoFitCanvasOnOpen } from "./canvas-navigation-focus";
import { CanvasProjectEditorDialogs } from "./canvas-project-editor-dialogs";
import { CanvasProjectStage } from "./canvas-project-stage";
import { CanvasTopBar, formatCanvasTopBarTitle } from "./canvas-project-top-bar";
import { CanvasRefreshShell } from "./canvas-refresh-shell";
import { CanvasSyncStatus } from "./canvas-sync-status";
import { CANVAS_VERSION_SIDEBAR_WIDTH, CanvasVersionHistory, useCanvasVersionHistory } from "./canvas-version-history";
import { CanvasVersionPreview } from "./canvas-version-preview";
import { useCanvasActiveTasks } from "./use-canvas-active-tasks";
import { useCanvasConnectedNodeVisibility } from "./use-canvas-connected-node-visibility";
import { useCanvasDocumentState } from "./use-canvas-document-state";
import { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import { useCanvasHistory } from "./use-canvas-history";
import { useCanvasPreferences } from "./use-canvas-preferences";
import { useCanvasProjectActions } from "./use-canvas-project-actions";
import { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import { useCanvasProjectLifecycle } from "./use-canvas-project-lifecycle";
import { useCanvasProjectGroupSwitcher } from "./use-canvas-project-group-switcher";
import { useCanvasProjectMediaAndSelection } from "./use-canvas-project-media-and-selection";
import { useCanvasProjectMenu } from "./use-canvas-project-menu";
import { useCanvasUpload } from "./use-canvas-upload";
import { useCanvasUiCommandBridge } from "./use-canvas-ui-command-bridge";
import { useCanvasViewportController } from "./use-canvas-viewport-controller";
import { useCanvasDockedViewport, useCanvasViewportState } from "./use-canvas-viewport-state";

export default function CanvasPage() {
    useCanvasThemeScope();
    return <InfiniteCanvasPage />;
}

function InfiniteCanvasPage() {
    const location = useLocation();
    const navigate = useNavigate();
    const params = useParams<{ id: string }>();
    const [searchParams, setSearchParams] = useSearchParams();
    const projectId = params.id || "";
    const navState = useMemo(() => parseCanvasNavigationState(location.state), [location.state]);
    const readOnly = searchParams.get("readonly") === "1" || searchParams.get("mode") === "readonly";
    const [projectLoaded, setProjectLoaded] = useState(false);
    const { message } = App.useApp();
    const viewportState = useCanvasViewportState(projectId, projectLoaded);
    const { containerRef, viewport, viewportRef, setViewport, setVirtualizationViewport, size } = viewportState;

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const assets = usePersonalAssetLibrary();
    const assetsHydrated = useAssetStore((state) => state.hydrated);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const defaultDrawingEngine = DEFAULT_DRAWING_ENGINE;
    const shortDramaEnabled = useUserStore((state) => state.features.shortDramaEnabled);
    const storageMode = useUserStore((state) => state.storageMode);
    const user = useUserStore((state) => state.user);
    const localOnly = isLocalWorkspaceMode() || storageMode === "local" || user?.username === "local" || import.meta.env.VITE_CANVAS_LOCAL_MODE !== "false";
    const storedCanvasProjects = useCanvasStore((state) => state.projects);
    const currentStoredProject = useMemo(
        () => storedCanvasProjects.find((project) => project.id === projectId) || null,
        [projectId, storedCanvasProjects],
    );
    const resolvedProjectTitle = useMemo(
        () => resolveCanvasProjectDisplayTitle(currentStoredProject, storedCanvasProjects, ""),
        [currentStoredProject, storedCanvasProjects],
    );
    // 画布工作区首屏默认标题展示为“未命名工作区”，项目库仍保留“未命名项目”。
    const displayWorkspaceTitle = formatCanvasTopBarTitle(resolvedProjectTitle);
    const document = useCanvasDocumentState(projectId);
    const { nodes, nodesRef, setNodes, adoptNodes, connections, connectionsRef, setConnections, chatSessions, chatSessionsRef, setChatSessions, activeChatId, activeChatIdRef, setActiveChatId } = document;
    // 选中、悬停和面板属于这个页面实例。切画布时这些 id 不属于新画布，
    // 不清空会同时污染选中高亮和创作助手请求的归属校验（后端按画布校验选中对象）。
    const [pageUi] = useState(createCanvasPageUiStore);
    const selectedNodeIds = pageUi((state) => state.selectedNodeIds);
    const setSelectedNodeIds = pageUi((state) => state.setSelectedNodeIds);
    const selectedConnectionId = pageUi((state) => state.selectedConnectionId);
    const setSelectedConnectionId = pageUi((state) => state.setSelectedConnectionId);
    const hoveredNodeId = pageUi((state) => state.hoveredNodeId);
    // Overview LOD: the node under the pointer is promoted to a full DOM card.
    const lodHoverNodeId = pageUi((state) => state.lodHoverNodeId);
    const activeMediaNodeId = pageUi((state) => state.activeMediaNodeId);
    useEffect(() => {
        pageUi.getState().resetForProject();
    }, [pageUi, projectId]);
    // While the overview canvas is active it culls every frame itself, so
    // camera previews need not re-render this page to refresh virtualization.
    const lodActiveRef = useRef(false);
    const lodEnterScaleRef = useRef(0);
    const contextMenu = pageUi((state) => state.contextMenu);
    const preferences = useCanvasPreferences();
    const {
        snapToGrid,
        showConnections,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        mediaPerformanceMode,
        theme,
        resolvedCanvasAppearance,
        applyCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
        setCanvasAppearance,
        setShowConnections,
        focusMode,
        enterFocusMode,
        exitFocusMode,
        toggleFocusMode,
    } = preferences;
    const workspaceMode: CanvasWorkspaceMode = "professional";
    const dialogs = useCanvasProjectDialogs(pageUi);
    const {
        setGenerationHistoryOpen,
        textEditorNodeId,
        setVersionCompareRootId,
    } = dialogs;
    const setToolbarNodeId = pageUi((state) => state.setToolbarNodeId);
    const nodeImageSettingsOpen = pageUi((state) => state.nodeImageSettingsOpen);
    const setNodeImageSettingsOpen = pageUi((state) => state.setNodeImageSettingsOpen);
    const dialogNodeId = pageUi((state) => state.dialogNodeId);
    const setDialogNodeId = pageUi((state) => state.setDialogNodeId);
    const [shortcutRequestNonce, setShortcutRequestNonce] = useState(0);

    const activeTaskQuery = useCanvasActiveTasks(projectId, projectLoaded);
    const activeTasks = activeTaskQuery.tasks;
    const selectedNodeIdsRef = useRef(selectedNodeIds);

    const { adoptExternalSnapshot, getHistoryCleanupContext, historyPausedRef, historyState, redoCanvas, resetHistory, undoCanvas } = useCanvasHistory({
        pageUi,
        projectId,
        projectLoaded,
        nodes,
        connections,
        chatSessions,
        activeChatId,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        setNodes,
        setConnections,
        setChatSessions,
        setActiveChatId,
        applyCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
    });

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, ...getHistoryCleanupContext() });
        },
        [cleanupAssetImages, getHistoryCleanupContext],
    );

    const { loadError, retryLoad, addedSkills, clearCanvasFiles, currentProject, renameCurrentProject, restoreCanvasProjectVersion, saveCanvasProject, updateProject } = useCanvasProjectLifecycle({
        adoptNodes,
        projectId,
        projectLoaded,
        nodes,
        connections,
        chatSessions,
        activeChatId,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        viewport,
        nodesRef,
        connectionsRef,
        chatSessionsRef,
        activeChatIdRef,
        viewportRef,
        historyPausedRef,
        setNodes,
        setConnections,
        setChatSessions,
        setActiveChatId,
        setCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
        setViewport,
        setProjectLoaded,
        resetHistory,
        adoptExternalSnapshot,
        cleanupCanvasFiles,
    });

    const readLiveCanvasContent = useCallback(() => ({
        nodes: nodesRef.current,
        connections: connectionsRef.current,
        chatSessions: chatSessionsRef.current,
        activeChatId: activeChatIdRef.current,
        viewport: viewportRef.current,
    }), [activeChatIdRef, chatSessionsRef, connectionsRef, nodesRef, viewportRef]);
    const projectMenu = useCanvasProjectMenu({
        projectId,
        currentProject,
        workspaceTitle: displayWorkspaceTitle,
        readLiveContent: readLiveCanvasContent,
        renameCurrentProject,
    });
    const projectGroupSwitcher = useCanvasProjectGroupSwitcher(projectId, readOnly || isEmbeddedRuntime());

    const canvasMainRef = useRef<HTMLElement>(null);
    const [stagePortalHost, setStagePortalHost] = useState<HTMLDivElement | null>(null);
    const stageSectionRef = useRef<HTMLElement | null>(null);
    const [dockable, setDockable] = useState(false);
    useEffect(() => {
        const element = canvasMainRef.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const update = () => setDockable(element.clientWidth >= 1040);
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [projectLoaded]);
    const stagePortalValue = useMemo<CanvasStagePortalValue>(() => ({
        container: stagePortalHost,
        docked: Boolean(dockable && stagePortalHost),
    }), [dockable, stagePortalHost]);
    const versions = useCanvasVersionHistory(projectId, restoreCanvasProjectVersion, currentProject, dockable);
    const openVersions = () => { setVersionCompareRootId(null); versions.show(); };
    const toggleVersions = () => {
        setVersionCompareRootId(null);
        versions.toggle();
    };
    const [outlineOpen, setOutlineOpen] = useState(false);
    useEffect(() => {
        if (!projectId) return;
        useWorkspaceMultiProjectStore.getState().markCanvasVisited(projectId);
    }, [projectId]);
    const noop = useCallback(() => undefined, []);
    const linkedProjectId = shortDramaEnabled ? currentProject?.projectId || "" : "";
    const nodeGraphContext = useMemo<CanvasNodeGraphContextValue>(() => ({ getUpstreamNodes: (nodeId: string) => getContextResourceNodes(nodeId, nodes, connections), getNode: (nodeId: string) => nodes.find((node) => node.id === nodeId) }), [connections, nodes]);

    useEffect(() => {
        if (!projectLoaded) return;
        const hasLegacyParam = searchParams.has("agent") || searchParams.has("conversation") || searchParams.has("panel");
        if (!hasLegacyParam) return;
        const next = new URLSearchParams(searchParams);
        next.delete("agent");
        next.delete("conversation");
        next.delete("panel");
        setSearchParams(next, { replace: true });
    }, [projectLoaded, searchParams, setSearchParams]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId, setNodeImageSettingsOpen]);

    useLayoutEffect(() => {
        selectedNodeIdsRef.current = selectedNodeIds;
    }, [selectedNodeIds]);

    const dockedPanelWidth = !dockable ? 0 : versions.open ? CANVAS_VERSION_SIDEBAR_WIDTH : 0;
    useCanvasDockedViewport(dockedPanelWidth, viewportState);

    const viewportController = useCanvasViewportController({
        pageUi,
        projectId,
        containerRef,
        size,
        viewport,
        viewportRef,
        nodesRef,
        selectedNodeIdsRef,
        setViewport,
        setVirtualizationViewport,
        virtualizationPausedRef: lodActiveRef,
        lodEnterScaleRef,
    });
    const { focusCanvasNode, getCanvasCenter, getCanvasVisibleBounds, screenToCanvas } = viewportController;

    const keepConnectedNodeVisible = useCanvasConnectedNodeVisibility({
        size,
        containerRef,
        viewportRef,
        nodesRef,
        connectionsRef,
        setViewport,
    });

    const editGenerationInputRef = useRef<((node: CanvasNodeData) => void) | undefined>(undefined);
    const generation = useCanvasGenerationOrchestration({
        pageUi,
        readOnly,
        onEditGenerationInput: (target) => editGenerationInputRef.current?.(target),
        projectId,
        linkedProjectId,
        domainProjectId: currentProject?.projectId,
        projectLoaded,
        addedSkills,
        assets,
        nodes,
        connections,
        nodesRef,
        connectionsRef,
        setNodes,
        setConnections,
        setGenerationHistoryOpen,
        getCanvasCenter,
    });

    const uploads = useCanvasUpload({
        pageUi,
        canvasId: projectId,
        domainProjectId: linkedProjectId,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        getCanvasCenter,
        screenToCanvas,
        setNodes,
        setConnections,
        onCancelNodeGeneration: generation.cancelNodeGeneration,
    });

    const mediaSelection = useCanvasProjectMediaAndSelection({
        projectId,
        linkedProjectId,
        readOnly,
        addedSkills,
        projectLoaded,
        mediaPerformanceMode,
        showConnections,
        snapToGrid,
        defaultDrawingEngine,
        assets,
        assetsHydrated,
        effectiveConfig,
        searchParams,
        setSearchParams,
        pageUi,
        selectedNodeIds,
        selectedNodeIdsRef,
        selectedConnectionId,
        hoveredNodeId,
        lodHoverNodeId,
        activeMediaNodeId,
        nodeImageSettingsOpen,
        contextMenu,
        lodActiveRef,
        lodEnterScaleRef,
        historyPausedRef,
        viewportState,
        viewportController,
        document,
        dialogs,
        generation,
        uploads,
        keepConnectedNodeVisible,
        getCanvasVisibleBounds,
        cleanupCanvasFiles,
        message,
    });
    editGenerationInputRef.current = mediaSelection.canvasNodeActions.editGenerationInput;

    const actions = useCanvasProjectActions({
        pageUi,
        projectId,
        workspaceMode,
        currentProject,
        linkedProjectId,
        workspaceTitle: resolvedProjectTitle || undefined,
        shortDramaEnabled,
        localOnly,
        readOnly,
        internalAssistantEnabled: false,
        assistantWorking: false,
        projectLoaded,
        focusMode,
        config,
        theme,
        searchParams,
        setSearchParams,
        selectedNodeIds,
        selectedNodeIdsRef,
        selectedConnectionId,
        shortcutRequestNonceSetter: setShortcutRequestNonce,
        activeTasks,
        versions,
        clearCanvasFiles,
        enterFocusMode,
        exitFocusMode,
        toggleFocusMode,
        toggleAssistant: noop,
        openAssistant: noop,
        undoCanvas,
        redoCanvas,
        saveCanvasProject,
        updateProject,
        viewportState,
        viewportController,
        document,
        dialogs,
        generation,
        uploads,
        mediaSelection,
        message,
    });

    const { linkedProjectQuery, timelineAssetInsert, mediaTools, nodeOperations, nodeEditor, handleProjectFolderInsert, renderModel, dialogNode } = mediaSelection;
    const { handleFrameToggle, toggleBatchExpanded } = nodeEditor;
    const { deleteNodes, setPrimaryVersion } = nodeOperations;
    const { nodeById, toolbarNode } = renderModel;
    const { clearCanvas, locateAssistantNodes, styles } = actions;
    useCanvasUiCommandBridge(projectId, { readOnly, nodesRef, selectedNodeIdsRef, pageUi, viewportController, dialogs, mediaTools });

    const { fitCanvasContent } = viewportController;
    const viewportControllerRef = useRef(viewportController);
    viewportControllerRef.current = viewportController;
    const appliedNavFocusKeyRef = useRef<string | null>(null);
    const consumedTemplateIntentKeyRef = useRef<string | null>(null);
    const liveProjectIdRef = useRef(projectId);
    liveProjectIdRef.current = projectId;
    useEffect(() => {
        return () => {
            liveProjectIdRef.current = "";
        };
    }, []);

    useEffect(() => {
        const intent = navState.pendingTemplateIntent;
        if (!projectLoaded || readOnly || !intent) return;
        const intentKey = `${projectId}:${location.key}:${intent.mode}:${intent.templateId}`;
        if (consumedTemplateIntentKeyRef.current === intentKey) return;
        consumedTemplateIntentKeyRef.current = intentKey;
        appliedNavFocusKeyRef.current = `${projectId}:${location.key}`;

        // Immediately clear one-shot intent from history.state so refresh never duplicates nodes.
        const nextState =
            location.state && typeof location.state === "object" && !Array.isArray(location.state)
                ? { ...(location.state as Record<string, unknown>) }
                : {};
        delete nextState.pendingTemplateIntent;
        navigate(`${location.pathname}${location.search}${location.hash}`, {
            replace: true,
            state: Object.keys(nextState).length > 0 ? nextState : null,
        });

        const targetProjectId = projectId;
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const ratio = normalizeTemplateAspectRatio(intent.aspectRatio);
        const genSize = ratio ? nodeSizeFromRatio(ratio, spec.width, spec.height) ?? spec : spec;

        if (intent.mode === "prompt_create") {
            const position = resolveTemplateInsertPosition(nodesRef.current, getCanvasCenter(), genSize);
            const created = createPromptTemplateImageNode({
                title: intent.title,
                prompt: intent.prompt,
                aspectRatio: intent.aspectRatio,
                position,
                config: effectiveConfig,
            });
            const nextNodes = [...nodesRef.current, created];
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            const selection = new Set([created.id]);
            selectedNodeIdsRef.current = selection;
            setSelectedNodeIds(selection);
            setSelectedConnectionId(null);
            setDialogNodeId(created.id);
            window.requestAnimationFrame(() => {
                if (liveProjectIdRef.current !== targetProjectId) return;
                viewportControllerRef.current.focusCanvasNode(created.id, { openPromptPanel: true, openToolbar: false });
            });
            message.success(`已应用模板「${intent.title}」`);
            return;
        }

        const hide = message.loading({ content: `正在导入参考原图「${intent.title}」…`, duration: 0 });
        void materializePromptTemplateResource(intent.templateId)
            .then((resource) => {
                hide();
                if (liveProjectIdRef.current !== targetProjectId) return;
                const pairFootprint = {
                    width: spec.width + 120 + genSize.width,
                    height: Math.max(spec.height, genSize.height),
                };
                const position = resolveTemplateInsertPosition(nodesRef.current, getCanvasCenter(), pairFootprint);
                const pair = createPromptTemplateReferenceChain({
                    title: intent.title,
                    prompt: intent.prompt,
                    aspectRatio: intent.aspectRatio,
                    position,
                    config: effectiveConfig,
                    resource,
                });
                const referenceNode: CanvasNodeData = {
                    ...pair.referenceNode,
                    metadata: { ...pair.referenceNode.metadata, skipAutoAssetLibrary: true },
                };
                const nextNodes = [...nodesRef.current, referenceNode, pair.generationNode];
                const nextConnections = [...connectionsRef.current, pair.connection];
                nodesRef.current = nextNodes;
                connectionsRef.current = nextConnections;
                setNodes(nextNodes);
                setConnections(nextConnections);
                const selection = new Set([pair.generationNode.id]);
                selectedNodeIdsRef.current = selection;
                setSelectedNodeIds(selection);
                setSelectedConnectionId(null);
                setDialogNodeId(pair.generationNode.id);
                window.requestAnimationFrame(() => {
                    if (liveProjectIdRef.current !== targetProjectId) return;
                    viewportControllerRef.current.followCanvasNodes([referenceNode.id, pair.generationNode.id], {
                        force: true,
                        padding: 96,
                        maxScale: 1,
                    });
                });
                message.success(`已导入模板「${intent.title}」为参考图生图链路`);
            })
            .catch((error) => {
                hide();
                if (liveProjectIdRef.current !== targetProjectId) return;
                message.error(error instanceof Error ? `导入参考图失败：${error.message}` : "导入参考图失败");
            });
    }, [
        connectionsRef,
        effectiveConfig,
        getCanvasCenter,
        location.hash,
        location.key,
        location.pathname,
        location.search,
        location.state,
        message,
        navState.pendingTemplateIntent,
        navigate,
        nodesRef,
        projectId,
        projectLoaded,
        readOnly,
        setConnections,
        setDialogNodeId,
        setNodes,
        setSelectedConnectionId,
        setSelectedNodeIds,
    ]);

    useEffect(() => {
        if (!projectLoaded || size.width <= 0 || size.height <= 0) return;
        const focusKey = `${projectId}:${location.key}`;
        if (appliedNavFocusKeyRef.current === focusKey) return;
        if (navState.pendingTemplateIntent) return;
        if (!nodes.length) {
            appliedNavFocusKeyRef.current = focusKey;
            return;
        }
        let innerFrame = 0;
        const outerFrame = window.requestAnimationFrame(() => {
            innerFrame = window.requestAnimationFrame(() => {
                if (appliedNavFocusKeyRef.current === focusKey) return;
                appliedNavFocusKeyRef.current = focusKey;
                if (navState.focusNodeIds?.length) {
                    locateAssistantNodes(navState.focusNodeIds);
                    return;
                }
                if (
                    shouldAutoFitCanvasOnOpen({
                        savedViewport: currentProject?.viewport,
                        nodes: nodesRef.current,
                        viewportSize: size,
                        fromLaunchpad: navState.fromLaunchpad,
                    })
                ) {
                    fitCanvasContent();
                }
            });
        });
        return () => {
            window.cancelAnimationFrame(outerFrame);
            if (innerFrame) window.cancelAnimationFrame(innerFrame);
        };
    }, [currentProject?.viewport, fitCanvasContent, locateAssistantNodes, location.key, navState.focusNodeIds, navState.fromLaunchpad, nodes.length, nodesRef, projectId, projectLoaded, size]);

    if (!projectLoaded && loadError)
        return (
            <main className="flex h-full flex-col items-center justify-center gap-4">
                <p role="alert">{loadError}</p>
                <Button onClick={retryLoad}>重新加载</Button>
                <Link to="/project">返回项目库</Link>
            </main>
        );
    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <>
            <a
                href="#canvas-main"
                onClick={(event) => { event.preventDefault(); canvasMainRef.current?.focus(); }}
                className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[var(--z-toast)] focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg"
            >
                跳转到画布主内容
            </a>
            <main
                ref={canvasMainRef}
                id="canvas-main"
                data-canvas-readonly={readOnly ? "true" : "false"}
                tabIndex={-1}
                className="relative flex h-full min-h-0 overflow-hidden outline-none"
                style={{ background: resolvedCanvasAppearance.background, color: theme.node.text, ["--workspace-right-toggle-reserve" as string]: "0px" } as CSSProperties}
            >
                <CanvasOverlayLayerProvider>
                    <CanvasStagePortalProvider value={stagePortalValue}>
                    <div className="canvas-editor-shell relative flex min-w-0 flex-1" data-canvas-editor-panel-open={dialogNode || textEditorNodeId ? "true" : "false"} data-canvas-toolbar-node={toolbarNode?.id || undefined}>
                        <section ref={stageSectionRef} data-canvas-editor inert={Boolean(versions.preview)} style={{ visibility: versions.preview ? "hidden" : undefined, opacity: versions.preview ? 0 : undefined }} className="relative min-w-0 flex-1 flex flex-col min-h-0 overflow-hidden">
                            {!focusMode ? (
                                <CanvasTopBar
                                    syncStatus={<CanvasSyncStatus projectId={projectId} onOpenVersions={openVersions} />}
                                    readOnly={readOnly}
                                    onDuplicateProject={projectMenu.duplicateCurrentProject}
                                    versionsOpen={versions.open}
                                    onToggleVersions={toggleVersions}
                                    onOpenCloudSync={undefined}
                                    cloudSyncOpen={false}
                                    onOpenTimeline={undefined}
                                    timelineOpen={false}
                                    title={displayWorkspaceTitle}
                                    titleDraft={projectMenu.titleDraft}
                                    isTitleEditing={projectMenu.titleEditing}
                                    onTitleDraftChange={projectMenu.setTitleDraft}
                                    onStartTitleEditing={projectMenu.startTitleEditing}
                                    onFinishTitleEditing={projectMenu.finishTitleEditing}
                                    onCancelTitleEditing={projectMenu.cancelTitleEditing}
                                    projectGroup={projectGroupSwitcher}
                                    onOpenSearch={() => dialogs.setNodeSearchOpen(true)}
                                    onEnterFocusMode={enterFocusMode}
                                />
                            ) : null}

                            <CanvasProjectStage
                                projectId={projectId}
                                currentProject={currentProject}
                                workspaceMode={workspaceMode}
                                shortDramaEnabled={shortDramaEnabled}
                                readOnly={readOnly}
                                assets={assets}
                                effectiveConfig={effectiveConfig}
                                searchParams={searchParams}
                                shortcutRequestNonce={shortcutRequestNonce}
                                pageUi={pageUi}
                                versions={versions}
                                activeTaskQuery={activeTaskQuery}
                                historyState={historyState}
                                undoCanvas={undoCanvas}
                                redoCanvas={redoCanvas}
                                openVersions={openVersions}
                                toggleVersions={toggleVersions}
                                nodeGraphContext={nodeGraphContext}
                                preferences={preferences}
                                viewportState={viewportState}
                                viewportController={viewportController}
                                document={document}
                                dialogs={dialogs}
                                generation={generation}
                                uploads={uploads}
                                mediaSelection={mediaSelection}
                                actions={actions}
                                askSelectedNodes={noop}
                                outlineOpen={outlineOpen}
                                onOutlineOpenChange={setOutlineOpen}
                            />

                            <CanvasUploadModal open={uploads.uploadModalOpen} onClose={uploads.closeUploadModal} onUpload={uploads.handleUploadFiles} onImportUrl={uploads.handleImportUrl} />
                            <input ref={uploads.imageInputRef} type="file" accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.svg,.txt,.md,.markdown" multiple className="hidden" onChange={uploads.handleImageInputChange} />

                            <CanvasProjectEditorDialogs
                                projectId={projectId}
                                readOnly={readOnly}
                                theme={theme}
                                config={effectiveConfig}
                                document={document}
                                dialogs={dialogs}
                                renderModel={renderModel}
                                generation={generation}
                                nodeEditor={nodeEditor}
                                mediaTools={mediaTools}
                                styles={styles}
                                viewport={viewport}
                                viewportSize={size}
                                onFocusNode={focusCanvasNode}
                                onOpenNodePromptPanel={(nodeId) => {
                                    const selection = new Set([nodeId]);
                                    selectedNodeIdsRef.current = selection;
                                    setSelectedNodeIds(selection);
                                    setSelectedConnectionId(null);
                                    setDialogNodeId(nodeId);
                                }}
                                onSearchFocusNode={(nodeId) => {
                                    const target = nodeById.get(nodeId);
                                    const parent = target?.parentId ? nodeById.get(target.parentId) : null;
                                    if (parent?.metadata?.frame?.collapsed) {
                                        handleFrameToggle(parent.id); if (parent.metadata.folder) { focusCanvasNode(parent.id); return; }
                                    }
                                    const batchRoot = target?.metadata?.batchRootId ? nodeById.get(target.metadata.batchRootId) : null;
                                    if (batchRoot && !batchRoot.metadata?.imageBatchExpanded) toggleBatchExpanded(batchRoot.id);
                                    const selection = new Set([nodeId]);
                                    selectedNodeIdsRef.current = selection; setSelectedNodeIds(selection); setSelectedConnectionId(null); focusCanvasNode(nodeId);
                                }}
                                onDeleteNodes={deleteNodes}
                                onFlush={flushCanvasStorePersistence}
                                onClearCanvas={clearCanvas}
                                onSetPrimaryVersion={setPrimaryVersion}
                                assets={{
                                    pickerOpen: uploads.assetPickerOpen,
                                    multiple: timelineAssetInsert.assetInsertScope === "canvas",
                                    onInsertLibrary: timelineAssetInsert.handleLibraryAssetsInsert,
                                    onClosePicker: uploads.closeAssetPicker,
                                    projectOpen: timelineAssetInsert.projectAssetOpen,
                                    detail: linkedProjectQuery.data,
                                    initialCategory: timelineAssetInsert.projectAssetInitialCategory,
                                    initialMediaKind: timelineAssetInsert.projectAssetInitialMediaKind,
                                    initialFolderId: timelineAssetInsert.projectAssetInitialFolderId,
                                    onCloseProject: timelineAssetInsert.closeProjectAssets,
                                    onInsertProject: timelineAssetInsert.handleTimelineProjectAssetsInsert,
                                    onInsertFolder: timelineAssetInsert.projectAssetScope === "canvas" ? handleProjectFolderInsert : undefined,
                                }}
                            />
                            <div
                                ref={setStagePortalHost}
                                data-canvas-stage-portal="true"
                                className="pointer-events-none absolute inset-0 z-[var(--z-popover)] overflow-hidden"
                            />
                        </section>
                        {versions.preview ? <CanvasVersionPreview key={versions.preview.key} preview={versions.preview} busy={versions.restoring || versions.confirming} onReturn={versions.returnToCurrent} onShowVersions={versions.show} /> : null}
                    </div>
                    </CanvasStagePortalProvider>
                </CanvasOverlayLayerProvider>
                <CanvasVersionHistory history={versions} modalAbove={uploads.uploadModalOpen} />
            </main>
        </>
    );
}

const workspaceRouteLoaders = {
    assets: () => import("@/pages/assets"),
    canvas: () => import("@/pages/canvas"),
    settings: () => import("@/pages/settings"),
    templates: () => import("@/pages/templates"),
};

export const loadAssetsPage = workspaceRouteLoaders.assets;
export const loadCanvasPage = workspaceRouteLoaders.canvas;
export const loadCanvasProjectPage = () => import("@/pages/canvas/project");
export const loadSettingsPage = workspaceRouteLoaders.settings;
export const loadTemplatesPage = workspaceRouteLoaders.templates;

export function workspaceRouteLoader(pathnameOrSlug: string) {
    const [segment, projectId] = pathnameOrSlug.split(/[?#]/, 1)[0].split("/").filter(Boolean);
    const slug = !segment ? "project" : segment;
    const isCanvasRoute = slug === "project" || slug === "projects" || slug === "canvas";
    if (isCanvasRoute) {
        return projectId ? loadCanvasProjectPage : loadCanvasPage;
    }
    return Object.hasOwn(workspaceRouteLoaders, slug)
        ? workspaceRouteLoaders[slug as keyof typeof workspaceRouteLoaders]
        : undefined;
}

export function preloadWorkspaceRoute(pathnameOrSlug: string) {
    const load = workspaceRouteLoader(pathnameOrSlug);
    // Preloading is optional. The route still owns module-loading errors.
    if (load) void load().catch(() => undefined);
}

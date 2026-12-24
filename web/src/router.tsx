import { lazy, Suspense, useLayoutEffect, type ReactNode } from "react";
import { createMemoryRouter, Navigate, Outlet, useLoaderData, useLocation, useParams, type LoaderFunctionArgs, type RouteObject } from "react-router";

import { FullScreenLoader, WorkspaceRouteLoader } from "@/components/ui/aceternity/full-screen-loader";
import { fadeWorkspaceContent, workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";
import { appPathnameFrom, createWorkspaceRouter } from "@/lib/app-routing";
import {
    loadAssetsPage,
    loadCanvasPage,
    loadCanvasProjectPage,
    loadSettingsPage,
    loadTemplatesPage,
    workspaceRouteLoader,
} from "@/lib/workspace-route-modules";
import { CanvasRefreshShell } from "@/pages/canvas/canvas-refresh-shell";
import RouteErrorPage from "@/pages/route-error";

const AssetsPage = lazy(loadAssetsPage);
const CanvasPage = lazy(loadCanvasPage);
const CanvasProjectPage = lazy(loadCanvasProjectPage);
const SettingsPage = lazy(loadSettingsPage);
const TemplatesPage = lazy(loadTemplatesPage);
const UserLayout = lazy(() => import("@/layouts/user-layout"));

export const LINGSHU_MAIN_ROUTE_PATHS = [
    "/project",
    "/canvas/:id",
    "/assets",
    "/templates",
    "/settings",
] as const;

function deferred(element: ReactNode) {
    return <Suspense fallback={<WorkspaceRouteLoader />}>{element}</Suspense>;
}

function WorkspaceFallback() {
    const { pathname } = useLocation();
    return pathname.startsWith("/canvas/")
        ? <CanvasRefreshShell />
        : <FullScreenLoader label="正在打开灵枢画布" detail="准备当前页面" />;
}

function WorkspaceLayout() {
    const finish = useLoaderData<typeof prepareWorkspaceEntry>();
    useLayoutEffect(() => {
        finish?.();
    }, [finish]);
    return (
        <Suspense fallback={<WorkspaceFallback />}>
            <UserLayout>
                <Outlet />
            </UserLayout>
        </Suspense>
    );
}

function LegacyProjectRedirectRoute() {
    const { projectId } = useParams();
    return <Navigate to={projectId ? `/canvas/${projectId}` : "/project"} replace />;
}

// Keep the current page interactive while the next module loads. Only the
// final React commit belongs inside the browser's snapshot interval.
async function prepareWorkspaceEntry({ request }: LoaderFunctionArgs): Promise<null | (() => void)> {
    const path = appPathnameFrom(request.url);
    if (/^\/(?:projects?\/[^/]+)(?:\/|$)/.test(path)) return null;
    const load = workspaceRouteLoader(path);
    if (!load) return null;

    await load();
    if (request.signal.aborted || !router.state.initialized || workspaceMotionReduced()) {
        return null;
    }

    const previous = workspaceRouteLoader(appPathnameFrom(router.state.location.pathname));
    if (load === previous && load !== loadCanvasProjectPage) return null;

    if (typeof document.startViewTransition !== "function" || !CSS.supports("selector(:active-view-transition)")) {
        return () => {
            fadeWorkspaceContent(document.querySelector(".app-workspace-stage"));
        };
    }

    return new Promise((resolve) => {
        const transition = document.startViewTransition(() => new Promise<void>((committed) => {
            const timeout = window.setTimeout(() => finish(), 500);
            const finish = () => {
                window.clearTimeout(timeout);
                request.signal.removeEventListener("abort", finish);
                committed();
            };
            if (request.signal.aborted) finish();
            else request.signal.addEventListener("abort", finish, { once: true });
            resolve(finish);
        }));
        void transition.ready.catch(() => undefined);
    });
}

export const workspaceRouteDefinitions: RouteObject[] = [
    {
        element: <WorkspaceLayout />,
        loader: prepareWorkspaceEntry,
        shouldRevalidate: ({ currentUrl, nextUrl }) => currentUrl.pathname !== nextUrl.pathname,
        hydrateFallbackElement: <WorkspaceFallback />,
        errorElement: <RouteErrorPage />,
        children: [
            { path: "/", element: <Navigate to="/project" replace /> },
            { path: "/project", element: deferred(<CanvasPage />) },
            {
                path: "/canvas/:id",
                element: (
                    <Suspense fallback={<CanvasRefreshShell />}>
                        <CanvasProjectPage />
                    </Suspense>
                ),
            },
            { path: "/assets", element: deferred(<AssetsPage />) },
            { path: "/templates", element: deferred(<TemplatesPage />) },
            { path: "/settings", element: deferred(<SettingsPage />) },
            // Legacy project detail aliases redirect cleanly to the canvas editor.
            { path: "/project/:projectId", element: <LegacyProjectRedirectRoute /> },
            { path: "/project/:projectId/*", element: <LegacyProjectRedirectRoute /> },
            { path: "/projects/:projectId", element: <LegacyProjectRedirectRoute /> },
            { path: "/projects/:projectId/*", element: <LegacyProjectRedirectRoute /> },
            // All retired or unknown routes (/create, /skills, /plugins, /p/:pluginId, /agents, etc.) redirect cleanly to /project with zero 404s.
            { path: "*", element: <Navigate to="/project" replace /> },
        ],
    },
    { path: "*", element: <Navigate to="/project" replace /> },
];

export const router = typeof document === "undefined"
    ? createMemoryRouter(workspaceRouteDefinitions)
    : createWorkspaceRouter(workspaceRouteDefinitions);

import { Outlet } from "react-router-dom";

/**
 * The Workspace shell — plain flow. Every workspace page draws its own desk
 * (title bar, rail of drawers, panel) through WorkspaceDesk, so there is no
 * chrome here: the layout is the outlet, and scrolling belongs to the page
 * itself (App's route container is the single scroller).
 */
export default function ConsoleLayout() {
    return (
        <div className="flex min-h-full flex-col bg-console-canvas">
            {/* Plain div, not <main>: App's scroll container is the page's
                single main landmark. */}
            <div className="flex-1" id="console-content">
                <Outlet />
            </div>
        </div>
    );
}

import { Outlet } from "react-router-dom";

/**
 * The My Workspace shell — the content area only. Scrolling belongs
 * to the page itself (App's route container), so this renders plain flow:
 * content grows the page and the window scrollbar does the rest.
 *
 * No section sub-nav: the workspace is one page (agents + the embedded
 * skills list); the separate skills/builder/tools pages and routes are gone.
 */

export default function ConsoleLayout() {
    return (
        <div className="flex min-h-full flex-col bg-console-canvas">
            {/* Plain div, not <main>: App's scroll container is the page's
                single main landmark. */}
            <div className="flex-1" id="console-content">
                <div className="flex min-h-full flex-col">
                    <Outlet />
                </div>
            </div>
        </div>
    );
}

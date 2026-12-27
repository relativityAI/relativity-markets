import { useEffect, useState } from "react";
import { AnalysisService, PluginService, type PluginSummary } from "@/db";
import WatchlistPanel from "@/components/WatchlistPanel";

/** Full-page watchlist — the same panel as the dashboard rail, at page width. */
export default function Watchlists() {
    const [runs, setRuns] = useState<any[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);

    useEffect(() => {
        Promise.allSettled([AnalysisService.listAnalyses(), PluginService.list()]).then(([r, p]) => {
            if (r.status === "fulfilled" && Array.isArray(r.value)) setRuns(r.value);
            if (p.status === "fulfilled" && Array.isArray(p.value)) setPlugins(p.value);
        });
    }, []);

    // The radar fires runs of its own and needs the list to catch up —
    // the runs are read once at mount, so re-read them on request.
    useEffect(() => {
        const reload = () => {
            AnalysisService.listAnalyses()
                .then((r) => { if (Array.isArray(r)) setRuns(r); })
                .catch(() => {});
        };
        window.addEventListener("runs-changed", reload);
        return () => window.removeEventListener("runs-changed", reload);
    }, []);

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-12 text-[var(--ink-primary)]">
            <WatchlistPanel runs={runs} plugins={plugins} page />
        </div>
    );
}

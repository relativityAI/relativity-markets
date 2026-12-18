import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import ScrollEdge from "@/components/ScrollEdge";
import { BadgeCheck, ChevronRight, Globe, Link2, List, PenLine, Plus, Search, Upload, type LucideIcon } from "lucide-react";
import { PluginService, type HubState, type PluginSkillRow } from "@/db";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { MarketFlags } from "@/lib/sourceLogos";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";

/**
 * Knowledge — one table of every SKILL across every plugin
 * (denormalized: the plugin's identity rides on each skill row), inside the
 * workspace desk: heading line with the count and Add, a control strip
 * (search + origin filter), then the table on the card's rhythm.
 */

const HEAD_CLS = "py-2.5 pr-3 align-bottom text-left font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]";
const CELL_CLS = "py-3 pr-3 align-top font-app-body text-body font-normal text-[var(--ink-primary)]";
const ROW_CLS = "transition-colors hover:bg-[var(--surface-recessed)]";
/** The search bar's chrome — the same raised pill every page wears. */
const SEARCH_CLS =
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! pl-8 pr-3 font-app-body text-sm text-[var(--ink-primary)] shadow-none outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-0";

type Filter = "all" | "relativity" | "hub" | "custom";
const FILTERS: { value: Filter; label: string; Icon: LucideIcon }[] = [
    { value: "all", label: "All", Icon: List },
    { value: "relativity", label: "Built-in", Icon: BadgeCheck },
    { value: "hub", label: "Hub", Icon: Globe },
    { value: "custom", label: "Custom", Icon: PenLine },
];

const GITHUB_RE = /^https:\/\/github\.com\//;

/** The GitHub mark (svgrepo 475654) at currentColor — light/dark follows --gh-fg. */
function GitHubMark({ className }: { className?: string }) {
    return (
        <svg viewBox="0 -0.5 48 48" className={className} aria-hidden focusable="false">
            <g transform="translate(-700,-560)" fill="currentColor">
                <path d="M723.9985,560 C710.746,560 700,570.787092 700,584.096644 C700,594.740671 706.876,603.77183 716.4145,606.958412 C717.6145,607.179786 718.0525,606.435849 718.0525,605.797328 C718.0525,605.225068 718.0315,603.710086 718.0195,601.699648 C711.343,603.155898 709.9345,598.469394 709.9345,598.469394 C708.844,595.686405 707.2705,594.94548 707.2705,594.94548 C705.091,593.450075 707.4355,593.480194 707.4355,593.480194 C709.843,593.650366 711.1105,595.963499 711.1105,595.963499 C713.2525,599.645538 716.728,598.58234 718.096,597.964902 C718.3135,596.407754 718.9345,595.346062 719.62,594.743683 C714.2905,594.135281 708.688,592.069123 708.688,582.836167 C708.688,580.205279 709.6225,578.054788 711.1585,576.369634 C710.911,575.759726 710.0875,573.311058 711.3925,569.993458 C711.3925,569.993458 713.4085,569.345902 717.9925,572.46321 C719.908,571.928599 721.96,571.662047 724.0015,571.651505 C726.04,571.662047 728.0935,571.928599 730.0105,572.46321 C734.5915,569.345902 736.603,569.993458 736.603,569.993458 C737.9125,573.311058 737.089,575.759726 736.8415,576.369634 C738.3805,578.054788 739.309,580.205279 739.309,582.836167 C739.309,592.091712 733.6975,594.129257 728.3515,594.725612 C729.2125,595.469549 729.9805,596.939353 729.9805,599.18773 C729.9805,602.408949 729.9505,605.006706 729.9505,605.797328 C729.9505,606.441873 730.3825,607.191834 731.6005,606.9554 C741.13,603.762794 748,594.737659 748,584.096644 C748,570.787092 737.254,560 723.9985,560" />
            </g>
        </svg>
    );
}

/** One icon per source: GitHub repos get the octocat (the skill's own file
 *  link wins), every other URL gets the lucide globe. Rendered side by side. */
function sourceEntries(row: PluginSkillRow): { url: string; github: boolean }[] {
    const seen = new Set<string>();
    const out: { url: string; github: boolean }[] = [];
    const push = (url?: string | null) => {
        const raw = String(url || "").trim();
        if (!/^https?:\/\//.test(raw)) return;
        const github = GITHUB_RE.test(raw);
        // One icon per GitHub repo — the skill's blob link replaces the repo link.
        const key = github ? raw.replace(/\/blob\/.*$/, "") : raw;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ url: raw, github });
    };
    push(row.source_url);
    for (const s of row.plugin.sources) push(s.url);
    push(row.plugin.install_source);
    return out;
}

function SourceIcons({ row }: { row: PluginSkillRow }) {
    const entries = sourceEntries(row);
    if (!entries.length) return <span className="text-[var(--ink-tertiary)]">—</span>;
    return (
        <span className="flex items-center gap-2.5">
            {entries.map((e) => (
                <a
                    key={e.url}
                    href={e.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    title={e.url}
                    aria-label={`Source: ${e.url}`}
                    className="inline-flex size-6 items-center justify-center text-[var(--ink-secondary)] opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    {e.github ? <GitHubMark className="size-4" /> : <Globe className="size-4" />}
                </a>
            ))}
        </span>
    );
}

export default function PluginLibrary() {
    const navigate = useNavigate();
    const [skills, setSkills] = useState<PluginSkillRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState(false);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<Filter>("all");
    const [urlOpen, setUrlOpen] = useState(false);
    const [importUrl, setImportUrl] = useState("");
    const [importing, setImporting] = useState(false);
    const [hub, setHub] = useState<HubState | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const loadSkills = useCallback(() => {
        setLoading(true);
        setFetchError(false);
        PluginService.listSkills()
            .then(setSkills)
            .catch(() => {
                setSkills([]);
                setFetchError(true);
            })
            .finally(() => setLoading(false));
        // Staleness badge only — skills always serve from the local hub cache.
        PluginService.hub().then(setHub).catch(() => setHub(null));
    }, []);

    useEffect(() => {
        loadSkills();
    }, [loadSkills]);

    const runImport = async () => {
        const url = importUrl.trim();
        if (!url || importing) return;
        setImporting(true);
        try {
            const plugin = await PluginService.importUrl(url);
            toaster.create({
                title: `Imported ${plugin.display_name}`,
                description: plugin.warning,
                type: plugin.warning ? "info" : "success",
            });
            setImportUrl("");
            setUrlOpen(false);
            loadSkills();
            if (plugin.id) navigate(`/plugins/${plugin.id}`);
        } catch (e: any) {
            toaster.create({
                title: "Import failed",
                description: e?.response?.data?.error || e?.message || "That plugin could not be imported.",
                type: "error",
            });
        } finally {
            setImporting(false);
        }
    };

    const runUpload = async (file: File | undefined) => {
        if (!file || importing) return;
        setImporting(true);
        try {
            const plugin = await PluginService.importZip(file);
            toaster.create({
                title: `Imported ${plugin.display_name}`,
                description: plugin.warning,
                type: plugin.warning ? "info" : "success",
            });
            loadSkills();
            if (plugin.id) navigate(`/plugins/${plugin.id}`);
        } catch (e: any) {
            toaster.create({
                title: "Import failed",
                description: e?.response?.data?.error || e?.message || "That zip could not be read.",
                type: "error",
            });
        } finally {
            setImporting(false);
        }
    };

    const lower = query.trim().toLowerCase();
    const rows = skills.filter(
        (s) =>
            (filter === "all" || s.plugin.origin === filter) &&
            (!lower ||
                `${s.name} ${s.id} ${s.description} ${s.plugin.display_name}`.toLowerCase().includes(lower)),
    );

    return (
        <WorkspaceDesk section="knowledge">
            <DeskPanel
                heading="All skills"
                actions={
                    <>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button size="sm" className="h-8 gap-1.5 px-3.5" data-testid="add-plugin">
                                    <Plus className="size-4" /> Add
                                    <ChevronRight aria-hidden className="size-3 rotate-90" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                                align="end"
                                className="min-w-[210px] rounded-[8px] [&_[data-slot=dropdown-menu-item]]:rounded-[6px]"
                            >
                                <DropdownMenuItem className="text-body" onSelect={() => setUrlOpen(true)}>
                                    <Link2 className="mr-2 size-4" /> Import from GitHub URL…
                                </DropdownMenuItem>
                                <DropdownMenuItem className="text-body" onSelect={() => fileInputRef.current?.click()}>
                                    <Upload className="mr-2 size-4" /> Upload a knowledge.zip…
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".zip"
                            className="sr-only"
                            aria-hidden
                            tabIndex={-1}
                            onChange={(e) => {
                                void runUpload(e.target.files?.[0]);
                                e.target.value = "";
                            }}
                        />
                    </>
                }
                strip={
                    <>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                            <div className="relative w-52 sm:w-60">
                                <Search
                                    aria-hidden
                                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-tertiary)]"
                                />
                                <input
                                    type="search"
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    placeholder="Search skills"
                                    aria-label="Search skills"
                                    data-testid="plugin-search"
                                    className={SEARCH_CLS}
                                />
                            </div>
                            {!loading && (
                                <span className="shrink-0 font-app-body text-body tabular-nums text-[var(--ink-tertiary)]">
                                    {rows.length} skill{rows.length === 1 ? "" : "s"}
                                </span>
                            )}
                            {!loading && hub?.error && (
                                <span
                                    title={`Last successful sync: ${hub.syncedAt ?? "never"} — ${hub.error}`}
                                    className="shrink-0 rounded-[6px] bg-[color-mix(in_srgb,var(--signal-caution-text)_14%,transparent)] px-1.5 py-0.5 font-app-body text-caption leading-none text-[var(--signal-caution-text)]"
                                >
                                    Hub cache · sync failed
                                </span>
                            )}
                        </div>
                        {/* Origin filter — a horizontal icon segmented control:
                            recessed track, canvas-colored thumb with a soft shadow. */}
                        <div
                            role="group"
                            aria-label="Filter by origin"
                            className="flex shrink-0 items-center gap-0.5 rounded-[12px] bg-[var(--surface-raised)] p-1"
                        >
                            {FILTERS.map(({ value, label, Icon }) => {
                                const on = filter === value;
                                return (
                                    <button
                                        key={value}
                                        type="button"
                                        aria-pressed={on}
                                        aria-label={label}
                                        title={label}
                                        onClick={() => setFilter(value)}
                                        data-testid={`plugin-filter-${value}`}
                                        className={cn(
                                            "flex size-7 cursor-pointer items-center justify-center rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                                            on
                                                ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] ring-1 ring-black/[0.06] dark:bg-[var(--surface-raised-hover)] dark:shadow-none dark:ring-white/[0.07]"
                                                : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                                        )}
                                    >
                                        <Icon className="size-4" aria-hidden />
                                        <span className="sr-only">{label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </>
                }
            >
                {/* ── Import from URL — one field ── */}
                <Dialog open={urlOpen} onOpenChange={(open) => { if (!open) setUrlOpen(false); }}>
                    <DialogContent className="sm:max-w-lg" data-testid="add-plugin-form">
                        <DialogTitle className="font-app-body text-body-lg font-normal text-[var(--ink-primary)]">
                            Import from GitHub
                        </DialogTitle>
                        <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">
                            Claude plugin layout — a repo with plugin.json and/or skills/.
                        </p>
                        <div className="flex items-center gap-2">
                            <Input
                                value={importUrl}
                                onChange={(e) => setImportUrl(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter") void runImport(); }}
                                placeholder="https://github.com/owner/repo"
                                aria-label="Plugin repository URL"
                                className="h-9 rounded-full bg-[var(--surface-raised)] px-4 text-sm text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]"
                                data-testid="plugin-url-input"
                            />
                            <Button size="sm" className="shrink-0 px-4" disabled={!importUrl.trim() || importing} onClick={runImport} data-testid="plugin-url-import">
                                {importing ? "Importing…" : "Import"}
                            </Button>
                        </div>
                    </DialogContent>
                </Dialog>

                {/* ── One table: every skill of every plugin ── */}
                {loading ? (
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading skills">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
                    </div>
                ) : fetchError ? (
                    <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
                        <p className="font-app-body text-body-lg text-[var(--ink-primary)]">
                            The Workspace could not reach the server.
                        </p>
                        <Button className="mt-4" variant="outline" size="sm" onClick={loadSkills}>Retry</Button>
                    </div>
                ) : rows.length === 0 ? (
                    <div className="m-4 flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[color:var(--hairline)] px-5 py-12 text-center">
                        <p className="font-app-body text-body-lg text-[var(--ink-primary)]">
                            {lower || filter !== "all" ? "No skills match that search." : "No skills yet."}
                        </p>
                        {!lower && filter === "all" && (
                            <>
                                <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                    Import one from GitHub or upload a zip — its skills become available to every run.
                                </p>
                                <Button className="mt-4" size="sm" onClick={() => setUrlOpen(true)}>
                                    <Plus className="size-4" /> Add knowledge
                                </Button>
                            </>
                        )}
                    </div>
                ) : (
                    <ScrollEdge label="skills" className="overflow-x-auto px-4 pt-1 pb-3">
                        <table className="w-full min-w-[700px] table-fixed border-collapse text-body-lg">
                            {/* Fixed rhythm: the skill name takes the slack, the
                                rest hold their widths — rows line up no matter
                                what each cell holds. */}
                            <colgroup>
                                <col className="w-[48px]" />
                                <col />
                                <col className="w-[180px]" />
                                <col className="w-[88px]" />
                                <col className="w-[104px]" />
                                <col className="w-[68px]" />
                            </colgroup>
                            <thead>
                                <tr className="border-b border-[var(--hairline)]">
                                    <th scope="col" className={cn(HEAD_CLS, "pl-1")}>
                                        <span className="sr-only">Skill</span>
                                    </th>
                                    <th scope="col" className={HEAD_CLS}>Name</th>
                                    <th scope="col" className={HEAD_CLS}>Desc</th>
                                    <th scope="col" className={HEAD_CLS}>Type</th>
                                    <th scope="col" className={HEAD_CLS}>Updated</th>
                                    <th scope="col" className={cn(HEAD_CLS, "pr-1 text-right")}>Source</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((s) => (
                                    <tr key={`${s.plugin.id}/${s.id}`} className={ROW_CLS}>
                                        <td className={cn(CELL_CLS, "pl-1")}>
                                            <PluginAvatar
                                                plugin={{ id: s.plugin.id, display_name: s.plugin.display_name, avatar: s.plugin.avatar }}
                                                size={32}
                                                animated={false}
                                            />
                                        </td>
                                        <td className={CELL_CLS}>
                                            <div className="flex min-w-0 flex-col gap-0.5">
                                                {/* In place — the skill renders in the workspace's
                                                    right area (SkillInPlace), never a new tab. */}
                                                <Link
                                                    to={`/workspace/knowledge/${encodeURIComponent(s.plugin.id)}/${encodeURIComponent(s.id)}`}
                                                    title={s.id}
                                                    className="inline-flex min-h-6 items-center truncate text-body-lg text-[var(--ink-primary)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                >
                                                    {s.name}
                                                </Link>
                                                <span className="flex min-w-0 items-center gap-1.5 font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                                    <Link
                                                        to={`/plugins/${encodeURIComponent(s.plugin.id)}`}
                                                        title={s.plugin.display_name}
                                                        className="inline-flex min-h-6 items-center truncate underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                    >
                                                        {s.plugin.display_name}
                                                    </Link>
                                                    {!!s.plugin.verified && (
                                                        <BadgeCheck
                                                            className="size-3.5 shrink-0 text-[var(--accent-primary)]"
                                                            aria-label="Built-in"
                                                        />
                                                    )}
                                                    <MarketFlags country={s.plugin.country} size={14} />
                                                </span>
                                            </div>
                                        </td>
                                        {/* One line that fades out instead of clamping hard. */}
                                        <td className="py-3 pr-3 align-top">
                                            <span className="block truncate font-app-body text-body-sm whitespace-nowrap text-[var(--ink-tertiary)] [mask-image:linear-gradient(to_right,#000_72%,transparent)]">
                                                {s.description}
                                            </span>
                                        </td>
                                        <td className={CELL_CLS}>
                                            <span
                                                className="card-shadow inline-flex w-fit shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-app-body text-caption leading-none whitespace-nowrap"
                                                style={{
                                                    background:
                                                        s.plugin.origin === "relativity"
                                                            ? "color-mix(in srgb, var(--accent-primary) 12%, transparent)"
                                                            : "var(--surface-recessed)",
                                                    color:
                                                        s.plugin.origin === "relativity"
                                                            ? "var(--accent-primary)"
                                                            : "var(--ink-secondary)",
                                                }}
                                            >
                                                {s.plugin.origin === "relativity" && <BadgeCheck className="size-3" aria-hidden />}
                                                {s.plugin.origin === "hub" && <Globe className="size-3" aria-hidden />}
                                                {s.plugin.origin === "relativity" ? "Built-in" : s.plugin.origin === "hub" ? "Hub" : "Custom"}
                                            </span>
                                        </td>
                                        <td className={cn(CELL_CLS, "whitespace-nowrap font-app-body text-body-sm text-[var(--ink-secondary)]")}>
                                            {s.plugin.version_date || s.plugin.updated_at?.slice(0, 10) || "—"}
                                        </td>
                                        <td className={cn(CELL_CLS, "pr-1")}>
                                            <span className="flex justify-end">
                                                <SourceIcons row={s} />
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </ScrollEdge>
                )}
            </DeskPanel>
        </WorkspaceDesk>
    );
}

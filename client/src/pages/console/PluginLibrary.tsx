import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BadgeCheck, ChevronRight, Globe, Link2, List, PenLine, Plus, Search, Upload, type LucideIcon } from "lucide-react";
import { PluginService, type PluginSkillRow } from "@/db";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { MarketFlags } from "@/lib/sourceLogos";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";

/**
 * Plugins — one table of every SKILL across every plugin (denormalized: the
 * plugin's identity rides on each skill row). Same title/typography as the
 * other pages; search + origin toggle + Add ▾ sit above the table.
 */

const FIELD_INPUT =
    "h-9 rounded-[6px] border-[0.5px] border-[color:var(--hairline)] bg-transparent px-2.5 text-sm shadow-none placeholder:text-console-ink-4 focus-visible:ring-1 focus-visible:ring-console-accent/40 dark:bg-transparent";
const HEAD_CLS = "font-app-body text-[13px] font-normal whitespace-nowrap text-console-ink";
/** Header cells — a touch more air than a data cell, never allowed to wrap
 *  (a wrapped header would stretch the whole row). */
const HEAD_TD_CLS = "py-2.5 pr-2 align-middle";
const CELL_CLS = "font-app-body text-[14px] font-normal text-console-ink";
const ROW_CLS =
    "transition-colors hover:bg-[var(--surface-recessed)]";
/** The New Run page's field bar (Analysis' FIELD_BAR): a raised pill. */
const SEARCH_CLS =
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! pl-8 pr-3 font-app-body text-sm text-console-ink shadow-none outline-none placeholder:text-console-ink-4 focus-visible:ring-0";
/** The Built-in badge — GitHub blue, tinted. */
const BUILTIN_CLS =
    "gap-1 border-0 bg-[color-mix(in_srgb,var(--gh-blue)_10%,transparent)] font-app-body font-normal text-[var(--gh-blue)]";
const CUSTOM_CLS = "gap-1 border-0 bg-transparent font-app-body font-normal text-console-ink";
/** Every cell's padding — tightened so rows stay compact. */
const TD_CLS = "py-1.5 pr-2 align-middle";

type Filter = "all" | "relativity" | "custom";
const FILTERS: { value: Filter; label: string; Icon: LucideIcon }[] = [
    { value: "all", label: "All", Icon: List },
    { value: "relativity", label: "Built-in", Icon: BadgeCheck },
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
    if (!entries.length) return <span className="text-console-ink-4">—</span>;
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
                    className="text-[var(--gh-fg)] opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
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
        <div className="w-full">
            {/* ── One sticky line: title, search, filters, Add. The search bar
                never scrolls away, and the title sits in line with it. ── */}
            <div className="sticky top-0 z-20 flex flex-wrap items-center gap-3 bg-console-canvas pt-8 pb-3">
                <h1 className="font-app-body text-[30px] leading-none font-light tracking-tight text-console-ink">
                    Plugins
                </h1>
                <div className="relative min-w-[220px] flex-1">
                    <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-console-ink-4" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search"
                        aria-label="Search skills"
                        data-testid="plugin-search"
                        className={SEARCH_CLS}
                    />
                </div>
                {/* Origin toggle — a horizontal icon segmented control:
                    recessed track, canvas-colored thumb with a soft shadow. */}
                <div
                    role="group"
                    aria-label="Filter by origin"
                    className="flex shrink-0 items-center gap-0.5 rounded-[11px] bg-[var(--surface-raised)] p-1"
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
                                    "flex size-7 cursor-pointer items-center justify-center rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/50",
                                    on
                                        ? "bg-console-canvas text-console-ink shadow-[0_1px_2px_0_rgb(0_0_0_/_0.10)] ring-1 ring-black/[0.06] dark:bg-[var(--surface-raised-hover)] dark:shadow-none dark:ring-white/[0.07]"
                                        : "text-console-ink-4 hover:text-console-ink-2",
                                )}
                            >
                                <Icon className="size-4" aria-hidden />
                                <span className="sr-only">{label}</span>
                            </button>
                        );
                    })}
                </div>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button size="sm" className="h-10 shrink-0 gap-1.5 px-4" data-testid="add-plugin">
                            <Plus className="size-4" /> Add
                            <ChevronRight aria-hidden className="size-3 rotate-90" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        align="end"
                        className="min-w-[210px] rounded-[8px] [&_[data-slot=dropdown-menu-item]]:rounded-[6px]"
                    >
                        <DropdownMenuItem className="text-[14px]" onSelect={() => setUrlOpen(true)}>
                            <Link2 className="mr-2 size-4" /> Import from GitHub URL…
                        </DropdownMenuItem>
                        <DropdownMenuItem className="text-[14px]" onSelect={() => fileInputRef.current?.click()}>
                            <Upload className="mr-2 size-4" /> Upload a plugin.zip…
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
            </div>

            {/* ── Import from URL — one field ── */}
            <Dialog open={urlOpen} onOpenChange={(open) => { if (!open) setUrlOpen(false); }}>
                <DialogContent className="sm:max-w-lg" data-testid="add-plugin-form">
                    <DialogTitle className="font-app-body text-lg font-light text-console-ink">Import from GitHub</DialogTitle>
                    <p className="font-app-body text-[13px] font-light text-console-ink-3">
                        Claude plugin layout — a repo with plugin.json and/or skills/.
                    </p>
                    <div className="flex items-center gap-2">
                        <Input
                            value={importUrl}
                            onChange={(e) => setImportUrl(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") void runImport(); }}
                            placeholder="https://github.com/owner/repo"
                            aria-label="Plugin repository URL"
                            className={FIELD_INPUT}
                            data-testid="plugin-url-input"
                        />
                        <Button size="sm" className="shrink-0 px-4" disabled={!importUrl.trim() || importing} onClick={runImport} data-testid="plugin-url-import">
                            {importing ? "Importing…" : "Import"}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>

            {/* ── One table: every skill of every plugin ── */}
            <div className="mt-3 pb-8">
                {loading ? (
                    <div className="space-y-4">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-none bg-console-recessed/30" />
                        ))}
                    </div>
                ) : fetchError ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                        <p className="font-app-body text-lg font-light text-console-ink">The Workspace could not reach the server.</p>
                        <Button className="mt-4" variant="outline" onClick={loadSkills}>Retry</Button>
                    </div>
                ) : rows.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[color:var(--hairline)] px-5 py-12 text-center">
                        <p className="font-app-body text-[15px] font-light text-console-ink">
                            {lower || filter !== "all" ? "No skills match that search." : "No skills yet."}
                        </p>
                        {!lower && filter === "all" && (
                            <>
                                <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-[13px] font-light text-console-ink-2">
                                    Import one from GitHub or upload a zip — its skills become available to every run.
                                </p>
                                <Button className="mt-4" size="sm" onClick={() => setUrlOpen(true)}>
                                    <Plus className="size-4" /> Add plugin
                                </Button>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left">
                            <thead>
                                <tr className="border-b border-[color:var(--hairline)]">
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS, "w-12 pl-4")}>
                                        <span className="sr-only">Skill logo</span>
                                    </th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS)}>Name</th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS)}>Plugin</th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS, "w-[30%]")}>Desc</th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS)}>Type</th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS)}>Support</th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS)}>Last updated</th>
                                    <th scope="col" className={cn(HEAD_CLS, HEAD_TD_CLS, "pr-4")}>Source</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((s) => (
                                    <tr key={`${s.plugin.id}/${s.id}`} className={ROW_CLS}>
                                        {/* A block wrapper keeps the chip off the text
                                            baseline, so it adds no extra row height. */}
                                        <td className={cn(TD_CLS, "pl-4")}>
                                            <span className="flex">
                                                <PluginAvatar
                                                    plugin={{ id: s.plugin.id, display_name: s.plugin.display_name, avatar: s.plugin.avatar }}
                                                    size={32}
                                                />
                                            </span>
                                        </td>
                                        <td className={cn(TD_CLS, CELL_CLS)}>
                                            <Link
                                                to={`/plugins/${encodeURIComponent(s.plugin.id)}?skill=${encodeURIComponent(s.id)}`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                title={s.id}
                                                className="font-normal text-console-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                            >
                                                {s.name}
                                            </Link>
                                        </td>
                                        <td className={cn(TD_CLS, CELL_CLS, "whitespace-nowrap")}>
                                            <Link
                                                to={`/plugins/${encodeURIComponent(s.plugin.id)}`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                title={s.plugin.display_name}
                                                className="font-normal text-console-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                            >
                                                <span className="inline-flex items-center gap-1.5 underline-offset-4 hover:underline">
                                                    {s.plugin.display_name}
                                                    {!!s.plugin.verified && (
                                                        <BadgeCheck className="size-4 shrink-0 text-[var(--gh-blue)]" aria-label="Built-in" />
                                                    )}
                                                </span>
                                            </Link>
                                        </td>
                                        {/* One line that fades out instead of clamping hard. */}
                                        <td className={cn(TD_CLS, "max-w-0")}>
                                            <span className="block truncate font-app-body text-[13px] font-normal whitespace-nowrap text-console-ink [mask-image:linear-gradient(to_right,#000_72%,transparent)]">
                                                {s.description}
                                            </span>
                                        </td>
                                        <td className={TD_CLS}>
                                            <Badge
                                                variant="outline"
                                                className={s.plugin.origin === "relativity" ? BUILTIN_CLS : CUSTOM_CLS}
                                            >
                                                {s.plugin.origin === "relativity" && <BadgeCheck className="size-3.5" />}
                                                {s.plugin.origin === "relativity" ? "Built-in" : "Custom"}
                                            </Badge>
                                        </td>
                                        <td className={TD_CLS}>
                                            <MarketFlags country={s.plugin.country} />
                                        </td>
                                        <td className={cn(TD_CLS, CELL_CLS, "whitespace-nowrap")}>
                                            {s.plugin.version_date || s.plugin.updated_at?.slice(0, 10) || "—"}
                                        </td>
                                        <td className={cn(TD_CLS, "pr-4")}>
                                            <SourceIcons row={s} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}

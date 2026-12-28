import { useEffect, useState, useMemo } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AnalysisService, AgentService, PluginService, PortfolioService, WorkflowService, runPluginLabel, type AgentCardSummary, type PluginSummary } from "@/db";
import PluginAvatar from "@/components/shared/PluginAvatar";
import AgentIcon from "@/components/shared/AgentIcon";
import PortfolioAvatar from "@/components/shared/PortfolioAvatar";
import RunsInsights from "@/components/RunsInsights";
import ScrollEdge from "@/components/ScrollEdge";
import { listSystemPrompts } from "@/lib/systemPrompts";
import { ModelLogo } from "@/lib/modelLogos";
import { TickerLogo } from "@/lib/sourceLogos";
import { motion, AnimatePresence } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import { Button as ChakraButton } from "@/compat/ui";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import ConfirmDialog from "@/components/ConfirmDialog";
import { cn } from "@/lib/utils";
import { runIncomplete, runVerdict, verdictPending } from "@/lib/analysisFormat";
import { isOngoingStatus } from "@/lib/runStatus";
import { Activity, ArrowUpDown, BookOpen, Calendar, ChevronDown, Clock, Cpu, Gavel, Layers, MoreHorizontal, RotateCw, Search, Square, Trash2, type LucideIcon } from "lucide-react";
import { PlayIcon } from "@/components/icons/play";
import { ClockIcon } from "@/components/icons/clock";
import { BrainIcon } from "@/components/icons/brain";
import { RailTab } from "@/components/shared/PageDesk";
import StatusTag from "@/components/shared/StatusTag";
import ModePanel from "./ModePanel";
import { FIELD_SEARCH } from "@/lib/fields";

type SortKey = "share" | "created_at" | "score" | "status" | "agent" | "model" | "duration";

interface AnalysisItem {
    analysis_id?: string;
    _id?: string;
    id?: string;
    share_name?: string;
    symbol?: string;
    agent_name?: string;
    agent?: string;
    plugin_ids?: string[] | null;
    inputs?: Record<string, string> | null;
    /** Set when the run was a mode step — its Mode cell links to the graph. */
    workflow_run_id?: string | null;
    status?: string;
    model?: string;
    created_at?: string;
    updated_at?: string;
    duration?: number | null;
    /** Collective metrics — every child agent run's tokens, summed. */
    tokens_in?: number;
    tokens_out?: number;
    /** A flow-run row (one row per run, not per agent). */
    __flow?: boolean;
}

/* ── Run type ─────────────────────────────────────────────────────────── */

type RunKind = "equity" | "sector" | "portfolio";

/** Taxonomy group keys ("IN:SECTOR:…", "US:INDUSTRY:…") — every group run
 *  (sector, industry, sub-industry …) wears the one "sector" badge. */
const GROUP_KEY = /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY):/i;

/** What the run analyzed: a stock → equity, a taxonomy group → sector,
 *  a portfolio-manager run (its input or synthetic symbol) → portfolio. */
function runKind(item: AnalysisItem): RunKind {
    const sym = String(item.symbol || "");
    if (item.inputs?.portfolio || /^PORTFOLIO-MANAGER:/i.test(sym)) return "portfolio";
    if (GROUP_KEY.test(sym)) return "sector";
    return "equity";
}

const KIND_TONE: Record<RunKind, { bg: string; color: string }> = {
    equity: { bg: "color-mix(in srgb, var(--accent-primary) 14%, transparent)", color: "var(--accent-ink-strong)" },
    sector: { bg: "color-mix(in srgb, var(--signal-caution) 14%, transparent)", color: "var(--signal-caution-text)" },
    portfolio: { bg: "color-mix(in srgb, var(--signal-positive) 14%, transparent)", color: "var(--signal-positive-text)" },
};

function KindTag({ kind }: { kind: RunKind }) {
    const tone = KIND_TONE[kind];
    return (
        <span
            className="card-shadow inline-flex w-fit shrink-0 items-center rounded-[6px] px-1.5 py-0.5 font-app-body text-caption font-normal leading-none whitespace-nowrap"
            style={{ background: tone.bg, color: tone.color }}
        >
            {kind}
        </span>
    );
}

/** "PORTFOLIO-MANAGER:my-portfolio" → "My Portfolio" (last-resort label
 *  when the portfolio itself is gone and no share_name rode the row). */
function prettyPortfolioSymbol(sym: string): string {
    const slug = String(sym).split(":").pop() || "portfolio";
    return slug.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || "Portfolio";
}

function formatDuration(sec: number): string {
    if (sec == null) return "";
    if (sec >= 60) {
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${m}m ${s}s`;
    }
    return `${sec.toFixed(1)}s`;
}

/** GitHub-style absolute stamp: "Today, 8:00 PM" / "Nov 14, 9:12 AM". */
function whenLabel(dateStr: string): string {
    const d = new Date(dateStr);
    if (isNaN(+d)) return "—";
    const now = new Date();
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (diff === 0) return `Today, ${time}`;
    if (diff === 1) return `Yesterday, ${time}`;
    return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** Two loading states use it; not worth a shadcn wrapper. */
function Spinner({ className }: { className?: string }) {
    return (
        <span
            aria-hidden
            className={cn("inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent", className)}
        />
    );
}

type GroupMode = "individual" | "date" | "agent" | "stock" | "model";

/* ── The desk and its drawers ───────────────────────────────────────────── */

type TabKey = "new-run" | "runs" | "insights";

const GROUP_VIEWS: { key: GroupMode; label: string }[] = [
    { key: "individual", label: "All runs" },
    { key: "date", label: "Date" },
    { key: "agent", label: "Knowledge" },
    { key: "stock", label: "Stock" },
    { key: "model", label: "Model" },
];

/** Sort options behind the header's Sort button (the GitHub filter-button row
    replaced the sortable column headers). */
const SORTS: { key: string; label: string; k: SortKey; dir: "asc" | "desc" }[] = [
    { key: "newest", label: "Newest first", k: "created_at", dir: "desc" },
    { key: "oldest", label: "Oldest first", k: "created_at", dir: "asc" },
    { key: "longest", label: "Longest run", k: "duration", dir: "desc" },
    { key: "highest", label: "Highest score", k: "score", dir: "desc" },
    { key: "lowest", label: "Lowest score", k: "score", dir: "asc" },
    { key: "share", label: "Share A–Z", k: "share", dir: "asc" },
];

/** Sentinel radio value for "no filter". */
const ALL = "all";

/** Sentinel status value: every run that has not finished yet (the navbar
 *  badge's "N runs ongoing" deep-links here as ?ongoing=1). */
const ONGOING = "ongoing";

/** Sorted unique labels for the header filter menus. */
const uniq = (xs: (string | null | undefined)[]) =>
    Array.from(new Set(xs.filter((x): x is string => Boolean(x)))).sort();

/** The header's control: label (or "Label: value" when set) + chevron.
 *  Same face as the navbar's market select — hairline pill at h-8, the
 *  accent lighting the edge on hover — with a lucide mark standing where
 *  the flag stands there, and the chevron turning as the menu opens. */
function MenuButton({
    label,
    value,
    items,
    onChange,
    align = "start",
    showAll = true,
    def = ALL,
    icon: Icon,
}: {
    label: string;
    value: string;
    items: { value: string; label: string }[];
    onChange: (v: string) => void;
    align?: "start" | "end";
    /** Render the "All" sentinel item (filters). Sort/Group supply their own. */
    showAll?: boolean;
    /** Value considered "not set" — never painted blue. */
    def?: string;
    /** The mark in front of the word, before the chevron. */
    icon: LucideIcon;
}) {
    const active = value !== ALL && value !== def;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={cn(
                        "group flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 font-app-body text-label font-normal transition-colors",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                        active
                            ? // A filter that is on keeps saying so in the
                              // accent — the pill's edge tinted with it.
                              "border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] text-[var(--gh-blue)] hover:bg-[var(--surface-recessed)]"
                            : "border-[var(--hairline)] text-[var(--ink-tertiary)] hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)]",
                    )}
                >
                    <Icon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate max-w-[220px]">
                        {active ? `${label}: ${items.find((i) => i.value === value)?.label ?? value}` : label}
                    </span>
                    <ChevronDown
                        aria-hidden
                        className="size-3.5 shrink-0 text-[var(--ink-tertiary)] transition-transform duration-150 group-data-[state=open]:rotate-180"
                    />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align={align} className="min-w-[180px]">
                <DropdownMenuLabel className="text-label text-[var(--gh-muted)]">{label}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
                    {showAll && (
                        <DropdownMenuRadioItem value={ALL} className="text-body">
                            All
                        </DropdownMenuRadioItem>
                    )}
                    {items.map((i) => (
                        <DropdownMenuRadioItem key={i.value} value={i.value} className="text-body">
                            {i.label}
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function groupAverage(items: any[]): number | null {
    const v = items.map((i) => i.total_score).filter((x: any) => typeof x === "number");
    return v.length ? v.reduce((s: number, x: number) => s + x, 0) / v.length : null;
}

function formatGroupDate(iso: string): string {
    const d = new Date(`${iso}T00:00:00`);
    if (isNaN(+d)) return iso === "undated" ? "Undated" : iso;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.round((+d - +today) / 86400000);
    const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
    if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
    const base = d.toLocaleDateString(undefined, opts);
    if (diff === 0) return `Today, ${base}`;
    if (diff === -1) return `Yesterday, ${base}`;
    return d.toLocaleDateString(undefined, { ...opts, weekday: "short" });
}

function GroupHeaderRow({
    avatar,
    label,
    count,
    avg,
    expanded,
    onToggle,
}: {
    avatar?: React.ReactNode;
    label: string;
    count: number;
    avg: number | null;
    expanded: boolean;
    onToggle: () => void;
}) {
    return (
        <tr
            className="cursor-pointer transition-colors"
            onClick={onToggle}
            aria-expanded={expanded}
        >
            <td colSpan={7} className="dt-group">
                <div className="flex min-w-0 items-center gap-2">
                    <ChevronDown
                        aria-hidden
                        className={cn(
                            "size-4 shrink-0 text-[var(--gh-muted)] transition-transform",
                            expanded ? "" : "-rotate-90"
                        )}
                    />
                    {avatar}
                    <span className="truncate text-body-lg font-normal text-[var(--gh-fg)]">{label}</span>
                    <span className="shrink-0 text-body-sm font-normal text-[var(--gh-muted)] tabular-nums">
                        {count} {count === 1 ? "run" : "runs"}
                    </span>
                    {avg != null && (
                        <span className="ml-auto shrink-0 text-body-sm font-normal text-[var(--gh-muted)] tabular-nums">
                            avg {avg.toFixed(0)}%
                        </span>
                    )}
                </div>
            </td>
        </tr>
    );
}

export default function AnalysisList() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    // Stock pages deep-link here with ?q=<symbol> so this page's own search box
    // filters the runs to that stock. Typing in the box still works as usual.
    const symbolQuery = searchParams.get("q") || "";
    // The navbar's "N runs ongoing" badge lands here with ?ongoing=1 —
    // the list opens pre-filtered to runs that have not finished yet.
    const ongoingQuery = searchParams.get("ongoing") === "1";

    const [uniqueAnalysis, setUniqueAnalysis] = useState<any[]>([]);
    const [fetchError, setFetchError] = useState(false);
    const [loading, setLoading] = useState(false);
    // Kill switches in flight — run ids currently being stopped. Stays set
    // after a successful stop until the 15s poll flips the row, so a
    // double-click can’t hit the 409 (same behavior as the result page's
    // kill switch). A Set so multiple runs can be stopped independently.
    const [stoppingIds, setStoppingIds] = useState<Set<string>>(new Set());
    // Header controls: sort preset + single-select filters (GitHub's table header).
    const [sort, setSort] = useState("newest");
    const [agentFilter, setAgentFilter] = useState(ALL);
    const [modelFilter, setModelFilter] = useState(ALL);
    const [verdictFilter, setVerdictFilter] = useState(ALL);
    const [statusFilter, setStatusFilter] = useState(ongoingQuery ? ONGOING : ALL);
    const [deleteTarget, setDeleteTarget] = useState<AnalysisItem | null>(null);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    /** workflow run id → mode name, for the Mode column. */
    const [wfNames, setWfNames] = useState<Record<string, string>>({});
    useEffect(() => {
        WorkflowService.runs()
            .then((rows) =>
                setWfNames(
                    Array.isArray(rows)
                        ? Object.fromEntries(rows.map((r) => [r.id, r.name || r.workflow_slug]))
                        : {},
                ),
            )
            .catch(() => {});
    }, []);
    const [viewMode, setViewMode] = useState<GroupMode>("individual");
    const [query, setQuery] = useState(symbolQuery);

    // The three drawers — New research / Past runs / Insights. The active drawer
    // lives in the URL (?tab=) so a re-share lands in the same one; the deep
    // links (?q= from stock pages, ?ongoing=1 from the navbar badge) are list
    // filters, so with no explicit tab they open Past runs.
    const rawTab = searchParams.get("tab");
    const [tab, setTabState] = useState<TabKey>(() =>
        rawTab === "new-run" || rawTab === "insights" ? rawTab : "runs",
    );
    const setTab = (k: TabKey) => {
        const next = new URLSearchParams(searchParams);
        if (k === "runs") next.delete("tab");
        else next.set("tab", k);
        setSearchParams(next, { replace: true });
    };
    // The URL is the source of truth — back/forward and navbar clicks follow.
    useEffect(() => {
        setTabState(rawTab === "new-run" || rawTab === "insights" ? rawTab : "runs");
    }, [rawTab]);

    useEffect(() => {
        setQuery(symbolQuery);
    }, [symbolQuery]);
    // Same deep link while the page is already mounted (badge click from here).
    useEffect(() => {
        setStatusFilter(ongoingQuery ? ONGOING : ALL);
    }, [ongoingQuery]);
    // Groups start collapsed — the headers themselves are the summary.
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const toggleGroup = (key: string) => {
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    useEffect(() => {
        PluginService.list()
            .then(setPlugins)
            .catch(() => {});
    }, []);

    // The agent's own cards — the name and the icon a row wears. Runs carry
    // agent_id/agent_name; the plugin/skill label is only for rows that
    // predate agent cards.
    const [agentCards, setAgentCards] = useState<AgentCardSummary[]>([]);
    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => { if (alive && Array.isArray(all)) setAgentCards(all); })
            .catch(() => {});
        return () => { alive = false; };
    }, []);
    /** The card a run rides: agent_id first, then the stored agent name. */
    const cardFor = (a: any): AgentCardSummary | undefined =>
        (a?.agent_id && agentCards.find((c) => c.id === a.agent_id)) ||
        (a?.agent_name && agentCards.find((c) => c.name === a.agent_name)) ||
        undefined;
    /** The agent's mark — its card's icon, else a chip seeded from the label. */
    const agentMark = (label: string, size: number) => {
        const card = agentCards.find((c) => c.name === label);
        return card
            ? <AgentIcon name={card.name} icon={card.icon} size={size} className="shrink-0" />
            : <PluginAvatar plugin={label} size={size} />;
    };

    // Legacy rows keep their stored label (agent era); plugin runs resolve
    // their plugin_ids to display names below. A UUID in agent_name is an
    // unresolved legacy id — never a display name.
    const agentName = (raw: string | undefined) =>
        raw && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? raw : "";

    // Named system prompts (agent.yaml prompts.*) the runs read — the New Run
    // page's "Agent" pick, persisted on the row as system_prompt.
    const [systemPrompts, setSystemPrompts] = useState<{ id: string; name: string; default?: boolean }[]>([]);
    useEffect(() => {
        listSystemPrompts()
            .then((data) => {
                if (Array.isArray(data)) setSystemPrompts(data);
            })
            .catch(() => {});
    }, []);
    /** Chosen prompt name; no id (old rows) = the configured default prompt. */
    const promptName = (id: string | undefined) =>
        (id && systemPrompts.find((t) => t.id === id)?.name) ||
        systemPrompts.find((t) => t.default)?.name ||
        "—";

    // Portfolios, so a manager run resolves to its portfolio's CURRENT name
    // (a rename shows up here immediately) instead of the stored symbol.
    const [portfolios, setPortfolios] = useState<{ id: string; name: string }[]>([]);
    useEffect(() => {
        // Optional-chained + try/catch: tests mock @/db without this service.
        (async () => {
            try {
                const rows = await PortfolioService?.list?.();
                if (Array.isArray(rows)) setPortfolios(rows.map((p) => ({ id: p.id, name: p.name })));
            } catch {
                /* no portfolios — rows fall back to their stored name */
            }
        })();
    }, []);

    /** A portfolio run's display name: live portfolio → share_name → slug. */
    const portfolioName = (item: AnalysisItem) => {
        const byId = item.inputs?.portfolio && portfolios.find((p) => p.id === item.inputs?.portfolio);
        if (byId) return byId.name;
        const stored = item.share_name;
        return stored && stored !== item.symbol ? stored : prettyPortfolioSymbol(String(item.symbol || ""));
    };

    const fetchUniqueAnalysis = async (silent = false) => {
        try {
            if (!silent) setLoading(true);
            const [data, flows] = await Promise.all([
                AnalysisService.listAnalyses(),
                WorkflowService.runs().catch(() => [] as any[]),
            ]);
            if (Array.isArray(data)) {
                // One row per RUN: a flow's child agent runs never list on
                // their own — the flow gets ONE row wearing its first child's
                // entity and the collective token totals of every node.
                const children = data.filter((r: any) => r.workflow_run_id);
                const orphans = data.filter((r: any) => !r.workflow_run_id);
                const flowItems: AnalysisItem[] = (Array.isArray(flows) ? flows : []).map((wf: any) => {
                    const first = children.find((r: any) => r.workflow_run_id === wf.id);
                    return {
                        id: wf.id,
                        workflow_run_id: wf.id,
                        share_name: first?.share_name || wf.name,
                        symbol: first?.symbol,
                        agent_name: first?.agent_name,
                        model: first?.model,
                        inputs: first?.inputs ?? null,
                        status: wf.status,
                        created_at: wf.created_at,
                        updated_at: wf.finished_at ?? wf.created_at,
                        duration: null,
                        tokens_in: wf.tokens?.tokens_in ?? 0,
                        tokens_out: wf.tokens?.tokens_out ?? 0,
                        __flow: true,
                    };
                });
                setUniqueAnalysis([...flowItems, ...orphans]);
                setFetchError(false);
            } else if (!silent) {
                setUniqueAnalysis([]);
                setFetchError(true);
            }
        } catch (error) {
            console.log("Analysis fetch error:", error);
            // ponytail: a failed background poll keeps the last good list
            // (stale beats empty); only an explicit load flips to the error state.
            if (!silent) {
                setUniqueAnalysis([]);
                setFetchError(true);
            }
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchUniqueAnalysis();
    }, []);

    // ponytail: fixed 15s poll while the tab is visible — 15s stale ceiling,
    // pause-on-hidden is the only optimisation; gate on in-flight runs or push
    // updates if polling load ever matters.
    useEffect(() => {
        const t = setInterval(() => {
            if (!document.hidden) fetchUniqueAnalysis(true);
        }, 15000);
        return () => clearInterval(t);
    }, []);

    const handleDelete = async (id: string | undefined) => {
        // Delete NOW — the old 30s client-side deferral lost the timer on any
        // page reload, so the row came back and the delete never reached the
        // server. The confirm dialog is the only guard.
        if (!id) return;
        // A flow row is a workflow run — its own endpoint takes the steps and
        // the child agent runs with it.
        const flow = !!deleteTarget?.__flow;
        setDeleteTarget(null);
        setUniqueAnalysis((prev) => prev.filter((a) => (a.analysis_id || a._id || a.id) !== id));
        try {
            if (flow) await WorkflowService.deleteRun(id);
            else await AnalysisService.deleteAnalysis(id);
            toaster.create({ title: "Run deleted", type: "info" });
        } catch (error) {
            console.error("Delete analysis error:", error);
            const e = error as { response?: { status?: number; data?: { error?: string } }; message?: string };
            const detail = e.response?.data?.error || e.message || "The run could not be deleted.";
            toaster.create({
                title: "Couldn’t delete run",
                description: e.response?.status ? `HTTP ${e.response.status} — ${detail}` : detail,
                type: "error",
            });
            fetchUniqueAnalysis(true); // server kept the row — bring it back
        }
    };

    /** A run's agent as the meta line shows it — also the filter's value.
     *  The agent leads: its card's name, then the stored agent label. The
     *  plugin list and the prompt name only for rows that predate agents —
     *  a run's skills are not its name. */
    const runAgentLabel = (a: any) =>
        cardFor(a)?.name || agentName(a.agent_name || a.agent) || runPluginLabel(a.plugin_ids, plugins, null) || promptName(a.system_prompt);

    // Kill switch — the same control as the result page's: cancel the run,
    // toast the copy, stay disabled until the poll reflects the stop.
    // A flow row stops its whole chain (the workflow's abort endpoint).
    const stopRun = async (id: string, flow = false) => {
        if (stoppingIds.has(id)) return;
        setStoppingIds((prev) => new Set(prev).add(id));
        try {
            if (flow) await WorkflowService.abort(id);
            else await AnalysisService.cancelAnalysis(id);
            toaster.create({ title: "Stopping the run", description: "Everything written so far is kept.", type: "info" });
        } catch (e: any) {
            setStoppingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
            toaster.create({ title: "Couldn’t stop the run", description: e?.message || "Try again.", type: "error" });
        }
    };

    /** Collective tokens as the row prints them — "12.4k in / 3.1k out". */
    const tok = (n: number) =>
        n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
    const tokensLabel = (item: AnalysisItem) => {
        const i = item.tokens_in ?? 0;
        const o = item.tokens_out ?? 0;
        return i || o ? `${tok(i)} in / ${tok(o)} out` : "—";
    };

    const sorted = useMemo(() => {
        // Free-text search across the stock's name and ticker, the knowledge
        // (agent/plugin/prompt) and the model: the fields a row shows.
        const q = query.trim().toLowerCase();
        let base = q
            ? uniqueAnalysis.filter((a) =>
                  [
                      a.symbol,
                      a.share_name,
                      runKind(a) === "portfolio" ? portfolioName(a) : null,
                      a.model,
                      promptName(a.system_prompt),
                      runAgentLabel(a),
                  ].some((v) => String(v ?? "").toLowerCase().includes(q))
              )
            : uniqueAnalysis;
        if (agentFilter !== ALL) base = base.filter((a) => runAgentLabel(a) === agentFilter);
        if (modelFilter !== ALL) base = base.filter((a) => (a.model || "") === modelFilter);
        if (verdictFilter !== ALL) base = base.filter((a) => runVerdict(a)?.label === verdictFilter);
        if (statusFilter === ONGOING) base = base.filter((a) => isOngoingStatus(a.status));
        else if (statusFilter !== ALL)
            base = base.filter((a) => String(a.status || "").toLowerCase() === statusFilter);

        const s = SORTS.find((x) => x.key === sort) ?? SORTS[0];
        return [...base].sort((a, b) => {
            let aVal: any, bVal: any;
            switch (s.k) {
                case "share":
                    aVal = (a.symbol || a.share_name || "").toLowerCase();
                    bVal = (b.symbol || b.share_name || "").toLowerCase();
                    break;
                case "created_at":
                    aVal = new Date(a.created_at || 0).getTime();
                    bVal = new Date(b.created_at || 0).getTime();
                    break;
                case "score":
                    aVal = a.total_score ?? -1;
                    bVal = b.total_score ?? -1;
                    break;
                case "agent":
                    aVal = runAgentLabel(a).toLowerCase();
                    bVal = runAgentLabel(b).toLowerCase();
                    break;
                case "model":
                    aVal = (a.model || "").toLowerCase();
                    bVal = (b.model || "").toLowerCase();
                    break;
                case "duration":
                    aVal = a.duration ?? -1;
                    bVal = b.duration ?? -1;
                    break;
                case "status":
                    aVal = (a.status || "").toLowerCase();
                    bVal = (b.status || "").toLowerCase();
                    break;
                default:
                    return 0;
            }
            if (aVal < bVal) return s.dir === "asc" ? -1 : 1;
            if (aVal > bVal) return s.dir === "asc" ? 1 : -1;
            return 0;
        });
    }, [uniqueAnalysis, sort, query, agentFilter, modelFilter, verdictFilter, statusFilter, plugins, systemPrompts]);

    /** A rerun already fired for these runs: the row's own control steps
     *  aside once the recovery starts, and only returns if a NEW run dies. */
    const [rerunIds, setRerunIds] = useState<Set<string>>(new Set());
    /** One row, one recovery: relaunch this run alone with its settings. */
    const rerunOne = async (id: string) => {
        if (rerunIds.has(id)) return;
        setRerunIds((prev) => new Set(prev).add(id));
        try {
            await AnalysisService.rerunAnalysis(id);
            toaster.create({ title: "Rerun started", description: "A fresh run is on its way.", type: "success" });
            void fetchUniqueAnalysis(true);
        } catch (e: any) {
            setRerunIds((prev) => {
                const next = new Set(prev);
                next.delete(id);
                return next;
            });
            toaster.create({ title: "Couldn’t rerun this run", description: e?.message, type: "error" });
        }
    };

    // Header filter-menu options, derived from the data actually loaded.
    const agentOptions = useMemo(
        () => uniq(uniqueAnalysis.map(runAgentLabel).filter((l) => l && l !== "—")),
        [uniqueAnalysis, plugins, systemPrompts]
    );
    const modelOptions = useMemo(
        () => uniq(uniqueAnalysis.map((a) => a.model || null)),
        [uniqueAnalysis]
    );
    const verdictOptions = useMemo(
        () => uniq(uniqueAnalysis.map((a) => runVerdict(a)?.label ?? null)),
        [uniqueAnalysis]
    );
    const statusOptions = useMemo(
        () => uniq(uniqueAnalysis.map((a) => String(a.status || "").toLowerCase() || null)),
        [uniqueAnalysis]
    );

    // Grouped sections for the non-individual views. Within each group the
    // current sort order is preserved; groups themselves sort by name (or
    // newest-first for dates).
    const sections = useMemo(() => {
        if (viewMode === "individual") return [{ key: "all", items: sorted }];
        const keyOf = (a: any): string => {
            switch (viewMode) {
                case "date":
                    return a.created_at ? new Date(a.created_at).toISOString().slice(0, 10) : "undated";
                case "agent":
                    return runAgentLabel(a);
                case "stock":
                    // Portfolio runs group under the portfolio's name, never
                    // the synthetic symbol.
                    return runKind(a) === "portfolio" ? portfolioName(a) : String(a.share_name || a.symbol || "Unknown stock");
                case "model":
                    return a.model || "unknown";
                default:
                    return "";
            }
        };
        const map = new Map<string, any[]>();
        for (const a of sorted) {
            const k = keyOf(a);
            if (!map.has(k)) map.set(k, []);
            map.get(k)!.push(a);
        }
        const keys = Array.from(map.keys()).sort((x, y) =>
            viewMode === "date" ? y.localeCompare(x) : x.localeCompare(y)
        );
        return keys.map((k) => ({ key: k, items: map.get(k)! }));
    }, [viewMode, sorted, systemPrompts, plugins]);

    // Collapsed groups render only their header row.
    const visibleSections = useMemo(
        () =>
            viewMode === "individual"
                ? sections
                : sections.map((s) => (expanded.has(s.key) ? s : { ...s, items: [] })),
        [viewMode, sections, expanded]
    );

    const colSpan = 6;

    const onRowClick = (id: string) => {
        navigate("/research/" + id);
    };

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            <div className="flex w-full flex-col pt-10 pb-12">
                {/* Head — the page's name in Inter over a one-line summary,
                    then the drawers as a horizontal tab strip under it. */}
                <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                    Research
                </h1>
                <p className="mt-2.5 max-w-[72ch] font-app-body text-body-lg text-[var(--ink-tertiary)]">
                    Start a run, revisit past verdicts, and read the insights behind every one.
                </p>

                {/* The drawers, horizontal: the active tab on the accent
                    underline over one hairline, sticky under its own canvas
                    wash while the table scrolls. */}
                <nav
                    aria-label="Research sections"
                    data-testid="runs-rail"
                    className="sticky top-0 z-20 bg-[var(--surface-canvas)] pt-6"
                >
                    <div className="flex gap-x-7 overflow-x-auto border-b border-[var(--hairline)]">
                        <RailTab
                            testid="runs-tab-new"
                            active={tab === "new-run"}
                            icon={PlayIcon}
                            label="New research"
                            onClick={() => setTab("new-run")}
                        />
                        <RailTab
                            testid="runs-tab-past"
                            active={tab === "runs"}
                            icon={ClockIcon}
                            label="Past research"
                            count={uniqueAnalysis.length}
                            onClick={() => setTab("runs")}
                        />
                        <RailTab
                            testid="runs-tab-insights"
                            active={tab === "insights"}
                            icon={BrainIcon}
                            label="Insights"
                            onClick={() => setTab("insights")}
                        />
                    </div>
                </nav>

                <section className="mt-8 min-w-0">
                        <AnimatePresence mode="sync" initial={false}>
                            <motion.div
                                key={tab}
                                initial={{ opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -4, transition: { duration: dur.fast, ease } }}
                                transition={{ duration: 0.15, ease }}
                            >
                                {/* New research — the mode cards over the
                                    selected mode's surface */}
                                {tab === "new-run" && <ModePanel />}

                                {/* Insights — the charts, one floating card */}
                                {tab === "insights" && (
                                    <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-5">
                                        <RunsInsights
                        runs={uniqueAnalysis}
                        labelPlugin={runAgentLabel}
                        agentIcon={(a) => cardFor(a)?.icon}
                    />
                                    </div>
                                )}

                                {/* Past runs — the table in one floating card */}
                                {tab === "runs" && (
                                    <div className="card-shadow overflow-hidden rounded-[10px] bg-[var(--surface-floating)]">
                                        {/* The card's control strip: search and
                                            the count on the left, every control
                                            on the right — one quiet row. */}
                                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--hairline)] px-4 py-2.5">
                                            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                                                <div className="w-52 sm:w-60">
                                                    <div className="relative">
                                                        <Search
                                                            aria-hidden
                                                            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-console-ink-4"
                                                        />
                                                        <input
                                                            type="text"
                                                            placeholder="Search runs"
                                                            aria-label="Search runs"
                                                            value={query}
                                                            onChange={(e) => setQuery(e.target.value)}
                                                            className={`${FIELD_SEARCH} h-8 w-full font-app-body`}
                                                        />
                                                    </div>
                                                </div>
                                                <span className="shrink-0 text-body font-normal text-[var(--gh-muted)] tabular-nums">
                                                    {sorted.length} run{sorted.length === 1 ? "" : "s"}
                                                </span>
                                            </div>
                                            <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5">
                                                <MenuButton
                                                    label="Sort"
                                                    icon={ArrowUpDown}
                                                    value={sort}
                                                    def="newest"
                                                    showAll={false}
                                                    items={SORTS.map((s) => ({ value: s.key, label: s.label }))}
                                                    onChange={setSort}
                                                />
                                                <MenuButton
                                                    label="Group by"
                                                    icon={Layers}
                                                    value={viewMode === "individual" ? ALL : viewMode}
                                                    showAll={false}
                                                    items={[
                                                        { value: ALL, label: "All runs" },
                                                        ...GROUP_VIEWS.filter((g) => g.key !== "individual").map(
                                                            (g) => ({ value: g.key, label: g.label })
                                                        ),
                                                    ]}
                                                    onChange={(v) =>
                                                        setViewMode((v === ALL ? "individual" : v) as GroupMode)
                                                    }
                                                />
                                                <MenuButton
                                                    label="Knowledge"
                                                    icon={BookOpen}
                                                    value={agentFilter}
                                                    items={agentOptions.map((a) => ({ value: a, label: a }))}
                                                    onChange={setAgentFilter}
                                                    align="end"
                                                />
                                                <MenuButton
                                                    label="Model"
                                                    icon={Cpu}
                                                    value={modelFilter}
                                                    items={modelOptions.map((m) => ({ value: m, label: m }))}
                                                    onChange={setModelFilter}
                                                    align="end"
                                                />
                                                <MenuButton
                                                    label="Rating"
                                                    icon={Gavel}
                                                    value={verdictFilter}
                                                    items={verdictOptions.map((v) => ({ value: v, label: v }))}
                                                    onChange={setVerdictFilter}
                                                    align="end"
                                                />
                                                <MenuButton
                                                    label="Status"
                                                    icon={Activity}
                                                    value={statusFilter}
                                                    items={[
                                                        { value: ONGOING, label: "Ongoing" },
                                                        ...statusOptions.map((s) => ({
                                                            value: s,
                                                            label: s.charAt(0).toUpperCase() + s.slice(1),
                                                        })),
                                                    ]}
                                                    onChange={setStatusFilter}
                                                    align="end"
                                                />
                                            </div>
                                        </div>
                    {loading && uniqueAnalysis.length === 0 ? (
                        <div className="flex justify-center gap-3 py-16 text-[var(--gh-muted)]">
                            <Spinner />
                            <span className="text-body-lg font-normal">Loading runs…</span>
                        </div>
                    ) : (
                            <ScrollEdge label="runs" className="dt-scroll pt-1 pb-3">
                                <table className="dt dt-inset dt-plain dt-roomy table-fixed" style={{ minWidth: 1200 }} aria-label="Runs">
                                    {/* Fixed rhythm: the run column takes the
                                        slack, every other column holds its
                                        width — rows line up no matter what
                                        each cell holds. Each width is the
                                        widest thing that column prints
                                        (a badge, "Analyzing…", "Yesterday,
                                        12:31 AM", the Stop button) plus its
                                        16px inset padding, so no cell's
                                        content ever reaches into its
                                        neighbour. */}
                                    <colgroup>
                                        <col />
                                        {/* Tokens: the run's collective in/out. */}
                                        <col className="w-[168px]" />
                                        {/* Flow: which chain ran this. */}
                                        <col className="w-[168px]" />
                                        <col className="w-[128px]" />
                                        {/* When: the full stamp, no ellipsis. */}
                                        <col className="w-[200px]" />
                                        {/* Actions: room for a failed run's
                                            own Rerun beside the delete. */}
                                        <col className="w-[150px]" />
                                    </colgroup>
                                    {/* The columns name themselves — a reader
                                        scanning sideways must never have to
                                        guess which word sits above which
                                        value. Plain Inter (dt-plain), never
                                        caps: these read as labels, not
                                        shouting. */}
                                    <thead>
                                        <tr>
                                            <th scope="col">Run</th>
                                            <th scope="col">Tokens</th>
                                            <th scope="col">Workflow</th>
                                            <th scope="col">Status</th>
                                            <th scope="col">When</th>
                                            <th scope="col" className="num">
                                                Actions
                                            </th>
                                        </tr>
                                    </thead>
                                    <motion.tbody
                                        variants={{ initial: { opacity: 0 }, animate: { opacity: 1, transition: { duration: dur.fast, ease } } }}
                                        initial="initial"
                                        animate="animate"
                                    >
                                        <AnimatePresence initial={false}>
                                        {loading ? (
                                            <motion.tr key="loading" exit={{ opacity: 0 }}>
                                                <td colSpan={colSpan} className="dt-message">
                                                    <div className="flex justify-center gap-3 text-[var(--gh-muted)]">
                                                        <Spinner />
                                                        <span className="text-body-sm font-normal">Loading runs…</span>
                                                    </div>
                                                </td>
                                            </motion.tr>
                                        ) : fetchError ? (
                                            <motion.tr key="error" exit={{ opacity: 0 }}>
                                                <td colSpan={colSpan} className="dt-message">
                                                    <p className="text-body font-normal text-[var(--gh-fg)]">
                                                        Failed to fetch runs.
                                                    </p>
                                                    <p className="mt-1 text-body-sm font-normal text-[var(--gh-muted)]">
                                                        This page couldn’t reach the local service — reload in a moment.
                                                    </p>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        className="mt-3"
                                                        onClick={() => fetchUniqueAnalysis()}
                                                    >
                                                        Retry
                                                    </Button>
                                                </td>
                                            </motion.tr>
                                        ) : sorted.length === 0 && !loading ? (
                                            <motion.tr key="empty" exit={{ opacity: 0 }}>
                                                <td
                                                    colSpan={colSpan}
                                                    className="dt-message text-body-sm font-normal text-[var(--gh-muted)]"
                                                >
                                                    {uniqueAnalysis.length === 0 ? (
                                                        "No runs yet, start one from New Run."
                                                    ) : (
                                                        <span>
                                                            No runs match your filters.{" "}
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setQuery("");
                                                                    setAgentFilter(ALL);
                                                                    setModelFilter(ALL);
                                                                    setVerdictFilter(ALL);
                                                                    setStatusFilter(ALL);
                                                                }}
                                                                className="cursor-pointer text-[var(--gh-blue)] underline underline-offset-2"
                                                            >
                                                                Clear filters
                                                            </button>
                                                        </span>
                                                    )}
                                                </td>
                                            </motion.tr>
                                        ) : (
                                            visibleSections.flatMap((sec) => [
                                                ...(viewMode === "individual"
                                                    ? []
                                                    : [
                                                        <GroupHeaderRow
                                                            key={`h-${sec.key}`}
                                                            avatar={
                                                                viewMode === "agent" ? (
                                                                    agentMark(sec.key, 24)
                                                                ) : viewMode === "model" ? (
                                                                    <ModelLogo model={sec.key} size={14} />
) : viewMode === "stock" ? (
                                                                runKind(sections.find((s) => s.key === sec.key)?.items[0] || {}) === "portfolio" ? (
                                                                    <PortfolioAvatar
                                                                        seed={String(
                                                                            sections.find((s) => s.key === sec.key)?.items[0]?.inputs?.portfolio ||
                                                                                sections.find((s) => s.key === sec.key)?.items[0]?.symbol,
                                                                        )}
                                                                        size={18}
                                                                    />
                                                                ) : (
                                                                    <TickerLogo
                                                                        symbol={sections.find((s) => s.key === sec.key)?.items[0]?.symbol}
                                                                        size={18}
                                                                    />
                                                                )
                                                            ) : null
                                                            }
                                                            label={viewMode === "date" ? formatGroupDate(sec.key) : sec.key}
                                                            count={sections.find((s) => s.key === sec.key)?.items.length ?? sec.items.length}
                                                            avg={groupAverage(sections.find((s) => s.key === sec.key)?.items || sec.items)}
                                                            expanded={expanded.has(sec.key)}
                                                            onToggle={() => toggleGroup(sec.key)}
                                                        />,
                                                    ]),
                                                ...sec.items.map((item) => {
                                                const id =
                                                    item.analysis_id || item._id || item.id;
                                                const itemStatus = (
                                                    item.status || ""
                                                ).toLowerCase();
                                                const isItemComplete =
                                                    itemStatus === "complete" ||
                                                    itemStatus === "completed" ||
                                                    itemStatus === "success";
                                                // Verdict: harness runs carry the CLI's quality
                                                // grade inside report.verdict (list selects it as
                                                // the flat `verdict` key via report->verdict);
                                                // skill-era rows fall back to the score-band label.
                                                // duration is written by harness runs; older rows
                                                // fall back to created→updated wall time.
                                                const durSec =
                                                    item.duration != null
                                                        ? item.duration
                                                        : isItemComplete &&
                                                            item.created_at &&
                                                            item.updated_at
                                                          ? (+new Date(item.updated_at) -
                                                                +new Date(item.created_at)) /
                                                            1000
                                                          : null;
                                                // The run's agent: the card's
                                                // name, then the stored label,
                                                // then the plugins/prompt.
                                                const kind = runKind(item);
                                                const isPortfolio = kind === "portfolio";

                                                return (
                                                    <motion.tr
                                                        exit={{ opacity: 0 }}
                                                        layout={false}
                                                        key={id}
                                                        onClick={(e) => {
                                                            // The title cell is a real <Link>: let it
                                                            // navigate (native ctrl-click/new tab).
                                                            if ((e.target as Element).closest?.("a")) return;
                                                            // Modified click = open in a new tab
                                                            // (browser-style); plain click navigates.
                                                            if (
                                                                e.ctrlKey ||
                                                                e.metaKey ||
                                                                e.shiftKey ||
                                                                e.altKey
                                                            ) {
                                                                window.open(
                                                                    "/research/" + id,
                                                                    "_blank"
                                                                );
                                                                return;
                                                            }
                                                            onRowClick(id);
                                                        }}
                                                        className="group cursor-pointer transition-colors duration-[160ms] hover:bg-[var(--surface-recessed)]"
                                                    >
                                                        {/* Run: the stock leads — logo and name
                                                            only. The agent and the model live in
                                                            the Agent column beside it. */}
                                                        <td>
                                                            <div className="flex min-w-0 items-center gap-2">
                                                                {isPortfolio ? (
                                                                    <PortfolioAvatar seed={String(item.inputs?.portfolio || item.symbol)} size={18} />
                                                                ) : (
                                                                    <TickerLogo symbol={item.symbol} size={18} />
                                                                )}
                                                                <Link
                                                                    to={`/research/${id}`}
                                                                    className="truncate text-title font-normal text-[var(--gh-fg)]"
                                                                >
                                                                    {isPortfolio ? portfolioName(item) : item.share_name || item.symbol || "—"}
                                                                </Link>
                                                                {/* The type badge rides with the name
                                                                    it describes — what was analyzed
                                                                    reads next to what it was. */}
                                                                <span className="shrink-0">
                                                                    <KindTag kind={kind} />
                                                                </span>
                                                            </div>
                                                        </td>

                                                        {/* Tokens — the run's collective
                                                            in/out across every node. */}
                                                        <td>
                                                            <span
                                                                className="block truncate text-body-sm font-normal tabular-nums text-[var(--gh-muted)]"
                                                                title={`${item.tokens_in ?? 0} in / ${item.tokens_out ?? 0} out tokens`}
                                                            >
                                                                {tokensLabel(item)}
                                                            </span>
                                                        </td>

                                                        {/* Flow — which chain produced this run:
                                                            the mode's own name, a door back to
                                                            its graph; the default mode for runs
                                                            that never rode one. */}
                                                        <td>
                                                            {item.workflow_run_id ? (
                                                                <Link
                                                                    to={`/research/workflows/${item.workflow_run_id}`}
                                                                    onClick={(e) => e.stopPropagation()}
                                                                    title={wfNames[item.workflow_run_id] || "Loading…"}
                                                                    className="block truncate text-body-sm font-normal text-[var(--gh-muted)] transition-colors hover:text-[var(--accent-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                                >
                                                                    {wfNames[item.workflow_run_id] || "…"}
                                                                </Link>
                                                            ) : (
                                                                <span
                                                                    title="Analyst Report"
                                                                    className="block truncate text-body-sm font-normal text-[var(--gh-muted)]"
                                                                >
                                                                    Analyst Report
                                                                </span>
                                                            )}
                                                        </td>

                                                        {/* Status — the mini-card badge, right
                                                            after the run it describes */}
                                                        <td>
                                                            <StatusTag status={item.status} />
                                                        </td>

                                                        {/* When + duration — icon-stamped block,
                                                            two bounded rows: the long stamp
                                                            ellipsizes inside the column instead
                                                            of reaching into its neighbour. */}
                                                        <td>
                                                            <div className="flex flex-col gap-1">
                                                                <div className="flex w-fit max-w-full items-center gap-2">
                                                                    <Calendar
                                                                        aria-hidden
                                                                        className="size-4 shrink-0 text-[var(--gh-muted)]"
                                                                    />
                                                                    <span
                                                                        className="min-w-0 truncate text-body-lg font-normal text-[var(--gh-fg)]"
                                                                        title={
                                                                            item.created_at
                                                                                ? new Date(
                                                                                      item.created_at
                                                                                  ).toLocaleString()
                                                                                : undefined
                                                                        }
                                                                    >
                                                                        {item.created_at
                                                                            ? whenLabel(item.created_at)
                                                                            : "—"}
                                                                    </span>
                                                                </div>
                                                                <div className="flex w-fit max-w-full items-center gap-2">
                                                                    <Clock
                                                                        aria-hidden
                                                                        className="size-4 shrink-0 text-[var(--gh-muted)]"
                                                                    />
                                                                    <span className="min-w-0 truncate text-body-lg font-normal text-[var(--gh-muted)] tabular-nums">
                                                                        {durSec != null && durSec >= 0
                                                                            ? formatDuration(durSec)
                                                                            : "—"}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        </td>

                                                        {/* Row actions — Stop for ongoing runs,
                                                            Rerun for dead ones, a kebab holding
                                                            Delete for everything else: all of it
                                                            right here in the Actions column. The
                                                            Stop control mirrors the result
                                                            page's kill switch exactly. */}
                                                        <td className="num">
                                                            {(itemStatus === "pending" ||
                                                                itemStatus === "running" ||
                                                                itemStatus === "processing") ? (
                                                                <ChakraButton
                                                                    variant="subtle"
                                                                    size="sm"
                                                                    onClick={(e: React.MouseEvent) => {
                                                                        e.stopPropagation();
                                                                        void stopRun(id, !!item.__flow);
                                                                    }}
                                                                    disabled={stoppingIds.has(id)}
                                                                    aria-label="Stop the run"
                                                                    style={{
                                                                        color: "var(--signal-negative-text)",
                                                                        background: "color-mix(in srgb, var(--signal-negative) 12%, transparent)",
                                                                        gap: 6,
                                                                    }}
                                                                >
                                                                    <Square size={11} fill="currentColor" aria-hidden="true" />
                                                                    {stoppingIds.has(id) ? "Stopping…" : "Stop"}
                                                                </ChakraButton>
                                                            ) : (
                                                                <div className="flex items-center justify-end gap-1">
                                                                    {/* A run that never reached a verdict
                                                                        carries its OWN way out: one rerun
                                                                        per dead run, in the portfolio
                                                                        Add button's shape and the alert's
                                                                        bright red. Gone once fired — a
                                                                        cancel never earns one. Flow rows
                                                                        have no rerun/delete endpoint. */}
                                                                    {!item.__flow &&
                                                                        !verdictPending(item) &&
                                                                        runIncomplete(item) &&
                                                                        !rerunIds.has(String(id)) && (
                                                                        <span className="pf inline-flex">
                                                                            <button
                                                                                type="button"
                                                                                aria-label="Rerun this run"
                                                                                title="Start this run again with the same settings"
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    void rerunOne(String(id));
                                                                                }}
                                                                                className="pf-btn alert"
                                                                            >
                                                                                <RotateCw size={12} aria-hidden="true" />
                                                                                Rerun
                                                                            </button>
                                                                        </span>
                                                                    )}
                                                                    {/* One kebab per finished row —
                                                                            Delete sits inside it, for plain
                                                                            runs and flow rows alike (flows
                                                                            had no action at all). */}
                                                                        <DropdownMenu>
                                                                            <DropdownMenuTrigger asChild>
                                                                                <button
                                                                                    type="button"
                                                                                    aria-label="Run actions"
                                                                                    title="Run actions"
                                                                                    onClick={(e) => e.stopPropagation()}
                                                                                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[var(--gh-muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                                                >
                                                                                    <MoreHorizontal aria-hidden className="size-4" />
                                                                                </button>
                                                                            </DropdownMenuTrigger>
                                                                            {/* stopPropagation here too: the
                                                                                    menu is a portal, and React
                                                                                    bubbles a portal's click back
                                                                                    through THIS row — without it,
                                                                                    Delete navigates to the run. */}
                                                                                <DropdownMenuContent
                                                                                    align="end"
                                                                                    className="min-w-[160px]"
                                                                                    onClick={(e) => e.stopPropagation()}
                                                                                >
                                                                                <DropdownMenuItem
                                                                                    onSelect={() => setDeleteTarget(item)}
                                                                                    className="gap-2 text-[var(--signal-negative-text)] focus:text-[var(--signal-negative-text)]"
                                                                                >
                                                                                    <Trash2 aria-hidden className="size-4" />
                                                                                    Delete
                                                                                </DropdownMenuItem>
                                                                            </DropdownMenuContent>
                                                                        </DropdownMenu>
                                                                </div>
                                                            )}
                                                        </td>
                                                    </motion.tr>
                                                );
                                            }),
                                        ])
                                        )}
</AnimatePresence>
                                    </motion.tbody>
                                </table>
                            </ScrollEdge>
                    )}
                                    </div>
                                )}
                            </motion.div>
                        </AnimatePresence>
                    </section>
            </div>

            {/* Delete confirmation */}
            <ConfirmDialog
                open={deleteTarget !== null}
                title="Delete run?"
                message={
                    deleteTarget
                        ? `"${deleteTarget.share_name || deleteTarget.symbol || "this run"}"${
                              runAgentLabel(deleteTarget) && runAgentLabel(deleteTarget) !== "—"
                                  ? ` · ${runAgentLabel(deleteTarget)}`
                                  : ""
                          } will be permanently removed and cannot be undone.`
                        : ""
                }
                confirmLabel="Delete run"
                onCancel={() => setDeleteTarget(null)}
                onConfirm={() =>
                    handleDelete(deleteTarget?.analysis_id || deleteTarget?._id || deleteTarget?.id)
                }
            />
        </div>
    );
}

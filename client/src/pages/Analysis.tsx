import { Flex, Text, Spinner, Box } from "@/compat/ui";
import { useEffect, useState, useCallback, useMemo, useRef, type ReactNode, type CSSProperties } from "react";
import { MdCheck, MdClose } from "react-icons/md";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AnalysisService, AgentService, PluginService, TaxonomyService, type AgentCardSummary, type GroupDetail } from "@/db";
import { formatSeconds } from "@/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { type RunStep, runProgressPct } from "./shared/RunStatus";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import AgentActivity from "@/components/shared/AgentActivity";
import { motion, AnimatePresence } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { TickerLogo } from "@/lib/sourceLogos";
import { MCP_LOGOS } from "@/lib/mcp";
import EntitySearch, { GroupMark, type EntityPick } from "@/components/search/EntitySearch";
import { ModelLogo, providerDisplayName } from "@/lib/modelLogos";
import { Play, Asterisk, Info, SquareArrowOutUpRight } from "lucide-react";
import {
    MenuDropdown,
    DropdownItem,
    PrimaryButton,
    SecondaryButton,
    ResumingButton,
} from "./shared/AnalysisControls";
import { Input } from "@/components/ui/input";
import { errorCopy } from "@/lib/utils";

const MAX_POLL_RETRIES = 600;

type StatusType = "EMPTY" | "PENDING" | "COMPLETED" | "ERROR";

/** The card shell — no border: the floating surface alone separates it from
    the canvas. The run form and the Scheduled-runs totals card wear it. */
const CARD_CLS = "card-shadow rounded-[10px] bg-[var(--surface-floating)]";

/** The header menu on a schedule card/** "Europe/Berlin"/** One schedule card:/** Every field bar wears the entity search bar's chrome: a raised pill, flat
 *  (no drop shadow). `pl-8` leaves room for a leading icon, matching
 *  EntitySearch's icon slot. */
const FIELD_BAR =
    // `!` because Input's own dark:bg-input/30 would otherwise out-rank the
    // raised shade — the bars must read as the entity search bar's colour.
    // Dark lifts to the hover tone: on the floating card, raised == floating.
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! dark:bg-[var(--surface-raised-hover)]! text-sm text-console-ink shadow-none outline-none placeholder:text-console-ink-4 focus-visible:ring-0";
const FIELD_INPUT = `${FIELD_BAR} px-3.5`;
/** Field label sitting above its control (label → filled box). */
/** Field label sitting above its control (label → filled box). */
function FieldLabel({ children }: { children: ReactNode }) {
    return <div className="mb-1.5 font-app-body text-[12px] font-normal text-[var(--ink-tertiary)]">{children}</div>;
}

''/** Form section: whitespace only — spacing does the separating, no rules,
 *  no fills, so the card reads as one flat form. */
function FormSection({ children }: { children: ReactNode }) {
    return <Box pt={6}>{children}</Box>;
}

/** One field block: label above, control(s) below — spacing does the rest. */
function FormRow({ label, children }: { label?: ReactNode; children: ReactNode }) {
    return (
        <Box px={4} py={1.5}>
            {label && <FieldLabel>{label}</FieldLabel>}
            <Flex direction="column" gap={2}>
                {children}
            </Flex>
        </Box>
    );
}

/** The agent card's mark: the card's own icon when it carries one, else its
 *  initial. The same mark the picker trigger and the dropdown rows show. */
function AgentLogo({ agent, size }: { agent: AgentCardSummary; size: number }) {
    if (/^(https?:|data:|\/)/.test(agent.icon)) {
        return (
            <img
                src={agent.icon}
                alt=""
                style={{ width: size, height: size }}
                className="shrink-0 rounded-full object-cover"
            />
        );
    }
    return (
        <span
            style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.65)) }}
            className="flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body text-console-ink"
        >
            {agent.name.charAt(0).toUpperCase()}
        </span>
    );
}

/** Selected toggle: the New-agent pill/** Form action bar: status readout left, actions right — the run button lives here. */
function RunFooter({
    status,
    resuming,
    canRun,
    hint,
    onRun,
    onReset,
    elapsedTime,
    analysisDuration,
    correlationId,
}: {
    status: StatusType;
    resuming: boolean;
    canRun: boolean;
    hint: string;
    onRun: () => void;
    onReset: () => void;
    elapsedTime: number;
    analysisDuration: string;
    correlationId: string;
}) {
    const action: CSSProperties = {
        width: "auto",
        height: "40px",
        padding: "0 24px",
        borderRadius: "9999px",
        boxShadow: "none",
        fontWeight: 400,
    };
    // The run button: blue (the app's --primary), fully rounded, greyed while disabled.
    const runAction: CSSProperties = {
        ...action,
        background: canRun ? "var(--primary)" : "var(--surface-recessed)",
        color: canRun ? "var(--primary-foreground)" : "var(--ink-tertiary)",
    };
    const ghost: CSSProperties = { height: "36px", borderRadius: "9999px", fontWeight: 400, border: "none", background: "transparent" };

    return (
        <Flex align="center" justify="space-between" gap={3} flexWrap="wrap" px={4} py={3} mt={2} minH="60px" style={{ borderTop: "1px solid var(--hairline)" }}>
            <Flex align="center" gap={2} minW={0} flex={1}>
                {status === "PENDING" && (
                    <>
                        <Spinner size="sm" borderWidth="2px" color="var(--accent-primary)" />
                        <Text fontSize="13px" fontWeight={400} color="var(--ink-primary)">
                            {resuming ? "Resuming" : "Running"}
                        </Text>
                        {elapsedTime > 0 && (
                            <Text fontSize="12px" fontWeight={400} color="var(--ink-tertiary)" fontVariantNumeric="tabular-nums" ml="auto">
                                {formatSeconds(elapsedTime)}
                            </Text>
                        )}
                    </>
                )}
                {status === "COMPLETED" && (
                    <>
                        <MdCheck size={16} color="var(--signal-positive)" />
                        <Text fontSize="13px" fontWeight={400} color="var(--ink-primary)">Complete</Text>
                        {analysisDuration && (
                            <Text fontSize="12px" fontWeight={400} color="var(--ink-tertiary)" ml="auto">{analysisDuration}</Text>
                        )}
                    </>
                )}
                {status === "ERROR" && (
                    <>
                        <MdClose size={16} color="var(--signal-negative)" />
                        <Text fontSize="13px" fontWeight={400} color="var(--signal-negative)">Failed</Text>
                    </>
                )}
            </Flex>
            <Flex align="center" gap={2} flexShrink={0}>
                {status === "EMPTY" && !resuming && !canRun && hint && (
                    <Text fontSize="11px" fontWeight={400} color="var(--ink-tertiary)" whiteSpace="nowrap">
                        {hint}
                    </Text>
                )}
                {status === "EMPTY" &&
                    (resuming ? (
                        <ResumingButton style={action}>
                            <Flex align="center" gap={2}>
                                <Spinner size="sm" borderWidth="2px" />
                                <Text fontSize="13px" fontWeight={400}>Resuming analysis…</Text>
                            </Flex>
                        </ResumingButton>
                    ) : (
                        <PrimaryButton onClick={onRun} disabled={!canRun} style={runAction}>
                            <Play size={16} /> Start run
                        </PrimaryButton>
                    ))}
                {status === "PENDING" && (
                    <SecondaryButton onClick={onReset} style={ghost}>Run another</SecondaryButton>
                )}
                {status === "COMPLETED" && (
                    <>
                        {correlationId && (
                            <Link to={`/runs/${correlationId}`} style={{ textDecoration: "none" }}>
                                <PrimaryButton style={action}>View report</PrimaryButton>
                            </Link>
                        )}
                        <SecondaryButton onClick={onReset} style={ghost}>Run again</SecondaryButton>
                    </>
                )}
                {status === "ERROR" && (
                    <>
                        {correlationId && (
                            <Link to={`/runs/${correlationId}`} style={{ textDecoration: "none" }}>
                                <SecondaryButton style={ghost}>View report</SecondaryButton>
                            </Link>
                        )}
                        <SecondaryButton onClick={onReset} style={ghost}>Try again</SecondaryButton>
                    </>
                )}
            </Flex>
        </Flex>
    );
}

/* ── New-run draft ────────────────────────────────────────────────────────
   The form asks for a lot — entity, agent, MCP servers, model, schedule —
   and none of it should be re-entered after a refresh or a trip around the
   app. The draft is read once on mount and written back a beat after every
   change. Only a blank form touches it: /analysis/:id loads a run's own
   settings and neither reads nor overwrites the draft. */
const DRAFT_KEY = "relativity:new-run-draft";

type NewRunDraft = {
    config: { source: string; share: string; shareName: string };
    pickedStock: { symbol: string; exchange?: string } | null;
    pickedGroup: GroupDetail | null;
    model: string;
    // maxSteps deliberately NOT persisted — a stale budget from an
    // old session silently ran runs at 15 rounds while the user believed the
    // 50 default applied (the 06:33 runs). Budget knobs start at the shipped
    // defaults every time; change them per run if you care.
    /** The agent card id this run rides ("default" = the built-in one). */
    agent: string;
    /** null = never chosen (fall back to the Settings → MCP defaults);
     *  [] = the user turned every server off. */
    mcp: string[] | null;
};

/** The saved draft — null for a loaded run, a first visit, or a payload we
 *  can't read (an older shape, private mode, corrupt JSON). */
function readDraft(id?: string): Partial<NewRunDraft> | null {
    if (id) return null;
    try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Partial<NewRunDraft>) : null;
    } catch {
        return null;
    }
}

/** The New-run form, standalone: the Runs page embeds it as a tab, and the
 *  /analysis/:id page composes it with the Scheduled-agents rail. All form
 *  state lives here; presets still ride the URL's search params. */
export function NewRunPanel() {
    const { id } = useParams();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    // Re-read when the route gains/loses an id (the same component serves
    // /new-run and /analysis/:id).
    const draft = useMemo(() => readDraft(id), [id]);

    const [correlationId, setCorrelationId] = useState<string>(id || "");
    const [status, setStatus] = useState<StatusType>("EMPTY");
    const [loading, setLoading] = useState(false);
    const [analysisDuration, setAnalysisDuration] = useState<string>("");
    const [elapsedTime, setElapsedTime] = useState(0);
    const [steps, setSteps] = useState<RunStep[]>([]);

    const [startedAt, setStartedAt] = useState<number | undefined>(undefined);

    useEffect(() => {
        if (status === "PENDING") {
            const start = startedAt ?? Date.now();
            const tick = () => setElapsedTime(Math.max(0, Math.floor((Date.now() - start) / 1000)));
            tick();
            const interval = setInterval(tick, 1000);
            return () => clearInterval(interval);
        }
    }, [status, startedAt]);

    // CLI parity: the run page passes the same flags as
    // `cli.ts --real --symbol --model --max-steps`.
    // Market is fixed to SEC (the CLI's --source default); the persona comes
    // from the server's seeded default agent — the CLI has no --agent either.
    const [config, setConfig] = useState(draft?.config ?? {
        source: "SEC",
        share: "",
        shareName: "",
    });

    // Entity picker dropdown state + the picked stock row's display metadata.
    const [pickerOpen, setPickerOpen] = useState(false);
    const [pickedStock, setPickedStock] = useState<{ symbol: string; exchange?: string } | null>(draft?.pickedStock ?? null);

    const [model, setModel] = useState(draft?.model ?? "");
    const [availableModels, setAvailableModels] = useState<string[]>([]);
    const [modelError, setModelError] = useState<string | null>(null);
    const [maxSteps, setMaxSteps] = useState("500");
    // The agent card this run rides — GET /agents (built-in default first).
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [agentsLoading, setAgentsLoading] = useState(true);
    const [agentsError, setAgentsError] = useState(false);
    const [agentId, setAgentId] = useState<string>(draft?.agent ?? "default");
    // Search text for the agent dropdown: typing filters the card list.
    const [agentQuery, setAgentQuery] = useState("");
    // The picked entity — a stock (config.share = ticker) or a group
    // (config.share = taxonomy key). `pickedGroup` drives the badge and the
    // icon line.
    const [pickedGroup, setPickedGroup] = useState<GroupDetail | null>(draft?.pickedGroup ?? null);

    // Default MCP allowlist = every configured server enabled. The toggles UI
    // moved to Settings; the list still seeds what a scheduled run may use.
    const [mcpEnabled, setMcpEnabled] = useState<string[]>(() => draft?.mcp ?? []);
    // True once the server list has landed — until then an empty mcpEnabled
    // means "not asked yet", not "nothing on", so the draft isn't written yet.
    const mcpLoaded = useRef(false);

    const loadAgents = useCallback(() => {
        setAgentsError(false);
        setAgentsLoading(true);
        AgentService.list()
            .then((list) => setAgents(Array.isArray(list) ? list : []))
            .catch(() => {
                setAgents([]);
                setAgentsError(true);
            })
            .finally(() => setAgentsLoading(false));
    }, []);

    useEffect(() => {
        loadAgents();
        PluginService.mcpSources()
            .then(({ servers }) => {
                mcpLoaded.current = true;
                // Settings → MCP decides the default; the toggles still change it
                // per run. A restored draft keeps the pick it already had.
                setMcpEnabled((prev) => (draft?.mcp ? prev : servers.filter((m) => m.enabled).map((m) => m.name)));
            })
            .catch(() => {});
    }, [loadAgents, draft]);

    // The card behind the picker: its mark and name show in the closed trigger.
    const agent = useMemo(() => agents.find((a) => a.id === agentId) ?? null, [agents, agentId]);
    // The dropdown filters the card list on the search text (name, description,
    // category); an empty query shows every card.
    const filteredAgents = useMemo(() => {
        const q = agentQuery.trim().toLowerCase();
        if (!q) return agents;
        return agents.filter(
            (a) =>
                a.name.toLowerCase().includes(q) ||
                a.description.toLowerCase().includes(q) ||
                a.category.toLowerCase().includes(q),
        );
    }, [agents, agentQuery]);
    // A draft may name an agent that no longer exists: fall back to the
    // built-in default instead of leaving the form with nothing to run.
    useEffect(() => {
        if (!agentsLoading && agents.length && !agent) setAgentId("default");
    }, [agents, agentsLoading, agent]);

    /** The picked entity — a stock (config.share = ticker) or a group
     *  (config.share = taxonomy key). `pickedGroup` drives the badge and the
     *  icon line. */
    const pickEntity = useCallback(
        (pick: EntityPick) => {
            if (pick.kind === "group") {
                // Group details (constituents, path) fetch for the display line;
                // the run payload needs key/name/market — market lands with the fetch.
                setPickedGroup({ key: pick.key, name: pick.name } as GroupDetail);
                TaxonomyService.group(pick.key)
                    .then((g) => {
                        setPickedGroup(g);
                        setConfig((prev) => ({ ...prev, share: g.key, shareName: g.name, source: g.market }));
                    })
                    .catch(() => {});
                setPickedStock(null);
                setConfig((prev) => ({ ...prev, share: pick.key, shareName: pick.name }));
                return;
            }
            // Only a stock changes the entity — recents may offer a plugin
            // or a run, which the run form has nothing to say about.
            if (pick.kind !== "stock") return;
            // Rows from /entities/search always carry the source (NSE/SEC).
            setPickedGroup(null);
            setPickedStock({ symbol: pick.symbol, exchange: pick.exchange });
            setConfig((prev) => ({
                ...prev,
                source: pick.source,
                share: pick.symbol || "",
                shareName: pick.name || pick.symbol || "",
            }));
        },
        [],
    );

    // ?group=<key> preselects a group — the group page's "Run analysis" button.
    const groupPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("group");
        if (!preset || groupPresetApplied.current) return;
        groupPresetApplied.current = true;
        TaxonomyService.group(preset)
            .then((g) => {
                setPickedGroup(g);
                setConfig((prev) => ({ ...prev, share: g.key, shareName: g.name, source: g.market }));
            })
            .catch(() => {});
    }, [searchParams]);

    // ?symbol=X&source=Y preselects a stock — the stock page's "new run" and
    // "new scheduled run" shortcuts. The URL wins over a saved draft's entity.
    const stockPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("symbol");
        if (!preset || stockPresetApplied.current) return;
        stockPresetApplied.current = true;
        setPickedStock({ symbol: preset });
        setConfig((prev) => ({
            ...prev,
            share: preset,
            shareName: preset,
            source: (searchParams.get("source") || prev.source || "SEC").toUpperCase(),
        }));
    }, [searchParams]);

    // ?agent=<id> preselects the agent card: the homepage rail's run/schedule
    // shortcuts land here with the agent chosen. Applied once, after the agent
    // list lands so the picker can show the card; an unknown id is ignored and
    // the fallback below keeps the built-in default.
    const agentPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("agent");
        if (!preset || agentPresetApplied.current || agentsLoading) return;
        agentPresetApplied.current = true;
        if (agents.some((a) => a.id === preset)) setAgentId(preset);
    }, [searchParams, agents, agentsLoading]);



    // /models is already filtered by the user's added API keys.
    useEffect(() => {
        AnalysisService.getAvailableModels()
            .then((data: unknown) => {
                const fromKeys = Array.isArray(data) ? (data as string[]) : [];
                setAvailableModels([...new Set(["opencode/deepseek-v4.1-flash", ...fromKeys])]);
            })
            .catch(() => setAvailableModels(["opencode/deepseek-v4.1-flash"]));
    }, []);

    const checkModel = useCallback(async (modelId: string) => {
        setModelError(null);
        try {
            const result = await AnalysisService.validateModel(modelId);
            if (!result.valid) {
                setModelError(result.error || "Model validation failed.");
                return false;
            }
            return true;
        } catch (e: any) {
            setModelError(e.response?.data?.error || e.message || "Model validation failed.");
            return false;
        }
    }, []);

    useEffect(() => {
        if (id) {
            fetchAnalysisData(id);
        }
        // fetchAnalysisData is a stable useCallback; effect key is the route id.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    const [starting, setStarting] = useState(false);
    const [runError, setRunError] = useState<string | null>(null);
    // The single failure path: message AND status together, so the alert
    // (gated on both) always renders for every failed run.
    const failRun = useCallback((message: string) => {
        setRunError(message);
        setStatus("ERROR");
    }, []);
    /** Keep the draft in step with the form. The payload is rebuilt into a ref
     *  on every render so one debounced write covers every field (a long
     *  dependency list would only invite a missed one), and a loaded run
     *  nulls the ref so it never overwrites the draft. */
    const draftRef = useRef<NewRunDraft | null>(null);
    draftRef.current = id
        ? null
        : {
              config,
              pickedStock,
              // constituents can be hundreds of rows and nothing here reads them.
              pickedGroup: pickedGroup ? { ...pickedGroup, constituents: [] } : null,
              model,
              agent: agentId,
              // Until the server list lands an empty list means "not asked yet".
              mcp: mcpLoaded.current ? mcpEnabled : null,
          };
    useEffect(() => {
        const payload = draftRef.current;
        if (!payload) return;
        const t = setTimeout(() => {
            try {
                localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
            } catch {
                // Private mode or a full quota: the draft is a convenience,
                // never a reason for the form to fail.
            }
        }, 250);
        return () => clearTimeout(t);
    });

    const runAnalysis = async () => {
        if (starting || status !== "EMPTY") return;
        if (!config.share || !agentId) return;

        setStarting(true);
        setRunError(null);
        try {
            const isValid = await checkModel(model.trim());
            if (!isValid) return;

            // The agent card carries the skills/tools/prompt; the form only
            // adds what it owns (entity, model, rounds, MCP).
            const result = await AnalysisService.runAnalysis({
                share_name: config.shareName || config.share,
                symbol: config.share,
                model: model.trim(),
                source: config.source,
                agent_id: agentId,
                mcp_enabled: mcpEnabled,
                max_steps: maxSteps ? Number(maxSteps) : undefined,
            });

            if (result?.id) {
                navigate(`/runs/${result.id}`);
            } else {
                failRun(result?.errors?.join("; ") || "The run could not be started — no run id was returned.");
            }
        } catch (error: any) {
            console.error("Run analysis error:", error);
            failRun(errorCopy(error, "The run could not be started. Check your selection and try again."));
        } finally {
            setStarting(false);
        }
    };

    const fetchAnalysisData = useCallback(async (analysisId: string) => {
        try {
            setLoading(true);
            const data = await AnalysisService.readAnalysis(analysisId);
            if (data) {
                const exchangeSrc = !data.exchange ? "SEC"
                    : data.exchange.toUpperCase().includes("NSE") ? "NSE" : "SEC";
                setConfig(prev => ({
                    ...prev,
                    share: data.symbol || data.share || prev.share,
                    shareName: data.share_name || prev.shareName,
                    source: exchangeSrc,
                }));

                setCorrelationId(analysisId);

                if (Array.isArray(data.steps)) setSteps(data.steps);
                const runStart = data.started_at || data.created_at;
                if (runStart) setStartedAt(+new Date(runStart));

                const s = (data.status || "").toLowerCase();
                if (s === "complete" || s === "completed" || s === "error" || s === "failed" || s === "success" || s === "budget_exhausted") {
                    const isComplete = s === "complete" || s === "completed" || s === "success";
                    if (isComplete) setStatus("COMPLETED");
                    else failRun(data.error || `The run ended with status “${data.status}”.`);
                    if (data.duration != null) {
                        const d = data.duration;
                        setAnalysisDuration(d >= 60 ? `${Math.floor(d / 60)}m ${Math.floor(d % 60)}s` : `${d.toFixed(1)}s`);
                    }
                } else {
                    setStatus("PENDING");
                }

                if (data.model) setModel(data.model);
            }
        } catch (error: any) {
            const code = error?.response?.status;
            failRun(code
                ? `Couldn't load the run — the server responded ${code}.`
                : "Couldn't load the run — the server could not be reached.");
        } finally {
            setLoading(false);
        }
    }, []);

    const pollRetriesRef = useRef(0);
    useEffect(() => {
        if (status === "PENDING" && correlationId) {
            pollRetriesRef.current = 0;
            const interval = setInterval(async () => {
                try {
                    const data = await AnalysisService.readAnalysis(correlationId);
                    if (data) {
                        if (Array.isArray(data.steps)) setSteps(data.steps);
                        const s = (data.status || "").toLowerCase();
                        if (s === "complete" || s === "completed" || s === "error" || s === "failed" || s === "success" || s === "budget_exhausted") {
                            const isComplete = s === "complete" || s === "completed" || s === "success";
                            if (isComplete) setStatus("COMPLETED");
                            else failRun(data.error || `The run ended with status “${data.status}”.`);
                            if (data.duration != null) {
                                const d = data.duration;
                                setAnalysisDuration(d >= 60 ? `${Math.floor(d / 60)}m ${Math.floor(d % 60)}s` : `${d.toFixed(1)}s`);
                            }
                            clearInterval(interval);
                            if (isComplete) navigate(`/runs/${correlationId}`);
                            return;
                        }
                    }
                } catch {
                    // One failed status poll just retries in 2s; the 20-minute
                    // ceiling below is the path that reports failure loudly.
                }
                pollRetriesRef.current += 1;
                if (pollRetriesRef.current >= MAX_POLL_RETRIES) {
                    clearInterval(interval);
                    failRun("Status checks timed out after 20 minutes — the run may still be going. Reload the page to check on it.");
                }
            }, 2000);
            return () => {
                clearInterval(interval);
                pollRetriesRef.current = 0;
            };
        }
    }, [status, correlationId, navigate]);

    const isConfigComplete = config.share !== "" && !!model.trim();
    const canRunAnalysis =
        isConfigComplete &&
        !!agent &&
        !agentsLoading &&
        !agentsError;
    // One line naming what's still missing while the run button is disabled.
    const runHint = canRunAnalysis
        ? ""
        : !config.share
            ? "Pick a company, sector or industry first"
            : !model.trim()
                ? "Choose a model"
                : agentsLoading
                  ? "Loading agents…"
                  : agentsError
                    ? "Couldn't load agents — retry above"
                    : "Choose an agent";

    return (
        <>
            {starting && (
                <Box
                    position="fixed"
                    inset="0"
                    zIndex={50}
                    bg="var(--surface-canvas)"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    opacity={0.92}
                >
                    <Flex direction="column" align="center" gap={3}>
                        <Spinner size="lg" borderWidth="2px" color="var(--accent-primary)" />
                        <Text fontSize="13px" fontFamily="var(--font-body)" color="var(--ink-secondary)">
                            "Running analysis…"
                        </Text>
                    </Flex>
                </Box>
            )}
            <AnimatePresence initial={false}>
                    {status === "ERROR" && runError && (
                        <Box
                            as={motion.div}
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: dur.base, ease }}
                            overflow="hidden"
                            mb={4}
                        >
                            <Alert variant="destructive">
                                <AlertTitle>Run error</AlertTitle>
                                <AlertDescription>{runError}</AlertDescription>
                            </Alert>
                        </Box>
                    )}
                </AnimatePresence>

                {/* One flat form in the home card's shell: quiet sections,
                    action bar — spacing only, no rules. */}
                <Box className={CARD_CLS}>
                    {/* Every panel names itself; the schedule that used to
                        live in this form has a door of its own. */}
                    <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] px-4 py-3">
                        <h2 className="font-app-body text-[14px] font-normal text-[var(--ink-primary)]">
                            New run
                        </h2>
                        <Link
                            to="/workspace/agents?tab=schedule"
                            className="rounded-[4px] font-app-body text-[12px] text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                        >
                            Schedule instead
                        </Link>
                    </div>

                    <FormSection>
                        {/* Category is inferred from the picked entity — no select.
                            A stock runs equity, a sector or industry runs
                            industry; before any pick the badge has nothing to
                            say. */}
                        <FormRow>
                            <div>
                                <div className="mb-1.5 flex items-center justify-between">
                                    <FieldLabel>
                                        <span className="flex items-center gap-0.5">
                                            Entity
                                            <Asterisk size={12} strokeWidth={2.5} className="text-[var(--signal-negative)]" aria-label="Required" />
                                        </span>
                                    </FieldLabel>
                                </div>
                                {/* Picker + picked entity: the selection lives
                                    inside the bar (select vibe) — clicking it
                                    re-opens the picker to change. */}
                                <>
                                    <EntitySearch
                                        open={pickerOpen}
                                        onOpenChange={setPickerOpen}
                                        onPick={pickEntity}
                                        placeholder={config.share ? "Change company, sector or industry…" : "Search company, sector, industry…"}
                                        showTabs={false}
                                        picked={
                                            config.share ? (
                                                <span className="flex min-w-0 items-center gap-2">
                                                    {pickedGroup ? (
                                                        <GroupMark size={16} />
                                                    ) : (
                                                        <TickerLogo symbol={pickedStock?.symbol || config.share} size={16} />
                                                    )}
                                                    <span className="truncate font-[family-name:var(--font-body)] text-[14px] font-normal text-[var(--ink-primary)]">
                                                        {config.shareName || config.share}
                                                    </span>
                                                </span>
                                            ) : undefined
                                        }
                                    />
                                </>
                            </div>
                        </FormRow>
                    </FormSection>

                    <FormSection>
                        {/* The agent picker: a searchable dropdown over GET /agents.
                            The pick lives in the bar (mark + name, like the entity
                            picker); the card's full config lives on the agents page. */}
                        <FormRow
                            label={
                                <span className="flex items-center gap-2">
                                    <span className="flex items-center gap-0.5">
                                        Agent
                                        <Asterisk size={12} strokeWidth={2.5} className="text-[var(--signal-negative)]" aria-label="Required" />
                                    </span>
                                    <Link
                                        to="/workspace/agents"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        data-testid="more-agents-link"
                                        className="inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                    >
                                        More agents
                                        <SquareArrowOutUpRight className="size-3" aria-hidden />
                                    </Link>
                                </span>
                            }
                        >
                            {agentsError ? (
                                <div className="flex flex-col items-start gap-2">
                                    <p className="font-app-body text-[12px] font-normal text-[var(--signal-negative-text)]">
                                        Couldn&apos;t load agents.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={loadAgents}
                                        className="rounded-[6px] border border-[color:var(--hairline)] px-3 py-1 font-app-body text-[12px] text-console-ink hover:text-console-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-console-accent/40"
                                    >
                                        Retry
                                    </button>
                                </div>
                            ) : agentsLoading ? (
                                <p className="font-app-body text-[12px] font-normal text-console-ink-3">Loading agents…</p>
                            ) : (
                                <div data-testid="run-agent">
                                    <MenuDropdown
                                        value={agent ? agent.name : null}
                                        placeholder="Search agents…"
                                        search={{ value: agentQuery, onChange: setAgentQuery, placeholder: "Search agents…" }}
                                        logo={agent ? <AgentLogo agent={agent} size={16} /> : undefined}
                                    >
                                        {(close) => (
                                            <>
                                                {agents.length === 0 ? (
                                                    <p className="px-2.5 py-2 font-app-body text-[12px] font-normal text-console-ink-3" role="status">
                                                        No agents available.
                                                    </p>
                                                ) : filteredAgents.length ? (
                                                    filteredAgents.map((a) => (
                                                        <DropdownItem
                                                            key={a.id}
                                                            label={a.name}
                                                            sub={a.description || undefined}
                                                            tag={a.built_in ? "Built-in" : undefined}
                                                            logo={<AgentLogo agent={a} size={16} />}
                                                            selected={a.id === agentId}
                                                            onClick={() => {
                                                                setAgentId(a.id);
                                                                close();
                                                            }}
                                                        />
                                                    ))
                                                ) : (
                                                    <p className="px-2.5 py-2 font-app-body text-[12px] font-normal text-console-ink-3" role="status">
                                                        No agent matches “{agentQuery}”.
                                                    </p>
                                                )}
                                            </>
                                        )}
                                    </MenuDropdown>
                                </div>
                            )}
                        </FormRow>
                    </FormSection>

                    <FormSection>
                        <FormRow
                            label={
                                <span className="flex items-center gap-2">
                                    Model
                                    <Link
                                        to="/settings"
                                        data-testid="add-models-link"
                                        className="inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                    >
                                        Add models
                                        <SquareArrowOutUpRight className="size-3" aria-hidden />
                                    </Link>
                                </span>
                            }
                        >
                            <div className="flex items-center gap-3">
                            <div className="min-w-0 flex-1" data-testid="run-model">
                                <MenuDropdown
                                    value={model}
                                    placeholder="Select model…"
                                    logo={model ? <ModelLogo model={model} size={16} /> : undefined}
                                >
                                    {(close) => availableModels.map((m) => (
                                        <DropdownItem
                                            key={m}
                                            label={m}
                                            sub={providerDisplayName(m)}
                                            logo={<ModelLogo model={m} size={16} />}
                                            selected={m === model}
                                            onClick={() => {
                                                setModel(m);
                                                setModelError(null);
                                                close();
                                            }}
                                        />
                                    ))}
                                </MenuDropdown>
                            </div>
                            </div>
                            {modelError && (
                                <Text fontSize="11px" fontWeight={400} fontFamily="var(--font-body)" color="var(--signal-negative)">
                                    {modelError}
                                </Text>
                            )}
                        </FormRow>

                        <FormRow>
                            {/* The two limits are peers — one line, two boxes.
                                Text inputs with numeric keypad: number inputs
                                can't render the US-thousand separators. Digits
                                only in state; commas are display sugar.
                                "Steps" means model rounds (one turn of the LLM,
                                which may fire several tool calls) — a runaway
                                backstop, not a schedule. */}
                            <div className="grid gap-3 sm:grid-cols-2">
                                <div>
                                    <FieldLabel>Max model rounds</FieldLabel>
                                    <Input
                                        type="text"
                                        inputMode="numeric"
                                        value={maxSteps ? Number(maxSteps).toLocaleString("en-US") : ""}
                                        onChange={(e) => setMaxSteps(e.target.value.replace(/\D/g, ""))}
                                        placeholder="500"
                                        aria-label="Max steps"
                                        data-testid="run-max-steps"
                                        className={FIELD_INPUT}
                                    />
                                </div>
                            </div>
                        </FormRow>
                    </FormSection>

                    {/* Built-in web search: free lanes are DuckDuckGo (search)
                        + Jina Reader (page reading); a Tavily key in Settings
                        upgrades both. The MCP toggles live in Settings now.
                        Header is two-sided: title + the Settings shortcut on
                        the left, the search lanes + Add Tavily on the right. */}
                    <FormSection>
                        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-4">
                            <div>
                                <h2 className="m-0 font-app-body text-[11px] font-normal tracking-[0.08em] text-[var(--ink-tertiary)] uppercase">
                                    Agent tools
                                </h2>
                                <Link
                                    to="/settings"
                                    data-testid="add-tools-link"
                                    className="mt-2 inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                >
                                    Add tools
                                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                                </Link>
                            </div>
                            <div className="flex flex-col items-start sm:items-end">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <Info className="size-3.5 shrink-0 text-console-ink-3" aria-hidden />
                                    <span className="font-app-body text-[12px] font-normal text-console-ink-3">default web search uses</span>
                                    <img
                                        src={MCP_LOGOS.duckduckgo}
                                        alt="DuckDuckGo"
                                        title="DuckDuckGo"
                                        className="h-6 w-auto shrink-0 object-contain"
                                    />
                                    <span className="font-app-body text-[12px] font-normal text-console-ink-3">&amp;</span>
                                    <img
                                        src={MCP_LOGOS.jina}
                                        alt="Jina AI"
                                        title="Jina AI"
                                        className="h-6 w-auto shrink-0 object-contain"
                                    />
                                </div>
                                <Link
                                    to="/settings"
                                    className="mt-1 inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                >
                                    Add Tavily
                                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                                </Link>
                            </div>
                        </div>
                    </FormSection>

                    <RunFooter
                        status={status}
                        resuming={!!id && status === "EMPTY"}
                        canRun={canRunAnalysis && !starting}
                        hint={runHint}
                        onRun={runAnalysis}
                        onReset={() => {
                            navigate("/runs?tab=new-run");
                            setStatus("EMPTY");
                            setRunError(null);
                            setSteps([]);
                        }}
                        elapsedTime={elapsedTime}
                        analysisDuration={analysisDuration}
                        correlationId={correlationId}
                    />
                </Box>

                <AnimatePresence mode="wait" initial={false}>
                    {status === "PENDING" && correlationId && (
                        <Box
                            key="progress"
                            as={motion.div}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: dur.base, ease }}
                            overflow="hidden"
                            mt={5}
                        >
                            <Flex justify="space-between" align="center" mb={4}>
                                <Flex align="center" gap={2.5}>
                                    <Spinner size="sm" borderWidth="2px" color="var(--accent-primary)" />
                                    <Text fontSize="13px" fontFamily="var(--font-body)" fontWeight={400} color="var(--ink-secondary)" role="status" aria-live="polite">
                                        Analysis in progress.
                                    </Text>
                                </Flex>
                                {elapsedTime > 0 && (
                                    <Text
                                        fontSize="12px"
                                        fontFamily="var(--font-body)"
                                        color="var(--ink-tertiary)"
                                        fontVariantNumeric="tabular-nums"
                                        whiteSpace="nowrap"
                                    >
                                        {formatSeconds(elapsedTime)}
                                    </Text>
                                )}
                            </Flex>
                            <Box maxW="400px" mb={5}>
                                <Progress value={runProgressPct(steps)}>
                                    <ProgressLabel>Progress</ProgressLabel>
                                    <ProgressValue />
                                </Progress>
                            </Box>
                            <AgentActivity
                                title={`Analyzing ${config.shareName || config.share}`}
                                subtitle={model}
                                streamUrl={`/analysis/${correlationId}/stream`}
                                steps={steps}
                                startedAt={startedAt}
                                active
                            />
                        </Box>
                    )}
                </AnimatePresence>

            {loading && (
                <Flex justify="center" align="center" gap={3} py={16} color="var(--ink-secondary)">
                    <Spinner size="sm" borderWidth="2px" />
                    <Text fontSize="13px" fontFamily="var(--font-body)">Loading analysis data…</Text>
                </Flex>
            )}
        </>
    );
}

/** The /analysis/:id page — the New-run form on its own: scheduling lives on
 *  the workspace's Schedule drawer now, so there is no rail beside it. */
export default function Analysis() {
    return (
        <Box bg="var(--surface-canvas)" minH="100vh" fontFamily="var(--font-body)">
            <Box py={{ base: 4, md: 6 }}>
                <NewRunPanel />
            </Box>
        </Box>
    );
}

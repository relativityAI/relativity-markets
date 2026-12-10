import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronRight, X } from "lucide-react";
import { AgentService, AnalysisService, type AgentCardSummary } from "@/db";
import { useSkillIndex } from "@/lib/skillLinks";
import AgentIcon from "@/components/shared/AgentIcon";
import { useDefaultModel } from "@/lib/useDefaultModel";
import { Button } from "@/components/ui/button";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * Agent create/edit — every card field, in the run form's field chrome
 * (raised pill bars, section labels, save/cancel footer). Built-in cards
 * never open this in edit mode (the API refuses them anyway).
 */

const FIELD_BAR =
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! dark:bg-[var(--surface-raised-hover)]! text-sm text-console-ink shadow-none outline-none placeholder:text-console-ink-4 focus-visible:ring-0";
const FIELD_INPUT = `${FIELD_BAR} px-3.5`;
const SELECT_CLS = `${FIELD_BAR} cursor-pointer appearance-none pl-3.5 pr-8 [option]:bg-[var(--surface-raised)] [option]:text-console-ink`;
const AREA_CLS =
    "min-h-[96px] w-full rounded-[8px] border-0 bg-[var(--surface-raised)]! dark:bg-[var(--surface-raised-hover)]! px-3 py-2.5 font-app-mono text-[12px] text-console-ink shadow-none outline-none placeholder:text-console-ink-4 focus-visible:ring-0";
const LABEL_CLS =
    "font-app-body text-[11px] font-normal tracking-[0.08em] text-[var(--ink-tertiary)] uppercase";
const CHIP_CLS =
    "inline-flex items-center gap-1 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 font-app-mono text-[11.5px] text-console-ink";
const CHEVRON_CLS = "pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-console-ink-4";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
    return (
        <label className="block">
            <span className="mb-1.5 flex items-baseline gap-2">
                <span className={LABEL_CLS}>{label}</span>
                {hint && <span className="font-app-body text-[11.5px] font-normal text-console-ink-3">{hint}</span>}
            </span>
            {children}
        </label>
    );
}

function ChipList({ values, onRemove, ariaLabel }: { values: string[]; onRemove: (v: string) => void; ariaLabel: string }) {
    if (!values.length) return null;
    return (
        <span className="flex flex-wrap gap-1.5" aria-label={ariaLabel}>
            {values.map((v) => (
                <span key={v} className={CHIP_CLS}>
                    {v}
                    <button
                        type="button"
                        aria-label={`Remove ${v}`}
                        onClick={() => onRemove(v)}
                        className="cursor-pointer text-console-ink-3 hover:text-console-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                    >
                        <X className="size-3" />
                    </button>
                </span>
            ))}
        </span>
    );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
    return (
        <label className="flex cursor-pointer items-center gap-2.5">
            <input
                type="checkbox"
                checked={checked}
                onChange={(e) => onChange(e.target.checked)}
                className="size-4 cursor-pointer accent-console-accent"
            />
            <span className="flex items-baseline gap-2">
                <span className={LABEL_CLS}>{label}</span>
                {hint && <span className="font-app-body text-[11.5px] font-normal text-console-ink-3">{hint}</span>}
            </span>
        </label>
    );
}

interface Draft {
    name: string;
    description: string;
    category: "equity" | "macro";
    icon: string;
    skills: string[];
    llm: string;
    system_prompt: string;
    tools: string[];
    max_rpm: string;
    max_retry_limit: string;
    memory: string[];
    allow_code_execution: boolean;
    todo_list: boolean;
    subagentsJson: string;
    permissionsJson: string;
}

const emptyDraft = (): Draft => ({
    name: "",
    description: "",
    category: "equity",
    icon: "",
    skills: [],
    llm: "default_llm",
    system_prompt: "",
    tools: [],
    max_rpm: "",
    max_retry_limit: "",
    memory: [],
    allow_code_execution: true,
    todo_list: false,
    subagentsJson: "[]",
    permissionsJson: "[]",
});

function draftFrom(a: AgentCardSummary): Draft {
    return {
        name: a.name,
        description: a.description,
        category: a.category === "macro" ? "macro" : "equity",
        icon: a.icon,
        skills: [...a.skills],
        llm: a.llm,
        system_prompt: a.system_prompt,
        tools: [...a.tools],
        max_rpm: a.max_rpm != null ? String(a.max_rpm) : "",
        max_retry_limit: a.max_retry_limit != null ? String(a.max_retry_limit) : "",
        memory: [...a.memory],
        allow_code_execution: a.allow_code_execution,
        todo_list: a.todo_list,
        subagentsJson: JSON.stringify(a.subagents, null, 2),
        permissionsJson: JSON.stringify(a.permissions, null, 2),
    };
}

const parseArray = (text: string): { ok: boolean; value?: Record<string, unknown>[] } => {
    try {
        const v = JSON.parse(text);
        return Array.isArray(v) ? { ok: true, value: v } : { ok: false };
    } catch {
        return { ok: false };
    }
};

export default function AgentForm() {
    const { id } = useParams();
    const editing = !!id;
    const navigate = useNavigate();
    const skillIdx = useSkillIndex();
    const defaultModel = useDefaultModel();

    const [draft, setDraft] = useState<Draft>(emptyDraft);
    const [loaded, setLoaded] = useState(!editing);
    const [saving, setSaving] = useState(false);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [models, setModels] = useState<string[]>(["opencode/deepseek-v4.1-flash"]);
    const [skillPick, setSkillPick] = useState("");
    const [toolPick, setToolPick] = useState("");
    const [memoryPick, setMemoryPick] = useState("");

    const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

    useEffect(() => {
        let alive = true;
        AnalysisService.getAvailableModels().then((m: unknown) => {
            if (alive && Array.isArray(m)) setModels(m.map(String));
        }).catch(() => { /* the seed stays */ });
        return () => { alive = false; };
    }, []);

    useEffect(() => {
        if (!editing) return;
        let alive = true;
        AgentService.list()
            .then((all) => {
                if (!alive) return;
                const card = all.find((a) => a.id === id);
                if (!card) {
                    toaster.create({ title: "Agent not found", type: "error" });
                    navigate("/workspace/agents", { replace: true });
                } else if (card.built_in) {
                    toaster.create({ title: "Built-in agents are read-only.", type: "info" });
                    navigate("/workspace/agents", { replace: true });
                } else {
                    setDraft(draftFrom(card));
                    setLoaded(true);
                }
            })
            .catch(() => {
                if (!alive) return;
                toaster.create({ title: "The Workspace could not reach the server.", type: "error" });
                navigate("/workspace/agents", { replace: true });
            });
        return () => { alive = false; };
    }, [editing, id, navigate]);

    const skillOptions = useMemo(() => [...skillIdx.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name)), [skillIdx]);

    const pushChip = (key: "skills" | "tools" | "memory", value: string) => {
        const v = value.trim();
        if (!v) return;
        setDraft((d) => (d[key].includes(v) ? d : { ...d, [key]: [...d[key], v] }));
    };

    const save = async () => {
        if (!draft.name.trim()) {
            toaster.create({ title: "Name is required.", type: "error" });
            return;
        }
        const sub = parseArray(draft.subagentsJson);
        const perms = parseArray(draft.permissionsJson);
        if (!sub.ok || !perms.ok) {
            toaster.create({ title: "Advanced JSON must be arrays.", type: "error" });
            setAdvancedOpen(true);
            return;
        }
        const int = (s: string) => (s.trim() === "" ? null : Number.parseInt(s, 10));
        const maxRpm = int(draft.max_rpm);
        const maxRetry = int(draft.max_retry_limit);
        if (maxRpm != null && (!Number.isFinite(maxRpm) || maxRpm < 1)) {
            toaster.create({ title: "Rate limit must be a number of calls per minute.", type: "error" });
            return;
        }
        if (maxRetry != null && (!Number.isFinite(maxRetry) || maxRetry < 0)) {
            toaster.create({ title: "Retries must be zero or more.", type: "error" });
            return;
        }
        const payload = {
            name: draft.name.trim(),
            description: draft.description.trim(),
            category: draft.category,
            icon: draft.icon.trim(),
            skills: draft.skills,
            llm: draft.llm,
            system_prompt: draft.system_prompt,
            tools: draft.tools,
            max_rpm: maxRpm,
            max_retry_limit: maxRetry,
            memory: draft.memory,
            allow_code_execution: draft.allow_code_execution,
            todo_list: draft.todo_list,
            subagents: sub.value ?? [],
            permissions: perms.value ?? [],
        };
        setSaving(true);
        try {
            if (editing && id) await AgentService.update(id, payload);
            else await AgentService.create(payload);
            toaster.create({ title: `Saved ${payload.name}`, type: "success" });
            navigate("/workspace/agents");
        } catch (e: any) {
            toaster.create({
                title: "Save failed",
                description: e?.response?.data?.error || e?.message || "The agent card was rejected.",
                type: "error",
            });
        } finally {
            setSaving(false);
        }
    };

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel heading={editing ? "Edit agent" : "New agent"}>
            {!loaded ? (
                <div className="mt-8 space-y-4" role="status" aria-label="Loading agent">
                    {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="h-9 animate-pulse rounded-none bg-console-recessed/30" />
                    ))}
                </div>
            ) : (
                <div className="mx-auto w-full max-w-3xl space-y-5 px-4 pt-5 pb-6">
                    {/* Identity — the mark rides inside the Name bar, so the
                        label, mark and bar share one baseline. */}
                    <section>
                        <Field label="Name">
                            <span className="flex items-center gap-3">
                                <AgentIcon name={draft.name || "?"} icon={draft.icon} size={32} />
                                <input
                                    value={draft.name}
                                    onChange={(e) => set("name", e.target.value)}
                                    placeholder="e.g. Dividend Hunter"
                                    aria-label="Agent name"
                                    required
                                    className={FIELD_INPUT}
                                    data-testid="agent-name"
                                />
                            </span>
                        </Field>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                            <Field label="Category">
                                <span className="relative block">
                                    <select
                                        value={draft.category}
                                        onChange={(e) => set("category", e.target.value === "macro" ? "macro" : "equity")}
                                        aria-label="Agent category"
                                        className={SELECT_CLS}
                                    >
                                        <option value="equity">equity</option>
                                        <option value="macro">macro</option>
                                    </select>
                                    <ChevronRight aria-hidden className={cn(CHEVRON_CLS, "rotate-90")} />
                                </span>
                            </Field>
                            <Field label="Icon URL" hint="optional; the monogram fills in">
                                <input
                                    value={draft.icon}
                                    onChange={(e) => set("icon", e.target.value)}
                                    placeholder="https://… or data:image/…"
                                    aria-label="Agent icon URL"
                                    className={FIELD_INPUT}
                                />
                            </Field>
                        </div>
                        <div className="mt-3">
                            <Field label="Description">
                                <input
                                    value={draft.description}
                                    onChange={(e) => set("description", e.target.value)}
                                    placeholder="One plain sentence"
                                    aria-label="Agent description"
                                    className={FIELD_INPUT}
                                />
                            </Field>
                        </div>
                    </section>

                    {/* Skills */}
                    <section>
                        <Field label="Skills" hint="the run reads them from the knowledge library">
                            <span className="relative block">
                                <select
                                    value={skillPick}
                                    onChange={(e) => {
                                        const v = e.target.value;
                                        setSkillPick("");
                                        if (v) setDraft((d) => (d.skills.includes(v) ? d : { ...d, skills: [...d.skills, v] }));
                                    }}
                                    aria-label="Add a skill"
                                    className={SELECT_CLS}
                                    data-testid="agent-skill-select"
                                >
                                    <option value="">Add a skill…</option>
                                    {skillOptions.map(([sid, entry]) => (
                                        <option key={sid} value={sid}>
                                            {entry.name} ({entry.pluginId || "local"})
                                        </option>
                                    ))}
                                </select>
                                <ChevronRight aria-hidden className={cn(CHEVRON_CLS, "rotate-90")} />
                            </span>
                        </Field>
                        {draft.skills.length > 0 && (
                            <div className="mt-2">
                                <ChipList values={draft.skills} onRemove={(v) => set("skills", draft.skills.filter((s) => s !== v))} ariaLabel="Chosen skills" />
                            </div>
                        )}
                    </section>

                    {/* Model + knobs */}
                    <section>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Field label="Model">
                                <span className="relative block">
                                    <select value={draft.llm} onChange={(e) => set("llm", e.target.value)} aria-label="Agent model" className={SELECT_CLS}>
                                        <option value="default_llm">{defaultModel ? `Default (${defaultModel})` : "Default model"}</option>
                                        {models.map((m) => (
                                            <option key={m} value={m}>{m}</option>
                                        ))}
                                    </select>
                                    <ChevronRight aria-hidden className={cn(CHEVRON_CLS, "rotate-90")} />
                                </span>
                            </Field>
                            <div className="grid grid-cols-2 gap-3">
                                <Field label="Rate limit" hint="calls/min">
                                    <input
                                        value={draft.max_rpm}
                                        onChange={(e) => set("max_rpm", e.target.value.replace(/[^0-9]/g, ""))}
                                        inputMode="numeric"
                                        aria-label="Agent rate limit"
                                        className={FIELD_INPUT}
                                    />
                                </Field>
                                <Field label="Retries">
                                    <input
                                        value={draft.max_retry_limit}
                                        onChange={(e) => set("max_retry_limit", e.target.value.replace(/[^0-9]/g, ""))}
                                        inputMode="numeric"
                                        aria-label="Agent retries"
                                        className={FIELD_INPUT}
                                    />
                                </Field>
                            </div>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-6">
                            <Toggle checked={draft.allow_code_execution} onChange={(v) => set("allow_code_execution", v)} label="Code execution" hint="shell runs inside the run's workspace" />
                            <Toggle checked={draft.todo_list} onChange={(v) => set("todo_list", v)} label="Todo list" hint="the agent keeps a visible plan" />
                        </div>
                    </section>

                    {/* Prompt */}
                    <section>
                        <Field label="System prompt" hint="replaces the built-in default prompt">
                            <textarea
                                value={draft.system_prompt}
                                onChange={(e) => set("system_prompt", e.target.value)}
                                rows={8}
                                aria-label="Agent system prompt"
                                placeholder="Empty = the built-in default prompt runs the report."
                                className={AREA_CLS}
                            />
                        </Field>
                    </section>

                    {/* Tools + memory */}
                    <section>
                        <Field label="Tools" hint="empty = every configured tool">
                            <input
                                value={toolPick}
                                onChange={(e) => setToolPick(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        pushChip("tools", toolPick);
                                        setToolPick("");
                                    }
                                }}
                                aria-label="Add a tool"
                                placeholder="web_search"
                                className={FIELD_INPUT}
                            />
                        </Field>
                        <div className="mt-2">
                            <ChipList values={draft.tools} onRemove={(v) => set("tools", draft.tools.filter((t) => t !== v))} ariaLabel="Chosen tools" />
                        </div>
                        <div className="mt-4">
                            <Field label="Memory">
                                <input
                                    value={memoryPick}
                                    onChange={(e) => setMemoryPick(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            pushChip("memory", memoryPick);
                                            setMemoryPick("");
                                        }
                                    }}
                                    aria-label="Add a memory item"
                                    placeholder="e.g. prefers NSE data"
                                    className={FIELD_INPUT}
                                />
                            </Field>
                            <div className="mt-2">
                                <ChipList values={draft.memory} onRemove={(v) => set("memory", draft.memory.filter((m) => m !== v))} ariaLabel="Memory items" />
                            </div>
                        </div>
                    </section>

                    {/* Advanced */}
                    <section>
                        <button
                            type="button"
                            aria-expanded={advancedOpen}
                            onClick={() => setAdvancedOpen((o) => !o)}
                            className="flex cursor-pointer items-center gap-1.5 font-app-body text-[13px] font-normal text-console-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                        >
                            <ChevronRight aria-hidden className={cn("size-4 transition-transform", advancedOpen && "rotate-90")} />
                            Advanced
                        </button>
                        {advancedOpen && (
                            <div className="mt-3 grid gap-3">
                                <Field label="Subagents JSON" hint="array of records">
                                    <textarea
                                        value={draft.subagentsJson}
                                        onChange={(e) => set("subagentsJson", e.target.value)}
                                        rows={4}
                                        aria-label="Subagents JSON"
                                        className={AREA_CLS}
                                    />
                                </Field>
                                <Field label="Permissions JSON" hint="array of records">
                                    <textarea
                                        value={draft.permissionsJson}
                                        onChange={(e) => set("permissionsJson", e.target.value)}
                                        rows={4}
                                        aria-label="Permissions JSON"
                                        className={AREA_CLS}
                                    />
                                </Field>
                            </div>
                        )}
                    </section>

                </div>
            )}

            {/* Action bar — ruled off across the card, the run form's bar. */}
            <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] px-4 py-3">
                <Button variant="ghost" onClick={() => navigate("/workspace/agents")} disabled={saving}>
                    Cancel
                </Button>
                <Button onClick={save} disabled={saving || !loaded} data-testid="agent-save">
                    {saving ? "Saving…" : editing ? "Save changes" : "Create agent"}
                </Button>
            </div>
            </DeskPanel>
        </WorkspaceDesk>
    );
}

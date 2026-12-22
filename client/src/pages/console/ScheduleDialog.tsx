import { useEffect, useMemo, useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { AnalysisService, AgentService, type AgentCardSummary, type CronJobRow, type PayloadSpec } from "@/db";
import EntitySearch, { type EntityPick } from "@/components/search/EntitySearch";
import { ModelLogo, providerDisplayName } from "@/lib/modelLogos";
import { MenuDropdown, DropdownItem } from "@/pages/shared/AnalysisControls";
import AgentIcon from "@/components/shared/AgentIcon";
import { ScheduleFields, draftFromSpec, useScheduleDraft } from "@/components/schedule/ScheduleFields";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FIELD } from "@/lib/fields";
import { toaster } from "@/compat/ui";
import { errorCopy } from "@/lib/utils";

/**
 * Schedule an agent — the run form's cadence, compacted into a popup on the
 * workspace's Schedule drawer: entity across the top, agent / model / budget
 * as one row of fields, the cadence block beneath them, one action. Every
 * field is the dialog's own surface behind --field-line — no fill, no pills.
 * Handed an existing job it becomes the edit form: same fields, prefilled
 * from the job, saving through PATCH instead of POST. Mounted per open, so
 * each visit starts from the job rather than a stale draft.
 */

const LEGEND = "font-app-body text-caption font-medium text-[var(--ink-tertiary)]";

/** A stock or a group, resolved to what the payload needs. */
type Entity = { share: string; shareName: string; source: string };

export function ScheduleDialog({
    open,
    onOpenChange,
    preset,
    presetAgentId,
    job,
    portfolio,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Deep link from a stock/watchlist cell: `?symbol=&source=`. */
    preset?: Partial<Entity>;
    /** Preselect this agent (e.g. from agent detail page). */
    presetAgentId?: string;
    /** The schedule being edited — absent means "new". */
    job?: CronJobRow;
    /** Pin the dialog to one portfolio: the entity row becomes that
     *  portfolio and the payload carries its id in `inputs.portfolio`. */
    portfolio?: { id: string; name: string };
}) {
    /** What this job already runs: the edit form starts from it. */
    const seed = job && job.payload.kind === "agentTurn" ? job.payload : null;
    /** The portfolio this dialog is pinned to — passed in, or recognised
     *  from the job being edited. */
    const port =
        portfolio ??
        (seed?.inputs?.portfolio ? { id: seed.inputs.portfolio, name: seed.share_name || "Portfolio" } : undefined);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [agentId, setAgentId] = useState(seed?.agent_id ?? "");
    const [agentQuery, setAgentQuery] = useState("");
    const [models, setModels] = useState<string[]>([]);
    const [model, setModel] = useState(seed?.model ?? "");
    const [maxSteps, setMaxSteps] = useState(seed?.max_steps ? String(seed.max_steps) : "");
    const [entity, setEntity] = useState<Entity | null>(() =>
        port
            ? { share: `PORTFOLIO-MANAGER:${port.name}`, shareName: port.name, source: "NSE" }
            : seed
            ? { share: seed.symbol, shareName: seed.share_name || seed.symbol, source: seed.source || "SEC" }
            : preset?.share
              ? { share: preset.share, shareName: preset.shareName || preset.share, source: preset.source || "SEC" }
              : null,
    );
    const [pickedGroup, setPickedGroup] = useState<{ key: string; name: string } | null>(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const s = useScheduleDraft(job ? draftFromSpec(job.schedule) : undefined);

    useEffect(() => {
        if (!open) return;
        AgentService.list()
            .then((l) => {
                const list = Array.isArray(l) ? l : [];
                // A portfolio schedule only ever runs a portfolio manager —
                // anything else would be handed a portfolio it can't read.
                setAgents(port ? list.filter((a) => a.type === "portfolio-manager") : list);
                // Prefer the job's own agent, then the preset, then the first.
                const wanted = seed?.agent_id ?? presetAgentId;
                if (wanted && list.some((a) => a.id === wanted)) {
                    setAgentId(wanted);
                } else if (!agentId || !list.some((a) => a.id === agentId)) {
                    setAgentId(list[0]?.id || "");
                }
            })
            .catch(() => {});
        AnalysisService.getAvailableModels()
            .then((d: unknown) => setModels(Array.isArray(d) ? d.map(String) : []))
            .catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, presetAgentId]);

    const agent = useMemo(() => agents.find((a) => a.id === agentId) ?? null, [agents, agentId]);
    const filteredAgents = useMemo(() => {
        const q = agentQuery.trim().toLowerCase();
        if (!q) return agents;
        return agents.filter(
            (a) =>
                a.name.toLowerCase().includes(q) ||
                a.type.toLowerCase().includes(q),
        );
    }, [agents, agentQuery]);
    // Keep selection valid if list changes
    useEffect(() => {
        if (agents.length && agentId && !agents.some((a) => a.id === agentId)) {
            setAgentId(presetAgentId && agents.some((a) => a.id === presetAgentId) ? presetAgentId : agents[0].id);
        } else if (agents.length && !agentId) {
            setAgentId(presetAgentId && agents.some((a) => a.id === presetAgentId) ? presetAgentId : agents[0].id);
        }
    }, [agents, agentId, presetAgentId]);

    const pickEntity = (pick: EntityPick) => {
        if (pick.kind === "group") {
            setPickedGroup({ key: pick.key, name: pick.name });
            setEntity({ share: pick.key, shareName: pick.name, source: "" });
            return;
        }
        if (pick.kind !== "stock") return;
        setPickedGroup(null);
        setEntity({
            share: pick.symbol,
            shareName: pick.name || pick.symbol,
            source: pick.source || "SEC",
        });
    };

    const canSave = (!!entity?.share || !!port) && !busy;

    const save = async () => {
        if (!canSave || !entity) return;
        setBusy(true);
        try {
            const payload: PayloadSpec = {
                kind: "agentTurn",
                symbol: entity.share,
                share_name: port ? port.name : entity.shareName || entity.share,
                source: port ? "NSE" : entity.source || "SEC",
                agent_id: agentId,
                model: model.trim() || undefined,
                max_steps: maxSteps ? Number(maxSteps) : undefined,
                // The portfolio ride is its id — the server loads the
                // holdings itself; nothing about them ships in the payload.
                ...(port ? { inputs: { portfolio: port.id } } : {}),
            };
            if (job) {
                await AnalysisService.updateCronJob(job.id, { schedule: s.spec(), payload });
            } else {
                await AnalysisService.createCronJob({ schedule: s.spec(), payload });
            }
            toaster.create({
                title: job ? "Schedule updated" : "Schedule created",
                description: `${entity.shareName || entity.share} · ${s.label()}`,
                type: "success",
            });
            onOpenChange(false);
        } catch (error) {
            console.error("Schedule error:", error);
            toaster.create({
                title: job ? "Couldn’t save the schedule" : "Couldn’t set the schedule",
                description: errorCopy(error, job ? "The schedule could not be saved." : "The schedule could not be created."),
                type: "error",
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => { if (!o) onOpenChange(false); }}>
            <DialogContent
                showCloseButton={false}
                className="gap-4 p-5 sm:max-w-2xl"
                data-testid="schedule-dialog"
            >
                <DialogTitle className="flex items-center gap-2.5 pr-6 font-app-body text-body-lg font-normal text-[var(--ink-primary)]">
                    <span className="flex size-6 items-center justify-center rounded-[6px] bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)]">
                        <CalendarDays size={14} className="text-[var(--accent-primary)]" aria-hidden />
                    </span>
                    {job ? "Edit schedule" : "Schedule an agent"}
                    <button
                        type="button"
                        aria-label="Close"
                        onClick={() => onOpenChange(false)}
                        className="ml-auto rounded-[6px] p-1 text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                    >
                        <X size={15} aria-hidden />
                    </button>
                </DialogTitle>

                {/* Entity — the picker owns the whole row, its list drops
                    under the bar the same way it does on the run form. */}
                <div className="flex flex-col gap-1.5">
                    <span className={LEGEND}>
                        {port ? "Portfolio" : <>Entity <span className="text-[var(--signal-negative-text)]">*</span></>}
                    </span>
                    {port ? (
                        <>
                            <div
                                data-testid="schedule-portfolio"
                                className="flex h-9 items-center rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-recessed)] px-3 font-app-body text-body text-[var(--ink-primary)]"
                            >
                                <span className="truncate">{port.name}</span>
                            </div>
                            <span className="font-app-body text-caption text-[var(--ink-tertiary)]">
                                This portfolio · its manager reads the holdings
                            </span>
                        </>
                    ) : (
                        <>
                            <EntitySearch
                                open={pickerOpen}
                                onOpenChange={setPickerOpen}
                                onPick={pickEntity}
                                placeholder={entity ? "Change company, sector or industry…" : "Search company, sector, industry…"}
                                showTabs={false}
                                picked={
                                    entity ? (
                                        <span className="truncate font-[family-name:var(--font-body)] text-body text-[var(--ink-primary)]">
                                            {entity.shareName}
                                        </span>
                                    ) : undefined
                                }
                            />
                            {pickedGroup && (
                                <span className="font-app-body text-caption text-[var(--ink-tertiary)]">
                                    {pickedGroup.name} · runs the whole group
                                </span>
                            )}
                        </>
                    )}
                </div>

                {/* Agent + model + budget — what one fire actually runs.
                    Three equal fields, one row, so the form reads top to
                    bottom: entity, then the run's own settings, then when. */}
                <div className="grid gap-3 sm:grid-cols-3">
                    <div className="flex flex-col gap-1.5">
                        <span className={LEGEND}>Agent</span>
                        <div data-testid="schedule-agent">
                            <MenuDropdown
                                value={agent ? agent.name : null}
                                placeholder="Search agents…"
                                search={{ value: agentQuery, onChange: setAgentQuery, placeholder: "Search agents…" }}
                                logo={agent ? <AgentIcon name={agent.name} icon={agent.icon} size={16} /> : undefined}
                            >
                                {(close) => (
                                    <>
                                        {filteredAgents.length ? (
                                            filteredAgents.map((a) => (
                                                <DropdownItem
                                                    key={a.id}
                                                    label={a.name}
                                                    sub={a.type || undefined}
                                                    tag={a.built_in ? "Built-in" : undefined}
                                                    logo={<AgentIcon name={a.name} icon={a.icon} size={16} />}
                                                    selected={a.id === agentId}
                                                    onClick={() => {
                                                        setAgentId(a.id);
                                                        close();
                                                    }}
                                                />
                                            ))
                                        ) : null}
                                        <p className="px-2.5 py-2 font-app-body text-label text-[var(--ink-tertiary)]" role="status">
                                            {filteredAgents.length ? null : <>No agent matches “{agentQuery}”.</>}
                                        </p>
                                    </>
                                )}
                            </MenuDropdown>
                        </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <span className={LEGEND}>Model</span>
                        <div data-testid="schedule-model">
                            <MenuDropdown
                                value={model || null}
                                placeholder="Agent default"
                                logo={model ? <ModelLogo model={model} size={16} /> : undefined}
                            >
                                {(close) => (
                                    <>
                                        {models.map((m) => (
                                            <DropdownItem
                                                key={m}
                                                label={m}
                                                sub={providerDisplayName(m)}
                                                logo={<ModelLogo model={m} size={16} />}
                                                selected={m === model}
                                                onClick={() => {
                                                    setModel(m);
                                                    close();
                                                }}
                                            />
                                        ))}
                                    </>
                                )}
                            </MenuDropdown>
                        </div>
                    </div>

                    {/* Budget — the run form's backstop, one field. */}
                    <div className="flex flex-col gap-1.5">
                        <span className={LEGEND}>Max model rounds</span>
                        <input
                            type="text"
                            inputMode="numeric"
                            value={maxSteps ? Number(maxSteps).toLocaleString("en-US") : ""}
                            onChange={(e) => setMaxSteps(e.target.value.replace(/\D/g, ""))}
                            placeholder="Agent default"
                            aria-label="Max model rounds"
                            data-testid="schedule-max-steps"
                            className={`${FIELD} h-9 w-full font-app-body`}
                        />
                    </div>
                </div>

                {/* Cadence — its own bordered block, so the popup reads as
                    two halves: what runs, and when. */}
                <div className="rounded-[8px] border border-[var(--hairline)] p-3">
                    <ScheduleFields s={s} />
                </div>

                {/* Action bar — status left, the one action right, same
                    proportions as the run form's footer. */}
                <div className="flex items-center justify-between gap-3 border-t border-[var(--hairline)] pt-3">
                    <span id="sched-status" role="status" className="min-w-0 truncate font-app-body text-label text-[var(--ink-tertiary)]">
                        {entity ? `${entity.shareName} · ${s.label()}` : "Pick an entity to schedule"}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                        <Button size="sm" variant="ghost" className="rounded-[8px]" onClick={() => onOpenChange(false)} disabled={busy}>
                            Cancel
                        </Button>
                        <Button
                            size="sm"
                            className="gap-1.5 rounded-[8px] px-4"
                            disabled={!canSave}
                            aria-describedby={entity ? undefined : "sched-status"}
                            onClick={save}
                            data-testid="schedule-save"
                        >
                            {busy ? (
                                job ? "Saving…" : "Scheduling…"
                            ) : (
                                <>
                                    <CalendarDays size={14} aria-hidden /> {job ? "Save changes" : "Create schedule"}
                                </>
                            )}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export default ScheduleDialog;

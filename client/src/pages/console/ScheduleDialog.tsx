import { useEffect, useMemo, useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { AnalysisService, AgentService, type AgentCardSummary } from "@/db";
import EntitySearch, { type EntityPick } from "@/components/search/EntitySearch";
import { ModelLogo, providerDisplayName } from "@/lib/modelLogos";
import { MenuDropdown, DropdownItem } from "@/pages/shared/AnalysisControls";
import AgentIcon from "@/components/shared/AgentIcon";
import { ScheduleFields, useScheduleDraft } from "@/components/schedule/ScheduleFields";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toaster } from "@/compat/ui";
import { errorCopy } from "@/lib/utils";

/**
 * Schedule an agent — the run form's cadence, compacted into a popup on the
 * workspace's Schedule drawer: entity, agent, model on the top half, the
 * cadence block recessed beneath them, one action. Same field chrome as the
 * run form (raised pills), same accent preview the homepage wears.
 */

const LEGEND = "font-app-body text-caption tracking-[0.08em] text-[var(--ink-tertiary)] uppercase";

/** A stock or a group, resolved to what the payload needs. */
type Entity = { share: string; shareName: string; source: string };

export function ScheduleDialog({
    open,
    onOpenChange,
    preset,
    presetAgentId,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Deep link from a stock/watchlist cell: `?symbol=&source=`. */
    preset?: Partial<Entity>;
    /** Preselect this agent (e.g. from agent detail page). */
    presetAgentId?: string;
}) {
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [agentId, setAgentId] = useState("");
    const [agentQuery, setAgentQuery] = useState("");
    const [models, setModels] = useState<string[]>([]);
    const [model, setModel] = useState("");
    const [maxSteps, setMaxSteps] = useState("");
    const [entity, setEntity] = useState<Entity | null>(
        preset?.share ? { share: preset.share, shareName: preset.shareName || preset.share, source: preset.source || "SEC" } : null,
    );
    const [pickedGroup, setPickedGroup] = useState<{ key: string; name: string } | null>(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const s = useScheduleDraft();

    useEffect(() => {
        if (!open) return;
        AgentService.list()
            .then((l) => {
                const list = Array.isArray(l) ? l : [];
                setAgents(list);
                // Prefer preset agent if valid
                if (presetAgentId && list.some((a) => a.id === presetAgentId)) {
                    setAgentId(presetAgentId);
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

    const canSave = !!entity?.share && !busy;

    const save = async () => {
        if (!canSave) return;
        setBusy(true);
        try {
            await AnalysisService.createCronJob({
                schedule: s.spec(),
                payload: {
                    kind: "agentTurn",
                    symbol: entity.share,
                    share_name: entity.shareName || entity.share,
                    source: entity.source || "SEC",
                    agent_id: agentId,
                    model: model.trim() || undefined,
                    max_steps: maxSteps ? Number(maxSteps) : undefined,
                },
            });
            toaster.create({
                title: "Schedule created",
                description: `${entity.shareName || entity.share} · ${s.label()}`,
                type: "success",
            });
            onOpenChange(false);
        } catch (error) {
            console.error("Schedule error:", error);
            toaster.create({
                title: "Couldn’t set the schedule",
                description: errorCopy(error, "The schedule could not be created."),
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
                className="gap-3.5 p-5 sm:max-w-2xl"
                data-testid="schedule-dialog"
            >
                <DialogTitle className="flex items-center gap-2.5 pr-6 font-app-body text-body-lg font-normal text-[var(--ink-primary)]">
                    <span className="flex size-6 items-center justify-center rounded-[6px] bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)]">
                        <CalendarDays size={14} className="text-[var(--accent-primary)]" aria-hidden />
                    </span>
                    Schedule an agent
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
                        Entity <span className="text-[var(--signal-negative-text)]">*</span>
                    </span>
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
                </div>

                {/* Agent + model — the card rides the schedule; the model is
                    optional (empty = the card's own default). */}
                <div className="grid gap-3 sm:grid-cols-2">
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
                </div>

                {/* Cadence — recessed one step so the popup reads as two
                    halves: what runs, and when. */}
                <div className="rounded-[10px] bg-[var(--surface-recessed)] p-3">
                    <ScheduleFields s={s} />
                </div>

                {/* Budget — the run form's backstop, one line. */}
                <div className="grid gap-3 sm:grid-cols-2">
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
                            className="h-8 w-full rounded-full border-0 bg-[var(--surface-raised)] px-3.5 font-app-body text-sm text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]"
                        />
                    </div>
                    <div className="hidden sm:block" />
                </div>

                {/* Action bar — status left, the one action right, same
                    proportions as the run form's footer. */}
                <div className="flex items-center justify-between gap-3 border-t border-[var(--hairline)] pt-3">
                    <span id="sched-status" role="status" className="min-w-0 truncate font-app-body text-label text-[var(--ink-tertiary)]">
                        {entity ? `${entity.shareName} · ${s.label()}` : "Pick an entity to schedule"}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                        <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
                            Cancel
                        </Button>
                        <Button
                            size="sm"
                            className="gap-1.5 px-4"
                            disabled={!canSave}
                            aria-describedby={entity ? undefined : "sched-status"}
                            onClick={save}
                            data-testid="schedule-save"
                        >
                            {busy ? "Scheduling…" : <><CalendarDays size={14} aria-hidden /> Create schedule</>}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export default ScheduleDialog;

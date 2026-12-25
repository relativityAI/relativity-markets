/**
 * PortfolioManager — the portfolio's agent, as a flat control block on the
 * KPI row's far side. The manager is a real agent card of the "Portfolio
 * Manager" type, picked here and persisted on the portfolio
 * (`data.managerAgentId`); Run health check starts its run with this
 * portfolio as the type's required input (no objective — the server appends
 * the portfolio's full context), Schedule opens the shared ScheduleDialog
 * pinned to this portfolio, and Chat opens the drawer (PortfolioChat),
 * which runs the same manager over a typed question and its prior turns.
 *
 * Layout: the pick (title over a large agent name) and Chat fill the top
 * row; under them the two long labels — Run / Schedule health check — get
 * a line each. Run opens its own popup (model, rounds, toolbox, Start) the
 * way Schedule opens its form, so the block stays two rows wide and every
 * box in a row matches.
 */

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { CalendarClock, MessageSquare, Trash2, UserRoundStethoscope } from "lucide-react";
import {
  AgentService,
  AnalysisService,
  type AgentCardSummary,
  type CronJobRow,
} from "@/db";
import { toaster } from "@/compat/ui";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AgentSelect, ModelSelect, type RunConfig } from "./picks";
import PortfolioChat from "./PortfolioChat";
import ScheduleDialog from "@/pages/console/ScheduleDialog";
import { managerSymbol } from "./tabs";
import type { PortfolioRow } from "@/lib/portfolio/types";

/** Round budgets the config offers — absent = the server's own default. */
const ROUND_OPTIONS = ["100", "250", "500", "1000"];

export default function PortfolioManager({
  active,
  save,
  label = "Portfolio assistant",
}: {
  active: PortfolioRow;
  save: (data: PortfolioRow["data"]) => Promise<void>;
  /** What this desk calls the row — the template's own title. */
  label?: string;
}) {
  const navigate = useNavigate();
  /** Cards of the Portfolio Manager type; null until GET /agents answers. */
  const [cards, setCards] = useState<AgentCardSummary[] | null>(null);
  /** This portfolio's schedule, if any — matched on its inputs.portfolio. */
  const [job, setJob] = useState<CronJobRow | null>(null);
  /** A health check is in flight. */
  const [busy, setBusy] = useState(false);
  const [schedBusy, setSchedBusy] = useState(false);
  /** The shared schedule popup, pinned to this portfolio. */
  const [schedOpen, setSchedOpen] = useState(false);
  /** The chat drawer — opened from the Chat button in the row. */
  const [chatOpen, setChatOpen] = useState(false);
  /** The model / rounds / toolbox popup. */
  const [cfgOpen, setCfgOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    AgentService.list()
      .then((all) => {
        if (alive) setCards((Array.isArray(all) ? all : []).filter((a) => a.type === "portfolio-manager"));
      })
      .catch(() => {
        if (alive) setCards([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  // The schedule is re-read whenever the popup closes, so a save made
  // inside the dialog shows up as this portfolio's current cadence.
  useEffect(() => {
    if (schedOpen) return;
    let alive = true;
    AnalysisService.listCronJobs()
      .then((jobs) => {
        if (!alive) return;
        setJob(jobs.find((j) => j.payload.kind === "agentTurn" && j.payload.inputs?.portfolio === active.id) ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active.id, schedOpen]);

  const manager = useMemo(() => {
    if (!cards?.length) return null;
    // Saved pick → the card literally named for the job → first listed.
    return (
      cards.find((c) => c.id === active.data.managerAgentId) ??
      cards.find((c) => c.id === "portfolio-review-agent") ??
      cards[0]
    );
  }, [cards, active.data.managerAgentId]);

  const pickManager = async (id: string) => {
    try {
      await save({ ...active.data, managerAgentId: id });
    } catch (e) {
      toaster.create({ title: "Couldn't save the manager", description: e instanceof Error ? e.message : undefined, type: "error" });
    }
  };

  /** The LLM the manager runs on — same field the chat composer writes. */
  const model = active.data.managerModel ?? "";
  const pickModel = async (id: string) => {
    try {
      await save({ ...active.data, managerModel: id });
    } catch (e) {
      toaster.create({ title: "Couldn't save the model", description: e instanceof Error ? e.message : undefined, type: "error" });
    }
  };

  /** The run's knobs — model rounds and the yfinance toolbox. */
  const runCfg = active.data.managerConfig ?? {};
  const pickConfig = async (patch: RunConfig) => {
    try {
      await save({ ...active.data, managerConfig: { ...runCfg, ...patch } });
    } catch (e) {
      toaster.create({ title: "Couldn't save the config", description: e instanceof Error ? e.message : undefined, type: "error" });
    }
  };

  /** The one analysis: the whole portfolio, health-first. */
  const start = async () => {
    if (busy || !manager) return;
    setBusy(true);
    try {
      const res = await AnalysisService.runAnalysis({
        symbol: managerSymbol(active.name),
        source: "NSE",
        share_name: active.name,
        agent_id: manager.id,
        model: model || undefined,
        max_steps: runCfg.maxSteps || undefined,
        yahoo_enabled: runCfg.yahoo,
        inputs: { portfolio: active.id },
      });
      toaster.create({ title: "Health check started", description: active.name, type: "success" });
      navigate(`/research/${res.id}`);
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      toaster.create({
        title: "Couldn't start the health check",
        description: err?.response?.data?.error || err?.message,
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const removeSchedule = async () => {
    if (!job || schedBusy) return;
    setSchedBusy(true);
    try {
      await AnalysisService.deleteCronJob(job.id);
      setJob(null);
      toaster.create({ title: "Schedule removed", type: "info" });
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      toaster.create({
        title: "Couldn't remove the schedule",
        description: err?.response?.data?.error || err?.message,
        type: "error",
      });
    } finally {
      setSchedBusy(false);
    }
  };

  return (
    <section className="pf-agent" aria-label={label}>
      {/* Row one — the pick (title over the agent's name) and Chat, both
          filling the row so their edges line up. */}
      <div className="pf-agent-row pf-agent-row-lead">
        {manager && (
          <AgentSelect
            cards={cards!}
            value={manager.id}
            onChange={(id) => void pickManager(id)}
            title={label}
            size="lg"
            ariaLabel={`Change portfolio manager (currently ${manager.name})`}
          />
        )}

        <button type="button" className="pf-btn pf-btn-chat" onClick={() => setChatOpen(true)} aria-label="Chat with the portfolio manager">
          <MessageSquare size={17} aria-hidden="true" />
          Chat
        </button>
      </div>

      {/* Row two — the run's own controls: both long labels get a line
          each, and Run opens its own popup the way Schedule opens its
          form, so nothing has to be picked before the row is usable. */}
      <div className="pf-agent-row" aria-busy={busy}>
        <button
          type="button"
          className="pf-btn primary pf-btn-2line"
          aria-label="Run a health check"
          disabled={!manager}
          onClick={() => setCfgOpen(true)}
        >
          <UserRoundStethoscope size={26} aria-hidden="true" />
          <span>
            Run
            <br />
            health check
          </span>
        </button>

        <button
          type="button"
          className="pf-btn pf-btn-2line"
          aria-label="Schedule portfolio runs"
          disabled={schedBusy || !manager}
          onClick={() => setSchedOpen(true)}
        >
          <CalendarClock size={26} aria-hidden="true" />
          <span>
            Schedule
            <br />
            health check
          </span>
        </button>

        {job && (
          <button
            type="button"
            className="pf-btn pf-btn-icon"
            aria-label="Remove this portfolio's schedule"
            disabled={schedBusy}
            onClick={() => void removeSchedule()}
          >
            <Trash2 size={17} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* The run's own popup — model, rounds, toolbox, then Start. */}
      <HealthConfigDialog
        open={cfgOpen}
        onOpenChange={setCfgOpen}
        model={model}
        config={runCfg}
        onModel={(id) => void pickModel(id)}
        onConfig={(p) => void pickConfig(p)}
        onStart={() => void start()}
        busy={busy}
      />

      {/* The shared schedule popup — same form the Schedule drawer uses,
          pinned to this portfolio and its manager. Mounted per open. */}
      {schedOpen && manager && (
        <ScheduleDialog
          open
          onOpenChange={setSchedOpen}
          job={job ?? undefined}
          presetAgentId={manager.id}
          portfolio={{ id: active.id, name: active.name }}
        />
      )}

      {/* The chat side panel — same active row and save as this one; it
          starts its own runs and persists nothing but its agent/model pick. */}
      <PortfolioChat open={chatOpen} onOpenChange={setChatOpen} active={active} save={save} />
    </section>
  );
}

/**
 * Run health check — the run's own popup, opened from the button the way
 * Schedule opens its form: model, rounds and toolbox on one card, then
 * Start. Every change writes straight back to the portfolio row, so a
 * rerun reproduces exactly this.
 */
function HealthConfigDialog({
  open,
  onOpenChange,
  model,
  config,
  onModel,
  onConfig,
  onStart,
  busy,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** "" = the server's default model. */
  model: string;
  config: RunConfig;
  onModel: (id: string) => void;
  onConfig: (patch: RunConfig) => void;
  onStart: () => void;
  /** A run is being started right now. */
  busy: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px] pf-dialog" data-testid="health-run-dialog">
        <DialogHeader>
          <DialogTitle>Run health check</DialogTitle>
          <DialogDescription>Model and budget for this run — the assistant gets the whole book as context.</DialogDescription>
        </DialogHeader>

        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "grid", gap: 6 }}>
            <span className="pf-kicker">Model</span>
            <ModelSelect
              value={model}
              onChange={onModel}
              align="start"
              ariaLabel={`Health check model (currently ${model || "default"})`}
            />
          </div>

          <label style={{ display: "grid", gap: 6 }}>
            <span className="pf-kicker">Max model rounds</span>
            <select
              className="pf-select"
              value={String(config.maxSteps ?? "")}
              onChange={(e) => onConfig({ maxSteps: e.target.value ? Number(e.target.value) : undefined })}
            >
              <option value="">Default</option>
              {ROUND_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {Number(r).toLocaleString("en-US")}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: "flex", gap: 9, alignItems: "center", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={config.yahoo !== false}
              onChange={(e) => onConfig({ yahoo: e.target.checked })}
            />
            <span style={{ display: "grid", gap: 2 }}>
              <span>yfinance data tools</span>
              <span className="pf-kicker">Quotes, charts and screeners for the run</span>
            </span>
          </label>
        </div>

        <DialogFooter>
          <button type="button" className="pf-btn" onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="pf-btn primary"
            data-testid="health-run-start"
            disabled={busy}
            onClick={onStart}
          >
            {busy ? "Starting…" : "Start health check"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

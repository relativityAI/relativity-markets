/**
 * PortfolioManager — the portfolio's agent, as a flat control row in the
 * page's top right, styled like the Reports/+Add buttons beside it. The
 * manager is a real agent card of the "Portfolio Manager" type, picked here
 * and persisted on the portfolio (`data.managerAgentId`); Health Check
 * starts its run with this portfolio as the type's required input (no
 * objective — the server appends the portfolio's full context), Schedule
 * opens the shared ScheduleDialog pinned to this portfolio, and the Chat
 * button opens the chat drawer (PortfolioChat), which runs the same manager
 * over a typed question and its prior turns.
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
import { AgentSelect, ModelSelect } from "./picks";
import PortfolioChat from "./PortfolioChat";
import ScheduleDialog from "@/pages/console/ScheduleDialog";
import { managerSymbol } from "./tabs";
import type { PortfolioRow } from "@/lib/portfolio/types";

export default function PortfolioManager({
  active,
  save,
}: {
  active: PortfolioRow;
  save: (data: PortfolioRow["data"]) => Promise<void>;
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
    <section className="pf-agent" aria-labelledby="pf-agent-title">
      <div className="pf-agent-id">
        <span className="pf-agent-label" id="pf-agent-title">
          Portfolio Manager
        </span>
      </div>

      <div className="pf-agent-picks">
        {manager && (
          <AgentSelect
            cards={cards!}
            value={manager.id}
            onChange={(id) => void pickManager(id)}
            ariaLabel={`Change portfolio manager (currently ${manager.name})`}
          />
        )}

        {manager && <ModelSelect value={model} onChange={(id) => void pickModel(id)} ariaLabel="Change the manager's model" />}
      </div>

      <div className="pf-agent-row" aria-busy={busy}>
        <button
          type="button"
          className="pf-btn primary"
          aria-label="Run a health check"
          disabled={busy || !manager}
          onClick={() => void start()}
        >
          <UserRoundStethoscope size={13} aria-hidden="true" />
          {busy ? "Starting…" : "Health Check"}
        </button>

        <button
          type="button"
          className="pf-btn"
          aria-label="Schedule portfolio runs"
          disabled={schedBusy || !manager}
          onClick={() => setSchedOpen(true)}
        >
          <CalendarClock size={13} aria-hidden="true" />
          Schedule
        </button>

        {job && (
          <button
            type="button"
            className="pf-btn"
            aria-label="Remove this portfolio's schedule"
            disabled={schedBusy}
            onClick={() => void removeSchedule()}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="pf-btn"
          onClick={() => setChatOpen(true)}
          aria-label="Chat with the portfolio manager"
        >
          <MessageSquare size={13} aria-hidden="true" />
          Chat
        </button>
      </div>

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

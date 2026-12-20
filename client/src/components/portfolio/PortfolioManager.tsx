/**
 * PortfolioManager — the portfolio's agent, as a flat control row in the
 * page's top right, styled like the Reports/+Add buttons beside it. The
 * manager is a real agent card of the "Portfolio Manager"
 * type, picked here and persisted on the portfolio (`data.managerAgentId`);
 * the Analyse menu starts its run with this portfolio as the type's
 * required input, the Schedule menu sets a daily/weekly/monthly cadence,
 * and the Chat button opens the Analyst drawer (PortfolioChat), which runs
 * the same manager over a typed question and its prior turns.
 * The server appends the portfolio's full context to the prompt.
 */

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { CalendarClock, Check, ChevronDown, MessageSquare, Sparkles } from "lucide-react";
import {
  AgentService,
  AnalysisService,
  scheduleLabel,
  type AgentCardSummary,
  type CronJobRow,
  type PayloadSpec,
} from "@/db";
import { toaster } from "@/compat/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import AgentIcon from "@/components/shared/AgentIcon";
import PortfolioChat from "./PortfolioChat";
import { managerSymbol } from "./tabs";
import type { PortfolioRow } from "@/lib/portfolio/types";

/** The manager's menu — each option rides as the run's `objective`. */
const ANALYSES = [
  { value: "Overall health", title: "Analyse overall health" },
  { value: "Allocation & concentration", title: "Allocation & concentration" },
  { value: "Risk & drawdown", title: "Risk & drawdown" },
  { value: "Performance vs benchmark", title: "Performance vs benchmark" },
] as const;

/** The schedule cadences — 9:00 AM, Monday for weekly, the 1st for monthly. */
const CADENCES = [
  { label: "Daily", expression: "0 9 * * *" },
  { label: "Weekly", expression: "0 9 * * 1" },
  { label: "Monthly", expression: "0 9 1 * *" },
] as const;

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
  const [busy, setBusy] = useState<string | null>(null);
  const [schedBusy, setSchedBusy] = useState(false);
  /** The Analyst chat drawer — opened from the Chat button in the row. */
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
    AnalysisService.listCronJobs()
      .then((jobs) => {
        if (!alive) return;
        setJob(jobs.find((j) => j.payload.kind === "agentTurn" && j.payload.inputs?.portfolio === active.id) ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active.id]);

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

  const start = async (objective: string) => {
    if (busy || !manager) return;
    setBusy(objective);
    try {
      const res = await AnalysisService.runAnalysis({
        symbol: managerSymbol(active.name),
        source: "NSE",
        share_name: active.name,
        agent_id: manager.id,
        inputs: { portfolio: active.id, objective },
      });
      toaster.create({ title: "Analysis started", description: `${objective} · ${active.name}`, type: "success" });
      navigate(`/research/${res.id}`);
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      toaster.create({
        title: "Couldn't start the analysis",
        description: err?.response?.data?.error || err?.message,
        type: "error",
      });
    } finally {
      setBusy(null);
    }
  };

  const setSchedule = async (expression: string | null) => {
    if (schedBusy || !manager) return;
    setSchedBusy(true);
    try {
      if (expression === null) {
        if (job) {
          await AnalysisService.deleteCronJob(job.id);
          setJob(null);
          toaster.create({ title: "Schedule removed", type: "info" });
        }
        return;
      }
      const schedule = { kind: "cron" as const, expression };
      if (job) {
        const updated = await AnalysisService.updateCronJob(job.id, { schedule });
        setJob(updated);
        toaster.create({ title: "Schedule updated", description: scheduleLabel(updated.schedule), type: "success" });
      } else {
        const payload: PayloadSpec = {
          kind: "agentTurn",
          symbol: managerSymbol(active.name),
          share_name: active.name,
          source: "NSE",
          agent_id: manager.id,
          inputs: { portfolio: active.id, objective: "Overall health" },
        };
        const created = await AnalysisService.createCronJob({ schedule, payload });
        setJob(created);
        toaster.create({ title: "Schedule created", description: scheduleLabel(created.schedule), type: "success" });
      }
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      toaster.create({
        title: "Couldn't set the schedule",
        description: err?.response?.data?.error || err?.message,
        type: "error",
      });
    } finally {
      setSchedBusy(false);
    }
  };

  const jobExpression = job?.schedule.kind === "cron" ? job.schedule.expression : null;
  const currentCadence = jobExpression ? CADENCES.find((c) => c.expression === jobExpression) : undefined;

  return (
    <section className="pf-agent" aria-labelledby="pf-agent-title">
      <div className="pf-agent-id">
        <span className="pf-agent-label" id="pf-agent-title">
          Portfolio Manager
        </span>
      </div>

      <div className="pf-agent-row" aria-busy={busy != null}>
        {manager && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="pf-btn pf-agent-pick"
                aria-label={`Change portfolio manager (currently ${manager.name})`}
              >
                <AgentIcon name={manager.name} icon={manager.icon} size={16} />
                {manager.name}
                <ChevronDown size={12} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Portfolio managers</DropdownMenuLabel>
              {cards!.map((c) => (
                <DropdownMenuItem key={c.id} onSelect={() => pickManager(c.id)}>
                  <AgentIcon name={c.name} icon={c.icon} size={16} />
                  {c.name}
                  {c.id === manager.id && <Check size={14} aria-label="Active" style={{ marginLeft: "auto" }} />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="pf-btn primary"
              aria-label="Start an analysis"
              disabled={busy != null || !manager}
            >
              <Sparkles size={13} aria-hidden="true" />
              {busy ? "Starting…" : "Analyse"}
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {ANALYSES.map((a) => (
              <DropdownMenuItem key={a.value} onSelect={() => start(a.value)}>
                {busy === a.value ? "Starting…" : a.title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="pf-btn"
              aria-label="Schedule portfolio runs"
              disabled={schedBusy || !manager}
            >
              <CalendarClock size={13} aria-hidden="true" />
              Schedule <ChevronDown size={12} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {CADENCES.map((c) => (
              <DropdownMenuItem key={c.label} onSelect={() => setSchedule(c.expression)}>
                {c.label}
                {currentCadence?.expression === c.expression && (
                  <Check size={14} aria-label="Current" style={{ marginLeft: "auto" }} />
                )}
              </DropdownMenuItem>
            ))}
            {job && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setSchedule(null)}>Remove schedule</DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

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

      {/* The Analyst side panel — same active row and save as this one; it
          starts its own runs and persists nothing to the portfolio. */}
      <PortfolioChat open={chatOpen} onOpenChange={setChatOpen} active={active} save={save} />
    </section>
  );
}

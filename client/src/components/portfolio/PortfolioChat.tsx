/**
 * PortfolioChat — "Chat with your portfolio manager": an Analyst-style side
 * panel beside the portfolio. Every send is a real portfolio-manager run
 * (`AnalysisService.runAnalysis`) — the typed question rides as the run's
 * `objective`, the prior turns as `history` — and the reply is that run's
 * report, polled every 3s (the result page's cadence) and rendered as
 * markdown. Nothing persists to the portfolio: runs are their own rows.
 */

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { Link } from "react-router";
import { Send, X } from "lucide-react";
import { AgentService, AnalysisService, type AgentCardSummary } from "@/db";
import { toaster } from "@/compat/ui";
import { Loading } from "./ui";
import { ReportMarkdown } from "@/components/report/ReportMarkdown";
import { managerSymbol } from "./tabs";
import type { PortfolioRow } from "@/lib/portfolio/types";

/** One thread line: a question, or the analyst's answer (report markdown). */
interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** The run this answer rides — every reply with one links to its page. */
  runId?: string;
  /** pending = the run is in flight; error = it failed (the text says so). */
  state?: "pending" | "replied" | "error";
  /** `text` is the run's report markdown — render it through ReportMarkdown. */
  markdown?: boolean;
}

/** Statuses a run is still working under — poll again in 3s. */
const LIVE = new Set(["pending", "queued", "running", "processing"]);
/** Statuses that mean the run is over and never produced an answer. */
const DEAD = new Set(["error", "failed", "budget_exhausted", "canceled", "cancelled"]);

const HISTORY_TURNS = 8;
const HISTORY_LIMIT = 8000;

/**
 * The prior thread as the server's `history` field: turns as
 * `User: …\nAssistant: …`, newest-last, joined by blank lines. Newest first
 * so the budget keeps the recent context; a reply still in flight (or a
 * failed run) contributes its question only — never invented answer text.
 */
export function buildHistory(messages: ChatMessage[]): string {
  const turns: { user: string; assistant?: string }[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const next = messages[i + 1];
    const answer =
      next && next.role === "assistant" && next.state === "replied" && next.text ? next.text : undefined;
    turns.push({ user: m.text, assistant: answer });
  }
  const blocks: string[] = [];
  let size = 0;
  for (let i = turns.length - 1; i >= 0 && blocks.length < HISTORY_TURNS; i--) {
    const t = turns[i];
    const block = t.assistant ? `User: ${t.user}\nAssistant: ${t.assistant}` : `User: ${t.user}`;
    const sep = blocks.length ? 2 : 0;
    if (size + sep + block.length > HISTORY_LIMIT) {
      // One oversized newest turn still goes through, cut to the budget —
      // the server truncates at 8 KB either way.
      if (!blocks.length) blocks.push(block.slice(0, HISTORY_LIMIT));
      break;
    }
    blocks.unshift(block);
    size += sep + block.length;
  }
  return blocks.join("\n\n");
}

/** The run's report file — a string on old rows, {markdown} on new ones. */
function reportMarkdown(run: { report?: unknown } | null | undefined): string | null {
  const r = run?.report;
  if (typeof r === "string") return r;
  if (r && typeof r === "object" && typeof (r as { markdown?: unknown }).markdown === "string") {
    return (r as { markdown: string }).markdown;
  }
  return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

let seq = 0;
const nextId = () => `chat-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** One thread line — user right on ink, analyst left on surface. */
function Message({ m }: { m: ChatMessage }) {
  return (
    <div className={`pf-chat-msg ${m.role}`}>
      <div className="pf-chat-bubble">
        {m.role === "user" ? (
          <p className="pf-chat-text">{m.text}</p>
        ) : m.state === "pending" ? (
          <Loading label="Analyst is thinking…" />
        ) : m.markdown && m.state === "replied" ? (
          <div className="pf-chat-report">
            <ReportMarkdown markdown={m.text} />
          </div>
        ) : (
          <p className={`pf-chat-text${m.state === "error" ? " err" : ""}`}>{m.text}</p>
        )}
        {/* Every finished reply links to its run — the chat never hides the source. */}
        {m.runId && (
          <Link className="pf-chat-open" to={`/research/${encodeURIComponent(m.runId)}`}>
            Open full report →
          </Link>
        )}
      </div>
    </div>
  );
}

export default function PortfolioChat({
  open,
  onOpenChange,
  active,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  active: PortfolioRow;
  /** Same shape PortfolioManager takes — the chat persists nothing, so it stays unused. */
  save: (data: PortfolioRow["data"]) => Promise<void>;
}) {
  /** Cards of the Portfolio Manager type; null until GET /agents answers. */
  const [cards, setCards] = useState<AgentCardSummary[] | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  /** A run is in flight — the composer waits on its answer. */
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** Flips false on unmount so an in-flight poll stops updating state. */
  const mountedRef = useRef(true);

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Same pick the manager row uses: saved card → the named one → first listed.
  const manager = useMemo(() => {
    if (!cards?.length) return null;
    return (
      cards.find((c) => c.id === active.data.managerAgentId) ??
      cards.find((c) => c.id === "portfolio-review-agent") ??
      cards[0]
    );
  }, [cards, active.data.managerAgentId]);

  /** Open: focus the field. Escape closes — the panel stays mounted so an
   *  in-flight run keeps polling and its answer lands in the thread. */
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  /** Keep the newest line in view as the thread grows. */
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  /** Poll the run every 3s — the result page's cadence — until it settles:
   *  report markdown in, or the honest failure line (with its cause). */
  const pollRun = async (runId: string, msgId: string) => {
    let misses = 0;
    while (mountedRef.current) {
      await sleep(3000);
      if (!mountedRef.current) return;
      let run: { status?: string; report?: unknown; error?: unknown } | null = null;
      try {
        run = await AnalysisService.readAnalysis(runId);
        misses = 0;
      } catch {
        // A dropped read is not a dead run — a few retries before saying so.
        if (++misses >= 3) {
          setMessages((prev) =>
            prev.map((m): ChatMessage =>
              m.id === msgId
                ? { ...m, state: "error", text: "Couldn't read the run — open the full report to check on it." }
                : m,
            ),
          );
          return;
        }
        continue;
      }
      const status = String(run?.status || "").toLowerCase();
      if (LIVE.has(status)) continue;
      const cause = String(run?.error || "").trim();
      if (DEAD.has(status)) {
        setMessages((prev) =>
          prev.map((m): ChatMessage =>
            m.id === msgId
              ? {
                  ...m,
                  state: "error",
                  text:
                    cause ||
                    (status === "canceled" || status === "cancelled"
                      ? "The run was stopped before it could answer."
                      : "The run failed before it could answer."),
                }
              : m,
          ),
        );
        return;
      }
      const md = reportMarkdown(run);
      if (md) {
        setMessages((prev) =>
          prev.map((m): ChatMessage =>
            m.id === msgId ? { ...m, state: "replied", markdown: true, text: md } : m,
          ),
        );
        return;
      }
      setMessages((prev) =>
        prev.map((m): ChatMessage =>
          m.id === msgId
            ? { ...m, state: "error", text: cause || "The run finished without a report." }
            : m,
        ),
      );
      return;
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (busy || !text) return;
    if (!manager) {
      toaster.create({
        title: "No portfolio manager",
        description: "Pick a Portfolio Manager agent in the row first.",
        type: "error",
      });
      return;
    }
    // History covers the turns before this one — the question itself rides as `objective`.
    const history = buildHistory(messages);
    const replyId = nextId();
    setMessages((prev) => [
      ...prev,
      { id: nextId(), role: "user", text },
      { id: replyId, role: "assistant", text: "", state: "pending" },
    ]);
    setDraft("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    setBusy(true);
    try {
      // The manager row's Analyse call, verbatim — same symbol, source and inputs.
      const res = await AnalysisService.runAnalysis({
        symbol: managerSymbol(active.name),
        source: "NSE",
        share_name: active.name,
        agent_id: manager.id,
        inputs: { portfolio: active.id, objective: text },
        history,
      });
      const runId = res?.id;
      if (!runId) throw new Error("The run didn't come back with an id");
      setMessages((prev) => prev.map((m): ChatMessage => (m.id === replyId ? { ...m, runId } : m)));
      await pollRun(runId, replyId);
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      const detail = err?.response?.data?.error || err?.message || "The run couldn't be started.";
      // Only the still-waiting placeholder becomes the error line — a reply
      // that already landed keeps its report.
      setMessages((prev) =>
        prev.map((m): ChatMessage =>
          m.id === replyId && m.state === "pending"
            ? { ...m, state: "error", text: `Couldn't start the analysis — ${detail}` }
            : m,
        ),
      );
      toaster.create({ title: "Couldn't start the analysis", description: detail, type: "error" });
    } finally {
      setBusy(false);
    }
  };

  /** Grow the field 1→3 rows; Enter sends, Shift+Enter starts a new line. */
  const onDraftChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 72)}px`;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <>
      {open && (
        <div className="pf-chat-backdrop" aria-hidden="true" onClick={() => onOpenChange(false)} />
      )}
      <div className={`pf-chat${open ? " open" : ""}`} role="dialog" aria-modal="false" aria-label="Portfolio chat">
        <header className="pf-chat-head">
          <div className="pf-chat-id">
            <h2 className="pf-chat-title">Analyst</h2>
            <p className="pf-chat-sub">{active.name}</p>
          </div>
          <button
            type="button"
            className="pf-chat-close"
            aria-label="Close the chat"
            onClick={() => onOpenChange(false)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="pf-chat-list" ref={listRef} role="log" aria-live="polite" aria-relevant="additions text">
          {messages.length === 0 ? (
            <p className="pf-chat-empty">Ask anything about this portfolio — allocation, risk, what to rebalance.</p>
          ) : (
            messages.map((m) => <Message key={m.id} m={m} />)
          )}
        </div>

        <div className="pf-chat-composer">
          <div className="pf-chat-form">
            <textarea
              ref={inputRef}
              className="pf-chat-input"
              rows={1}
              value={draft}
              placeholder="Ask the analyst…"
              aria-label="Message the portfolio analyst"
              disabled={busy}
              onChange={onDraftChange}
              onKeyDown={onKeyDown}
            />
            <button
              type="button"
              className="pf-btn primary pf-chat-send"
              disabled={busy || !draft.trim() || !manager}
              onClick={() => void send()}
            >
              <Send size={13} aria-hidden="true" />
              Send
            </button>
          </div>
          <p className="pf-chat-hint">Enter sends · Shift+Enter a new line</p>
        </div>
      </div>
    </>
  );
}

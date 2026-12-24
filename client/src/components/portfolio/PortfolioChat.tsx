/**
 * PortfolioChat — the portfolio manager's chat: a side panel beside the
 * portfolio, saved as sessions (`chat_sessions` / `chat_messages` — never
 * `analysis_runs`: a conversation is not a research report).
 *
 * Every send is one background chat turn (`runChatTurn` on the server): the
 * same agent card, toolbox and trace as a research run, in the engine's chat
 * mode — so the panel renders the run page's OWN activity feed (warming-up
 * loader, reasoning rows, tool calls, elapsed timer) above the reply, while
 * the answer lands as markdown. The thread is polled every 2s while a turn is
 * live, the same way the result page polls a run.
 *
 * The agent and model picks are the portfolio's (`data.managerAgentId` /
 * `data.managerModel`) and ride every message; the panel persists nothing
 * else to the portfolio. The header carries the two thread controls out in
 * the open — New chat, and History for the saved sessions.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { Check, ChevronDown, History, Plus, Send, Trash2, X } from "lucide-react";
import {
  AgentService,
  ChatService,
  type AgentCardSummary,
  type ChatMessage,
  type ChatSession,
} from "@/db";
import { toaster } from "@/compat/ui";
import { ReportMarkdown } from "@/components/report/ReportMarkdown";
import AgentIcon from "@/components/shared/AgentIcon";
import AgentActivity from "@/components/shared/AgentActivity";
import PortfolioAvatar from "@/components/shared/PortfolioAvatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AgentSelect, ModelSelect } from "./picks";
import type { TraceEvent } from "@/lib/traceTypes";
import type { PortfolioRow } from "@/lib/portfolio/types";

/** Session refresh cadence while a turn is live — the result page's 3s, minus
 *  a beat: a chat turn's trace is short and the loader should feel live. */
const POLL_MS = 2000;

/** Trace events the activity feed draws. phase/budget/usage are meter
 *  inputs — with the identity column hidden nothing here reads them, and
 *  passing them would render the "no activity" placeholder on a turn that
 *  only produced them. */
const FEED_EVENTS = new Set<TraceEvent["type"]>(["thought", "tool_call", "tool_result", "decision", "log"]);

/** One thread line: a question, or the agent's answer with its steps. */
function Message({ m }: { m: ChatMessage }) {
  if (m.role === "user") {
    return (
      <div className="pf-chat-msg user">
        <div className="pf-chat-bubble">
          <p className="pf-chat-text">{m.text}</p>
        </div>
      </div>
    );
  }

  const live = m.status === "pending" || m.status === "running";
  const trace = (Array.isArray(m.trace) ? m.trace : []).filter((e) => FEED_EVENTS.has(e.type));
  // The run page's feed: the warming-up loader while the turn has produced
  // nothing yet, then the reasoning/tool rows as they land.
  const showSteps = live || trace.length > 0;

  return (
    <div className="pf-chat-msg assistant">
      <div className="pf-chat-bubble">
        {showSteps && (
          <div className="pf-chat-steps">
            <AgentActivity
              events={trace}
              active={live}
              startedAt={Date.parse(m.created_at)}
              showIdentity={false}
              maxHeight={200}
            />
          </div>
        )}
        {m.status === "error" ? (
          <p className="pf-chat-text err">{m.error || m.text || "The agent couldn't answer that."}</p>
        ) : (
          m.text && (
            <div className="pf-chat-report">
              <ReportMarkdown markdown={m.text} />
            </div>
          )
        )}
      </div>
    </div>
  );
}

export default function PortfolioChat({
  open,
  onOpenChange,
  active,
  save,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  active: PortfolioRow;
  /** Same shape PortfolioManager takes — the chat persists only its agent/model pick. */
  save: (data: PortfolioRow["data"]) => Promise<void>;
}) {
  /** Cards of the Portfolio Manager type; null until GET /agents answers. */
  const [cards, setCards] = useState<AgentCardSummary[] | null>(null);
  /** Saved threads for this portfolio, newest first; null until loaded. */
  const [sessions, setSessions] = useState<ChatSession[] | null>(null);
  /** The open thread — null = a fresh, unsaved conversation. */
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** Flips false on unmount so an in-flight poll stops updating state. */
  const mountedRef = useRef(true);
  /** Which portfolio's sessions are already in state (one fetch per portfolio). */
  const loadedFor = useRef<string | null>(null);

  // A different portfolio means a different thread: adjust during render
  // (React's prop-change pattern) so the effects below never see the old
  // portfolio's session id or messages.
  const [threadFor, setThreadFor] = useState(active.id);
  if (threadFor !== active.id) {
    setThreadFor(active.id);
    setSessionId(null);
    setMessages([]);
  }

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

  /** Swap threads: clear the panel, then load the chosen session's messages. */
  const openSession = useCallback(async (id: string | null) => {
    setSessionId(id);
    setMessages([]);
    if (!id) return;
    try {
      const data = await ChatService.getSession(id);
      if (mountedRef.current) setMessages(data.messages);
    } catch {
      // An unreadable thread shows as empty — the next send starts a fresh one.
    }
  }, []);

  /** Open: focus the field and open the newest saved thread. Escape closes —
   *  the panel stays mounted so a live turn keeps polling and its steps land. */
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open || loadedFor.current === active.id) return;
    let alive = true;
    ChatService.listSessions(active.id)
      .then(async (list) => {
        if (!alive) return;
        loadedFor.current = active.id;
        setSessions(list);
        if (list[0]) await openSession(list[0].id);
      })
      .catch(() => {
        if (alive) {
          loadedFor.current = active.id;
          setSessions([]);
        }
      });
    return () => {
      alive = false;
    };
  }, [open, active.id, openSession]);

  /** Keep the newest line in view as the thread grows. */
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const live = useMemo(
    () => messages.some((m) => m.role === "assistant" && (m.status === "pending" || m.status === "running")),
    [messages],
  );

  /** While a turn is in flight, re-read the session — its status and trace
   *  are what the feed renders. Stops the moment the turn settles. */
  useEffect(() => {
    if (!open || !sessionId || !live) return;
    const tick = window.setInterval(() => {
      ChatService.getSession(sessionId)
        .then((data) => {
          if (mountedRef.current) setMessages(data.messages);
        })
        .catch(() => {
          // A dropped read is not a dead turn — the next tick retries.
        });
    }, POLL_MS);
    return () => window.clearInterval(tick);
  }, [open, sessionId, live]);

  // Same pick the manager row uses: saved card → the named one → first listed.
  const manager = useMemo(() => {
    if (!cards?.length) return null;
    return (
      cards.find((c) => c.id === active.data.managerAgentId) ??
      cards.find((c) => c.id === "portfolio-review-agent") ??
      cards[0]
    );
  }, [cards, active.data.managerAgentId]);

  /** Persist a pick to the portfolio row; a failed save rolls back there,
   *  so all this adds is the honest toast instead of a console error. */
  const persist = (data: PortfolioRow["data"]) =>
    save(data).catch((e: unknown) =>
      toaster.create({
        title: "Couldn't save the pick",
        description: e instanceof Error ? e.message : undefined,
        type: "error",
      }),
    );

  const refreshSessions = (portfolioId: string) => {
    ChatService.listSessions(portfolioId)
      .then((list) => {
        if (mountedRef.current) setSessions(list);
      })
      .catch(() => {});
  };

  const send = async () => {
    const text = draft.trim();
    if (live) {
      // The input stays usable so the next question can be typed; only one
      // turn runs per session (the server answers 409 anyway).
      toaster.create({ title: "The agent is still replying", type: "info" });
      return;
    }
    if (!text) return;
    if (!manager) {
      toaster.create({
        title: "No portfolio manager",
        description: "Pick a Portfolio Manager agent in the row first.",
        type: "error",
      });
      return;
    }
    try {
      let id = sessionId;
      if (!id) {
        const created = await ChatService.createSession(active.id);
        id = created.id;
        setSessionId(created.id);
        setSessions((prev) => [created, ...(prev ?? [])]);
      }
      const res = await ChatService.sendMessage(id, {
        text,
        agent_id: manager.id,
        model: active.data.managerModel || undefined,
      });
      setMessages((prev) => [...prev, res.user_message, res.assistant_message]);
      setDraft("");
      if (inputRef.current) inputRef.current.style.height = "auto";
      // Title + ordering are the server's call (the first question names it).
      refreshSessions(active.id);
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      const detail = err?.response?.data?.error || err?.message || "The message couldn't be sent.";
      toaster.create({ title: "Couldn't send", description: detail, type: "error" });
    }
  };

  const deleteSession = async () => {
    const id = sessionId;
    if (!id) return;
    try {
      await ChatService.deleteSession(id);
      setSessions((prev) => (prev ?? []).filter((s) => s.id !== id));
      await openSession(null);
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: string } } };
      toaster.create({
        title: "Couldn't delete the session",
        description: err?.response?.data?.error || err?.message,
        type: "error",
      });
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
          {/* The panel's identity is the portfolio itself — the same mark
              and name as the workspace header, nothing else. */}
          <PortfolioAvatar seed={active.id} size={20} />
          <h2 className="pf-chat-title">{active.name}</h2>

          <div className="pf-chat-head-actions">
            {/* Both actions sit out in the open: start a thread in one click,
                open the list to browse or delete one. (The quiet pill style
                is .pf-chat-sessions — shared by both header controls.) */}
            <button
              type="button"
              className="pf-chat-sessions"
              aria-label="Start a new chat"
              onClick={() => void openSession(null)}
            >
              <Plus size={14} aria-hidden="true" />
              <span className="pf-chat-sessions-text">New chat</span>
            </button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="pf-chat-sessions" aria-label="Chat sessions">
                  <History size={14} aria-hidden="true" />
                  <span className="pf-chat-sessions-text">History</span>
                  <ChevronDown size={12} aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Sessions</DropdownMenuLabel>
                {sessions?.length ? (
                  sessions.map((s) => (
                    <DropdownMenuItem key={s.id} onSelect={() => void openSession(s.id)}>
                      <span className="pf-session-title">{s.title || "Untitled chat"}</span>
                      {s.id === sessionId && (
                        <Check size={14} aria-label="Current" style={{ marginLeft: "auto" }} />
                      )}
                    </DropdownMenuItem>
                  ))
                ) : (
                  <DropdownMenuItem disabled>No saved sessions yet</DropdownMenuItem>
                )}
                {sessionId && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void deleteSession()}>
                      <Trash2 size={14} aria-hidden="true" /> Delete this session
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            <button
              type="button"
              className="pf-chat-close"
              aria-label="Close the chat"
              onClick={() => onOpenChange(false)}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="pf-chat-list" ref={listRef} role="log" aria-live="polite" aria-relevant="additions text">
          {messages.length === 0 ? (
            <div className="pf-chat-empty">
              {manager && <AgentIcon name={manager.name} icon={manager.icon} size={22} />}
              <p>Talk to your portfolio manager agent</p>
            </div>
          ) : (
            messages.map((m) => <Message key={m.id} m={m} />)
          )}
        </div>

        <div className="pf-chat-composer">
          <div className="pf-chat-form">
            <div className="pf-chat-field">
              <textarea
                ref={inputRef}
                className="pf-chat-input"
                rows={1}
                value={draft}
                placeholder="Ask agent"
                aria-label="Message the portfolio manager"
                onChange={onDraftChange}
                onKeyDown={onKeyDown}
              />
              <button
                type="button"
                className="pf-chat-send"
                aria-label="Send message"
                disabled={live || !draft.trim() || !manager}
                onClick={() => void send()}
              >
                <Send size={15} aria-hidden="true" />
              </button>
            </div>

            {/* The two picks sit on opposite ends of one row — the same
                agent and model the manager row shows, persisted to the
                same two fields and sent with every message. */}
            <div className="pf-chat-picks">
              {manager && (
                <AgentSelect
                  cards={cards!}
                  value={manager.id}
                  onChange={(id) => void persist({ ...active.data, managerAgentId: id })}
                  align="start"
                  ariaLabel={`Change agent (currently ${manager.name})`}
                  className="pf-pick-quiet"
                />
              )}
              <ModelSelect
                value={active.data.managerModel ?? ""}
                onChange={(id) => void persist({ ...active.data, managerModel: id })}
                align="end"
                className="pf-pick-quiet"
              />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

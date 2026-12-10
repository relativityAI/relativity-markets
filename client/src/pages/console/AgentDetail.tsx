import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BadgeCheck, Pencil } from "lucide-react";
import { AgentService, type AgentCardSummary } from "@/db";
import { SkillChips } from "@/lib/skillLinks";
import { useDefaultModel } from "@/lib/useDefaultModel";
import AgentIcon from "@/components/shared/AgentIcon";
import { Button } from "@/components/ui/button";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * One agent, read-only — opened by a row in the Manage drawer, so it opens
 * back into the same card: the rail stays put, the panel takes the card's
 * fields in the quiet typography every panel wears.
 */

const LABEL_CLS =
    "font-app-body text-[11px] font-normal tracking-[0.08em] text-[var(--ink-tertiary)] uppercase";
const VALUE_CLS = "font-app-body text-[14px] font-normal text-[var(--ink-primary)]";
const CHIP_CLS =
    "inline-flex items-center rounded-full bg-[var(--surface-raised)] px-2 py-0.5 font-app-mono text-[11.5px] text-[var(--ink-primary)]";

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <p className={LABEL_CLS}>{label}</p>
            <div className="mt-1.5">{children}</div>
        </div>
    );
}

function Chips({ values, empty }: { values: string[]; empty: string }) {
    if (!values.length) return <p className={VALUE_CLS}>{empty}</p>;
    return (
        <span className="flex flex-wrap gap-1.5">
            {values.map((v) => (
                <span key={v} className={CHIP_CLS}>{v}</span>
            ))}
        </span>
    );
}

const BACK_CLS =
    "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 font-app-body text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/50";

export default function AgentDetail() {
    const { id = "" } = useParams();
    const defaultModel = useDefaultModel();
    // undefined = loading; null = not found.
    const [card, setCard] = useState<AgentCardSummary | null | undefined>(undefined);

    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => { if (alive) setCard(all.find((a) => a.id === id) ?? null); })
            .catch(() => { if (alive) setCard(null); });
        return () => { alive = false; };
    }, [id]);

    if (card === undefined) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading agent">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }
    if (!card) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                        <p className="font-app-body text-[15px] text-[var(--ink-primary)]">Agent not found.</p>
                        <Button className="mt-4" variant="outline" size="sm" asChild>
                            <Link to="/workspace/agents">Back to My Agents</Link>
                        </Button>
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel
                heading={
                    <span className="flex min-w-0 items-center gap-2.5">
                        <AgentIcon name={card.name} icon={card.icon} size={26} />
                        <span className="truncate">{card.name}</span>
                        {card.built_in && (
                            <span
                                className="card-shadow inline-flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] leading-none"
                                style={{
                                    background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                    color: "var(--accent-primary)",
                                }}
                            >
                                <BadgeCheck className="size-3" aria-hidden /> Built-in
                            </span>
                        )}
                    </span>
                }
                actions={
                    <span className="flex items-center gap-2">
                        {!card.built_in && (
                            <Button asChild size="sm" className="h-8 gap-1.5 px-3.5">
                                <Link to={`/workspace/agents/${encodeURIComponent(card.id)}/edit`}>
                                    <Pencil className="size-3.5" /> Edit
                                </Link>
                            </Button>
                        )}
                        <Link to="/workspace/agents" className={BACK_CLS}>
                            <ArrowLeft className="size-3.5" aria-hidden /> My Agents
                        </Link>
                    </span>
                }
            >
                <div className="px-4 pb-8 pt-1">
                    {card.description && (
                        <p className="mb-5 max-w-[70ch] font-app-body text-[13px] text-[var(--ink-tertiary)]">
                            {card.description}
                        </p>
                    )}

                    <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
                        <Field label="Category"><p className={VALUE_CLS}>{card.category}</p></Field>
                        <Field label="Model">
                            <p className={VALUE_CLS}>
                                {card.llm === "default_llm" ? defaultModel || "default" : card.llm}
                            </p>
                        </Field>
                        <Field label="Rate limit">
                            <p className={VALUE_CLS}>{card.max_rpm != null ? `${card.max_rpm} calls/min` : "None"}</p>
                        </Field>
                        <Field label="Retries"><p className={VALUE_CLS}>{card.max_retry_limit ?? "None"}</p></Field>
                        <Field label="Code execution">
                            <p className={VALUE_CLS}>{card.allow_code_execution ? "Allowed" : "Off"}</p>
                        </Field>
                        <Field label="Todo list"><p className={VALUE_CLS}>{card.todo_list ? "On" : "Off"}</p></Field>
                        <Field label="Skills">
                            {card.skills.length ? <SkillChips ids={card.skills} /> : <p className={VALUE_CLS}>None</p>}
                        </Field>
                        <Field label="Tools"><Chips values={card.tools} empty="Every configured tool" /></Field>
                        <Field label="Memory"><Chips values={card.memory} empty="None" /></Field>
                    </div>

                    {card.system_prompt && (
                        <div className="mt-6">
                            <p className={LABEL_CLS}>System prompt</p>
                            <details className="mt-1.5 rounded-[8px] border border-[color:var(--hairline)] p-3">
                                <summary className="cursor-pointer font-app-body text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40">
                                    Show the prompt
                                </summary>
                                <pre className="mt-2 max-h-[420px] overflow-y-auto whitespace-pre-wrap font-app-mono text-[12px] text-[var(--ink-secondary)]">
                                    {card.system_prompt}
                                </pre>
                            </details>
                        </div>
                    )}
                </div>
            </DeskPanel>
        </WorkspaceDesk>
    );
}

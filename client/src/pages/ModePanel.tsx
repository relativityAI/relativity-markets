/**
 * New research's flow surface — every flow IS a workflow, so every flow
 * gets the same surface: one card per built-in definition (name order, so
 * the list numbers itself), and beneath the cards the run form for the
 * SELECTED flow — its config fields, its static node preview, its Start
 * button. No editing, no "New flow": the flows are fixed.
 */
import { useCallback, useEffect, useState } from "react";
import { BadgeCheck } from "lucide-react";
import { WorkflowService, type WorkflowSummary } from "@/db";
import { NewRunPanel } from "@/pages/Analysis";
import { cn } from "@/lib/utils";

export default function ModePanel() {
    const [defs, setDefs] = useState<WorkflowSummary[]>([]);
    /** null = nothing picked yet — the first flow takes it once the list lands. */
    const [sel, setSel] = useState<string | null>(null);

    const loadDefs = useCallback(() => {
        WorkflowService.list()
            .then((rows) => {
                if (!Array.isArray(rows)) return;
                setDefs([...rows].sort((a, b) => a.name.localeCompare(b.name)));
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        loadDefs();
    }, [loadDefs]);

    // Default selection: the first flow — no slug hardcoded anywhere.
    useEffect(() => {
        if (sel === null && defs.length) setSel(defs[0].slug);
    }, [defs, sel]);

    return (
        <div className="flex flex-col gap-6">
            {/* The flows — one card each: number, big title, Built-in tag, tagline. */}
            <div role="radiogroup" aria-label="Flow" className="grid gap-3 sm:grid-cols-2" data-testid="mode-cards">
                {defs.map((d, i) => {
                    const active = sel === d.slug;
                    return (
                        <button
                            key={d.slug}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            data-testid={`mode-${d.slug}`}
                            onClick={() => setSel(d.slug)}
                            className={cn(
                                "card-shadow cursor-pointer rounded-[10px] bg-[var(--surface-floating)] p-5 text-left transition-colors",
                                active ? "ring-2 ring-[var(--accent-primary)]" : "hover:bg-[var(--surface-recessed)]",
                            )}
                        >
                            <span className="flex items-start justify-between gap-3">
                                <span className="min-w-0">
                                    <span className="block font-app-body text-label font-normal text-[var(--ink-tertiary)]">Flow {i + 1}</span>
                                    <span className="mt-1 block font-[family-name:var(--font-body)] text-[27px] leading-tight font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
                                        {d.name}
                                    </span>
                                </span>
                                {d.builtin && (
                                    /* Byte-for-byte the agents page's Built-in tag. */
                                    <span
                                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 font-app-body text-body-sm font-medium leading-none"
                                        style={{
                                            background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                            color: "var(--accent-primary)",
                                        }}
                                    >
                                        <BadgeCheck className="size-4" aria-hidden /> Built-in
                                    </span>
                                )}
                            </span>
                            {d.description && (
                                <span className="mt-2 block font-app-body text-body font-normal text-[var(--ink-tertiary)]">{d.description}</span>
                            )}
                        </button>
                    );
                })}
            </div>

            {/* The selected flow's run form: config fields, the static node
                preview reflecting them, and Start. */}
            {sel ? (
                <NewRunPanel flow={sel} />
            ) : (
                <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">Loading flow…</div>
            )}
        </div>
    );
}

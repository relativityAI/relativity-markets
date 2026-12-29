/**
 * Run readiness — the one rule for "can this workflow start yet": the input
 * step needs a group, every agent step needs an agent (the input step's own
 * agent counts as the fallback the engine uses). Output steps never block.
 * Shared by the editor (red badge + disabled Run now), the recipe list and
 * Opportunities.
 */
import type { WorkflowNode } from "@/db";

/** Step ids still missing what a run needs. Empty = ready to fire. */
export function missingStepIds(nodes: WorkflowNode[]): string[] {
    const fallbackAgent = String(nodes.find((n) => n.kind === "input")?.config?.agent ?? "").trim();
    return nodes
        .filter((n) => {
            if (n.kind === "input") {
                const c = n.config ?? {};
                // New defs declare the entity KIND — the run form collects
                // the target — while legacy defs could pin a group/symbol
                // in the definition itself.
                if (c.entity) return false;
                return !String(c.group ?? "").trim() && !String(c.symbol ?? "").trim();
            }
            if (n.kind === "agent") {
                const c = n.config ?? {};
                // New defs pin the card as defaultAgent; legacy ones as agent.
                const pick = String(c.agent ?? c.defaultAgent ?? "").trim();
                return !pick && !fallbackAgent;
            }
            return false;
        })
        .map((n) => n.id);
}

/**
 * picks.tsx — the agent and model selectors the portfolio page shares.
 *
 * The top-right manager row and the chat composer both render these two,
 * and both persist the pick onto the portfolio row itself
 * (`data.managerAgentId` / `data.managerModel`), so a change in one place
 * is the value the other shows — no extra store, the row is the store.
 *
 * The model list and the default model come from `lib/portfolio/modelPrefs`.
 */

import { useMemo } from "react";
import { Check, ChevronDown, SlidersHorizontal } from "lucide-react";
import type { AgentCardSummary } from "@/db";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import AgentIcon from "@/components/shared/AgentIcon";
import { ModelLogo } from "@/lib/modelLogos";
import { shortModelId, useDefaultModelId, useModels } from "@/lib/portfolio/modelPrefs";
import { cn } from "@/lib/utils";

/* ── agent pick ─────────────────────────────────────────────────────── */

export function AgentSelect({
  cards,
  value,
  onChange,
  align = "end",
  ariaLabel,
  className,
  title,
  size = "sm",
}: {
  cards: AgentCardSummary[];
  /** The effective pick — the caller's resolved manager, not the raw field. */
  value: string;
  onChange: (id: string) => void;
  align?: "start" | "center" | "end";
  ariaLabel?: string;
  className?: string;
  /** Caption line above the name — the row's own title, when it has one. */
  title?: string;
  /** "lg" = the stacked pick: caption over a large name, mark sized to both. */
  size?: "sm" | "lg";
}) {
  const active = useMemo(() => cards.find((c) => c.id === value) ?? cards[0], [cards, value]);
  if (!active) return null;
  const big = size === "lg";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn("pf-btn pf-pick", big && "pf-pick-lg", className)}
          aria-label={ariaLabel ?? `Change agent (currently ${active.name})`}
        >
          <AgentIcon name={active.name} icon={active.icon} size={big ? 38 : 15} className={big ? "pf-pick-mark" : undefined} />
          {big ? (
            <span className="pf-pick-stack">
              {title ? <span className="pf-pick-title">{title}</span> : null}
              <span className="pf-pick-name">{active.name}</span>
            </span>
          ) : (
            <span className="pf-pick-text">{active.name}</span>
          )}
          <ChevronDown size={big ? 16 : 12} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align}>
        <DropdownMenuLabel>Agents</DropdownMenuLabel>
        {cards.map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => onChange(c.id)}>
            <AgentIcon name={c.name} icon={c.icon} size={15} />
            {c.name}
            {c.id === active.id && <Check size={14} aria-label="Active" style={{ marginLeft: "auto" }} />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ── model pick ─────────────────────────────────────────────────────── */

export function ModelSelect({
  value,
  onChange,
  align = "end",
  ariaLabel,
  className,
}: {
  /** "" = the server's default model. */
  value: string;
  onChange: (id: string) => void;
  align?: "start" | "center" | "end";
  ariaLabel?: string;
  className?: string;
}) {
  const models = useModels();
  const defaultModel = useDefaultModelId();

  // The default rides as its own first entry; when it is also listed by id
  // it appears once, under the default entry.
  const options = useMemo(
    () => [
      { value: "", id: defaultModel },
      ...models.filter((m) => m !== defaultModel).map((m) => ({ value: m, id: m })),
    ],
    [models, defaultModel],
  );

  const labelFor = (o: { value: string; id: string }) =>
    o.value ? shortModelId(o.value) : o.id ? shortModelId(o.id) : "Default model";

  const selected = options.find((o) => o.value === value) ?? options[0];
  const selectedLabel = value
    ? shortModelId(value)
    : defaultModel
      ? shortModelId(defaultModel)
      : "Default model";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn("pf-btn pf-pick", className)}
          aria-label={ariaLabel ?? `Change model (currently ${selectedLabel})`}
        >
          <ModelLogo model={selected?.id || value} size={14} />
          <span className="pf-pick-text">{selectedLabel}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align}>
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        {options.map((o) => (
          <DropdownMenuItem key={o.value || "__default__"} onSelect={() => onChange(o.value)}>
            <ModelLogo model={o.id} size={15} />
            {labelFor(o)}
            {o.value === value && <Check size={14} aria-label="Active" style={{ marginLeft: "auto" }} />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ── run config ────────────────────────────────────────────────────────── */

/** The knobs a run rides — what the health-check config menu edits. */
export interface RunConfig {
  maxSteps?: number;
  yahoo?: boolean;
}

/** Model-round budgets the menu offers — absent = the server default. */
const ROUND_OPTIONS = ["", "100", "250", "500", "1000"];

/**
 * The run's config: how many model rounds it may spend and whether the
 * yfinance toolbox rides along. Both persist with the pick, so a rerun
 * reproduces the run it came from.
 */
export function RunConfigMenu({
  value,
  onChange,
  align = "end",
  label = "Run config",
}: {
  value: RunConfig;
  onChange: (patch: RunConfig) => void;
  align?: "start" | "center" | "end";
  label?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="pf-btn" aria-label={label} title={label} aria-haspopup="menu">
          <SlidersHorizontal size={15} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align}>
        <DropdownMenuLabel>Max model rounds</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={String(value.maxSteps ?? "")}
          onValueChange={(v) => onChange({ maxSteps: v ? Number(v) : undefined })}
        >
          {ROUND_OPTIONS.map((r) => (
            <DropdownMenuRadioItem key={r || "default"} value={r}>
              {r ? Number(r).toLocaleString("en-US") : "Default"}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={value.yahoo !== false}
          onCheckedChange={(v) => onChange({ yahoo: v === true })}
          onSelect={(e) => e.preventDefault()}
        >
          yfinance data tools
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

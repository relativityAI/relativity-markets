/**
 * Portfolio UI primitives — the small shared pieces every tab composes from:
 * info tooltips, filter chips, term badges, signed P&L text, empty states
 * and section headers. Styling lives in portfolio.css (Almanac rules:
 * flat surfaces with no borders, colour only on data).
 */

import type { ReactNode } from "react";
import { Info, LoaderCircle } from "lucide-react";
import { Tooltip } from "radix-ui";
import { fmtSignedINR, fmtTerm } from "@/lib/portfolio/format";

/** Fast-spinning loader with a status label (announced to screen readers). */
export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <span className="pf-loading" role="status">
      <LoaderCircle size={16} className="pf-spin" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/** Small lucide-info trigger with an inverse-surface tooltip. */
export function InfoTip({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" className="pf-info" aria-label={`${label ?? "More info"} — info`}>
          <Info size={13} strokeWidth={2} aria-hidden="true" />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side="top" sideOffset={6} className="pf-tip">
          {children}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** One borderless panel — separated from the canvas by value and shadow. */
export function Panel({ children, className = "", pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <div className={`pf-panel${pad ? " pf-panel-pad" : ""} ${className}`}>{children}</div>;
}

export function Section({
  title,
  sub,
  right,
  children,
  id,
}: {
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="pf-sec" id={id} aria-label={typeof title === "string" ? title : undefined}>
      <div className="pf-sec-head">
        <div>
          <h2 className="pf-sec-title">{title}</h2>
          {sub ? <p className="pf-sec-sub">{sub}</p> : null}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

export interface ChipOption {
  value: string;
  label: string;
  /** Spoken name when `label` is a glyph — "₹" still reads as "INR". */
  hint?: string;
}

/** Segmented filter chips on a recessed track — aria-pressed carries the state. */
export function Chips({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: ChipOption[];
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
}) {
  return (
    <div className="pf-chips" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="pf-chip"
          aria-pressed={value === o.value}
          aria-label={o.hint}
          title={o.hint}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Long/short/intraday term badge. */
export function TermBadge({ term }: { term: "long" | "short" | "intraday" }) {
  return <span className="pf-badge">{fmtTerm(term)}</span>;
}

/** Signed rupee amount in signal ink — sign always prints, colour is redundant. */
export function Pnl({ value, className = "" }: { value: number | null | undefined; className?: string }) {
  const tone = value == null || value === 0 ? "" : value > 0 ? "pos" : "neg";
  return <span className={`${tone} ${className}`.trim()}>{fmtSignedINR(value)}</span>;
}

/** Empty state — one sentence in a recessed well, no illustration. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="pf-empty">{children}</p>;
}

/** Number cell right-aligned with tabular figures. */
export function Num({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <td className={`num pf-nums ${className}`.trim()}>{children}</td>;
}

/** Financial-year selector — "All years" plus the recent FY labels. */
export function FySelect({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  ariaLabel: string;
}) {
  return (
    <select className="pf-select" aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (
        <option key={o} value={o}>
          {o === "all" ? "All years" : o}
        </option>
      ))}
    </select>
  );
}

/**
 * Add / edit a trade — the one form that writes into a portfolio payload.
 * Validation mirrors the server's zod schema (dates YYYY-MM-DD, qty > 0,
 * price ≥ 0); on save the full payload goes through `save` (optimistic PUT).
 *
 * Options are contract entries: the symbol is derived as the unique contract
 * key (`AAPL 2026-12-18 255C`) so FIFO lots never merge distinct contracts,
 * and the name auto-fills to a readable label when left empty. The currency
 * chip records the instrument's currency when it differs from the portfolio's.
 */

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toaster } from "@/compat/ui";
import type { AssetKind, PortfolioData, Trade, TradeSide, TradeSource } from "@/lib/portfolio/types";
import { YF_KINDS, yfExample, yfHint } from "@/lib/portfolio/yfSymbols";
import { getMarketRegion } from "@/lib/marketRegion";
import { Chips } from "./ui";

const CCY_CHIPS = [
  { value: "INR", label: "₹ INR" },
  { value: "USD", label: "$ USD" },
];

/** Labels for kinds the picker no longer offers but old rows still carry. */
const LEGACY_KINDS: Record<string, string> = { bond: "Bond", other: "Other" };

const OPT_SIDE_CHIPS = [
  { value: "call", label: "Call" },
  { value: "put", label: "Put" },
];

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The multiplier prefill for a trade priced in `c` (US contracts = 100 shares). */
const defaultMult = (c: "INR" | "USD"): string => (c === "USD" ? "100" : "1");

const today = () => new Date().toISOString().slice(0, 10);

/** "AAPL 18 Dec 2026 255 Call" — the readable default for an option's name. */
function optionLabel(underlying: string, expiry: string, strike: number, side: "call" | "put"): string {
  const [y, m, d] = expiry.split("-").map(Number);
  return `${underlying} ${d} ${MONTHS_SHORT[m - 1] ?? ""} ${y} ${strike} ${side === "put" ? "Put" : "Call"}`;
}

interface TradeDraft {
  id?: string;
  date: string;
  side: TradeSide;
  symbol: string;
  name: string;
  kind: AssetKind;
  source: TradeSource;
  qty: string;
  price: string;
  charges: string;
  industry: string;
  /** The trade's currency; defaults to the portfolio's. */
  currency: "INR" | "USD";
  /** Option contract terms (kind === "option"). */
  underlying: string;
  strike: string;
  expiry: string;
  optionSide: "call" | "put";
  multiplier: string;
}

function emptyDraft(currency: "INR" | "USD"): TradeDraft {
  return {
    date: today(),
    side: "buy",
    symbol: "",
    name: "",
    kind: "stock",
    source: "manual",
    qty: "",
    price: "",
    charges: "",
    industry: "",
    currency,
    underlying: "",
    strike: "",
    expiry: "",
    optionSide: "call",
    multiplier: "",
  };
}

/** The open-edit shape: every trade field back into its string draft. */
function draftFrom(t: Trade, portCcy: "INR" | "USD"): TradeDraft {
  return {
    id: t.id,
    date: t.date,
    side: t.side,
    symbol: t.symbol,
    name: t.name,
    kind: t.kind,
    source: t.source,
    qty: String(t.qty),
    price: String(t.price),
    charges: t.charges != null ? String(t.charges) : "",
    industry: t.industry ?? "",
    currency: t.currency ?? portCcy,
    underlying: t.underlying ?? "",
    strike: t.strike != null ? String(t.strike) : "",
    expiry: t.expiry ?? "",
    optionSide: t.optionSide ?? "call",
    multiplier:
      t.multiplier != null ? String(t.multiplier) : t.kind === "option" ? defaultMult(t.currency ?? portCcy) : "",
  };
}

const field = "pf-field";
const labelCls = "pf-kicker";

export default function AddTradeDialog({
  open,
  onOpenChange,
  data,
  save,
  editing,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  data: PortfolioData;
  save: (d: PortfolioData) => Promise<void>;
  editing?: Trade | null;
}) {
  const portCcy: "INR" | "USD" = data.currency ?? "INR";
  const [draft, setDraft] = useState<TradeDraft>(() => emptyDraft(portCcy));
  const [busy, setBusy] = useState(false);

  // Reset in the open transition (event), not an effect — no cascading render.
  const handleOpenChange = (v: boolean) => {
    if (v) setDraft(editing ? draftFrom(editing, portCcy) : emptyDraft(portCcy));
    onOpenChange(v);
  };

  const set = <K extends keyof TradeDraft>(k: K, v: TradeDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const isOption = draft.kind === "option";
  const underlying = draft.underlying.trim().toUpperCase();
  const strike = Number(draft.strike);
  const multDefault = defaultMult(draft.currency);
  const mult = Number(draft.multiplier.trim() || multDefault);
  const tradeSym = draft.currency === "USD" ? "$" : "₹";
  /** All contract terms present — the derived name can be shown as a hint. */
  const contractReady =
    isOption && draft.underlying.trim() !== "" && /^\d{4}-\d{2}-\d{2}$/.test(draft.expiry) && Number.isFinite(strike) && strike > 0;

  const submit = async () => {
    const qty = Number(draft.qty);
    const price = Number(draft.price);
    const charges = draft.charges ? Number(draft.charges) : 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return toaster.create({ title: "Date must be YYYY-MM-DD", type: "error" });
    if (!isOption && (!draft.symbol.trim() || !draft.name.trim())) return toaster.create({ title: "Symbol and name are required", type: "error" });
    if (!Number.isFinite(qty) || qty <= 0) return toaster.create({ title: "Quantity must be greater than 0", type: "error" });
    if (!Number.isFinite(price) || price < 0) return toaster.create({ title: "Price cannot be negative", type: "error" });
    if (!Number.isFinite(charges) || charges < 0) return toaster.create({ title: "Charges cannot be negative", type: "error" });
    if (isOption) {
      if (!underlying) return toaster.create({ title: "Underlying is required", type: "error" });
      if (!Number.isFinite(strike) || strike <= 0) return toaster.create({ title: "Strike must be greater than 0", type: "error" });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expiry)) return toaster.create({ title: "Expiry must be YYYY-MM-DD", type: "error" });
      if (!Number.isFinite(mult) || mult <= 0) return toaster.create({ title: "Multiplier must be greater than 0", type: "error" });
    }

    // The contract key is the symbol — distinct strikes/expiries/sides must
    // never land in the same FIFO lot as each other or as the underlying.
    const symbol = isOption
      ? `${underlying} ${draft.expiry} ${strike}${draft.optionSide === "put" ? "P" : "C"}`
      : draft.symbol.trim().toUpperCase();
    const name =
      draft.name.trim() || (isOption ? optionLabel(underlying, draft.expiry, strike, draft.optionSide) : "");

    const trade: Trade = {
      id: editing?.id ?? `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      date: draft.date,
      side: draft.side,
      symbol,
      name,
      kind: draft.kind,
      source: draft.source,
      qty,
      price,
      ...(charges > 0 ? { charges } : {}),
      ...(draft.industry.trim() ? { industry: draft.industry.trim() } : {}),
      // Only the instrument's own currency when it differs from the book's.
      ...(draft.currency !== portCcy ? { currency: draft.currency } : {}),
      ...(isOption
        ? { underlying, strike, expiry: draft.expiry, optionSide: draft.optionSide, multiplier: mult }
        : {}),
    };
    setBusy(true);
    try {
      const trades = editing ? data.trades.map((t) => (t.id === editing.id ? trade : t)) : [...data.trades, trade];
      await save({ ...data, trades });
      onOpenChange(false);
      toaster.create({ title: editing ? "Trade updated" : "Trade added", description: `${trade.side === "buy" ? "Bought" : "Sold"} ${trade.qty} ${trade.symbol}`, type: "success" });
    } catch (e) {
      toaster.create({ title: "Could not save trade", description: e instanceof Error ? e.message : undefined, type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[480px] pf-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit trade" : "Add trade"}</DialogTitle>
          <DialogDescription>Records a buy or sell against this portfolio.</DialogDescription>
        </DialogHeader>

        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Date</span>
              <input type="date" className={field} value={draft.date} onChange={(e) => set("date", e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Side</span>
              <div className="pf-chips" role="group" aria-label="Side">
                {(["buy", "sell"] as TradeSide[]).map((s) => (
                  <button key={s} type="button" className="pf-chip" aria-pressed={draft.side === s} onClick={() => set("side", s)}>
                    {s === "buy" ? "Buy" : "Sell"}
                  </button>
                ))}
              </div>
            </label>
          </div>

          {isOption ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
                <label style={{ display: "grid", gap: 5 }}>
                  <span className={labelCls}>Underlying</span>
                  <input
                    className={field}
                    placeholder="AAPL"
                    value={draft.underlying}
                    onChange={(e) => set("underlying", e.target.value)}
                  />
                </label>
                <label style={{ display: "grid", gap: 5 }}>
                  <span className={labelCls}>Strike</span>
                  <input
                    className={field}
                    inputMode="decimal"
                    placeholder="255"
                    value={draft.strike}
                    onChange={(e) => set("strike", e.target.value)}
                  />
                </label>
                <label style={{ display: "grid", gap: 5 }}>
                  <span className={labelCls}>Expiry</span>
                  <input type="date" className={field} value={draft.expiry} onChange={(e) => set("expiry", e.target.value)} />
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <label style={{ display: "grid", gap: 5 }}>
                  <span className={labelCls}>Side</span>
                  <Chips
                    options={OPT_SIDE_CHIPS}
                    value={draft.optionSide}
                    onChange={(v) => set("optionSide", v as "call" | "put")}
                    ariaLabel="Option side"
                  />
                </label>
                <label style={{ display: "grid", gap: 5 }}>
                  <span className={labelCls}>Multiplier</span>
                  <input
                    className={field}
                    inputMode="decimal"
                    placeholder={`${multDefault} per contract`}
                    value={draft.multiplier}
                    onChange={(e) => set("multiplier", e.target.value)}
                  />
                </label>
              </div>
            </>
          ) : (
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Symbol</span>
              <input className={field} placeholder={yfExample(draft.kind, getMarketRegion())} value={draft.symbol} onChange={(e) => set("symbol", e.target.value)} />
            </label>
          )}

          <label style={{ display: "grid", gap: 5 }}>
            <span className={labelCls}>Name</span>
            <input
              className={field}
              placeholder={
                isOption
                  ? contractReady
                    ? optionLabel(underlying, draft.expiry, strike, draft.optionSide)
                    : "Auto-filled from the contract terms"
                  : "Reliance Industries Ltd"
              }
              value={draft.name}
              onChange={(e) => set("name", e.target.value)}
            />
          </label>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Kind</span>
              <select
                className="pf-select"
                value={draft.kind}
                onChange={(e) => {
                  const k = e.target.value as AssetKind;
                  if (k === "option" && !draft.multiplier) set("multiplier", multDefault);
                  set("kind", k);
                }}
              >
                {YF_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
                {/* Kinds saved before the picker dropped them still edit —
                    they just can't be picked fresh. */}
                {YF_KINDS.some((k) => k.value === draft.kind) ? null : (
                  <option value={draft.kind}>{LEGACY_KINDS[draft.kind] ?? draft.kind}</option>
                )}
              </select>
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Quantity</span>
              <input className={field} inputMode="decimal" placeholder="10" value={draft.qty} onChange={(e) => set("qty", e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Price {tradeSym}</span>
              <input className={field} inputMode="decimal" placeholder="2850" value={draft.price} onChange={(e) => set("price", e.target.value)} />
            </label>
          </div>

          {/* The Yahoo ticker convention for the picked class and market —
              the symbol field can only resolve what it is asked for. */}
          <p className="pf-kicker" style={{ margin: "-4px 0 0" }}>
            {yfHint(draft.kind)}
          </p>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Charges {tradeSym}</span>
              <input className={field} inputMode="decimal" placeholder="0" value={draft.charges} onChange={(e) => set("charges", e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Source</span>
              <select className="pf-select" value={draft.source} onChange={(e) => set("source", e.target.value as TradeSource)}>
                <option value="manual">Manual</option>
                <option value="tradebook">Tradebook</option>
              </select>
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Industry</span>
              <input className={field} placeholder="Energy" value={draft.industry} onChange={(e) => set("industry", e.target.value)} />
            </label>
          </div>

          <label style={{ display: "grid", gap: 5 }}>
            <span className={labelCls}>Currency</span>
            <Chips
              options={CCY_CHIPS}
              value={draft.currency}
              ariaLabel="Trade currency"
              onChange={(v) => {
                const ccy = v as "INR" | "USD";
                const prevDefault = multDefault;
                const nextDefault = defaultMult(ccy);
                setDraft((d) => ({
                  ...d,
                  currency: ccy,
                  // Keep an untouched prefill tracking the trade's currency;
                  // a multiplier the user typed is never overridden.
                  multiplier:
                    d.kind === "option" && (!d.multiplier || d.multiplier === prevDefault) ? nextDefault : d.multiplier,
                }));
              }}
            />
          </label>
        </div>

        <DialogFooter>
          <button type="button" className="pf-btn" onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className="pf-btn primary" disabled={busy} onClick={submit}>
            {busy ? "Saving…" : editing ? "Save trade" : "Add trade"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

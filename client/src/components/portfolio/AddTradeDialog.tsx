/**
 * Add / edit a trade — the one form that writes into a portfolio payload.
 * Validation mirrors the server's zod schema (dates YYYY-MM-DD, qty > 0,
 * price ≥ 0); on save the full payload goes through `save` (optimistic PUT).
 */

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toaster } from "@/compat/ui";
import type { AssetKind, PortfolioData, Trade, TradeSide, TradeSource } from "@/lib/portfolio/types";

const KINDS: { value: AssetKind; label: string }[] = [
  { value: "stock", label: "Stock" },
  { value: "mutual_fund", label: "Mutual fund" },
  { value: "etf", label: "ETF" },
  { value: "bond", label: "Bond" },
  { value: "other", label: "Other" },
];

const today = () => new Date().toISOString().slice(0, 10);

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
}

function emptyDraft(): TradeDraft {
  return { date: today(), side: "buy", symbol: "", name: "", kind: "stock", source: "manual", qty: "", price: "", charges: "", industry: "" };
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
  const [draft, setDraft] = useState<TradeDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);

  // Reset in the open transition (event), not an effect — no cascading render.
  const handleOpenChange = (v: boolean) => {
    if (v) {
      setDraft(
        editing
          ? {
              id: editing.id,
              date: editing.date,
              side: editing.side,
              symbol: editing.symbol,
              name: editing.name,
              kind: editing.kind,
              source: editing.source,
              qty: String(editing.qty),
              price: String(editing.price),
              charges: editing.charges != null ? String(editing.charges) : "",
              industry: editing.industry ?? "",
            }
          : emptyDraft(),
      );
    }
    onOpenChange(v);
  };

  const set = <K extends keyof TradeDraft>(k: K, v: TradeDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const submit = async () => {
    const qty = Number(draft.qty);
    const price = Number(draft.price);
    const charges = draft.charges ? Number(draft.charges) : 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return toaster.create({ title: "Date must be YYYY-MM-DD", type: "error" });
    if (!draft.symbol.trim() || !draft.name.trim()) return toaster.create({ title: "Symbol and name are required", type: "error" });
    if (!Number.isFinite(qty) || qty <= 0) return toaster.create({ title: "Quantity must be greater than 0", type: "error" });
    if (!Number.isFinite(price) || price < 0) return toaster.create({ title: "Price cannot be negative", type: "error" });
    if (!Number.isFinite(charges) || charges < 0) return toaster.create({ title: "Charges cannot be negative", type: "error" });

    const trade: Trade = {
      id: editing?.id ?? `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      date: draft.date,
      side: draft.side,
      symbol: draft.symbol.trim().toUpperCase(),
      name: draft.name.trim(),
      kind: draft.kind,
      source: draft.source,
      qty,
      price,
      ...(charges > 0 ? { charges } : {}),
      ...(draft.industry.trim() ? { industry: draft.industry.trim() } : {}),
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
      <DialogContent className="sm:max-w-[480px]">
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

          <label style={{ display: "grid", gap: 5 }}>
            <span className={labelCls}>Symbol</span>
            <input className={field} placeholder="RELIANCE" value={draft.symbol} onChange={(e) => set("symbol", e.target.value)} />
          </label>

          <label style={{ display: "grid", gap: 5 }}>
            <span className={labelCls}>Name</span>
            <input className={field} placeholder="Reliance Industries Ltd" value={draft.name} onChange={(e) => set("name", e.target.value)} />
          </label>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Kind</span>
              <select className="pf-select" value={draft.kind} onChange={(e) => set("kind", e.target.value as AssetKind)}>
                {KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Quantity</span>
              <input className={field} inputMode="decimal" placeholder="10" value={draft.qty} onChange={(e) => set("qty", e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Price ₹</span>
              <input className={field} inputMode="decimal" placeholder="2850" value={draft.price} onChange={(e) => set("price", e.target.value)} />
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <label style={{ display: "grid", gap: 5 }}>
              <span className={labelCls}>Charges ₹</span>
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

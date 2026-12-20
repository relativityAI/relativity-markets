/** Add a dividend payout — record date, shares held, amount per share. */

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toaster } from "@/compat/ui";
import type { Dividend, PortfolioData } from "@/lib/portfolio/types";

const today = () => new Date().toISOString().slice(0, 10);
const field = "pf-field";

export default function AddDividendDialog({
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
  editing?: Dividend | null;
}) {
  const [recordDate, setRecordDate] = useState(today());
  const [symbol, setSymbol] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState("Final");
  const [shares, setShares] = useState("");
  const [perShare, setPerShare] = useState("");
  const [busy, setBusy] = useState(false);

  // Reset in the open transition (event), not an effect — no cascading render.
  const handleOpenChange = (v: boolean) => {
    if (v) {
      setRecordDate(editing?.recordDate ?? today());
      setSymbol(editing?.symbol ?? "");
      setName(editing?.name ?? "");
      setType(editing?.type ?? "Final");
      setShares(editing ? String(editing.shares) : "");
      setPerShare(editing ? String(editing.perShare) : "");
    }
    onOpenChange(v);
  };

  const submit = async () => {
    const sh = Number(shares);
    const ps = Number(perShare);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate)) return toaster.create({ title: "Record date must be YYYY-MM-DD", type: "error" });
    if (!symbol.trim() || !name.trim()) return toaster.create({ title: "Symbol and name are required", type: "error" });
    if (!Number.isFinite(sh) || sh <= 0) return toaster.create({ title: "Shares must be greater than 0", type: "error" });
    if (!Number.isFinite(ps) || ps < 0) return toaster.create({ title: "Amount per share cannot be negative", type: "error" });

    const div: Dividend = {
      id: editing?.id ?? `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      recordDate,
      symbol: symbol.trim().toUpperCase(),
      name: name.trim(),
      type,
      shares: sh,
      perShare: ps,
    };
    setBusy(true);
    try {
      const dividends = editing ? data.dividends.map((d) => (d.id === editing.id ? div : d)) : [...data.dividends, div];
      await save({ ...data, dividends });
      onOpenChange(false);
      toaster.create({ title: editing ? "Dividend updated" : "Dividend added", description: `${div.name} · ${div.recordDate}`, type: "success" });
    } catch (e) {
      toaster.create({ title: "Could not save dividend", description: e instanceof Error ? e.message : undefined, type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[440px] pf-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit dividend" : "Add dividend"}</DialogTitle>
          <DialogDescription>Estimated from amount per share × shares held on the record date.</DialogDescription>
        </DialogHeader>

        <div style={{ display: "grid", gap: 12 }}>
          <label style={{ display: "grid", gap: 5 }}>
            <span className="pf-kicker">Record date</span>
            <input type="date" className={field} value={recordDate} onChange={(e) => setRecordDate(e.target.value)} />
          </label>
          <label style={{ display: "grid", gap: 5 }}>
            <span className="pf-kicker">Symbol</span>
            <input className={field} placeholder="RELIANCE" value={symbol} onChange={(e) => setSymbol(e.target.value)} />
          </label>
          <label style={{ display: "grid", gap: 5 }}>
            <span className="pf-kicker">Name</span>
            <input className={field} placeholder="Reliance Industries Ltd" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <label style={{ display: "grid", gap: 5 }}>
              <span className="pf-kicker">Type</span>
              <select className="pf-select" value={type} onChange={(e) => setType(e.target.value)}>
                <option>Final</option>
                <option>Interim</option>
                <option>Special</option>
              </select>
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className="pf-kicker">Shares</span>
              <input className={field} inputMode="decimal" placeholder="35" value={shares} onChange={(e) => setShares(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 5 }}>
              <span className="pf-kicker">Per share ₹</span>
              <input className={field} inputMode="decimal" placeholder="3.43" value={perShare} onChange={(e) => setPerShare(e.target.value)} />
            </label>
          </div>
        </div>

        <DialogFooter>
          <button type="button" className="pf-btn" onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className="pf-btn primary" disabled={busy} onClick={submit}>
            {busy ? "Saving…" : editing ? "Save dividend" : "Add dividend"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

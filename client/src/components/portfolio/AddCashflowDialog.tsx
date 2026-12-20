/**
 * Add a deposit or withdrawal — the cash side of the book. Cash tracking
 * arms on the first entry: from then on cash = deposits − buys + sells +
 * dividends, and the KPI bar, allocation and equity charts all read it.
 */

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toaster } from "@/compat/ui";
import type { Cashflow, PortfolioData } from "@/lib/portfolio/types";
import { Chips } from "./ui";

const today = () => new Date().toISOString().slice(0, 10);
const field = "pf-field";

export default function AddCashflowDialog({
  open,
  onOpenChange,
  data,
  save,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  data: PortfolioData;
  save: (d: PortfolioData) => Promise<void>;
}) {
  const [kind, setKind] = useState<"deposit" | "withdrawal">("deposit");
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // Reset in the open transition (event), not an effect — no cascading render.
  const handleOpenChange = (v: boolean) => {
    if (v) {
      setKind("deposit");
      setDate(today());
      setAmount("");
      setNote("");
    }
    onOpenChange(v);
  };

  const submit = async () => {
    const a = Number(amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return toaster.create({ title: "Date must be YYYY-MM-DD", type: "error" });
    if (!Number.isFinite(a) || a <= 0) return toaster.create({ title: "Amount must be greater than 0", type: "error" });

    const flow: Cashflow = {
      date,
      amount: kind === "deposit" ? a : -a,
      note: note.trim() || (kind === "deposit" ? "Deposit" : "Withdrawal"),
    };
    setBusy(true);
    try {
      await save({ ...data, cashflows: [...(data.cashflows ?? []), flow] });
      onOpenChange(false);
      toaster.create({
        title: kind === "deposit" ? "Deposit added" : "Withdrawal added",
        description: `${flow.note} · ${date}`,
        type: "success",
      });
    } catch (e) {
      toaster.create({ title: "Could not save", description: e instanceof Error ? e.message : undefined, type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[440px] pf-dialog">
        <DialogHeader>
          <DialogTitle>Add deposit or withdrawal</DialogTitle>
          <DialogDescription>
            Transfers between your bank and this account. Recording them makes cash, buying power and returns accurate.
          </DialogDescription>
        </DialogHeader>

        <div style={{ display: "grid", gap: 12 }}>
          <Chips
            ariaLabel="Flow type"
            value={kind}
            onChange={(v) => setKind(v as "deposit" | "withdrawal")}
            options={[
              { value: "deposit", label: "Deposit" },
              { value: "withdrawal", label: "Withdrawal" },
            ]}
          />
          <label style={{ display: "grid", gap: 5 }}>
            <span className="pf-kicker">Date</span>
            <input type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label style={{ display: "grid", gap: 5 }}>
            <span className="pf-kicker">Amount</span>
            <input className={field} inputMode="decimal" placeholder="100000" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label style={{ display: "grid", gap: 5 }}>
            <span className="pf-kicker">Note (optional)</span>
            <input className={field} placeholder="Initial deposit" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>

        <DialogFooter>
          <button type="button" className="pf-btn" onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className="pf-btn primary" disabled={busy} onClick={submit}>
            {busy ? "Saving…" : "Add flow"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import type { PortfolioSummary } from "@/lib/portfolio/types";
import { currentFYLabel, fmtINRCompact, fmtPct, fmtSignedINR } from "@/lib/portfolio/format";
import { InfoTip } from "./ui";

const tone = (v: number) => (v > 0 ? "pos" : v < 0 ? "neg" : "");

/** The global KPI ledger — four stats, large numerals over tracked labels. */
export default function KpiBar({ summary }: { summary: PortfolioSummary }) {
  const fy = currentFYLabel(summary.dateTo ?? undefined);
  return (
    <section className="pf-kpis" role="region" aria-label="Portfolio summary">
      <div className="pf-kpi">
        <span className="pf-kicker">
          Current value
          <InfoTip label="About current value">
            Market value of every open holding at the latest available close.
          </InfoTip>
        </span>
        <span className="pf-kpi-num" style={{ color: "var(--c)" }}>
          {fmtINRCompact(summary.currentValue)}
        </span>
        <span className={`pf-kpi-sub ${tone(summary.todayChange)}`}>
          {fmtSignedINR(summary.todayChange)} ({fmtPct(summary.todayChangePct)}) today
        </span>
      </div>

      <div className="pf-kpi">
        <span className="pf-kicker">Invested</span>
        <span className="pf-kpi-num">{fmtINRCompact(summary.invested)}</span>
        <span className="pf-kpi-sub">Cost of open positions</span>
      </div>

      <div className="pf-kpi">
        <span className="pf-kicker">
          Total P&amp;L
          <InfoTip label="About total P&amp;L">
            Realised plus unrealised profit, against the cost of open positions.
          </InfoTip>
        </span>
        <span className={`pf-kpi-num ${tone(summary.totalPnl)}`}>{fmtSignedINR(summary.totalPnl)}</span>
        <span className={`pf-kpi-sub ${tone(summary.totalPnlPct)}`}>{fmtPct(summary.totalPnlPct)}</span>
      </div>

      <div className="pf-kpi">
        <span className="pf-kicker">
          Booked {fy}
          <InfoTip label="About booked profit">
            Realised gains and dividends whose record or sale date falls in this financial year.
          </InfoTip>
        </span>
        <span className={`pf-kpi-num ${tone(summary.bookedCurrentFY)}`}>{fmtSignedINR(summary.bookedCurrentFY)}</span>
        <span className="pf-kpi-sub">Realised + dividends this FY</span>
      </div>
    </section>
  );
}

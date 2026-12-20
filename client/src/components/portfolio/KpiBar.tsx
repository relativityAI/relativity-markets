import type { PortfolioSummary } from "@/lib/portfolio/types";
import { currentFYLabel, fmtINRCompact, fmtPct, fmtSignedINR } from "@/lib/portfolio/format";
import { InfoTip } from "./ui";

const tone = (v: number) => (v > 0 ? "pos" : v < 0 ? "neg" : "");

/**
 * The KPI row — no cells, no panel: the account's equity leads on the
 * left, the supporting stats sit right-aligned beside it. Cash and the
 * risk pair (drawdown, Sharpe) sit here because they change how you read
 * the headline: what's uninvested, and how bumpy the ride was.
 */
export default function KpiBar({ summary }: { summary: PortfolioSummary }) {
  const fy = currentFYLabel(summary.dateTo ?? undefined);
  const cashKnown = summary.netDeposits !== 0 || summary.cash !== 0;
  return (
    <section className="pf-kpis" role="region" aria-label="Portfolio summary">
      <div className="pf-kpi-lead">
        <span className="pf-kicker">
          Current value
          <InfoTip label="About current value">
            Holdings at the latest close plus your cash balance — what the whole account is worth.
          </InfoTip>
        </span>
        <span className="pf-kpi-num" style={{ color: "var(--c)" }}>
          {fmtINRCompact(summary.equity)}
        </span>
        <span className={`pf-kpi-sub ${tone(summary.todayChange)}`}>
          {fmtSignedINR(summary.todayChange)} ({fmtPct(summary.todayChangePct)}) today
        </span>
      </div>

      <div className="pf-kpi-stats">
        <div className="pf-kpi-stat">
          <span className="pf-kicker">Invested</span>
          <span className="pf-kpi-val pf-nums">{fmtINRCompact(summary.invested)}</span>
        </div>

        <div className="pf-kpi-stat">
          <span className="pf-kicker">
            Total P&amp;L
            <InfoTip label="About total P&amp;L">
              Realised plus unrealised profit, against the cost of open positions.
            </InfoTip>
          </span>
          <span className="pf-kpi-stat-row">
            <span className={`pf-kpi-val ${tone(summary.totalPnl)}`}>{fmtSignedINR(summary.totalPnl)}</span>
            <span className={`pf-kpi-pct ${tone(summary.totalPnlPct)}`}>{fmtPct(summary.totalPnlPct)}</span>
          </span>
        </div>

        <div className="pf-kpi-stat">
          <span className="pf-kicker">
            Cash
            <InfoTip label="About cash">
              {cashKnown
                ? "Deposits minus purchases, plus sale proceeds and dividends — the money not invested. Buying power equals cash (no margin)."
                : "No deposits recorded yet — cash reads —. Add one from +Add → deposit or withdrawal and this becomes your real balance."}
            </InfoTip>
          </span>
          <span className="pf-kpi-val pf-nums">{cashKnown ? fmtINRCompact(summary.cash) : "—"}</span>
        </div>

        <div className="pf-kpi-stat">
          <span className="pf-kicker">
            Max drawdown
            <InfoTip label="About max drawdown">
              {summary.maxDrawdownFrom && summary.maxDrawdownTo
                ? `Worst peak-to-trough fall of your account: ${summary.maxDrawdownFrom} → ${summary.maxDrawdownTo}. Deposits and withdrawals are excluded.`
                : "Worst peak-to-trough fall of your account. Deposits and withdrawals are excluded."}
            </InfoTip>
          </span>
          <span className={`pf-kpi-val pf-nums ${summary.maxDrawdown > 0 ? "neg" : ""}`}>
            {summary.dateTo && summary.grid.length > 1 ? `${summary.maxDrawdown.toFixed(2)}%` : "—"}
          </span>
        </div>

        <div className="pf-kpi-stat">
          <span className="pf-kicker">
            Sharpe
            <InfoTip label="About Sharpe">
              Return per unit of risk, annualised from daily moves, risk-free rate 0. Above 1 is good; below 0 means
              cash would have done better.
            </InfoTip>
          </span>
          <span className={`pf-kpi-val pf-nums ${summary.sharpe == null ? "" : tone(summary.sharpe)}`}>
            {summary.sharpe == null ? "—" : summary.sharpe.toFixed(2)}
          </span>
        </div>

        <div className="pf-kpi-stat">
          <span className="pf-kicker">
            Booked {fy}
            <InfoTip label="About booked profit">
              Realised gains and dividends whose record or sale date falls in this financial year.
            </InfoTip>
          </span>
          <span className={`pf-kpi-val ${tone(summary.bookedCurrentFY)}`}>{fmtSignedINR(summary.bookedCurrentFY)}</span>
        </div>
      </div>
    </section>
  );
}

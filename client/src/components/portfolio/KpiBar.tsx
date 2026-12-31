import type { ReactNode } from "react";
import type { PortfolioSummary } from "@/lib/portfolio/types";
import { fmtPct } from "@/lib/analysisFormat";
import { fmtINRCompact, fmtSignedINR } from "@/lib/portfolio/format";
import { InfoTip } from "./ui";

const tone = (v: number) => (v > 0 ? "pos" : v < 0 ? "neg" : "");

/** The research-runs badge shape, tinted by sign: a soft pill, not bare ink. */
const pctPill = (v: number) => ({
  background: `color-mix(in srgb, var(--signal-${v >= 0 ? "positive" : "negative"}) 14%, transparent)`,
  color: `var(--signal-${v >= 0 ? "positive" : "negative"}-text)`,
});

/**
 * The KPI row — no cells, no panel: the account's equity leads on the
 * left with the three stats that explain it (invested, P&L, cash)
 * underneath, and `right` takes the far side — the portfolio assistant,
 * so the agent sits level with the numbers it manages. The risk pair and
 * booked profit live in Analytics, with the rest of the measurement deck.
 */
export default function KpiBar({ summary, right }: { summary: PortfolioSummary; right?: ReactNode }) {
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
              <span
                className="inline-flex w-fit shrink-0 items-center rounded-[6px] px-1.5 py-0.5 font-app-body text-caption font-normal leading-none whitespace-nowrap"
                style={pctPill(summary.totalPnlPct)}
              >
                {fmtPct(summary.totalPnlPct)}
              </span>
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
        </div>
      </div>

      {right ? <div className="pf-kpi-agent">{right}</div> : null}
    </section>
  );
}

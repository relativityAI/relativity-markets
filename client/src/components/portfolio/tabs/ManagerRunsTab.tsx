/**
 * Manager runs tab — every run this portfolio's manager has ridden. Rows
 * are found on `inputs.portfolio` (survives a rename, catches runs from
 * any entry point), with the shared synthetic symbol as the fallback
 * identity for older rows that carry no inputs.
 */

import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { AnalysisService } from "@/db";
import { EmptyState, Loading } from "../ui";
import { managerSymbol } from "../tabs";
import { fmtRelTime } from "@/lib/portfolio/format";
import { isOngoingStatus } from "@/lib/runStatus";
import type { PortfolioRow } from "@/lib/portfolio/types";

type RunRow = {
  id: string;
  symbol?: string;
  share_name?: string;
  agent_name?: string;
  status?: string;
  verdict?: string | null;
  inputs?: Record<string, string> | null;
  created_at: string;
};

/** One status word per row — text always present, colour only reinforces. */
function statusTone(status?: string): string {
  const s = String(status ?? "").toUpperCase();
  if (["COMPLETE", "COMPLETED", "SUCCESS"].includes(s)) return "pos";
  if (["ERROR", "FAILED", "CANCELED", "CANCELLED", "TIMEOUT"].includes(s)) return "neg";
  return "";
}

export default function ManagerRunsTab({ active }: { active: PortfolioRow }) {
  const [rows, setRows] = useState<RunRow[] | null>(null);

  useEffect(() => {
    let alive = true;
    AnalysisService.listAnalyses()
      .then((all) => {
        if (!alive) return;
        const symbol = managerSymbol(active.name);
        setRows(
          (Array.isArray(all) ? all : []).filter(
            (r) => r.inputs?.portfolio === active.id || (!r.inputs && r.symbol === symbol),
          ),
        );
      })
      .catch(() => {
        if (alive) setRows([]);
      });
    return () => {
      alive = false;
    };
  }, [active.id, active.name]);

  if (rows === null) return <Loading label="Loading runs…" />;
  if (!rows.length) {
    return (
      <EmptyState>No manager runs yet — pick an analysis above to start the first one.</EmptyState>
    );
  }

  return (
    <div className="dt-frame dt-scroll">
      <table className="dt" aria-label="Manager runs">
        <thead>
          <tr>
            <th scope="col">Run</th>
            <th scope="col">Analysis</th>
            <th scope="col">Status</th>
            <th scope="col">Started</th>
            <th scope="col" className="num">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.agent_name || "Portfolio Manager"}</th>
              <td>{r.inputs?.objective || r.share_name || "—"}</td>
              <td>
                <span className={`pf-badge ${statusTone(r.status)}`}>{r.status || "UNKNOWN"}</span>
                {isOngoingStatus(r.status) && <span className="pf-run-live"> · ongoing</span>}
              </td>
              <td className="pf-nums">{fmtRelTime(r.created_at)}</td>
              <td className="num">
                <Link className="pf-run-open" to={`/research/${encodeURIComponent(r.id)}`}>
                  Open <ArrowUpRight size={13} aria-hidden="true" />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Interviews tab — seeded video-interview cards with company badges, search
 * across title/company, and industry / channel filters. Timestamps are
 * relative ("2 months ago"); interviews are content seeds, not numbers —
 * there is no live interview feed (documented v1 stub).
 */

import { useMemo, useState } from "react";
import { Play, Video } from "lucide-react";
import { EmptyState, InfoTip } from "../ui";
import type { PortfolioData } from "@/lib/portfolio/types";
import { fmtRelTime } from "@/lib/portfolio/format";

export default function InterviewsTab({ data }: { data: PortfolioData }) {
  const [query, setQuery] = useState("");
  const [industry, setIndustry] = useState("all");
  const [channel, setChannel] = useState("all");

  const industries = useMemo(() => ["all", ...new Set(data.interviews.map((i) => i.industry).filter(Boolean) as string[])], [data.interviews]);
  const channels = useMemo(() => ["all", ...new Set(data.interviews.map((i) => i.channel))], [data.interviews]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.interviews
      .filter(
        (i) =>
          (industry === "all" || i.industry === industry) &&
          (channel === "all" || i.channel === channel) &&
          (!q ||
            i.title.toLowerCase().includes(q) ||
            (i.symbol ?? "").toLowerCase().includes(q) ||
            i.channel.toLowerCase().includes(q)),
      )
      .sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : -1));
  }, [data.interviews, query, industry, channel]);

  // No interview content ships with the product yet — an animated badge says
  // so instead of fabricating entries.
  if (!data.interviews.length) {
    return (
      <div className="pf-sec">
        <div className="pf-empty" style={{ display: "flex", justifyContent: "center", padding: 48 }}>
          <span className="pf-badge" style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "7px 14px" }}>
            <Video size={15} className="pf-bob" aria-hidden="true" />
            Coming soon
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="pf-sec">
      <div className="pf-toolbar">
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input
            className="pf-search"
            type="search"
            placeholder="Search company or interview text"
            aria-label="Search interviews"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select className="pf-select" aria-label="Industry" value={industry} onChange={(e) => setIndustry(e.target.value)}>
            {industries.map((i) => (
              <option key={i} value={i}>
                {i === "all" ? "Industry · All" : i}
              </option>
            ))}
          </select>
          <select className="pf-select" aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
            {channels.map((c) => (
              <option key={c} value={c}>
                {c === "all" ? "Channel · All" : c}
              </option>
            ))}
          </select>
        </div>
        <span className="pf-sec-sub" aria-live="polite">
          {rows.length} {rows.length === 1 ? "interview" : "interviews"}
          <InfoTip label="About interviews">
            Interview records are seeded demo content for the default portfolio; a live feed is a documented v1 stub.
          </InfoTip>
        </span>
      </div>

      {rows.length ? (
        <div className="pf-cards">
          {rows.map((i) => (
            <article className="pf-card" key={i.id}>
              <div
                aria-hidden="true"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  height: 92,
                  background: "var(--surface-recessed)",
                  borderRadius: "var(--pf-r-control)",
                  color: "var(--ink-tertiary)",
                }}
              >
                <Play size={22} />
              </div>
              {i.symbol ? (
                <div style={{ marginTop: 10 }}>
                  <span className="pf-badge">{i.symbol}</span>
                </div>
              ) : null}
              <h3>{i.title}</h3>
              <p className="c-meta">
                {i.channel} · {fmtRelTime(i.publishedAt)}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState>{data.interviews.length ? "No interviews match." : "No interviews yet."}</EmptyState>
      )}
    </div>
  );
}

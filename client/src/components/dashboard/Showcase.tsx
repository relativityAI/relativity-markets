/**
 * Dashboard's showcase — precomputed agent picks for first-time visitors.
 *
 * Reads the two static files the CLI publish step maintains (no API, no
 * auth): `data/index.json` (generated results) and `data/showcase.json`
 * (hand-edited display order). Sections render by their `kind` — the
 * dashboard has one renderer per kind, so a new workflow kind is one branch
 * here, not a redesign. Returns null until data exists: the local install's
 * home is unchanged until a run publishes.
 */
import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";

type ShowcaseStock = { rank: number; ticker: string; company: string; score: number; thesis: string };
type ShowcaseSection = {
    id: string;
    kind: string;
    title: string;
    market: string;
    combo: string;
    asOf: string;
    stocks: ShowcaseStock[];
};
type ShowcaseIndex = { schema: string; generatedAt: string; sections: ShowcaseSection[] };
/** client/public/data/showcase.json — edit it to reorder / feature sections. */
type ShowcaseCfg = { sections?: string[] };

const PANEL = "rounded-[8px] card-edge bg-[var(--surface-floating)]";
const REPO_URL = "https://github.com/relativityAI/relativity-markets";
/** After this, the panel says out loud that the data is aging. */
const STALE_MS = 2 * 24 * 60 * 60 * 1000;

const fmtDate = (iso: string): string => {
    const t = Date.parse(iso);
    return Number.isFinite(t)
        ? new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
        : "";
};

/** One ranked table — the `ranking` kind. Other kinds branch here later. */
function RankingSection({ section }: { section: ShowcaseSection }) {
    return (
        <section aria-label={section.title} className="px-3 pb-3 pt-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 className="font-app-body text-body-sm font-medium text-[var(--ink-primary)]">{section.title}</h3>
                <span className="font-app-body text-micro text-[var(--ink-secondary)]">{fmtDate(section.asOf)}</span>
                {section.combo !== "default" && (
                    <span className="rounded-[4px] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-app-body text-micro text-[var(--ink-secondary)]">
                        {section.combo}
                    </span>
                )}
            </div>
            <table className="mt-2 w-full border-collapse text-left">
                <caption className="sr-only">
                    Top ranked stocks from {section.title}, as of {fmtDate(section.asOf)}
                </caption>
                <thead>
                    <tr className="font-app-body text-micro text-[var(--ink-secondary)]">
                        <th scope="col" className="w-8 py-1 font-normal">#</th>
                        <th scope="col" className="py-1 font-normal">Ticker</th>
                        <th scope="col" className="hidden py-1 font-normal sm:table-cell">Company</th>
                        <th scope="col" className="w-14 py-1 text-right font-normal">Score</th>
                        <th scope="col" className="hidden py-1 pl-4 font-normal md:table-cell">Why</th>
                    </tr>
                </thead>
                <tbody>
                    {section.stocks.map((s) => (
                        <tr key={`${s.rank}-${s.ticker}`} className="border-t border-[var(--hairline)] align-top">
                            <td className="py-1.5 font-app-body text-micro text-[var(--ink-secondary)]">{s.rank}</td>
                            <td className="py-1.5 font-app-body text-body-sm font-medium text-[var(--ink-primary)]">
                                {s.ticker}
                            </td>
                            <td className="hidden py-1.5 font-app-body text-body-sm text-[var(--ink-secondary)] sm:table-cell">
                                {s.company}
                            </td>
                            <td className="py-1.5 text-right font-app-body text-body-sm text-[var(--ink-primary)]">
                                {s.score}
                            </td>
                            <td className="hidden py-1.5 pl-4 font-app-body text-body-sm text-[var(--ink-secondary)] md:table-cell">
                                <span className="line-clamp-2">{s.thesis}</span>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

export default function Showcase() {
    const [index, setIndex] = useState<ShowcaseIndex | null>(null);
    const [cfg, setCfg] = useState<ShowcaseCfg | null>(null);

    // Static files, no API: both fail soft — a missing file just means no
    // showcase (the local install before its first published run).
    useEffect(() => {
        let alive = true;
        Promise.allSettled([
            fetch("/data/index.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
            fetch("/data/showcase.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
        ]).then(([i, c]) => {
            if (!alive) return;
            if (i.status === "fulfilled") setIndex(i.value as ShowcaseIndex);
            if (c.status === "fulfilled") setCfg(c.value as ShowcaseCfg);
        });
        return () => {
            alive = false;
        };
    }, []);

    if (!index?.sections?.length) return null;
    // showcase.json orders; ids it doesn't know still show, at the end.
    const order = Array.isArray(cfg?.sections) ? cfg!.sections! : [];
    const sections = [...index.sections].sort((a, b) => {
        const ia = order.indexOf(a.id);
        const ib = order.indexOf(b.id);
        return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
    });
    const asOf = fmtDate(index.generatedAt);
    const generatedAt = Date.parse(index.generatedAt);
    const stale = Number.isFinite(generatedAt) && Date.now() - generatedAt > STALE_MS;

    return (
        <div className={`${PANEL} mt-4`} data-testid="showcase">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 pt-3">
                <h2 className="font-app-body text-body-sm font-medium text-[var(--ink-primary)]">
                    What the agents picked
                </h2>
                <p className="font-app-body text-micro text-[var(--ink-secondary)]">
                    {asOf ? `Results as of ${asOf}` : ""}
                    {stale ? " · refresh runs on market days" : ""}
                </p>
            </div>
            <div className="mt-1">
                {sections.map((s) =>
                    s.kind === "ranking" ? (
                        <RankingSection key={s.id} section={s} />
                    ) : null,
                )}
            </div>
            <p className="border-t border-[var(--hairline)] px-3 py-2 font-app-body text-micro text-[var(--ink-secondary)]">
                Research output, not investment advice ·{" "}
                <a
                    href={REPO_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline-offset-2 hover:text-[var(--ink-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    Run these agents yourself
                    <ArrowUpRight aria-hidden="true" size={12} />
                </a>
            </p>
        </div>
    );
}

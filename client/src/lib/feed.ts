/**
 * The feed read path — the browser queries PostgREST directly with the
 * PUBLIC anon key. No API hop, no sign-in, no server config: RLS is the
 * whole security model (only `status = 'published'` rows come back, and
 * only for runs that passed the gate).
 *
 * Anything that must WRITE still goes through the runner with the service
 * key — that key never reaches this bundle.
 */
import { supabase, supabaseConfigured } from "./supabase";
import type { OpportunityCard, OpportunityFeedStatus } from "@/db";

/** >72h since the newest card reads stale — the "daily runs are overdue"
 *  badge. ponytail: flat 72h, weekends/holidays don't exempt it. */
const STALE_MS = 72 * 3600_000;
/** Rows per pull — both markets, ~140 days of cards. */
const LIMIT = 5000;

interface FeedRow {
    id: string;
    run_id: string | null;
    workflow: string;
    market: string;
    trade_date: string;
    kind: string;
    ref: string;
    rank: number | null;
    score: number | null;
    rationale: string | null;
    title: string;
    one_liner: string;
    payload: Record<string, unknown> | null;
    created_at: string;
}

/** One Supabase row in the shape every card component already expects. */
function toCard(r: FeedRow): OpportunityCard {
    const payload = (r.payload ?? {}) as Record<string, unknown>;
    const name = typeof payload.name === "string" ? payload.name : null;
    return {
        id: `cloud:${r.id}`,
        kind: r.kind as OpportunityCard["kind"],
        workflow_run_id: null,
        analysis_run_id: null,
        title: r.title,
        one_liner: r.one_liner,
        payload: {
            ...payload,
            cloud: true,
            market: r.market,
            trade_date: r.trade_date,
            score: r.score,
            rank: r.rank,
            rationale: r.rationale,
            run_id: r.run_id,
        },
        created_at: r.created_at,
        run_status: "PUBLISHED",
        symbol: r.kind === "stock" ? r.ref : null,
        share_name: r.kind === "stock" ? (name ?? r.ref) : name,
        source: typeof payload.source === "string" ? payload.source : null,
    };
}

/** Published cards + the status line, newest first. Unconfigured or
 *  unreachable → no cards, never a thrown error: the page must load with an
 *  empty feed, not a crash. 5s memo — the page asks for cards and status in
 *  one breath, and both come from the same two queries. */
let cache: { at: number; value: { cards: OpportunityCard[]; status: OpportunityFeedStatus } } | null = null;

export async function fetchFeed(): Promise<{ cards: OpportunityCard[]; status: OpportunityFeedStatus }> {
    if (cache && Date.now() - cache.at < 5_000) return cache.value;
    const off: OpportunityFeedStatus = { configured: false, kill_switch: false, last_published_at: null, stale: false, cards: 0 };
    if (!supabaseConfigured) return { cards: [], status: off };

    const [cardsRes, flagsRes] = await Promise.all([
        supabase.from("feed_cards").select("*").eq("status", "published").order("created_at", { ascending: false }).limit(LIMIT),
        supabase.from("feed_flags").select("key,value"),
    ]);
    if (cardsRes.error) {
        console.warn("[feed]", cardsRes.error.message);
        return { cards: [], status: off };
    }

    const rows = (cardsRes.data ?? []) as FeedRow[];
    const flags = new Map((flagsRes.data ?? []).map((f: { key: string; value: unknown }) => [f.key, f.value]));
    const newest = rows[0]?.created_at ?? null;
    cache = {
        at: Date.now(),
        value: {
            cards: rows.map(toCard),
            status: {
                configured: true,
                kill_switch: flags.get("kill_switch") === true,
                last_published_at: newest,
                stale: !!newest && Date.now() - new Date(newest).getTime() > STALE_MS,
                cards: rows.length,
            },
        },
    };
    return cache.value;
}

export interface FeedStep {
    run_id: string;
    seq: number;
    node_id: string;
    kind: string;
    label: string | null;
    entity: string | null;
    status: string;
    output: Record<string, any> | null;
    report: string | null;
}

/** One run's intermediates — the industry table, every screening report,
 *  the analyses, the final ranking. Public read (published runs only). */
export async function fetchRunSteps(runId: string): Promise<FeedStep[]> {
    if (!supabaseConfigured || !runId) return [];
    const { data, error } = await supabase
        .from("feed_steps")
        .select("*")
        .eq("run_id", runId)
        .order("seq", { ascending: true });
    if (error) {
        console.warn("[feed]", error.message);
        return [];
    }
    return (data ?? []) as FeedStep[];
}

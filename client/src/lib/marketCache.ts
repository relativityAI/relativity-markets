/**
 * Homepage market data — a module TTL cache so leaving home and coming back
 * doesn't refetch what Yahoo just answered. Yahoo's numbers are never live
 * (quotes lag minutes behind the tape even on its fastest feeds), so holding
 * a copy for a few minutes loses nothing. Failures are never cached — a
 * Yahoo hiccup must not pin an empty board for the whole TTL — and an
 * in-flight call is shared, so two components asking the same question ride
 * one request.
 *
 * Entries also persist to sessionStorage, so a page refresh — which would
 * otherwise wipe the module cache and re-fire every market call — reads what
 * this tab already has. The TTL still rules: anything older is refetched.
 * Per-tab, not localStorage: a fresh tab should ask once for fresh numbers.
 */
const SESSION_KEY = "relativity.marketCache";

type Entry = { at: number; data: unknown };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();

// Hydrate once at module load — everything this tab already fetched is here.
try {
    const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "{}") as Record<string, Entry>;
    for (const [key, entry] of Object.entries(stored)) {
        if (entry && typeof entry.at === "number" && "data" in entry) cache.set(key, entry);
    }
} catch { /* private mode / corrupt store — the memory cache carries on */ }

/** Write-through: the next refresh starts where this call ended. */
function store(key: string, entry: Entry) {
    cache.set(key, entry);
    try {
        const all = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "{}") as Record<string, Entry>;
        all[key] = entry;
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(all));
    } catch { /* quota / private mode — the memory cache still serves this tab */ }
}

export function cachedJson<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.data as T);
    const pending = inflight.get(key);
    if (pending) return pending as Promise<T>;
    const p = load()
        .then((data) => {
            store(key, { at: Date.now(), data });
            return data;
        })
        .finally(() => {
            inflight.delete(key);
        });
    inflight.set(key, p);
    return p;
}

/** Drop one entry — for callers whose event ("a run just finished") outranks
 *  the TTL and need the next read to hit the wire. */
export function bustCachedJson(key: string) {
    cache.delete(key);
    try {
        const all = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "{}") as Record<string, Entry>;
        delete all[key];
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(all));
    } catch { /* the memory delete already took effect for this tab */ }
}

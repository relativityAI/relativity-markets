import { useSyncExternalStore } from "react";

/** The market every surface follows — ONE switch for the whole app: the
 *  navbar's ticker tape, the home widgets, anything that quotes a market.
 *  It is set once and remembered across pages and reloads (localStorage),
 *  so a page never silently reverts the choice the user already made.
 *
 *  A module store rather than a context: the navbar and the dashboard are
 *  siblings under different routes, and this needs no provider between
 *  them. `useMarketRegion` subscribes the component to it. */
export type MarketRegion = "us" | "in";

const STORAGE_KEY = "relativity.marketRegion";

const listeners = new Set<() => void>();

function read(): MarketRegion {
    try {
        return window.localStorage.getItem(STORAGE_KEY) === "in" ? "in" : "us";
    } catch {
        // Storage blocked (private mode) — start on the default market.
        return "us";
    }
}

let region: MarketRegion = read();

/** The current market, for code outside React (config builders). */
export function getMarketRegion(): MarketRegion {
    return region;
}

/** Switch the market for the whole app — persists, then notifies every
 *  subscriber (the navbar toggle, the tape, the home widgets). */
export function setMarketRegion(next: MarketRegion): void {
    if (next === region) return;
    region = next;
    try {
        window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
        // Persist failed — the choice still holds for this tab.
    }
    for (const notify of listeners) notify();
}

function subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    return () => {
        listeners.delete(onChange);
    };
}

/** `const [region, setRegion] = useMarketRegion()` — the app-wide market,
 *  read and written from anywhere. */
export function useMarketRegion(): [MarketRegion, (next: MarketRegion) => void] {
    const current = useSyncExternalStore(subscribe, getMarketRegion, getMarketRegion);
    return [current, setMarketRegion];
}

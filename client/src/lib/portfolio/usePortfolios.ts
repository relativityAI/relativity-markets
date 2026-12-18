/**
 * Portfolio state — list/create/rename/delete plus full-payload saves, with
 * the active portfolio mirrored to localStorage (the Watchlist's
 * `relativity.watchlist.active` convention).
 *
 * Bootstrap is StrictMode-safe: one guarded fetch, active id falls back to
 * the first row when the stored id is gone.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { PortfolioService, type PortfolioRow } from "@/db";
import type { PortfolioData } from "./types";

const ACTIVE_KEY = "relativity.portfolio.active";

/** A fresh portfolio's payload — benchmark defaults to the Nifty 50. */
export function emptyPortfolioData(): PortfolioData {
  return {
    trades: [],
    dividends: [],
    benchmarks: [{ symbol: "^NSEI", label: "Nifty 50" }],
    interviews: [],
    navSeries: {},
  };
}

export interface UsePortfolios {
  portfolios: PortfolioRow[];
  active: PortfolioRow | null;
  loading: boolean;
  error: string | null;
  /** Switch the active portfolio (persists the choice). */
  select: (id: string) => void;
  create: (name: string) => Promise<PortfolioRow>;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Full-payload save — optimistic, rolls back on failure. */
  save: (data: PortfolioData) => Promise<void>;
}

export function usePortfolios(): UsePortfolios {
  const [portfolios, setPortfolios] = useState<PortfolioRow[]>([]);
  const [activeId, setActiveId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACTIVE_KEY);
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const booted = useRef(false);

  useEffect(() => {
    if (booted.current) return; // StrictMode double-mount
    booted.current = true;
    PortfolioService.list()
      .then((rows) => {
        setPortfolios(rows);
        const stored = (() => {
          try {
            return localStorage.getItem(ACTIVE_KEY);
          } catch {
            return null;
          }
        })();
        const next = rows.find((r) => r.id === stored)?.id ?? rows[0]?.id ?? null;
        setActiveId(next);
        if (next) {
          try {
            localStorage.setItem(ACTIVE_KEY, next);
          } catch {
            /* private mode */
          }
        }
        setError(null);
      })
      .catch((e) => setError(e?.response?.data?.error || e?.message || "Could not load portfolios"))
      .finally(() => setLoading(false));
  }, []);

  const select = useCallback((id: string) => {
    setActiveId(id);
    try {
      localStorage.setItem(ACTIVE_KEY, id);
    } catch {
      /* private mode */
    }
  }, []);

  const active = portfolios.find((p) => p.id === activeId) ?? null;

  const create = useCallback(async (name: string) => {
    const row = await PortfolioService.create(name, emptyPortfolioData());
    setPortfolios((prev) => [...prev, row]);
    setActiveId(row.id);
    try {
      localStorage.setItem(ACTIVE_KEY, row.id);
    } catch {
      /* private mode */
    }
    return row;
  }, []);

  const rename = useCallback(async (id: string, name: string) => {
    const row = await PortfolioService.update(id, { name });
    setPortfolios((prev) => prev.map((p) => (p.id === id ? row : p)));
  }, []);

  const remove = useCallback(async (id: string) => {
    await PortfolioService.delete(id);
    setPortfolios((prev) => {
      const next = prev.filter((p) => p.id !== id);
      setActiveId((cur) => {
        if (cur !== id) return cur;
        const fallback = next[0]?.id ?? null;
        try {
          if (fallback) localStorage.setItem(ACTIVE_KEY, fallback);
          else localStorage.removeItem(ACTIVE_KEY);
        } catch {
          /* private mode */
        }
        return fallback;
      });
      return next;
    });
  }, []);

  const save = useCallback(
    async (data: PortfolioData) => {
      if (!activeId) return;
      const id = activeId;
      const snapshot = portfolios;
      // Optimistic: swap the payload in immediately, roll back on failure.
      setPortfolios((prev) => prev.map((p) => (p.id === id ? { ...p, data } : p)));
      try {
        const row = await PortfolioService.update(id, { data });
        setPortfolios((prev) => prev.map((p) => (p.id === id ? row : p)));
      } catch (e) {
        setPortfolios(snapshot);
        throw e;
      }
    },
    [activeId, portfolios],
  );

  return { portfolios, active, loading, error, select, create, rename, remove, save };
}

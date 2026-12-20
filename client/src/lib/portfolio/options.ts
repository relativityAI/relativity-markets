/**
 * Real option data — chain lookups, the two-point daily mid series that
 * feeds buildSummary's price resolution, the ^TNX risk-free rate, and
 * Black-Scholes greeks via `options-greeks`.
 *
 * Honesty rules, mirroring usePrices.ts: quotes come from the server's
 * /options/:symbol proxy (Yahoo, 15-min cached) and nothing is invented
 * when a chain fails — a position whose chain doesn't answer contributes
 * no series point, so math.ts falls back to cost basis on its own. Chains
 * cache in-module for 10 min keyed `symbol:date`; fetches bump a version
 * counter the hooks re-collect through (never setState inside the effect).
 *
 * Units follow the options-greeks README: delta per 1.00 of underlying,
 * gamma per 1.00 squared, vega per 1.00 of vol (100 vol points), theta per
 * year of calendar time (`thetaPerDay` = theta / 365), vol and rate as
 * decimals (0.25 = 25%). Chain money is the listing's native currency;
 * the hooks convert to the display currency at the boundary, like usePrices.
 */

import { useEffect, useMemo, useState } from "react";
import { greeks, impliedVol } from "options-greeks";
import { API_BASE } from "@/db";
import type { NavPoint } from "./types";
import { convert, fxReady, loadFx } from "./fx";
import { fmtDate, getDisplayCurrency } from "./format";

/** Module cache lifetime — the server itself caches chains for 15 min. */
const CHAIN_TTL_MS = 10 * 60_000;
const MS_PER_DAY = 86_400_000;
/** Disclosed stand-in when the ^TNX feed can't answer — never a guess per call. */
const FALLBACK_RATE = 0.045;

/* ── chain ─────────────────────────────────────────────────────────────────── */

/** One contract line from `GET /options/:symbol`. */
export interface OptionContract {
  /** YYYY-MM-DD of the chain bucket; null when Yahoo omitted it. */
  expiry: string | null;
  side: "call" | "put";
  strike: number;
  last: number | null;
  bid: number | null;
  ask: number | null;
  /** Change vs previous close, in the quote's currency. */
  change: number | null;
  volume: number | null;
  openInterest: number | null;
  /** Implied volatility, decimal (0.25 = 25%). */
  iv: number | null;
  contract: string | null;
  lastTradeDate: string | null;
}

/** `GET /options/:symbol` payload — nearest expiry unless `date` was given. */
export interface OptionChain {
  symbol: string;
  /** Unix seconds, ascending. */
  expirationDates: number[];
  /** YYYY-MM-DD of the bucket returned, null when unknown. */
  expiry: string | null;
  contracts: OptionContract[];
}

/** The terms a holding/trade carries for one contract. */
export interface OptionTerms {
  symbol: string;
  /** The traded underlying (AAPL for an AAPL call) — chain lookups. */
  underlying?: string;
  strike?: number;
  /** YYYY-MM-DD expiry. */
  expiry?: string;
  optionSide?: "call" | "put";
  /** Instrument's native currency — chain quotes ride it. */
  currency?: "INR" | "USD";
}

const chainCache = new Map<string, { at: number; chain: OptionChain }>();
const chainInflight = new Map<string, Promise<OptionChain>>();

/**
 * The chain for `symbol` — nearest expiry, or the expiration containing
 * `dateSecs` (unix seconds, straight from `expirationDates`). Cached
 * in-module for 10 min; concurrent callers share one request. Rejects on
 * a Yahoo failure — callers treat that as "no data", never as a quote.
 */
export function fetchChain(symbol: string, dateSecs?: number, signal?: AbortSignal): Promise<OptionChain> {
  const key = `${symbol}:${dateSecs ?? "nearest"}`;
  const hit = chainCache.get(key);
  if (hit && Date.now() - hit.at < CHAIN_TTL_MS) return Promise.resolve(hit.chain);
  const shared = chainInflight.get(key);
  if (shared) return shared;
  const url =
    dateSecs == null
      ? `${API_BASE}/options/${encodeURIComponent(symbol)}`
      : `${API_BASE}/options/${encodeURIComponent(symbol)}?date=${dateSecs}`;
  const task = fetch(url, signal ? { signal } : undefined)
    .then(async (res) => {
      if (!res.ok) throw new Error(`options ${symbol}: ${res.status}`);
      const json = (await res.json()) as OptionChain;
      if (!Array.isArray(json.contracts)) throw new Error(`options ${symbol}: bad payload`);
      chainCache.set(key, { at: Date.now(), chain: json });
      return json;
    })
    .finally(() => {
      chainInflight.delete(key);
    });
  chainInflight.set(key, task);
  return task;
}

const todayISO = (): string => new Date().toISOString().slice(0, 10);
const isoOfSecs = (s: number): string => new Date(s * 1000).toISOString().slice(0, 10);

/**
 * The chain that can contain `terms`: nearest first, then — when the
 * position's expiry isn't the bucket Yahoo returned — the matching entry
 * from `expirationDates`. Null when the expiry isn't listed at all
 * (expired/delisted contract): nothing honest to match against.
 */
async function resolveChain(terms: OptionTerms): Promise<OptionChain | null> {
  const sym = terms.underlying || terms.symbol;
  let chain = await fetchChain(sym);
  if (terms.expiry && chain.expiry !== terms.expiry) {
    const sec = chain.expirationDates.find((d) => isoOfSecs(d) === terms.expiry);
    if (sec != null) chain = await fetchChain(sym, sec);
    else if (chain.expiry != null) return null;
  }
  return chain;
}

/**
 * The contract matching a position's strike/side/expiry, or null.
 *
 * A holding's strike is already converted to the display currency by
 * math.ts (at the expiry date), so a chain's native strike is converted
 * the same way before comparing — a US contract in an INR book matches.
 */
export function findContract(chain: OptionChain, terms: OptionTerms): OptionContract | null {
  const { strike, optionSide, expiry } = terms;
  if (strike == null || !optionSide) return null;
  const disp = getDisplayCurrency();
  const native = terms.currency ?? disp;
  const at = expiry ?? todayISO();
  return (
    chain.contracts.find((c) => {
      if (c.side !== optionSide) return false;
      if (expiry && c.expiry && c.expiry !== expiry) return false;
      const k = native === disp ? c.strike : convert(c.strike, native, disp, at);
      return Math.abs(k - strike) <= Math.max(1e-6, Math.abs(strike) * 1e-9);
    }) ?? null
  );
}

/** (bid+ask)/2 when both quote, else `last` — null when neither. */
export function midOf(c: OptionContract): number | null {
  if (c.bid != null && c.ask != null && c.bid + c.ask > 0) return (c.bid + c.ask) / 2;
  return c.last;
}

/**
 * "255C · 18 Dec 2026" for a contract's terms — null unless both strike
 * and side are known. A holding's strike is display currency (math.ts
 * converted it), so it is divided back to the listing currency for the
 * label: a US contract reads 255, not 21,216.
 */
export function contractLabel(terms: OptionTerms): string | null {
  const { strike, optionSide, expiry } = terms;
  if (strike == null || !optionSide) return null;
  const disp = getDisplayCurrency();
  const native = terms.currency ?? disp;
  const k = native === disp ? strike : convert(strike, disp, native, expiry ?? todayISO());
  const shown = String(Math.round(k * 100) / 100);
  const side = optionSide === "call" ? "C" : "P";
  return expiry ? `${shown}${side} · ${fmtDate(expiry)}` : `${shown}${side}`;
}

/** Calendar days from today to `expiry`; negative once past (NaN if unparseable). */
export function daysToExpiry(expiry: string): number {
  const end = Date.parse(`${expiry}T00:00:00Z`);
  if (Number.isNaN(end)) return Number.NaN;
  return (end - Date.parse(`${todayISO()}T00:00:00Z`)) / MS_PER_DAY;
}

/* ── daily mid series ──────────────────────────────────────────────────────── */

const seriesCache = new Map<string, NavPoint[]>();

const posKey = (t: OptionTerms): string =>
  [t.symbol, t.underlying ?? "", t.strike ?? "", t.expiry ?? "", t.optionSide ?? "", t.currency ?? ""].join("|");

/** Parse a posKey back — both hooks key their state on this string. */
function parsePosKey(key: string): OptionTerms {
  const [symbol, underlying, strike, expiry, optionSide, currency] = key.split("|");
  return {
    symbol,
    underlying: underlying || undefined,
    strike: strike ? Number(strike) : undefined,
    expiry: expiry || undefined,
    optionSide: (optionSide || undefined) as OptionTerms["optionSide"],
    currency: (currency || undefined) as OptionTerms["currency"],
  };
}

/** True once FX rates are in memory — loads them once, else false. */
async function ensureFx(): Promise<boolean> {
  if (fxReady()) return true;
  await loadFx().catch(() => undefined);
  return fxReady();
}

/**
 * Daily mid series per option position, keyed by the position's symbol —
 * `[{yesterday, mid − change}, {today, mid}]` in the display currency,
 * the previous point dropped when Yahoo carries no change. This is the
 * `series` buildSummary resolves option value and today's P&L from; a
 * position with no chain contributes nothing (cost-basis fallback).
 */
export function useOptionPrices(positions: OptionTerms[]): Record<string, NavPoint[]> {
  const key = positions.map(posKey).join(",");
  // Bumped when fetches land so the render re-reads the module cache.
  const [version, setVersion] = useState(0);
  const items = useMemo(() => (key ? key.split(",").map(parsePosKey) : []), [key]);

  useEffect(() => {
    if (!items.length) return;
    let cancelled = false;
    const tasks = items.map(async (p) => {
      if (p.strike == null || !p.optionSide) {
        seriesCache.delete(p.symbol);
        return;
      }
      try {
        const chain = await resolveChain(p);
        const c = chain ? findContract(chain, p) : null;
        const mid = c ? midOf(c) : null;
        if (c == null || mid == null || !(mid > 0)) {
          seriesCache.delete(p.symbol); // unresolvable — fall back honestly
          return;
        }
        const disp = getDisplayCurrency();
        const native = p.currency ?? disp;
        if (native !== disp && !(await ensureFx())) {
          seriesCache.delete(p.symbol); // rates missing — never a wrong-currency number
          return;
        }
        const conv = (v: number, date: string) => (native === disp ? v : convert(v, native, disp, date));
        const today = todayISO();
        const yesterday = new Date(Date.now() - MS_PER_DAY).toISOString().slice(0, 10);
        const pts: NavPoint[] = [];
        if (c.change != null) {
          const prev = conv(mid - c.change, yesterday);
          if (prev > 0) pts.push({ date: yesterday, price: prev });
        }
        pts.push({ date: today, price: conv(mid, today) });
        seriesCache.set(p.symbol, pts);
      } catch {
        seriesCache.delete(p.symbol); // dead endpoint — cost basis, not a fabricated quote
      }
    });
    Promise.allSettled(tasks).then(() => {
      if (!cancelled) setVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [items]);

  // Re-collect whenever the cache may have changed: after a fetch lands
  // (`version`) or when the positions change (useMemo deps).
  return useMemo(() => {
    void version; // re-read the module cache when a fetch lands
    const out: Record<string, NavPoint[]> = {};
    for (const p of items) {
      const pts = seriesCache.get(p.symbol);
      if (pts?.length) out[p.symbol] = pts;
    }
    return out;
  }, [items, version]);
}

/* ── risk-free rate ────────────────────────────────────────────────────────── */

let rfCache: { rate: number; source: "tnx" | "fallback" } | null = null;
let rfInflight: Promise<{ rate: number; source: "tnx" | "fallback" }> | null = null;

/** ^TNX close as a decimal — Yahoo quotes both 4.35 and 43.5 for 4.35%. */
async function riskFreeRateInfo(): Promise<{ rate: number; source: "tnx" | "fallback" }> {
  if (rfCache) return rfCache;
  if (rfInflight) return rfInflight;
  rfInflight = (async () => {
    try {
      const res = await fetch(`${API_BASE}/stocks/${encodeURIComponent("^TNX")}/candles?range=5d`);
      if (!res.ok) throw new Error(`tnx: ${res.status}`);
      const json = (await res.json()) as { candles?: { close: number }[] };
      const closes = (json.candles ?? []).map((c) => c.close).filter((n) => Number.isFinite(n));
      if (!closes.length) throw new Error("tnx: empty");
      let y = closes[closes.length - 1];
      if (y > 20) y /= 10; // index-quote convention (43.5) → percent (4.35)
      const rate = Math.min(0.15, Math.max(0, y / 100));
      rfCache = { rate, source: "tnx" };
      return rfCache;
    } catch {
      rfInflight = null; // transient — the next caller retries the feed
      return { rate: FALLBACK_RATE, source: "fallback" as const };
    }
  })();
  return rfInflight;
}

/** Risk-free rate (decimal) for pricing: the ^TNX 10Y close, else 4.5% —
 *  callers disclose the fallback (see `useContractGreeks`'s note). */
export function riskFreeRate(): Promise<number> {
  return riskFreeRateInfo().then((r) => r.rate);
}

/* ── greeks ────────────────────────────────────────────────────────────────── */

const spotCache = new Map<string, { at: number; spot: number | null }>();

/** The underlying's last close in its native listing currency (5d candles). */
async function nativeSpot(symbol: string, currency: "INR" | "USD"): Promise<number | null> {
  const key = `${symbol}:${currency}`;
  const hit = spotCache.get(key);
  if (hit && Date.now() - hit.at < CHAIN_TTL_MS) return hit.spot;
  const src = currency === "USD" ? "" : "&source=nse";
  const res = await fetch(`${API_BASE}/stocks/${encodeURIComponent(symbol)}/candles?range=5d${src}`);
  if (!res.ok) throw new Error(`spot ${symbol}: ${res.status}`);
  const json = (await res.json()) as { candles?: { close: number }[] };
  const closes = (json.candles ?? []).map((c) => c.close).filter((n) => Number.isFinite(n));
  const spot = closes.length ? closes[closes.length - 1] : null;
  spotCache.set(key, { at: Date.now(), spot });
  return spot;
}

export interface PositionGreeks {
  /** ∂V/∂S — per 1.00 of underlying. */
  delta: number;
  /** ∂²V/∂S² — per 1.00 of underlying, squared. */
  gamma: number;
  /** ∂V/∂σ — per 1.00 of vol (100 vol points). */
  vega: number;
  /** −∂V/∂T — per year of calendar time (options-greeks' `theta`). */
  theta: number;
  /** `theta` / 365 — value lost per calendar day. */
  thetaPerDay: number;
  /** Theoretical premium, in the spot/strike currency. */
  price: number;
}

/**
 * Black-Scholes greeks for one position — null when any real input is
 * missing (no IV, no spot, expired) or options-greeks rejects the rest
 * (it throws RangeError on malformed input; shown as "—", never guessed).
 * `spot` and `strike` must share one currency; `iv` and `rate` are
 * decimals; time to expiry is calendar days / 365 per the package docs.
 */
export function positionGreeks(opts: {
  strike?: number;
  expiry?: string;
  optionSide?: "call" | "put";
  iv?: number | null;
  spot?: number | null;
  rate?: number;
}): PositionGreeks | null {
  const { strike, expiry, optionSide, iv, spot, rate } = opts;
  if (!expiry || !optionSide || strike == null || iv == null || spot == null || rate == null) return null;
  if (!(strike > 0) || !(spot > 0) || !(iv > 0) || !Number.isFinite(rate)) return null;
  const days = daysToExpiry(expiry);
  if (!Number.isFinite(days) || days <= 0) return null; // expired — no honest greek
  try {
    const g = greeks({ type: optionSide, spot, strike, rate, vol: iv, time: days / 365 });
    return { delta: g.delta, gamma: g.gamma, vega: g.vega, theta: g.theta, thetaPerDay: g.thetaPerDay, price: g.price };
  } catch {
    return null;
  }
}

/**
 * IV implied from an observed premium (mid/last) — null when the price is
 * outside no-arbitrage bounds (impliedVol → NaN) or equals intrinsic
 * (→ 0): a stale quote must not masquerade as a vol.
 */
export function impliedFromMid(
  type: "call" | "put",
  spot: number,
  strike: number,
  rate: number,
  time: number,
  mid: number,
): number | null {
  if (!(spot > 0) || !(strike > 0) || !(time > 0) || !(mid > 0) || !Number.isFinite(rate)) return null;
  try {
    const iv = impliedVol({ type, spot, strike, rate, time, price: mid });
    return Number.isFinite(iv) && iv > 0 ? iv : null;
  } catch {
    return null;
  }
}

export interface ContractGreeks {
  /** Underlying last close, display currency — the greeks' spot. */
  spot: number | null;
  /** IV used for pricing: Yahoo's, else one implied from the mid. */
  iv: number | null;
  ivFrom: "yahoo" | "mid" | null;
  openInterest: number | null;
  /** Risk-free rate actually used (decimal) — callers disclose it. */
  rate: number;
  /** Where `rate` came from — "fallback" is a disclosed stand-in, not the feed. */
  rateFrom: "tnx" | "fallback";
  delta: number | null;
  gamma: number | null;
  vega: number | null;
  /** θ per calendar day (the package's `thetaPerDay`). */
  thetaPerDay: number | null;
  /** Theoretical premium, display currency. */
  theoretical: number | null;
}

const greeksCache = new Map<string, { at: number; data: ContractGreeks | null }>();

/**
 * Resolve one contract's greeks from real inputs only: chain IV (or an IV
 * implied from the mid), the underlying's last close and the ^TNX rate.
 * Every missing input nulls its own fields; a chain Yahoo can't answer
 * caches a null for 10 min so an expand doesn't hammer a dead endpoint.
 */
async function loadContractGreeks(terms: OptionTerms): Promise<ContractGreeks | null> {
  const key = posKey(terms);
  const hit = greeksCache.get(key);
  if (hit && Date.now() - hit.at < CHAIN_TTL_MS) return hit.data;
  let data: ContractGreeks | null = null;
  try {
    const chain = await resolveChain(terms);
    const c = chain ? findContract(chain, terms) : null;
    if (chain && c) {
      const { rate, source: rateFrom } = await riskFreeRateInfo();
      const disp = getDisplayCurrency();
      const native = terms.currency ?? disp;
      const at = terms.expiry ?? todayISO();
      // Spot and strike must share one currency — greeks only make sense
      // when the quote units and the strike units agree.
      let spot: number | null = null;
      const s = await nativeSpot(terms.underlying || terms.symbol, native);
      if (s != null) {
        if (native === disp) spot = s;
        else if (await ensureFx()) spot = convert(s, native, disp, todayISO());
      }
      const mid = midOf(c);
      const strike = native === disp ? c.strike : convert(c.strike, native, disp, at);
      const time = daysToExpiry(terms.expiry ?? c.expiry ?? "") / 365;
      let iv = c.iv;
      let ivFrom: "yahoo" | "mid" | null = iv != null ? "yahoo" : null;
      if (iv == null && spot != null && mid != null && mid > 0 && time > 0) {
        iv = impliedFromMid(c.side, spot, strike, rate, time, mid);
        ivFrom = iv != null ? "mid" : null;
      }
      const g =
        iv != null && spot != null
          ? positionGreeks({ strike, expiry: terms.expiry ?? c.expiry ?? undefined, optionSide: c.side, iv, spot, rate })
          : null;
      data = {
        spot,
        iv,
        ivFrom,
        openInterest: c.openInterest,
        rate,
        rateFrom,
        delta: g?.delta ?? null,
        gamma: g?.gamma ?? null,
        vega: g?.vega ?? null,
        thetaPerDay: g?.thetaPerDay ?? null,
        theoretical: g?.price ?? null,
      };
    }
  } catch {
    data = null; // dead endpoint — "—", never a fabricated number
  }
  greeksCache.set(key, { at: Date.now(), data });
  return data;
}

export interface ContractGreeksState {
  /** "loading" until the chain resolves; "fail" when nothing honest could. */
  status: "loading" | "ok" | "fail";
  data: ContractGreeks | null;
}

/**
 * One contract's greeks, fetched the first time its row expands and
 * cached per contract for 10 min — collapsing and re-expanding is instant.
 */
export function useContractGreeks(terms: OptionTerms): ContractGreeksState {
  const key = posKey(terms);
  const [version, setVersion] = useState(0);
  const parsed = useMemo(() => parsePosKey(key), [key]);

  useEffect(() => {
    if (parsed.strike == null || !parsed.optionSide) return; // nothing to price
    const hit = greeksCache.get(key);
    if (hit && Date.now() - hit.at < CHAIN_TTL_MS) return; // fresh — the memo already sees it
    let cancelled = false;
    loadContractGreeks(parsed).then(() => {
      if (!cancelled) setVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [key, parsed]);

  return useMemo(() => {
    void version; // re-read the module cache when a fetch lands
    if (parsed.strike == null || !parsed.optionSide) return { status: "fail" as const, data: null };
    const hit = greeksCache.get(key);
    if (!hit) return { status: "loading" as const, data: null };
    return hit.data
      ? ({ status: "ok" as const, data: hit.data })
      : ({ status: "fail" as const, data: null });
  }, [key, parsed, version]);
}

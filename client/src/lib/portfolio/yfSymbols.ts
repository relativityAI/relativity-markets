/**
 * yfSymbols — the asset options this portfolio offers, mapped to the Yahoo
 * Finance (yfinance) symbols they actually price under, for the US and the
 * Indian market.
 *
 * Only classes Yahoo can quote are offered in the Add-trade dialog: bonds,
 * property, PPF-style accruals and other non-listed assets were dropped from
 * the picker (rows of those kinds saved before the cut still render — the
 * `AssetKind` union keeps them for old payloads and broker imports).
 *
 * `yfTicker` is the client-side twin of the server's `toYahooSymbol`: a bare
 * NSE symbol rides `.NS`, BSE `.BO`, and anything already carrying a suffix,
 * a `^` index or a `=futures` root is left alone.
 */

import type { AssetKind } from "./types";
import { getMarketRegion, type MarketRegion } from "@/lib/marketRegion";

export interface YfAssetOption {
  kind: AssetKind;
  label: string;
  /** Example Yahoo ticker on a US listing. */
  us: string;
  /** Example Yahoo ticker on an Indian listing (NSE). */
  in: string;
  /** The line the symbol field hints with. */
  hint: string;
}

/** Every offered asset class, with its Yahoo symbol convention per market. */
export const YF_ASSETS: YfAssetOption[] = [
  {
    kind: "stock",
    label: "Stock",
    us: "AAPL",
    in: "RELIANCE.NS",
    hint: "US: AAPL · India: RELIANCE.NS (NSE) or RELIANCE.BO (BSE)",
  },
  {
    kind: "etf",
    label: "ETF",
    us: "SPY",
    in: "NIFTYBEES.NS",
    hint: "US: SPY · India: NIFTYBEES.NS, BANKBEES.NS",
  },
  {
    kind: "mutual_fund",
    label: "Mutual fund",
    us: "VTSAX",
    in: "MF:120503",
    hint: "US: fund ticker (VTSAX) · India: AMFI scheme on the NAV feed",
  },
  {
    kind: "option",
    label: "Option",
    us: "AAPL",
    in: "RELIANCE",
    hint: "Underlying ticker — Yahoo's chain prices the contract",
  },
];

export const YF_KINDS: { value: AssetKind; label: string }[] = YF_ASSETS.map((a) => ({
  value: a.kind,
  label: a.label,
}));

/** The offered option for a kind, if the kind is still offered. */
export const yfAssetOf = (kind: AssetKind): YfAssetOption | undefined =>
  YF_ASSETS.find((a) => a.kind === kind);

/** The example ticker for the kind under the app's current market. */
export const yfExample = (kind: AssetKind, region: MarketRegion = getMarketRegion()): string =>
  yfAssetOf(kind)?.[region] ?? "";

/** The symbol field's placeholder line for the kind (both markets). */
export const yfHint = (kind: AssetKind): string => yfAssetOf(kind)?.hint ?? "";

/**
 * The Yahoo ticker for a symbol under a market hint: "nse" → `.NS`,
 * "bse" → `.BO`, anything else (US listings, indexes, futures, symbols that
 * already carry a suffix) stays exactly as typed.
 */
export function yfTicker(symbol: string, source?: string): string {
  const sym = String(symbol || "").trim();
  if (!sym || sym.includes(".") || sym.startsWith("^") || sym.includes("=")) return sym;
  const ex = (source || "").toLowerCase();
  return ex === "nse" ? `${sym}.NS` : ex === "bse" ? `${sym}.BO` : sym;
}

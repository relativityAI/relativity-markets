/**
 * Broker tradebook import — read a CSV/XLSX export, map it onto Trade rows.
 *
 * One alias-driven mapper powers every broker. An adapter only contributes a
 * label, a date convention and one distinctive header used to name the file
 * in the preview — so "adding a broker" is one line of data, not a parser.
 *
 * Rows are never thrown away silently: anything unmappable lands in `skipped`
 * with a reason the preview shows. Bad input degrades to a report, not a
 * crash. Options, futures and crypto contracts are skipped by design (v1
 * imports equity, ETF, mutual fund and bond trades only).
 *
 * Parsing is client-side and lazy: `xlsx` is dynamic-imported on first file
 * so it never lands in the portfolio page's initial bundle.
 */

import type { AssetKind, TradeSide } from "./types";

export type Currency = "INR" | "USD";

/** A trade as it came out of the file — ids/source/upload are stamped at commit. */
export interface MappedTrade {
  date: string;
  side: TradeSide;
  symbol: string;
  name: string;
  kind: AssetKind;
  qty: number;
  price: number;
  charges?: number;
}

export interface SkippedRow {
  /** 1-based sheet row, so the number matches what the user sees in Excel. */
  row: number;
  reason: string;
}

export interface ParsedImport {
  adapterId: string;
  label: string;
  currency: Currency;
  trades: MappedTrade[];
  skipped: SkippedRow[];
}

/** The file once read: normalized header names + row objects keyed by them. */
export interface RawSheet {
  headers: string[];
  rows: Record<string, unknown>[];
  /** Snapshot statements date themselves in the title ("… as on 21-12-2026"). */
  asOf?: string;
}

export interface Adapter {
  id: string;
  label: string;
  region: "IN" | "US";
  /** A normalized header that only this broker's export carries. */
  hint?: string;
}

/* ── column groups ───────────────────────────────────────────────────────
 * Ordered by preference: the first alias present in the header row wins.
 * Normalized as lowercase, non-alphanumerics → "_". */

const COLS = {
  date: [
    "trade_date", "activity_date", "run_date", "transaction_date",
    "execution_date", "execution_date_and_time", "date", "date_time", "filled_time",
  ],
  side: ["trade_type", "buy_sell", "transaction_type", "side", "action", "trans_code", "activity_type", "type"],
  symbol: ["symbol", "tradingsymbol", "trading_symbol", "ticker", "instrument", "security", "scrip", "scrip_code"],
  name: ["stock_name", "security_name", "company_name", "instrument_name", "name", "description"],
  qty: ["quantity", "qty", "filled", "units", "share_quantity"],
  price: ["price", "trade_price", "avg_price", "average_price", "execution_price", "unit_price", "price_usd"],
  value: ["value", "net_amount", "amount", "total", "trade_value", "proceeds"],
  charges: [
    "charges", "fees_comm", "fees_and_comm", "ib_commission", "commission",
    "commissions", "brokerage", "fees", "total_charges",
  ],
  kind: ["asset_type", "instrument_type", "security_type", "category", "type"],
  status: ["order_status", "status", "transaction_status"],
  isin: ["isin"],
} as const;

/**
 * Brokers we can name on sight. Everything else still imports — it just
 * shows as "CSV tradebook" until it carries one of these headers.
 * ponytail: hint-driven detection only; a per-broker column map would buy
 * nothing the generic mapper doesn't already do.
 */
export const ADAPTERS: Adapter[] = [
  { id: "template", label: "Portfolio template", region: "IN", hint: "folio" },
  { id: "zerodha", label: "Zerodha", region: "IN", hint: "trade_id" },
  { id: "groww", label: "Groww", region: "IN", hint: "exchange_order_id" },
  { id: "upstox", label: "Upstox", region: "IN", hint: "segment" },
  { id: "robinhood", label: "Robinhood", region: "US", hint: "trans_code" },
  { id: "fidelity", label: "Fidelity", region: "US", hint: "run_date" },
  { id: "schwab", label: "Charles Schwab", region: "US", hint: "fees_comm" },
  { id: "ibkr", label: "Interactive Brokers", region: "US", hint: "ib_commission" },
  { id: "webull", label: "Webull", region: "US", hint: "avg_price" },
  { id: "tastytrade", label: "tastytrade", region: "US", hint: "average_price" },
  { id: "etrade", label: "E*TRADE", region: "US", hint: "transaction_date" },
];

const GENERIC: Adapter = { id: "generic", label: "CSV tradebook", region: "IN" };

export const adapterById = (id: string): Adapter =>
  ADAPTERS.find((a) => a.id === id) ?? (id === GENERIC.id ? GENERIC : ADAPTERS[0]);

/* ── value parsing ────────────────────────────────────────────────────── */

export const normHeader = (v: unknown): string =>
  String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const build = (y: number, mo: number, d: number): string | null =>
  y >= 1900 && y <= 2200 && mo >= 0 && mo <= 11 && d >= 1 && d <= 31
    ? `${y}-${String(mo + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`
    : null;

const iso = (d: Date): string =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;

/** Excel's day-0 is 1899-12-30. */
const serialToIso = (n: number): string | null =>
  Number.isFinite(n) && n > 0 && n < 80000 ? iso(new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86_400_000)) : null;

/**
 * Any date the brokers actually write: ISO, `DD-MMM-YYYY`, `MMM DD, YYYY`,
 * Excel serials, and `d/m/Y` vs `m/d/Y` — settled by which side exceeds 12,
 * falling back to `dayFirst` only when both could be the month.
 */
export function parseDate(v: unknown, dayFirst = true): string | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : iso(v);
  if (typeof v === "number") return serialToIso(v);

  const s = String(v).trim();
  if (!s) return null;

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return build(+m[1], +m[2] - 1, +m[3]);
  if (/^\d{5}(\.\d+)?$/.test(s)) return serialToIso(Number(s));

  m = /^(\d{1,2})[-\s]([A-Za-z]{3,})[-\s](\d{2,4})$/.exec(s);
  if (m) return build(+m[3] < 100 ? 2000 + +m[3] : +m[3], MONTHS[m[2].slice(0, 3).toLowerCase()] ?? -1, +m[1]);

  m = /^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m) return build(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()] ?? -1, +m[2]);

  m = /(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/.exec(s);
  if (m) {
    const a = +m[1];
    const b = +m[2];
    let d: number;
    let mo: number;
    if (b > 12 && a <= 12) [mo, d] = [a, b];
    else if (a > 12 && b <= 12) [d, mo] = [a, b];
    else if (dayFirst) [d, mo] = [a, b];
    else [d, mo] = [b, a];
    const y = +m[3];
    return build(y < 100 ? 2000 + y : y, mo - 1, d);
  }
  return null;
}

/** "$1,234.56" / "(43.64)" / "₹81.52" / plain numbers → a number. */
export function parseNum(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).trim();
  const neg = /^\(.*\)$/.test(s);
  s = s.replace(/[()]/g, "").replace(/[₹$€£,\s]/g, "").replace(/^(usd|inr|eur)\s*/i, "");
  if (!s || s === "-") return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -Math.abs(n) : n;
}

const BUY = new Set([
  "buy", "b", "bought", "purchase", "purchased", "you bought", "bot",
  "buy to cover", "buy to open", "buy to close", "reinvest", "reinvestment",
  "reinvest shares", "reinvest dividend",
]);
const SELL = new Set([
  "sell", "s", "sold", "sale", "you sold", "sld", "sell short",
  "sell to open", "sell to close",
]);

/** Buy/sell vocabulary across brokers; null = a transaction we don't import. */
export function normalizeSide(v: unknown): TradeSide | null {
  let s = String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  s = s.split("\n")[0];
  if (BUY.has(s)) return "buy";
  if (SELL.has(s)) return "sell";
  if (/^you bought\b/.test(s)) return "buy";
  if (/^you sold\b/.test(s)) return "sell";
  if (/^(bought|purchased)\b/.test(s)) return "buy";
  if (/^(sold|sale of)\b/.test(s)) return "sell";
  if (/^buy\b/.test(s)) return "buy";
  if (/^sell\b/.test(s)) return "sell";
  return null;
}

/** Contract-shaped symbols (options/futures) we don't import in v1. */
export const looksLikeContract = (s: string): boolean =>
  /\d{6}[CP]\d{8}$/.test(s) || (/(CE|PE|FUT)$/.test(s) && /\d/.test(s));

/**
 * Asset kind from the file's own type column when it has one, otherwise from
 * the ISIN and the name. One ordered chain over the whole haystack so a
 * "Type: Gold" row whose name says "Sovereign Gold Bond" still lands on bond.
 */
export function inferKind(explicit: unknown, name: string, symbol: string, isin = ""): AssetKind {
  const hay = `${explicit ?? ""} ${name} ${symbol} ${isin}`.toLowerCase();
  if (/\binf[a-z0-9]{9}\b/.test(hay)) return "mutual_fund";
  if (/\betf\b|bees/.test(hay)) return "etf";
  if (/gold.*bond|sovereign gold|\bbond\b|\bdebenture\b|\bgilts?\b|\bgoi\b|\bncd\b|\bdebt\b/.test(hay)) return "bond";
  if (/\baif\b|\breit\b|\binvit\b/.test(hay)) return "other";
  if (/\bfund\b|\bscheme\b|\bnav\b|\bplan\b/.test(hay)) return "mutual_fund";
  if (/\bstock\b|\bequity\b|\bshare\b/.test(hay)) return "stock";
  if (/\bgold\b|\bproperty\b|\breal estate\b/.test(hay)) return "other";
  return "stock";
}

/* ── reading a file ───────────────────────────────────────────────────── */

/**
 * Read the first sheet as rows, then find the header row: Schwab and
 * Fidelity prefix account info above it, so the first row is not always it.
 * A row qualifies when it names a date, side or symbol column.
 */
export async function readSheet(file: File): Promise<RawSheet> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true, raw: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error("The file has no sheets");

  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", blankrows: false, raw: false });
  let hi = aoa.findIndex((r, i) =>
    i < 12 && r.some((c) => {
      const h = normHeader(c);
      // A holdings statement has no trade columns — "Quantity" plus an
      // average price is what marks its header row.
      return (
        COLS.date.includes(h as never) ||
        COLS.side.includes(h as never) ||
        h === "symbol" ||
        COLS.qty.includes(h as never) ||
        COLS.price.includes(h as never)
      );
    }),
  );
  if (hi < 0) hi = 0;

  const headers = (aoa[hi] ?? []).map(normHeader);
  const rows = aoa
    .slice(hi + 1)
    .filter((r) => r.some((c) => String(c ?? "").trim() !== ""))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h || `col${i}`, r[i] ?? ""])));

  const title = aoa.slice(0, hi).flat().find((c) => typeof c === "string" && /as on/i.test(c));
  const asOf = typeof title === "string" ? parseDate(title) : null;
  return asOf ? { headers, rows, asOf } : { headers, rows };
}

const hasRequired = (headers: string[]): boolean => {
  const h = new Set(headers);
  const any = (g: readonly string[]) => g.some((a) => h.has(a));
  // A date column is not required: a holdings statement is a snapshot and
  // carries its date in the title.
  return any(COLS.qty) && (any(COLS.price) || any(COLS.value)) && (any(COLS.symbol) || any(COLS.name));
};

/** Name the file when we recognise a header only that broker emits. */
export function detect(raw: RawSheet): Adapter | null {
  if (!hasRequired(raw.headers)) return null;
  const h = new Set(raw.headers);
  return ADAPTERS.find((a) => a.hint && h.has(a.hint)) ?? GENERIC;
}

/** USD when the broker says so, or when the money itself is dollar-marked. */
function detectCurrency(raw: RawSheet, a: Adapter): Currency {
  if (a.region === "US") return "USD";
  const sample = raw.rows.slice(0, 200);
  const dollars = sample.some((r) =>
    Object.values(r).some((v) => typeof v === "string" && (v.includes("$") || /\bUSD\b/i.test(v))),
  );
  return dollars ? "USD" : "INR";
}

/* ── mapping rows ─────────────────────────────────────────────────────── */

/** The five fields a re-upload matches on. */
export type DedupeKeyed = Pick<MappedTrade, "date" | "symbol" | "side" | "qty" | "price">;

/** Dedupe key — a re-uploaded file matches on these five fields. */
export const dedupeKey = (t: DedupeKeyed): string =>
  `${t.date}|${t.symbol.toUpperCase()}|${t.side}|${t.qty}|${t.price.toFixed(4)}`;

/** Rows a file adds that the portfolio doesn't already have, and how many
 *  it repeated. Re-uploading the same file imports nothing new. */
export function splitNew<E extends DedupeKeyed, I extends DedupeKeyed>(
  existing: E[],
  incoming: I[],
): { fresh: I[]; dup: number } {
  const seen = new Set(existing.map(dedupeKey));
  const fresh: I[] = [];
  let dup = 0;
  for (const t of incoming) {
    const k = dedupeKey(t);
    if (seen.has(k)) dup++;
    else {
      seen.add(k);
      fresh.push(t);
    }
  }
  return { fresh, dup };
}

export function mapSheet(raw: RawSheet, a: Adapter): ParsedImport {
  const { headers, rows } = raw;
  const idx = (g: readonly string[]): number => {
    for (const alias of g) {
      const i = headers.indexOf(alias);
      if (i >= 0) return i;
    }
    return -1;
  };

  const iDate = idx(COLS.date);
  const iSide = idx(COLS.side);
  const iQty = idx(COLS.qty);
  const iPrice = idx(COLS.price);
  const iValue = idx(COLS.value);
  const iStatus = idx(COLS.status);
  const iIsin = idx(COLS.isin);
  let iSym = idx(COLS.symbol);
  let iName = idx(COLS.name);
  let iKind = idx(COLS.kind);
  const chargeCols = COLS.charges.map((c) => headers.indexOf(c)).filter((i) => i >= 0);

  const trades: MappedTrade[] = [];
  const skipped: SkippedRow[] = [];

  if (iQty < 0 || (iPrice < 0 && iValue < 0) || (iSym < 0 && iName < 0)) {
    return { adapterId: a.id, label: a.label, currency: "INR", trades, skipped: [{ row: 1, reason: "missing required columns" }] };
  }
  if (iSym < 0) iSym = iName;
  if (iName < 0) iName = iSym;
  // Groww puts BUY/SELL and the asset type in one "Type" column — read the
  // type from the name instead of reading "Buy" as an asset class.
  if (iKind === iSide) iKind = -1;

  const currency = detectCurrency(raw, a);
  // A named broker's export carries its own date convention. For an
  // unrecognised file the currency is the only clue we have.
  const dayFirst = a.id === "generic" ? currency !== "USD" : a.region === "IN";

  rows.forEach((r, n) => {
    const row = n + 2; // header occupies sheet row 1
    const bail = (reason: string) => skipped.push({ row, reason });

    const status = iStatus >= 0 ? String(r[headers[iStatus]] ?? "").trim() : "";
    if (status && !/fill|execut|complete|success|done|settled/i.test(status)) {
      bail(`order ${status.toLowerCase()}`);
      return;
    }

    // No date column → the statement's own as-on date, else today.
    // ponytail: no date at all dates rows to today — add a required
    // date column if a broker's snapshot ever ships without a title date.
    const date =
      iDate >= 0 ? parseDate(r[headers[iDate]], dayFirst) : (raw.asOf ?? iso(new Date()));
    if (!date) {
      bail("unreadable date");
      return;
    }

    let side: TradeSide | null = iSide >= 0 ? normalizeSide(r[headers[iSide]]) : null;
    if (iSide >= 0 && !side) {
      bail("unsupported transaction");
      return;
    }

    let qty = parseNum(r[headers[iQty]]);
    if (qty == null || qty === 0) {
      bail("unreadable quantity");
      return;
    }
    const signedSell = qty < 0;
    qty = Math.abs(qty);
    if (!side) {
      // No side column: Merrill carries the action in the description, IBKR
      // signs the quantity.
      side = iName >= 0 ? normalizeSide(r[headers[iName]]) : null;
      if (!side) side = signedSell ? "sell" : "buy";
    }

    let price = iPrice >= 0 ? parseNum(r[headers[iPrice]]) : null;
    if (price == null && iValue >= 0) {
      const value = parseNum(r[headers[iValue]]);
      if (value != null) price = Math.abs(value) / qty; // Groww gives value only
    }
    if (price == null || price < 0) {
      bail("unreadable price");
      return;
    }

    // Robinhood stacks "MSFT / CUSIP: … / Dividend Reinvestment" in one cell.
    const symbol = String(r[headers[iSym]] ?? "").split("\n")[0].trim().slice(0, 32);
    const name = String(r[headers[iName]] ?? "").split("\n")[0].trim().slice(0, 200);
    if (!symbol && !name) {
      bail("no symbol");
      return;
    }
    const sym = symbol || name;
    if (looksLikeContract(sym)) {
      bail("options and futures aren't supported yet");
      return;
    }

    let charges = 0;
    for (const i of chargeCols) {
      const c = parseNum(r[headers[i]]);
      if (c != null) charges += Math.abs(c);
    }

    const kind = inferKind(
      iKind >= 0 ? r[headers[iKind]] : null,
      name || sym,
      sym,
      iIsin >= 0 ? String(r[headers[iIsin]] ?? "") : "",
    );

    const t: MappedTrade = { date, side, symbol: sym, name: name || sym, kind, qty, price };
    if (charges > 0) t.charges = charges;
    trades.push(t);
  });

  return { adapterId: a.id, label: a.label, currency, trades, skipped };
}

/** Read + detect in one call; `result` is null when the columns aren't ours. */
export async function parseFile(file: File): Promise<{ raw: RawSheet; result: ParsedImport | null }> {
  const raw = await readSheet(file);
  const a = detect(raw);
  return { raw, result: a ? mapSheet(raw, a) : null };
}

/** CSV download — same Blob + anchor pattern as the Watchlist export. */
export function downloadRows(filename: string, rows: (string | number)[][]): void {
  const csv = rows.map((r) => r.map((c) => (typeof c === "number" ? String(c) : `"${String(c).replace(/"/g, '""')}"`)).join(","));
  const url = URL.createObjectURL(new Blob([csv.join("\n")], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

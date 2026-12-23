/**
 * "How to export from your broker" — export steps, per platform, as data.
 * The dialog renders this generically; adding a broker is one entry here.
 *
 * Paths are the brokers' own menu names, checked against their help pages.
 * Brokers move menus: the nearest equivalent (Reports, Statements, History,
 * Export) is the right instruction when a label drifts.
 */

export type Platform = "phone" | "desktop";

export interface BrokerSteps {
  id: string;
  name: string;
  domain: string;
  region: "IN" | "US";
  steps: Partial<Record<Platform, string[]>>;
  /** Funds-ledger export — Indian brokers only. */
  ledger?: Partial<Record<Platform, string[]>>;
}

export const BROKERS: BrokerSteps[] = [
  /* ── India ─────────────────────────────────────────────────────────── */
  {
    id: "zerodha",
    name: "Zerodha",
    domain: "console.zerodha.com",
    region: "IN",
    steps: {
      phone: ["Open the Kite app and tap your profile", "Console → Reports → Tradebook", "Pick a date range — one financial year per export", "Download the CSV"],
      desktop: ["Sign in at console.zerodha.com", "Reports → Tradebook", "Set the segment and date range", "Download → CSV"],
    },
  },
  {
    id: "groww",
    name: "Groww",
    domain: "groww.in",
    region: "IN",
    // Groww's menus are the same on phone and desktop — one list, the
    // dialog falls back to desktop when the platform key is absent.
    steps: {
      desktop: [
        "Profile → Reports",
        "Under Transactions, pick Order History (stocks) and a date range",
        "Download the Excel file — if it asks for a password, it is your PAN in capitals",
      ],
    },
    ledger: {
      desktop: [
        "Profile → Reports → Groww Balance Statement",
        "Pick a financial year or dates",
        "Choose Excel (not PDF) and download — password is your PAN in capitals",
      ],
    },
  },
  {
    id: "upstox",
    name: "Upstox",
    domain: "account.upstox.com",
    region: "IN",
    steps: {
      phone: ["Reports → Trade Book", "Set the segment and period", "Export → CSV"],
      desktop: ["Sign in at account.upstox.com", "Reports → Trade Book", "Choose segment and date range", "Export → CSV"],
    },
  },
  {
    id: "angelone",
    name: "Angel One",
    domain: "angelone.in",
    region: "IN",
    steps: {
      phone: ["Angel One app: Account → Trades and charges", "Pick a period (FY to date, previous FY or custom)", "Download trade history"],
      desktop: ["Sign in at angelone.in", "Account → Trades and charges", "Pick a period", "Download trade history (Excel)"],
    },
    ledger: {
      phone: ["Angel One app: Account → Statements → Ledger", "Pick a period", "Tap the download icon at the top right"],
      desktop: ["Sign in at angelone.in", "Account → Statements → Ledger", "Pick a period and download"],
    },
  },
  {
    id: "dhan",
    name: "Dhan",
    domain: "web.dhan.co",
    region: "IN",
    steps: {
      phone: ["Journal → Global Transactions", "Pick a period", "Download the CSV"],
      desktop: ["Sign in at web.dhan.co", "Journal → Global Transactions", "Set the period", "Download the CSV"],
    },
  },
  {
    id: "fyers",
    name: "Fyers",
    domain: "fyers.in",
    region: "IN",
    steps: {
      phone: ["Reports → Trade Book", "Set the date range", "Download"],
      desktop: ["Sign in at fyers.in", "Reports → Trade Book", "Set the date range", "Download the CSV"],
    },
  },
  {
    id: "kotak",
    name: "Kotak Neo / Kotak Securities",
    domain: "kotaksecurities.com",
    region: "IN",
    steps: {
      phone: ["Reports → Trade History", "Set the period", "Download the statement"],
      desktop: ["Sign in at kotaksecurities.com", "Reports → Trade History", "Set the date range", "Download"],
    },
  },
  {
    id: "hdfcsky",
    name: "HDFC Sky / HDFC Securities",
    domain: "hdfcsky.com",
    region: "IN",
    steps: {
      phone: ["Reports → Trade History", "Pick a period", "Download"],
      desktop: ["Sign in at hdfcsky.com", "Reports → Trade History", "Pick a period", "Download the CSV"],
    },
  },
  {
    id: "icici",
    name: "ICICI Direct",
    domain: "icicidirect.com",
    region: "IN",
    steps: {
      phone: ["Reports → Trade Book", "Set the date range", "Download"],
      desktop: ["Sign in at icicidirect.com", "Reports → Trade Book", "Set the date range", "Download"],
    },
  },
  {
    id: "5paisa",
    name: "5paisa",
    domain: "5paisa.com",
    region: "IN",
    steps: {
      phone: ["Reports → Trade History", "Set the period", "Download"],
      desktop: ["Sign in at 5paisa.com", "Reports → Trade History", "Set the period", "Download"],
    },
  },

  /* ── United States ─────────────────────────────────────────────────── */
  {
    id: "robinhood",
    name: "Robinhood",
    domain: "robinhood.com",
    region: "US",
    steps: {
      phone: ["Tap your account → Reports and statements", "Reports → Account activity report", "Generate the report", "Download the CSV when it's ready"],
      desktop: ["Account → Settings → Reports and statements", "Generate new report → Account activity", "Pick the account and date range", "Download the CSV once Robinhood emails you"],
    },
  },
  {
    id: "fidelity",
    name: "Fidelity",
    domain: "fidelity.com",
    region: "US",
    steps: {
      phone: ["Accounts & Trade → Portfolio → Activity & Orders", "Open History and set the period", "Download → CSV"],
      desktop: ["Sign in at fidelity.com", "Accounts & Trade → Activity & Orders → History", "Set the period, stay on executed orders", "Download → CSV"],
    },
  },
  {
    id: "schwab",
    name: "Charles Schwab",
    domain: "schwab.com",
    region: "US",
    steps: {
      phone: ["Accounts → History", "Set the date range", "Export → CSV"],
      desktop: ["Sign in at schwab.com", "Accounts → History", "Set the date range and filter to trades", "Export → CSV (transactions, not positions)"],
    },
  },
  {
    id: "ibkr",
    name: "Interactive Brokers",
    domain: "interactivebrokers.com",
    region: "US",
    steps: {
      phone: ["Performance & Reports → Statements → Activity", "Custom date range, format CSV", "Download the statement"],
      desktop: ["Sign in at the Client Portal", "Performance & Reports → Statements → Activity", "Custom range, format CSV — or set up a Flex Query for repeats", "Download; the Trades section is the one we read"],
    },
  },
  {
    id: "etrade",
    name: "E*TRADE",
    domain: "etrade.com",
    region: "US",
    steps: {
      phone: ["Accounts → Transactions", "Filter to trades and set the range", "Download → CSV"],
      desktop: ["Sign in at etrade.com", "Accounts → Transactions", "Filter to trades, set the date range", "Download → spreadsheet (CSV)"],
    },
  },
  {
    id: "webull",
    name: "Webull",
    domain: "webull.com",
    region: "US",
    steps: {
      phone: ["Account → History", "Tap the export icon", "Pick the record type and range", "Confirm — the CSV arrives by email"],
      desktop: ["Sign in at app.webull.com", "My Account → Trade History", "Filled orders view, set the date range", "Download the CSV"],
    },
  },
  {
    id: "vanguard",
    name: "Vanguard",
    domain: "vanguard.com",
    region: "US",
    steps: {
      phone: ["My Accounts → Transaction history", "Set the date range", "Download → CSV"],
      desktop: ["Sign in at vanguard.com", "My Accounts → Transaction history", "Set the range — 18 months per download, one account at a time", "Download → CSV"],
    },
  },
  {
    id: "merrill",
    name: "Merrill Edge",
    domain: "merrilledge.com",
    region: "US",
    steps: {
      phone: ["Accounts → Download Account Data", "Format: Spreadsheets, Data: Activity", "Choose CSV and download"],
      desktop: ["Sign in at merrilledge.com", "Accounts → Account Resources → Download Account Data", "Spreadsheets and Text → Activity → tick Security Transactions", "CSV; roughly 3 months per download"],
    },
  },
  {
    id: "tastytrade",
    name: "tastytrade",
    domain: "tastytrade.com",
    region: "US",
    steps: {
      phone: ["History → Transactions", "Set the period with the date filter", "Tap the CSV button"],
      desktop: ["Sign in at tastytrade.com", "History → Transactions", "Turn off year-to-date, pick the period", "CSV"],
    },
  },
];

/** Group headings — Indian exports carry a funds ledger, US ones don't. */
export const BROKER_GROUPS: { region: "IN" | "US"; label: string }[] = [
  { region: "IN", label: "Trades and funds ledger" },
  { region: "US", label: "Trades" },
];

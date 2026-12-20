import { describe, it, expect } from "vitest";
import { dedupeKey, detect, inferKind, normalizeSide, parseDate, parseFile, splitNew } from "@/lib/portfolio/importer";

/** A CSV as the browser hands it over — SheetJS sniffs the content. */
const csv = (body: string, name = "export.csv") => new File([body], name, { type: "text/csv" });

describe("parseDate", () => {
  it("reads the formats brokers actually write", () => {
    expect(parseDate("2024-03-17")).toBe("2024-03-17");
    expect(parseDate("17-03-2024")).toBe("2024-03-17"); // day-first
    expect(parseDate("03/17/2024", false)).toBe("2024-03-17"); // month-first
    expect(parseDate("17-Sep-2024")).toBe("2024-09-17");
    expect(parseDate("Sep 17, 2024")).toBe("2024-09-17");
    expect(parseDate(45368)).toBe("2024-03-17"); // Excel serial
    expect(parseDate("9/18/2023", false)).toBe("2023-09-18");
    expect(parseDate("nonsense")).toBeNull();
  });

  it("settles ambiguous d/m vs m/d by which side exceeds 12", () => {
    expect(parseDate("13/01/2024", false)).toBe("2024-01-13"); // must be day-first
    expect(parseDate("01/13/2024", true)).toBe("2024-01-13"); // must be month-first
  });
});

describe("side and kind", () => {
  it("maps each broker's buy/sell vocabulary", () => {
    expect(normalizeSide("BUY")).toBe("buy");
    expect(normalizeSide("You Sold")).toBe("sell");
    expect(normalizeSide("BOT")).toBe("buy");
    expect(normalizeSide("CDIV")).toBeNull(); // dividends are not trades
    expect(normalizeSide("")).toBeNull();
  });

  it("reads the asset class from the type column, ISIN or name", () => {
    expect(inferKind("Stock", "RELIANCE", "RELIANCE")).toBe("stock");
    expect(inferKind(null, "INF879O01027", "INF879O01027")).toBe("mutual_fund");
    expect(inferKind("Gold", "Sovereign Gold Bond 2.50% 2028", "SGB")).toBe("bond");
    expect(inferKind(null, "NIFTYBEES", "NIFTYBEES")).toBe("etf");
  });
});

describe("template export", () => {
  it("detects our own template and maps every row", async () => {
    const file = csv(
      [
        "Date,Type,Name,Buy/Sell,Quantity,Price,Charges,Folio",
        "17-03-2024,Stock,RELIANCE,Buy,10,2850,12.5,",
        "15-09-2024,Mutual Fund,INF879O01027,Buy,245.318,81.52,,",
        "20-10-2024,Gold,Sovereign Gold Bond 2.50% 2028,Buy,20,6263,,",
      ].join("\n"),
      "template.csv",
    );
    const { result } = await parseFile(file);
    expect(result?.label).toBe("Portfolio template");
    expect(result?.currency).toBe("INR");
    expect(result?.trades).toHaveLength(3);
    expect(result?.trades[0]).toMatchObject({
      date: "2024-03-17",
      side: "buy",
      symbol: "RELIANCE",
      kind: "stock",
      qty: 10,
      price: 2850,
      charges: 12.5,
    });
    expect(result?.trades[1].kind).toBe("mutual_fund");
    expect(result?.trades[2].kind).toBe("bond");
    expect(result?.skipped).toHaveLength(0);
  });
});

describe("US exports", () => {
  it("reads Robinhood, skips dividends, takes the first line of a stacked cell", async () => {
    const file = csv(
      [
        '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
        '"9/18/2023","9/18/2023","9/20/2023","O","Realty Income\nCUSIP: 756109104\nDividend Reinvestment","Buy","0.810399","$53.85","($43.64)"',
        '"9/15/2023","9/15/2023","9/15/2023","O","Cash Div: R/D 2023-09-01","CDIV","","","$43.64"',
        '"8/18/2023","8/18/2023","8/22/2023","MSFT","Microsoft\nCUSIP: 594918104","Sell","2","$333.76","$667.52"',
      ].join("\n"),
      "robinhood.csv",
    );
    const { result } = await parseFile(file);
    expect(result?.label).toBe("Robinhood");
    expect(result?.currency).toBe("USD");
    expect(result?.trades).toHaveLength(2);
    expect(result?.trades[0]).toMatchObject({ date: "2023-09-18", symbol: "O", name: "Realty Income", side: "buy", qty: 0.810399, price: 53.85 });
    expect(result?.trades[1]).toMatchObject({ date: "2023-08-18", symbol: "MSFT", side: "sell", qty: 2, price: 333.76 });
    expect(result?.skipped[0].reason).toBe("unsupported transaction");
  });

  it("finds the header under Schwab's account-info prefix rows", async () => {
    const file = csv(
      [
        "Account Name,Individual",
        "Account Number,1234",
        "Exported,1/15/2024",
        '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
        '"01/10/2024","Buy","AAPL","APPLE INC","10","$185.50","$0.00","-$1,855.00"',
        '"01/12/2024","Cash Dividend","AAPL","APPLE INC","","","","$5.00"',
      ].join("\n"),
      "schwab.csv",
    );
    const { result } = await parseFile(file);
    expect(result?.label).toBe("Charles Schwab");
    expect(result?.currency).toBe("USD");
    expect(result?.trades).toEqual([
      { date: "2024-01-10", side: "buy", symbol: "AAPL", name: "APPLE INC", kind: "stock", qty: 10, price: 185.5 },
    ]);
    expect(result?.skipped).toHaveLength(1);
  });

  it("reads an unrecognised export generically instead of refusing it", async () => {
    const file = csv(
      ["Trade Date,Transaction Type,Symbol,Quantity,Trade Price ($)", "05/06/2024,Sell,MSFT,3,\"$420.10\""].join("\n"),
      "mystery.csv",
    );
    const { result } = await parseFile(file);
    expect(result?.label).toBe("CSV tradebook");
    expect(result?.currency).toBe("USD"); // dollar columns settle both currency and date order
    expect(result?.trades).toEqual([
      { date: "2024-05-06", side: "sell", symbol: "MSFT", name: "MSFT", kind: "stock", qty: 3, price: 420.1 },
    ]);
  });

  it("reports a file with no trade columns instead of guessing", async () => {
    const { result } = await parseFile(csv("Holding,Qty,Value\nRELIANCE,10,29000\n", "holdings.csv"));
    expect(result).toBeNull();
    expect(detect({ headers: ["holding", "qty", "value"], rows: [] })).toBeNull();
  });
});

describe("dedupe", () => {
  it("matches a re-uploaded row on date, symbol, side, qty and price", () => {
    const a = { date: "2024-03-17", symbol: "reliance", side: "buy" as const, qty: 10, price: 2850 };
    const b = { ...a, symbol: "RELIANCE" };
    expect(dedupeKey(a)).toBe(dedupeKey(b));
    expect(dedupeKey(a)).not.toBe(dedupeKey({ ...a, qty: 11 }));
  });

  it("drops repeats from a re-uploaded file", () => {
    const row = { date: "2024-03-17", symbol: "RELIANCE", side: "buy" as const, qty: 10, price: 2850 };
    const { fresh, dup } = splitNew([row], [row, { ...row }, { ...row, qty: 11 }]);
    expect(fresh).toHaveLength(1);
    expect(fresh[0].qty).toBe(11);
    expect(dup).toBe(2);
  });
});

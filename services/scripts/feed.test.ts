/**
 * Feed card mappers — the ratings lists become cards.
 *
 * The shape of the card is the contract the browser reads (feed_cards →
 * OpportunityCard), so what matters here: score and rationale survive, rank
 * follows the list's own order, a stock name resolves to a ticker, and a
 * name that resolves to nothing is dropped rather than guessed.
 */
import { describe, expect, it } from "vitest";
import { industryRatingsCards, stockRatingsCards } from "./feed.js";

const RUN = "00000000-0000-0000-0000-000000000001";

describe("industryRatingsCards", () => {
  it("maps every rating to a sector card, in the list's order", () => {
    const cards = industryRatingsCards(
      {
        ratings: [
          { subject: "Defence", kind: "industry", score: 8.4, rationale: "Order books are multi-year." },
          { subject: "Power T&D", kind: "industry", score: 6.1, rationale: "Capex is real but regulated." },
        ],
      },
      RUN,
      "india",
      "2026-12-29",
    );

    expect(cards).toHaveLength(2);
    expect(cards.map((c) => c.rank)).toEqual([1, 2]);
    expect(cards[0].kind).toBe("sector");
    expect(cards[0].score).toBe(8.4);
    expect(cards[0].rationale).toBe("Order books are multi-year.");
    expect(cards[0].one_liner).toBe("Order books are multi-year.");
    expect(cards[0].market).toBe("india");
    expect(cards[0].run_id).toBe(RUN);
    expect(cards[0].id).toBe("find-awesome-stocks-market:india:2026-12-29:sector:Defence");
  });

  it("publishes null for a score the model put off the scale, never NaN", () => {
    const cards = industryRatingsCards(
      { ratings: [{ subject: "Chemicals", score: Number.NaN, rationale: "…" }] },
      RUN,
      "india",
      "2026-12-29",
    );
    expect(cards[0].score).toBeNull();
    expect(cards[0].payload.score).toBeNull();
  });

  it("skips an entry with no subject rather than publishing a blank card", () => {
    const cards = industryRatingsCards(
      { ratings: [{ subject: "", score: 5, rationale: "…" }, { subject: "Utilities", score: 7, rationale: "…" }] },
      RUN,
      "india",
      "2026-12-29",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].title).toBe("Utilities");
  });
});

describe("stockRatingsCards", () => {
  it("passes a ticker straight through with its score and reasoning", () => {
    const cards = stockRatingsCards(
      { ratings: [{ subject: "SUNPHARMA", kind: "stock", score: 7.5, rationale: "Consistent compounding." }] },
      RUN,
      "india",
      "2026-12-29",
    );

    expect(cards).toHaveLength(1);
    expect(cards[0].kind).toBe("stock");
    expect(cards[0].ref).toBe("SUNPHARMA");
    expect((cards[0].payload as { symbol?: string }).symbol).toBe("SUNPHARMA");
    expect(cards[0].score).toBe(7.5);
    expect(cards[0].rationale).toBe("Consistent compounding.");
  });

  it("drops a subject that names no listing — never a guessed ticker", () => {
    const cards = stockRatingsCards(
      { ratings: [{ subject: "Quantum Nebula Foods", score: 9, rationale: "…" }] },
      RUN,
      "india",
      "2026-12-29",
    );
    expect(cards).toHaveLength(0);
  });

  it("keeps the first card when the model repeats a subject", () => {
    const cards = stockRatingsCards(
      {
        ratings: [
          { subject: "HDFCBANK", score: 8, rationale: "First." },
          { subject: "HDFCBANK", score: 3, rationale: "Second." },
        ],
      },
      RUN,
      "india",
      "2026-12-29",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].rationale).toBe("First.");
  });
});

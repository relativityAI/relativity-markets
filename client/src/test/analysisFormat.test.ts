import { describe, it, expect } from "vitest";
import {
    currencyForSource,
    formatCurrencyForMarket,
    actionBucket,
    bandForScore,
    scoreSignal,
    stripScoreScaffolding,
    coverageLabel,
    insufficientCoverage,
    DEFAULT_BANDS,
    runVerdict,
    reportVerdictWord,
    verdictForScore,
    verdictPending,
    verdictTone,
    verdictWordFor,
} from "../lib/analysisFormat";

describe("verdictPending (background grade window)", () => {
    const done = (over: object = {}) => ({
        run_mode: "agent",
        status: "COMPLETED",
        report: { markdown: "# report" },
        updated_at: new Date().toISOString(),
        ...over,
    });
    it("true only for a finished agent run with a report and no grade, inside the window", () => {
        expect(verdictPending(done())).toBe(true);
        // grade landed → not pending
        expect(verdictPending(done({ report: { markdown: "# r", verdict: "Good" } }))).toBe(false);
        // non-agent (skill) rows grade inline → never pending
        expect(verdictPending(done({ run_mode: "skill" }))).toBe(false);
        // still running → the normal ongoing spinner covers it
        expect(verdictPending(done({ status: "RUNNING" }))).toBe(false);
        // stale (3 min past the final write) → "Unscored" is the honest word
        expect(verdictPending(done({ updated_at: new Date(Date.now() - 200_000).toISOString() }))).toBe(false);
    });
});

describe("currencyForSource (E4)", () => {
    it("maps NSE runs to INR and everything else to USD", () => {
        expect(currencyForSource("nse")).toBe("INR");
        expect(currencyForSource("NSE")).toBe("INR");
        expect(currencyForSource("sec")).toBe("USD");
        expect(currencyForSource(undefined)).toBe("USD");
        expect(currencyForSource(null)).toBe("USD");
    });
});

describe("formatCurrencyForMarket (E4)", () => {
    it("uses Cr/Lakh for Indian listings — never the mixed ₹…B convention", () => {
        expect(formatCurrencyForMarket(2.5e11, "INR")).toBe("₹25000.00Cr");
        expect(formatCurrencyForMarket(1.5e9, "INR")).toBe("₹150.00Cr");
        expect(formatCurrencyForMarket(5e7, "INR")).toBe("₹5.00Cr");
        expect(formatCurrencyForMarket(6e5, "INR")).toBe("₹6.00L");
    });

    it("uses M/B for US listings", () => {
        expect(formatCurrencyForMarket(2.5e9, "USD")).toBe("$2.50B");
        expect(formatCurrencyForMarket(4.2e6, "USD")).toBe("$4.20M");
        expect(formatCurrencyForMarket(850, "USD")).toBe("$850");
    });
});

describe("bands + action buckets (D4/E3: one scale, one definition)", () => {
    it("default bands are shortlist ≥75, watch ≥55, else pass", () => {
        expect(DEFAULT_BANDS).toEqual({ shortlistAt: 75, watchAt: 55 });
        expect(actionBucket(80)).toBe("shortlist");
        expect(actionBucket(74.9)).toBe("watch");
        expect(actionBucket(55)).toBe("watch");
        expect(actionBucket(54.9)).toBe("pass");
    });

    it("scoreSignal no longer labels everything positive (the old 70/40-on-0–1 bug)", () => {
        expect(scoreSignal(80)).toBe("positive");
        expect(scoreSignal(60)).toBe("positive");
        expect(scoreSignal(45)).toBe("caution");
        expect(scoreSignal(10)).toBe("negative");
    });

    it("bandForScore handles null as unscored, not positive", () => {
        expect(bandForScore(null).label).toBe("unscored");
        expect(bandForScore(80).label).toBe("Shortlist");
        expect(bandForScore(60).label).toBe("Watch");
        expect(bandForScore(20).label).toBe("Pass");
    });
});

describe("stripScoreScaffolding (E2)", () => {
    it("removes FINAL_SCORE lines in their colon, fullwidth-colon and = forms", () => {
        expect(stripScoreScaffolding("Reasoning here.\nFINAL_SCORE: 72\nMore text.")).toBe("Reasoning here.\nMore text.");
        expect(stripScoreScaffolding("FINAL_SCORE：80")).toBe("");
        expect(stripScoreScaffolding("FINAL_SCORE = 60")).toBe("");
    });

    it("removes bolded and decorated FINAL_SCORE variants", () => {
        expect(stripScoreScaffolding("**FINAL_SCORE: 88**")).toBe("");
        expect(stripScoreScaffolding("# Final Score: 42/100")).toBe("");
    });

    it("removes bare 'Score: NN/100' stubs but keeps prose mentioning scores", () => {
        expect(stripScoreScaffolding("Score: 72/100")).toBe("");
        expect(stripScoreScaffolding("Score: 61.5")).toBe("");
        expect(stripScoreScaffolding("The score of 72 reflects durable advantages.")).toContain("score of 72");
    });

    it("keeps ordinary content intact and collapses the gap left behind", () => {
        const md = "Para one.\n\nFINAL_SCORE: 65\n\nPara two.";
        const out = stripScoreScaffolding(md);
        expect(out).toContain("Para one.");
        expect(out).toContain("Para two.");
        expect(out).not.toContain("FINAL_SCORE");
    });

    it("tolerates empty input", () => {
        expect(stripScoreScaffolding(undefined)).toBe("");
        expect(stripScoreScaffolding(null)).toBe("");
        expect(stripScoreScaffolding("")).toBe("");
    });
});

describe("coverage chip semantics (E8)", () => {
    it("coverageLabel renders a compact percentage and tolerates 0–1 or 0–100 inputs", () => {
        expect(coverageLabel(0.74)).toBe("74%");
        expect(coverageLabel(74)).toBe("74%");
        expect(coverageLabel(null)).toBe("");
        expect(coverageLabel(undefined)).toBe("");
    });

    it("insufficientCoverage gates below the profile minimum (default 60%)", () => {
        expect(insufficientCoverage(0.59)).toBe(true);
        expect(insufficientCoverage(0.6)).toBe(false);
        expect(insufficientCoverage(0.88)).toBe(false);
        expect(insufficientCoverage(null)).toBe(false);
        // Coverage expressed 0–100 is also accepted.
        expect(insufficientCoverage(45, 0.6)).toBe(false);
        expect(insufficientCoverage(0.45, 0.6)).toBe(true);
    });
});

describe("runVerdict (runs table + insights grade runs the same way)", () => {
    it("prefers the harness grade and maps it to a chip tone", () => {
        expect(runVerdict({ verdict: "Good", total_score: 10 })).toEqual({
            label: "Good",
            tone: "good",
            signal: "positive",
        });
        expect(runVerdict({ verdict: "Poor" })?.tone).toBe("bad");
        expect(runVerdict({ verdict: "Fair" })?.tone).toBe("caution");
        expect(runVerdict({ verdict: "Excellent" })?.tone).toBe("good");
    });

    it("falls back to the score band when the run has no harness grade", () => {
        expect(runVerdict({ total_score: 88 })).toEqual({
            label: "Strong",
            tone: "good",
            signal: "positive",
        });
        expect(runVerdict({ total_score: 60 })?.label).toBe("Fair");
        expect(runVerdict({ total_score: 60 })?.tone).toBe("caution");
        expect(runVerdict({ total_score: 30 })?.tone).toBe("bad");
    });

    it("returns null when there is no verdict at all", () => {
        expect(runVerdict({})).toBeNull();
        expect(runVerdict({ verdict: null, total_score: null })).toBeNull();
    });

    it("reads the grade from the nested report when the flat key is missing", () => {
        // Detail payloads carry the grade inside report / report_document;
        // only the list select flattens it to `verdict`.
        expect(reportVerdictWord({ report: { verdict: "Good" } })).toBe("Good");
        expect(reportVerdictWord({ report_document: { verdict: "Poor" } })).toBe("Poor");
        expect(runVerdict({ report: { verdict: "Excellent" } })?.tone).toBe("good");
        expect(runVerdict({ report_document: { verdict: "Poor" } })?.tone).toBe("bad");
        // The flat key still wins when more than one copy has a grade.
        expect(reportVerdictWord({ verdict: "Fair", report: { verdict: "Good" } })).toBe("Fair");
        expect(reportVerdictWord({ report: {}, report_document: {} })).toBeNull();
    });

    it("leads with the harness grade, then the score band, then 'Unscored'", () => {
        // Agent-era runs never get a total_score — the grade must win, or the
        // hero and the PDF would always read "Unscored".
        expect(verdictWordFor({ report: { verdict: "Fair" }, total_score: null })).toBe("Fair");
        expect(verdictWordFor({ total_score: 88 })).toBe(
            verdictForScore(88).label,
        );
        expect(verdictWordFor({ total_score: null })).toBe("Unscored");
        expect(verdictWordFor(null)).toBe("Unscored");
    });

    it("verdictTone covers both vocabularies and defaults to neutral", () => {
        expect(verdictTone("Outstanding")).toBe("good");
        expect(verdictTone("Underwhelming")).toBe("caution");
        expect(verdictTone("Subpar")).toBe("bad");
        expect(verdictTone("Anything else")).toBe("neutral");
        expect(verdictTone(null)).toBe("neutral");
    });
});

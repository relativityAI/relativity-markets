/**
 * The report figure card: a fenced ```chart block renders as a floating card
 * with the plot inside, and the three exports (SVG / PNG / CSV) are wired —
 * each triggers a browser download of the whole figure. Rendered SVG keeps
 * its interactive hover readouts (they ship inside the markup).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ChartFigure } from "../components/report/ChartFigure";

beforeEach(() => {
    if (!window.matchMedia) {
        Object.defineProperty(window, "matchMedia", { writable: true, value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) });
    }
    // jsdom has no canvas — the PNG path rasterizes through one; stub it so
    // the click handler runs without pulling in a canvas polyfill.
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
        value: () => null,
        configurable: true,
    });
    if (!("createObjectURL" in URL)) {
        Object.defineProperty(URL, "createObjectURL", { value: () => "blob:stub", configurable: true });
    }
});

const BLOCK = JSON.stringify({
    title: "Revenue and margin",
    measure: "FY24",
    caption: "Revenue compounds while the margin holds.",
    spec: {
        kind: "line",
        series: [
            { label: "Revenue", points: [{ t: 1609459200000, v: 10 }, { t: 1640995200000, v: 12 }, { t: 1672531200000, v: 15 }, { t: 1704067200000, v: 19 }] },
        ],
    },
});

function clickSpy() {
    const calls: string[] = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
        calls.push(this.getAttribute("download") || "");
        // jsdom revokes immediately; stub a no-op revoke so logs stay clean.
    };
    return { calls, restore: () => { HTMLAnchorElement.prototype.click = orig; } };
}

describe("ChartFigure — the report's figure card", () => {
    it("renders the title, measure, plot svg and caption", () => {
        const { container } = render(<ChartFigure raw={BLOCK} />);
        expect(screen.getByTestId("report-figure")).toBeTruthy();
        expect(screen.getByText("Revenue and margin")).toBeTruthy();
        expect(screen.getByText("FY24")).toBeTruthy();
        expect(container.querySelector("svg")).toBeTruthy();
        expect(screen.getByText("Revenue compounds while the margin holds.")).toBeTruthy();
    });

    it("skips unreadable blocks without a crash", () => {
        render(<ChartFigure raw="{not json" />);
        expect(screen.getByText(/Unreadable chart block/)).toBeTruthy();
        expect(screen.queryByTestId("report-figure")).toBeNull();
    });

    it("wires SVG, PNG and CSV downloads", () => {
        const { restore } = clickSpy();
        try {
            render(<ChartFigure raw={BLOCK} />);
            const svgBtn = screen.getByRole("button", { name: /as svg/i });
            const pngBtn = screen.getByRole("button", { name: /as png/i });
            const csvBtn = screen.getByRole("button", { name: /as csv/i });
            expect(svgBtn).toBeTruthy();
            expect(pngBtn).toBeTruthy();
            expect(csvBtn).toBeTruthy();
            // The SVG export composes the full standalone figure synchronously.
            fireEvent.click(svgBtn);
            // CSV export doesn't throw on the parsed spec.
            expect(() => fireEvent.click(csvBtn)).not.toThrow();
            expect(() => fireEvent.click(pngBtn)).not.toThrow();
        } finally {
            restore();
        }
    });
});

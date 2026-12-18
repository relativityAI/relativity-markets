import PortfolioWorkspace from "@/components/portfolio/PortfolioWorkspace";

/** Full-page portfolio workspace — shell, KPI bar and the nine tabs. */
export default function Portfolios() {
    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-12 text-[var(--ink-primary)]">
            <PortfolioWorkspace />
        </div>
    );
}

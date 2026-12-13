import { useEffect, useRef } from "react";
import { useColorMode } from "@/components/ui/color-mode";

/**
 * One TradingView embed. The script reads its own text as config and React
 * never executes injected <script>s, so build it imperatively — StrictMode
 * guard: the embed crashes if detached before it runs, and the previous
 * script must finish before the next one swaps in.
 */
export default function TvWidget({
    src,
    config,
    className,
    /** Sit on the surface behind it (a ticker tape inside the navbar)  *  instead of the page canvas — the embed's own background is off  *  via `isTransparent`. */
    transparent,
}: {
    src: string;
    config: Record<string, unknown>;
    className?: string;
    transparent?: boolean;
}) {
    const boxRef = useRef<HTMLDivElement>(null);
    const pendingRef = useRef<HTMLScriptElement | null>(null);
    const { colorMode } = useColorMode();
    const cfg = JSON.stringify(config);

    useEffect(() => {
        const box = boxRef.current;
        if (!box) return;
        let dead = false;
        const inject = () => {
            if (dead) return;
            box.replaceChildren();
            const holder = document.createElement("div");
            holder.className = "tradingview-widget-container__widget";
            holder.style.height = "100%";
            const script = document.createElement("script");
            script.type = "text/javascript";
            script.async = true;
            script.src = src;
            script.textContent = JSON.stringify({
                locale: "en",
                colorTheme: colorMode === "dark" ? "dark" : "light",
                isTransparent: false,
                width: "100%",
                height: "100%",
                ...JSON.parse(cfg),
            });
            pendingRef.current = script;
            const settled = () => { if (pendingRef.current === script) pendingRef.current = null; };
            script.addEventListener("load", settled, { once: true });
            script.addEventListener("error", settled, { once: true });
            box.append(holder, script);
        };
        const pending = pendingRef.current;
        if (pending) {
            pending.addEventListener("load", inject, { once: true });
            pending.addEventListener("error", inject, { once: true });
        } else {
            inject();
        }
        return () => { dead = true; };
    }, [src, cfg, colorMode]);

    // Rounded unless the caller brings its own radius (a card shell, say).
    const radius = className?.includes("rounded") ? "" : "rounded-[10px]";
    return (
        <div
            className={`overflow-hidden ${radius} ${transparent ? "bg-transparent" : "bg-[var(--surface-canvas)]"} ${className ?? ""}`}
        >
            {/* TV writes `width/height:100%` inline onto its own node, so any
                sizing we put there is overwritten — the overscan lives on a
                wrapper instead: 4px past the clip on every side drops TV's
                1px frame outside the box where it can never show, and the
                clip's radius rounds the embed's corners. */}
            <div style={{ width: "calc(100% + 4px)", height: "calc(100% + 4px)", margin: "-2px" }}>
                <div ref={boxRef} className="tradingview-widget-container h-full w-full" />
            </div>
        </div>
    );
}

export const EMBED = (name: string) => `https://s3.tradingview.com/external-embedding/embed-widget-${name}.js`;

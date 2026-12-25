import { useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * Shared `<img>` shell — a small spinner rides the slot while the file is in
 * flight, the art fades in the frame it arrives, and a failure clears the
 * slot (the caller chains its own fallback through onError: an alternate
 * host, a letter tile, a drawn badge). Every network-loaded mark in the app
 * wears it — ticker logos, index marks, country flags, favicons, sector
 * art — so no slot pops in unannounced or shows a broken-image box, and a
 * late-loading logo never shifts the row it sits in (the slot is the image's
 * final size from the first paint).
 *
 * Bundled assets (`@/assets/*` imports) load near-instantly and keep their
 * plain `<img>` elements — the spinner only earns its keep on network hops
 * (the /logo/ redirect chain, the TradingView and favicon CDNs).
 */
export function Img({
    src,
    width,
    height,
    size,
    alt = "",
    title,
    radius = 0,
    fit = "contain",
    loading = "lazy",
    crossOrigin,
    monoDark,
    slotStyle,
    imgStyle,
    onLoaded,
    onError,
}: {
    src: string;
    /** Shorthand for a square slot. */
    size?: number;
    width?: number;
    height?: number;
    alt?: string;
    title?: string;
    /** Corner rounding on both the slot and the art (px, or any CSS radius
        like "50%" for circular marks). */
    radius?: number | string;
    fit?: "contain" | "cover";
    loading?: "lazy" | "eager";
    /** Pass for hosts that serve CORS (the /logo/ chain) — needed by callers
        that read pixels (the mono-dark check). */
    crossOrigin?: boolean;
    /** Marks the art for the dark-mode mono-invert rule
        (`html.dark img[data-mono-dark]`). */
    monoDark?: boolean;
    /** Extras for the slot itself: shadows, overflow clip, filters. */
    slotStyle?: CSSProperties;
    /** Extras painted onto the art: muted opacity/grayscale. */
    imgStyle?: CSSProperties;
    /** Fired once the bytes are in — the img element is handed over (the
        mono-dark detection reads it). */
    onLoaded?: (img: HTMLImageElement) => void;
    /** Fired on a failed fetch — the slot is empty at that point. */
    onError?: () => void;
}) {
    const w = width ?? size ?? 0;
    const h = height ?? size ?? 0;
    const [state, setState] = useState<"load" | "ok" | "err">("load");
    const imgRef = useRef<HTMLImageElement>(null);
    // A new src is a new load (TickerLogo's alt-host retry rides this).
    useEffect(() => setState("load"), [src]);
    // Insurance against the load landing before React attaches onLoad (a
    // cached image can be `complete` by the first effect run).
    useEffect(() => {
        const el = imgRef.current;
        if (el && el.complete && el.naturalWidth > 0) setState("ok");
    }, [src]);
    return (
        <span
            aria-hidden={alt === "" ? true : undefined}
            title={title}
            style={{
                position: "relative",
                width: w,
                height: h,
                borderRadius: radius,
                flexShrink: 0,
                display: "inline-block",
                ...slotStyle,
            }}
        >
            <img
                ref={imgRef}
                src={src}
                alt={alt}
                title={title}
                loading={loading}
                decoding="async"
                crossOrigin={crossOrigin ? "anonymous" : undefined}
                data-mono-dark={monoDark ? "1" : undefined}
                onLoad={(e) => {
                    setState("ok");
                    onLoaded?.(e.currentTarget);
                }}
                onError={() => {
                    setState("err");
                    onError?.();
                }}
                style={{
                    width: "100%",
                    height: "100%",
                    objectFit: fit,
                    display: "block",
                    borderRadius: radius,
                    transition: "opacity 120ms var(--ease-out)",
                    ...imgStyle,
                    // Last so a caller's opacity (muted marks) can't win over
                    // the load fade.
                    opacity: state === "ok" ? (imgStyle?.opacity ?? 1) : 0,
                }}
            />
            {state === "load" && (
                <span
                    aria-hidden="true"
                    className="absolute inset-0 flex items-center justify-center"
                >
                    <span
                        className="animate-spin rounded-full border-2 border-current border-t-transparent"
                        style={{
                            width: Math.max(10, Math.round(Math.min(w, h) * 0.45)),
                            height: Math.max(10, Math.round(Math.min(w, h) * 0.45)),
                            color: "var(--ink-tertiary)",
                        }}
                    />
                </span>
            )}
        </span>
    );
}

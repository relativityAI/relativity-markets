import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * An agent card's icon: the card's image when it resolves, else a monogram
 * chip of the name's first letter. Used by the library, the form, the run
 * form and the dashboard strip, so every agent reads as the same thing.
 */
export default function AgentIcon({ name, icon, size = 32, className }: {
    name: string;
    /** URL or data-URL; ""/undefined falls back to the monogram. */
    icon?: string;
    size?: number;
    className?: string;
}) {
    const [failed, setFailed] = useState(false);
    // Root-relative public assets ("/agents/icon.jpg") count as images.
    const isImg = !!icon && /^(https?:|data:|\/)/.test(icon) && !failed;
    return isImg ? (
        <img
            src={icon}
            alt=""
            onError={() => setFailed(true)}
            /* Inline size, not the width/height attributes: the global
               `img { height: auto }` outranks those and would stretch a
               non-square source into an ellipse instead of a circle.
               `max-width: none` likewise — a clamp on the width alone
               would turn the circle into an oval too. */
            style={{ width: size, height: size, maxWidth: "none" }}
            className={cn("shrink-0 rounded-full object-cover", className)}
        />
    ) : (
        <span
            aria-hidden
            style={{
                width: size,
                height: size,
                fontSize: Math.round(size * 0.42),
            }}
            className={cn(
                "flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body font-normal text-console-ink",
                className,
            )}
        >
            {name.charAt(0).toUpperCase() || "?"}
        </span>
    );
}

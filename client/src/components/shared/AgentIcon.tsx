import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * An agent card's icon: the card's image when it resolves, else a monogram
 * chip of the name's first letter. Used by the library, the form, the run
 * form and the homepage strip, so every agent reads as the same thing.
 */
export default function AgentIcon({ name, icon, size = 32, className }: {
    name: string;
    /** URL or data-URL; ""/undefined falls back to the monogram. */
    icon?: string;
    size?: number;
    className?: string;
}) {
    const [failed, setFailed] = useState(false);
    // Root-relative public assets ("/agents/warren-buffett.jpg") count as images.
    const isImg = !!icon && /^(https?:|data:|\/)/.test(icon) && !failed;
    return isImg ? (
        <img
            src={icon}
            alt=""
            width={size}
            height={size}
            onError={() => setFailed(true)}
            className={cn("shrink-0 rounded-full object-cover", className)}
        />
    ) : (
        <span
            aria-hidden
            style={{
                width: size,
                height: size,
                fontSize: Math.round(size * (name === "Default" ? 0.45 : 0.42)),
                ...(name === "Default" ? { fontFamily: "var(--font-display)", fontWeight: 400 } : {}),
            }}
            className={cn(
                "flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body font-normal text-console-ink",
                className,
            )}
        >
            {name === "Default" ? "R." : name.charAt(0).toUpperCase() || "?"}
        </span>
    );
}

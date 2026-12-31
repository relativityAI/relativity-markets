"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const paper = "bg-background border border-border/60 dark:bg-popover";

export const field = "bg-foreground/[0.04] dark:bg-foreground/[0.06]";

export const mono = "font-mono text-caption tracking-tight";

export function ShimmerLabel({
  active = true,
  className,
  ...props
}: ComponentProps<"span"> & { active?: boolean }) {
  return (
    <span
      className={cn(active && "shimmer motion-reduce:animate-none", className)}
      {...props}
    />
  );
}

/** One child per state, stacked in one grid cell so the row never changes
 *  width mid-swap: the active one shows, the other fades out under it. */
export function SwapLabel({
  active = 0,
  className,
  children,
  ...props
}: ComponentProps<"span"> & { active?: number }) {
  const items = Array.isArray(children) ? children : [children];
  return (
    <span className={cn("grid", className)} {...props}>
      {items.map((child, i) => (
        <span
          key={i}
          aria-hidden={i !== active}
          className={cn(
            "col-start-1 row-start-1 transition-opacity duration-150 ease-[var(--ease-out)]",
            i === active ? "opacity-100" : "opacity-0",
          )}
        >
          {child}
        </span>
      ))}
    </span>
  );
}

/** The clipped body of a collapsed panel — the shell owns the animation. */
export const collapsePanel = "overflow-hidden";

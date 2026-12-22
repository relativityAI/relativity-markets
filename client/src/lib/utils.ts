import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** shadcn/ui class combiner.
 *
 *  tailwind-merge only knows stock Tailwind's font sizes, so it files an
 *  unknown `text-*` such as `text-body-sm` in the *color* group and then
 *  drops it the moment a color class follows — `cn("text-body-sm",
 *  "text-[var(--ink-primary)]")` silently rendered at the inherited 16px
 *  instead of 13px (same for the nav links, the menu's section labels and
 *  the search tabs). Naming the app's role scale here puts each size in the
 *  font-size group, so a size and a color survive together. */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["micro", "caption", "label", "body-sm", "body", "body-lg", "title"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** The dataset's legal names run long ("… Common Stock", "… Class C",
 *  depositary and voting-share tails). A list or a tile shows the name a
 *  person would say out loud — the ticker beside it carries whatever got
 *  trimmed. */
const LEGAL_TAILS: RegExp[] = [
  /,?\s*Common Stock$/i,
  /\s+American depositary shares.*$/i,
  /\s+Depositary Shares.*$/i,
  /\s+Class\s+[A-Z0-9]+(?:\s+\w+)*\s+Shares$/i,
  /\s+Class\s+[A-Z0-9]+$/i,
  /\s+Ordinary Shares$/i,
  /\s*\([^)]*\)$/,
];

export function shortCompanyName(name: string, fallback = ""): string {
  let short = (name || "").trim();
  // Two passes at most: stripping a tail can expose another one
  // ("… Common Stock ($0.001 par value)" → "… ($0.001 par value)").
  for (let i = 0; i < 2; i++) {
    const next = LEGAL_TAILS.reduce((s, re) => s.replace(re, ""), short).trim();
    if (next === short) break;
    short = next;
  }
  return short || name || fallback;
}

/** Turn an axios/MCP/server error into a sentence a user can act on. The raw
 *  message stays in the `title` for support, never in the body copy. */
export function errorCopy(err: unknown, fallback: string): string {
  const e = err as { response?: { status?: number; data?: { error?: string } }; message?: string };
  const raw = e?.response?.data?.error || e?.message || "";
  if (!raw) return fallback;
  if (/fetch failed|ECONNREFUSED|ETIMEDOUT|Network Error|ENOTFOUND/i.test(raw)) {
    return "Couldn’t reach the server — is it running?";
  }
  if (/streamable HTTP server|Failed to connect to|mcp/i.test(raw)) {
    return "A data source isn’t responding — it’s off for this run.";
  }
  // Server-authored messages are already human ("plugin_ids is required — …").
  if (e?.response?.data?.error) return raw;
  return fallback;
}

/**
 * Chart colour resolution — echarts parses colours itself, so `var(--token)`
 * strings are invalid; tokens are read from the document at call time (the
 * same rule MarketChart documents). Kept out of ui.tsx so component files
 * export only components (react-refresh).
 */

export const cssVar = (token: string, fallback: string): string =>
  typeof getComputedStyle === "function"
    ? getComputedStyle(document.documentElement).getPropertyValue(token).trim() || fallback
    : fallback;

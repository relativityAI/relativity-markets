/**
 * Figure downloads (skill rule 7: every figure leaves the page whole —
 * SVG + PNG + CSV). Exports are always the LIGHT palette (fixed hexes, never
 * the app theme) and carry the whole figure: background, Fig. N + title,
 * measure, the plot itself, caption and source — readable as a standalone
 * image, no transparent canvas, no missing context.
 * CSV stays pure data (no background/context to carry).
 */
import type { ChartSpec } from "./reportContract";

/** Fixed light palette — figure-kit's own var() fallbacks. */
const LIGHT = {
  bg: "#FAFAF9",
  ink: "#16181B",
  mid: "#5A6270",
  dim: "#6B7280",
};

const SANS = "'Inter',system-ui,-apple-system,'Segoe UI',sans-serif";
const SERIF = "'Newsreader',Georgia,'Times New Roman',serif";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "figure";

function save(href: string, filename: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2_000);
}

/** Context lifted from the Fig. N frame on the page. */
export interface FigureContext {
  figN?: number;
  title?: string;
  measure?: string;
  caption?: string;
  source?: string;
}

/** Word-wrap by estimated glyph width, ellipsize past maxLines. */
function wrap(s: string, maxChars: number, maxLines: number): string[] {
  const words = s.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  let truncated = false;
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (next.length > maxChars && cur) {
      if (lines.length === maxLines - 1) {
        truncated = true;
        break;
      }
      lines.push(cur);
      cur = words[i];
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  if (truncated && lines.length) lines[lines.length - 1] += "…";
  return lines;
}

/**
 * Plot SVG + frame context → one standalone light-mode SVG: opaque
 * background, wrapped title head, measure, the plot (nested <svg>), caption
 * and source line. Same file feeds the .svg download and the PNG raster.
 */
export function composeFigure(svg: string, ctx: FigureContext = {}): { body: string; w: number; h: number } {
  const m = svg.match(/width="([\d.]+)"\s+height="([\d.]+)"/);
  const plotW = m ? Number(m[1]) : 1040;
  const plotH = m ? Number(m[2]) : 520;
  const W = Math.max(plotW, 640);
  const padX = 40;
  const usable = W - padX * 2;

  const titleText = [ctx.figN != null ? `Fig. ${ctx.figN}` : "", ctx.title ?? ""].filter(Boolean).join(" ");
  const titleLines = titleText ? wrap(titleText, Math.floor(usable / 14.3), 3) : [];
  const capLines = ctx.caption ? wrap(ctx.caption, Math.floor(usable / 7.8), 3) : [];

  const titleSize = 26;
  const titleLH = 34;
  const headH = padX + titleLines.length * titleLH + (ctx.measure ? 22 : 0) + (titleLines.length || ctx.measure ? 20 : 0);
  const plotY = headH;
  const capY = plotY + plotH + (capLines.length ? 32 : 24);
  const srcY = capY + capLines.length * 24 + (capLines.length ? 10 : 0) + (ctx.source ? 2 : -14);
  const H = Math.max(srcY + padX, plotY + plotH + padX);

  const g: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="${LIGHT.bg}"/>`,
  ];
  let y = padX;
  titleLines.forEach((line, i) => {
    g.push(
      `<text x="${padX}" y="${y + titleSize}" text-anchor="start" style="font-family:${SANS};font-size:${titleSize}px;font-weight:300;fill:${LIGHT.ink};letter-spacing:-0.01em">${esc(line)}</text>`,
    );
    y += titleLH;
  });
  if (ctx.measure) {
    g.push(
      `<text x="${W - padX}" y="${y + 10}" text-anchor="end" style="font-family:${SANS};font-size:10.5px;font-weight:400;fill:${LIGHT.dim};letter-spacing:0.12em">${esc(ctx.measure.toUpperCase())}</text>`,
    );
    y += 22;
  }
  g.push(svg.replace("<svg ", `<svg x="0" y="${plotY}" `));
  let cy = capY;
  capLines.forEach((line) => {
    g.push(
      `<text x="${padX}" y="${cy}" text-anchor="start" style="font-family:${SERIF};font-style:italic;font-size:15px;font-weight:400;fill:${LIGHT.mid}">${esc(line)}</text>`,
    );
    cy += 24;
  });
  if (ctx.source) {
    g.push(
      `<text x="${padX}" y="${srcY}" text-anchor="start" style="font-family:${SANS};font-size:12px;font-weight:400;fill:${LIGHT.dim}">Source: ${esc(ctx.source)}</text>`,
    );
  }
  g.push("</svg>");
  return { body: g.join(""), w: W, h: H };
}

export function downloadSvg(svg: string, name: string, ctx?: FigureContext) {
  const { body } = composeFigure(svg, ctx);
  save(URL.createObjectURL(new Blob([body], { type: "image/svg+xml;charset=utf-8" })), `${slug(name)}.svg`);
}

export function downloadPng(svg: string, name: string, ctx?: FigureContext) {
  const { body, w, h } = composeFigure(svg, ctx);
  const url = URL.createObjectURL(new Blob([body], { type: "image/svg+xml;charset=utf-8" }));
  const img = new Image();
  img.onload = () => {
    // 2× raster — text stays crisp at the artboard's own proportions
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = w * scale;
    canvas.height = h * scale;
    canvas.getContext("2d")?.drawImage(img, 0, 0, w * scale, h * scale);
    URL.revokeObjectURL(url);
    canvas.toBlob((b) => b && save(URL.createObjectURL(b), `${slug(name)}.png`));
  };
  img.onerror = () => URL.revokeObjectURL(url);
  img.src = url;
}

/** Spec → CSV rows (mirrors api figure-kit.figureCsv — types are mirrored too). */
export function downloadCsv(spec: ChartSpec, name: string) {
  const q = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);
  const cellStr = (c: unknown): string => (c != null && typeof c === "object" ? String((c as any).text ?? "") : String(c ?? ""));
  let csv = "";
  if (spec.columns?.length && spec.rows?.length) {
    // table/matrix figures — same shape as api figure-kit.figureCsv
    csv = [spec.columns, ...spec.rows].map((row) => row.map((c) => q(cellStr(c))).join(",")).join("\n");
  } else if (spec.categories?.length && spec.groups?.length) {
    csv = [
      ["category", ...spec.groups.map((g) => g.name)].map(q).join(","),
      ...spec.categories.map((c, i) => [c, ...spec.groups!.map((g) => String(g.values[i] ?? ""))].map(q).join(",")),
    ].join("\n");
  } else if (spec.categories?.length && spec.values) {
    csv = [["name", "value"], ...spec.categories.map((c, i) => [c, String(spec.values?.[i] ?? "")])]
      .map((r) => r.map(q).join(","))
      .join("\n");
  } else {
    const series = (spec.series ?? []).filter((s) => s.points.length);
    const set = new Set<number>();
    for (const s of series) for (const p of s.points) set.add(p.t);
    const ts = [...set].sort((a, b) => a - b);
    const maps = series.map((s) => new Map(s.points.map((p) => [p.t, p.v])));
    const date = (t: number) => new Date(t < 1e12 ? t * 1000 : t).toISOString().slice(0, 10);
    csv = [
      ["date", ...series.map((s) => s.label)].map(q).join(","),
      ...ts.map((t) => [date(t), ...maps.map((m) => { const v = m.get(t); return v == null ? "" : String(v); })].map(q).join(",")),
    ].join("\n");
  }
  save(URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })), `${slug(name)}.csv`);
}

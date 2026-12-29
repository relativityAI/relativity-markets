/**
 * Terminal renderer — the report markdown (and its `chart` blocks) drawn as
 * ANSI text. Dependency-free: a line parser for markdown, a JSON parser for
 * charts. Used by the CLI for every report/table/rating output.
 */
import pc from "picocolors";

// ── Inline formatting ──────────────────────────────────────────────────────

function hexColor(hex: string): ((s: string) => string) | null {
  const h = hex.replace("#", "").toLowerCase();
  if (["2f855a", "22543d", "276749", "38a169", "48bb78", "68d391"].includes(h)) return pc.green;
  if (["c53030", "9b2c2c", "e53e3e", "fc8181", "f56565"].includes(h)) return pc.red;
  if (["2b6cb0", "2c5282", "3182ce", "4299e1", "63b3ed"].includes(h)) return pc.blue;
  if (["d69e2e", "b7791f", "ecc94b", "f6e05b"].includes(h)) return pc.yellow;
  if (["553c9a", "6b46c1", "805ad5"].includes(h)) return pc.magenta;
  return null;
}

function inline(s: string): string {
  // colored HTML spans → ANSI
  s = s.replace(/<span\s+style="color:\s*(#[0-9a-fA-F]{3,8})"\s*>([\s\S]*?)<\/span>/g, (_m, hex, txt) => {
    const f = hexColor(hex);
    return f ? f(txt) : txt;
  });
  // images → alt text
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt) => pc.dim(`[img: ${alt}]`));
  // links → cyan text, dim url
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, u) => `${pc.cyan(t)} ${pc.dim(`(${u})`)}`);
  // bold / italic / strike
  s = s.replace(/\*\*([^*\n]+)\*\*/g, (_m, t) => pc.bold(t));
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, (_m, a, t) => `${a}${pc.italic(t)}`);
  s = s.replace(/(^|[^_\w])_([^_\n]+)_/g, (_m, a, t) => `${a}${pc.italic(t)}`);
  s = s.replace(/~~([^~\n]+)~~/g, (_m, t) => pc.strikethrough(t));
  // inline code
  s = s.replace(/`([^`\n]+)`/g, (_m, t) => pc.yellow(t));
  return s;
}

// ── Tables ─────────────────────────────────────────────────────────────────

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isSepRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function grid(header: string[], rows: string[][], indent: string): string[] {
  const n = header.length;
  const widths = header.map((h, i) =>
    Math.min(46, Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length), 3)),
  );
  const cell = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + "…" : s.padEnd(w));
  const out: string[] = [];
  out.push(indent + header.map((h, i) => pc.bold(cell(h, widths[i]))).join("  "));
  out.push(indent + pc.dim(widths.map((w) => "─".repeat(w)).join("  ")));
  for (const r of rows) out.push(indent + header.map((_, i) => cell(r[i] ?? "", widths[i])).join("  "));
  return out;
}

// ── Charts ─────────────────────────────────────────────────────────────────

const MARKS = ["•", "▪", "◦", "▫"];
const SPARK = "▁▂▃▄▅▆▇█";

function fmtNum(v: number): string {
  if (Number.isInteger(v)) return String(v);
  const a = Math.abs(v);
  if (a >= 1000) return v.toFixed(0);
  if (a >= 1) return v.toFixed(2).replace(/\.?0+$/, "");
  return v.toPrecision(3);
}

function compactDate(t: number): string {
  const d = new Date(t * 1000);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function renderChart(raw: string, indent: string): string[] {
  let j: Record<string, any>;
  try {
    j = JSON.parse(raw);
  } catch {
    return [indent + pc.dim("⚠ chart: invalid JSON")];
  }
  const spec = j.spec ?? {};
  const kind = String(spec.kind ?? "line");
  const out: string[] = [];
  if (j.title) out.push(indent + `${pc.bold(String(j.title))}${j.measure ? pc.dim(` (${j.measure})`) : ""}`);

  const avail = Math.max(36, Math.min(96, (process.stdout.columns ?? 80) - indent.length - 6));
  const cats: string[] = (spec.categories ?? []).map(String);
  const vals: number[] = (spec.values ?? []).map(Number);

  const bar = (label: string, v: number, w: number): string => {
    const fill = Math.max(0, Math.round((Math.abs(v) / (spec.max || Math.max(...vals.map(Math.abs), 1))) * (avail - w - 6)));
    const block = v < 0 ? pc.red("█".repeat(fill)) : pc.cyan("█".repeat(fill));
    return `${label.slice(0, w).padEnd(w)} ${block} ${pc.dim(fmtNum(v))}`;
  };

  if ((kind === "vbar" || kind === "gbar") && cats.length) {
    const H = 8;
    const maxV = Math.max(...vals.map(Math.abs), 1);
    const colW = cats.map((c, i) => Math.max(c.length, fmtNum(vals[i] ?? 0).length, 3));
    let widths = colW.slice();
    let total = widths.reduce((a, b) => a + b, 0) + widths.length - 1;
    while (total > avail && widths.every((w) => w > 4)) {
      widths = widths.map((w) => w - 1);
      total = widths.reduce((a, b) => a + b, 0) + widths.length - 1;
    }
    // value row on top
    out.push(indent + "  " + widths.map((w, i) => fmtNum(vals[i] ?? 0).padStart(w)).join(" "));
    for (let r = 0; r < H; r++) {
      const row = widths
        .map((w, i) => {
          const filled = Math.round((Math.abs(vals[i] ?? 0) / maxV) * H);
          const on = H - r <= filled;
          const ch = on ? (vals[i] < 0 ? pc.red("█") : pc.cyan("█")) : " ";
          return ch.repeat(w);
        })
        .join(" ");
      out.push(indent + "  " + row);
    }
    out.push(indent + pc.dim("  └" + "─".repeat(Math.min(total, avail))));
    out.push(indent + "  " + widths.map((w, i) => cats[i].slice(0, w).padEnd(w)).join(" "));
  } else if (kind === "hbar" && cats.length) {
    const labelW = Math.min(28, Math.max(...cats.map((c) => c.length)));
    for (let i = 0; i < cats.length; i++) out.push(indent + "  " + bar(cats[i], vals[i] ?? 0, labelW));
  } else if ((kind === "table" || kind === "matrix") && cats.length) {
    out.push(...grid(["", ""], cats.map((c, i) => [c, fmtNum(vals[i] ?? 0)]), indent + "  "));
  } else if (kind === "kpi-card") {
    const v = spec.value ?? j.value ?? "";
    const l = spec.label ?? j.title ?? "";
    const w = Math.max(String(v).length, String(l).length) + 4;
    out.push(indent + pc.dim("╭" + "─".repeat(w) + "╮"));
    out.push(indent + pc.dim("│") + " " + pc.bold(String(v)).padEnd(w - 2) + pc.dim("│"));
    if (l && String(l) !== String(v)) out.push(indent + pc.dim("│") + " " + pc.dim(String(l)).padEnd(w - 2) + pc.dim("│"));
    out.push(indent + pc.dim("╰" + "─".repeat(w) + "╯"));
  } else if (kind === "stat-spark") {
    const points: number[] = (spec.points ?? j.points ?? []).map((p: any) => Number(p.v ?? p));
    if (points.length) {
      const lo = Math.min(...points), hi = Math.max(...points);
      const spark = points
        .map((v) => SPARK[Math.round(((v - lo) / (hi - lo || 1)) * (SPARK.length - 1))])
        .join("");
      out.push(indent + `${spark} ${pc.dim(fmtNum(points[points.length - 1]))}`);
    }
  } else {
    // line / multiline / area / candle → ASCII plot
    const series: Array<{ label: string; points: Array<{ t: number; v: number }> }> = (spec.series ?? []).map((s: any) => ({
      label: String(s.label ?? ""),
      points: (s.points ?? []).map((p: any) => ({
        t: Number(p.t),
        v: Number(p.c ?? p.v),
      })),
    }));
    const all = series.flatMap((s) => s.points);
    if (!all.length) {
      out.push(indent + pc.dim("⚠ chart: no data"));
    } else {
      const H = 10;
      const yw = 7;
      const W = Math.max(10, avail - yw - 3);
      const tMin = Math.min(...all.map((p) => p.t));
      const tMax = Math.max(...all.map((p) => p.t));
      const vMin = Math.min(...all.map((p) => p.v));
      const vMax = Math.max(...all.map((p) => p.v));
      const gridBuf: string[][] = Array.from({ length: H }, () => Array<string>(W).fill(" "));
      series.forEach((s, si) => {
        const mark = MARKS[si % MARKS.length];
        const colored = si === 0 ? pc.cyan(mark) : si === 1 ? pc.yellow(mark) : si === 2 ? pc.green(mark) : pc.magenta(mark);
        let prevX = -1, prevY = -1;
        for (const p of s.points) {
          const x = tMax === tMin ? 0 : Math.round(((p.t - tMin) / (tMax - tMin)) * (W - 1));
          const y = vMax === vMin ? H - 1 : H - 1 - Math.round(((p.v - vMin) / (vMax - vMin)) * (H - 1));
          if (kind === "area") {
            for (let yy = y; yy < H; yy++) if (!gridBuf[yy][x] || gridBuf[yy][x] === " ") gridBuf[yy][x] = pc.dim("·");
          }
          if (prevX >= 0 && kind !== "area") {
            const steps = Math.max(Math.abs(x - prevX), Math.abs(y - prevY));
            for (let s2 = 1; s2 <= steps; s2++) {
              const ix = Math.round(prevX + ((x - prevX) * s2) / steps);
              const iy = Math.round(prevY + ((y - prevY) * s2) / steps);
              if (iy >= 0 && iy < H && ix >= 0 && ix < W) gridBuf[iy][ix] = pc.dim("·");
            }
          }
          if (y >= 0 && y < H && x >= 0 && x < W) gridBuf[y][x] = colored;
          prevX = x; prevY = y;
        }
      });
      for (let r = 0; r < H; r++) {
        const yv = vMax === vMin ? vMax : vMax - ((vMax - vMin) * r) / (H - 1);
        out.push(indent + ` ${fmtNum(yv).padStart(yw)} ${pc.dim("│")} ${gridBuf[r].join("")}`);
      }
      out.push(indent + ` ${" ".repeat(yw)} ${pc.dim("└" + "─".repeat(W))}`);
      out.push(indent + ` ${" ".repeat(yw)}  ${pc.dim(compactDate(tMin))}${" ".repeat(Math.max(1, W - 16))}${pc.dim(compactDate(tMax))}`);
      if (series.length > 1 || series[0].label) {
        out.push(
          indent +
            " " +
            series
              .map((s, si) => `${MARKS[si % MARKS.length]} ${s.label}`)
              .map((l, si) => (si === 0 ? pc.cyan(l) : si === 1 ? pc.yellow(l) : si === 2 ? pc.green(l) : pc.magenta(l)))
              .join("   "),
        );
      }
    }
  }
  if (j.caption) out.push(indent + pc.italic(pc.dim(String(j.caption))));
  return out;
}

// ── Document renderer ──────────────────────────────────────────────────────

const HEAD_COLORS = [pc.cyan, pc.cyan, pc.white, pc.white, pc.dim, pc.dim];

/** Markdown → ANSI lines, charts drawn as ASCII. */
export function renderMarkdown(md: string, indent = "  "): string[] {
  const out: string[] = [];
  const lines = md.split("\n");
  let i = 0;
  let tableBuf: string[] = [];

  const flushTable = (): void => {
    if (!tableBuf.length) return;
    const rows = tableBuf.map(splitRow);
    const header = rows[0];
    const body = rows.slice(1).filter((r) => !isSepRow(r));
    out.push(...grid(header, body, indent));
    tableBuf = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    // fenced code (incl. chart blocks)
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      flushTable();
      const lang = fence[1];
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++; // closing fence
      if (lang === "chart") {
        out.push(...renderChart(buf.join("\n"), indent));
      } else {
        out.push(indent + pc.dim("┌ code"));
        for (const b of buf) out.push(indent + pc.dim("│ ") + pc.dim(b));
        out.push(indent + pc.dim("└"));
      }
      continue;
    }

    // markdown table rows
    if (/^\s*\|.*\|\s*$/.test(line)) {
      tableBuf.push(line);
      i++;
      continue;
    }
    flushTable();

    if (!line.trim()) {
      out.push("");
      i++;
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const color = HEAD_COLORS[level - 1] ?? pc.dim;
      const text = inline(h[2]);
      out.push(
        level <= 2
          ? `\n${indent}${color(pc.bold(text))}`
          : level <= 4
            ? `${indent}${color(pc.bold(text))}`
            : `${indent}${color(text)}`,
      );
      i++;
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(indent + pc.dim("─".repeat(40)));
      i++;
      continue;
    }

    const q = line.match(/^>\s?(.*)$/);
    if (q) {
      out.push(indent + pc.dim("│ ") + pc.italic(pc.dim(inline(q[1]))));
      i++;
      continue;
    }

    const ul = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (ul) {
      const depth = Math.floor(ul[1].length / 2);
      out.push(`${indent}${"  ".repeat(depth)}${pc.cyan("•")} ${inline(ul[2])}`);
      i++;
      continue;
    }

    const ol = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (ol) {
      const depth = Math.floor(ol[1].length / 2);
      out.push(`${indent}${"  ".repeat(depth)}${pc.cyan(ol[2] + ".")} ${inline(ol[3])}`);
      i++;
      continue;
    }

    out.push(indent + inline(line));
    i++;
  }
  flushTable();
  return out;
}

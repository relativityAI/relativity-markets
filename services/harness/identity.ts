// Server-side agent identity for PDF reports.
//
// Mirrors client/src/lib/agentIdentity.ts so the PDF carries the same
// avatar + colour the user sees in the app: same seed precedence
// (_id → id → name), same FNV-1a hash, same 11-hue palette, same
// Voxel Bot portrait (fastest animation variant) on a tinted chip. The
// portrait is rasterized to PNG with resvg (same pipeline as report
// charts) so pdfmake can embed it — print is a still frame, so the
// animation simply resolves to its resting pose.
import { Avatar, Style } from "@dicebear/core";
import voxelBotDefinition from "@dicebear/styles/voxel-bot.json" with { type: "json" };
import { Resvg } from "@resvg/resvg-js";

// Wrap once — Avatar warns when a raw definition is passed per call.
const voxelBot = new Style(voxelBotDefinition);

export interface AgentSeedLike {
    _id?: string;
    id?: string;
    name?: string;
}

export const IDENTITY_FALLBACK_SEED = "agent";

export function hashSeed(input: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

// Keep in sync with the UI palette (light theme values — print is "light").
const PALETTE: { color: string; tint: string }[] = [
    { color: "#9C4141", tint: "#F2E4E4" }, // oxblood
    { color: "#A65E33", tint: "#F3E7DD" }, // rust
    { color: "#8F7028", tint: "#EFE9D8" }, // ochre
    { color: "#6B7028", tint: "#EAEBDB" }, // olive
    { color: "#3E6B5A", tint: "#E1EBE6" }, // pine
    { color: "#2F6B6B", tint: "#E0EBEB" }, // teal
    { color: "#46618C", tint: "#E3E8F0" }, // steel
    { color: "#565A94", tint: "#E7E8F1" }, // indigo
    { color: "#7A4E82", tint: "#EEE6F0" }, // plum
    { color: "#A04E66", tint: "#F4E5EA" }, // rosewood
    { color: "#7A5A3E", tint: "#EFE8E0" }, // umber
];

export function agentSeed(agent?: AgentSeedLike | string | null): string {
    if (!agent) return IDENTITY_FALLBACK_SEED;
    if (typeof agent === "string") return agent.trim() || IDENTITY_FALLBACK_SEED;
    return agent._id || agent.id || agent.name?.trim() || IDENTITY_FALLBACK_SEED;
}

export function agentIdentity(seed: string): { color: string; tint: string } {
    return PALETTE[hashSeed(seed) % PALETTE.length];
}

// Sepia wash was dropped with the Notionists portrait: the Voxel Bot
// renders in its own colours, matching the app exactly.
const chipCache = new Map<string, Buffer>();

/**
 * The agent's identity chip (Voxel Bot portrait on tinted rounded square)
 * rendered to a PNG buffer at 4x for print sharpness.
 */
export function agentChipPng(seed: string, px = 128): Buffer {
    const cached = chipCache.get(seed);
    if (cached) return cached;

    const { color, tint } = agentIdentity(seed);
    const svg = new Avatar(voxelBot, {
        seed,
        // Same options as the UI: fastest animation only, no background.
        animationVariant: "fastest",
        backgroundColor: [],
    }).toString();

    // Strip the outer <svg> wrapper so the portrait can be nested inside
    // the chip artwork and scaled to the chip's inner square.
    const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
    const viewBox = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
    const src = viewBox ? Number(viewBox[1]) || 128 : 128;
    const pad = Math.round(px * 0.05); // portrait fills 90% of the chip
    const scale = (px - pad * 2) / src;

    const chip =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}">` +
        `<rect width="${px}" height="${px}" rx="${Math.round(px * 0.06)}" fill="${tint}"/>` +
        `<rect x="0.5" y="0.5" width="${px - 1}" height="${px - 1}" rx="${Math.round(px * 0.06) - 0.5}" fill="none" stroke="${color}" stroke-opacity="0.38"/>` +
        `<g transform="translate(${pad} ${pad}) scale(${scale})">${inner}</g>` +
        `</svg>`;

    const resvg = new Resvg(chip, { fitTo: { mode: "width", value: px * 4 } });
    const png = Buffer.from(resvg.render().asPng());
    if (chipCache.size < 256) chipCache.set(seed, png);
    return png;
}

/* ─── Model provider chip ──────────────────────────────────────────────── */

export function modelProvider(model?: string | null): string {
    const id = (model || "").trim().toLowerCase();
    return id ? id.split("/")[0] : "unknown";
}

function providerInitial(model?: string | null): string {
    const p = modelProvider(model);
    return p === "unknown" ? "M" : p.charAt(0).toUpperCase();
}

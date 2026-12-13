/**
 * Deterministic plugin identity — a unique DiceBear avatar per plugin.
 *
 * Same shape as the old agent/skill identities: the seed is the plugin's
 * stable id, so a plugin looks identical on every screen. Style = Waves,
 * animated (fastest preset, 10x drift) on a square "electric" background —
 * neon picks; the wave layer auto-contrasts to black/white over them.
 */
import { Avatar, Style } from "@dicebear/core";
import wavesDefinition from "@dicebear/styles/waves.json";

const waves = new Style(wavesDefinition);

/** The "electric" palette — bright neons, one per seed pick. */
const ELECTRIC = ["#00e5ff", "#ff2d95", "#ffe600", "#00ff85", "#7c4dff", "#ff6b00"];

export interface PluginSeedLike {
    id?: string;
    plugin_id?: string;
    display_name?: string;
    name?: string;
    /** Custom image URL — when set it replaces the generated mark. */
    avatar?: string | null;
    animated?: boolean;
}

/** Seed precedence: id → plugin_id → display_name → name → fallback. */
export function pluginSeed(plugin?: PluginSeedLike | string | null): string {
    if (!plugin) return "plugin";
    if (typeof plugin === "string") return plugin.trim() || "plugin";
    return plugin.id || plugin.plugin_id || plugin.display_name?.trim() || plugin.name?.trim() || "plugin";
}

const svgCache = new Map<string, string>();

/** DiceBear rejects seeds over 1024 chars (OptionsValidationError). Seeds can
 *  be whole system prompts (the list/avatar fallbacks pass them), so long ones
 *  are folded to a short deterministic hash — same seed, same chip, no throw. */
function fitSeed(seed: string): string {
    if (seed.length <= 900) return seed;
    let h = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193) >>> 0;
    return `${seed.slice(0, 64)}-${h.toString(36)}`;
}

/** Inline SVG string for the plugin's avatar. Memoized per seed+mode.
 *  `animated: false` renders the static first state — long lists (the
 *  Knowledge table) use it so scrolling is not fighting N running SMIL
 *  animations; detail pages keep the drift. */
export function pluginAvatarSvg(seed: string, animated = true): string {
    const cacheKey = animated ? seed : `static:${seed}`;
    const cached = svgCache.get(cacheKey);
    if (cached) return cached;
    const svg0 = new Avatar(waves, {
        seed: fitSeed(seed),
        // Bright square backdrop — no transparency, the card supplies none.
        backgroundColor: ELECTRIC,
        ...(animated ? { animationVariant: "fastest" } : {}),
    })
        .toString();
    // fastest ships --dbwa-t:0.75; 0.075 = 10x the drift speed (animated only).
    const svg = (animated ? svg0.replace("--dbwa-t:0.75", "--dbwa-t:0.075") : svg0).replace(
        "<svg ",
        '<svg width="100%" height="100%" ',
    );
    if (svgCache.size < 512) svgCache.set(cacheKey, svg);
    return svg;
}

const uriCache = new Map<string, string>();

/** The static mark as a data-URI `<img>` source: one DOM node per row
 *  instead of the inline SVG's ~40, so a 240-row picker stays cheap to
 *  re-filter. Same picture as `pluginAvatarSvg(seed, false)`. */
export function pluginAvatarUri(seed: string): string {
    const key = `uri:${seed}`;
    const hit = uriCache.get(key);
    if (hit) return hit;
    const uri = `data:image/svg+xml,${encodeURIComponent(pluginAvatarSvg(seed, false))}`;
    if (uriCache.size < 512) uriCache.set(key, uri);
    return uri;
}

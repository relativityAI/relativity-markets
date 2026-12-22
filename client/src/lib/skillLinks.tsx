import { useEffect, useState, type ReactNode } from "react";
import PluginAvatar from "@/components/shared/PluginAvatar";
import * as db from "@/db";

/**
 * Skill names everywhere the app used to say "plugin".
 *
 * One cached index of GET /plugins/skills (skill id → name + owning plugin)
 * feeds plain-text labels and <SkillLinks>, which render each skill as an
 * anchor straight to that skill's SKILL.md, in a NEW tab.
 */
export interface SkillIndexEntry {
    name: string;
    pluginId: string;
}

let index: Map<string, SkillIndexEntry> | null = null;
let pending: Promise<Map<string, SkillIndexEntry>> | null = null;

function loadIndex(): Promise<Map<string, SkillIndexEntry>> {
    if (index) return Promise.resolve(index);
    if (!pending) {
        pending = (async () => {
            try {
                // Not every test double / offline path defines listSkills — a
                // missing index degrades to the caller's fallback label.
                // (Vitest throws on exports a mock doesn’t define → guarded.)
                type SkillRow = { id: string; name: string; plugin: { id: string } };
                let rows: SkillRow[] = [];
                try {
                    const listSkills = (db as { PluginService?: { listSkills?: () => Promise<SkillRow[]> } })
                        .PluginService?.listSkills;
                    if (typeof listSkills === "function") rows = await listSkills();
                } catch {
                    rows = [];
                }
                const m = new Map<string, SkillIndexEntry>();
                for (const r of rows) m.set(r.id, { name: r.name, pluginId: r.plugin.id });
                index = m;
                return m;
            } catch {
                return index ?? new Map<string, SkillIndexEntry>();
            } finally {
                pending = null;
            }
        })();
    }
    return pending;
}

export function useSkillIndex(): Map<string, SkillIndexEntry> {
    const [m, setM] = useState<Map<string, SkillIndexEntry>>(() => index ?? new Map());
    useEffect(() => {
        let alive = true;
        loadIndex().then((x) => { if (alive) setM(x); });
        return () => { alive = false; };
    }, []);
    return m;
}

/** A run's chosen skills — harness rows carry skill_ids, legacy rows skill_id. */
export function runSkillIds(run: any): string[] {
    const ids: unknown[] = Array.isArray(run?.skill_ids) && run.skill_ids.length
        ? run.skill_ids
        : run?.skill_id ? [run.skill_id] : [];
    return ids.map(String).filter(Boolean);
}

/** The link target for one skill: its own page in the workspace knowledge. */
export function skillHref(pluginId: string, skillId: string): string {
    return `/workspace/knowledge/${encodeURIComponent(pluginId)}/${encodeURIComponent(skillId)}`;
}

/** Joined skill names for ids the index knows; "" when none resolve. */
export function skillNames(ids: string[], idx: Map<string, SkillIndexEntry>): string {
    return ids.map((id) => idx.get(id)?.name).filter(Boolean).join(", ");
}

/**
 * One row per skill — the plugin's avatar beside the skill's name, each
 * linking straight to its SKILL.md (new tab). Renders nothing until the
 * index loads or when no id resolves, so callers can pass ids unguarded.
 */
export function SkillChips({ ids, size = 20 }: { ids: string[]; size?: number }) {
    const idx = useSkillIndex();
    const known = ids.map((id) => ({ id, entry: idx.get(id) })).filter((x) => x.entry);
    if (!known.length) return null;
    return (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
            {known.map(({ id, entry }) => (
                <span key={id} className="flex min-w-0 items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] py-1 pl-2 pr-2.5">
                    <PluginAvatar plugin={entry!.pluginId} size={size} />
                    <a
                        href={skillHref(entry!.pluginId, id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="truncate text-label text-[var(--ink-secondary)] hover:underline"
                        title={entry!.name}
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            window.open(e.currentTarget.href, "_blank", "noopener,noreferrer");
                        }}
                    >
                        {entry!.name}
                    </a>
                </span>
            ))}
        </div>
    );
}

/** Skill names when known, else the caller's fallback (legacy plugin label). */
export function skillLabel(
    ids: string[],
    idx: Map<string, SkillIndexEntry>,
    fallback: string,
): string {
    return skillNames(ids, idx) || fallback;
}

/**
 * The skill names as links (new tab). Renders `fallback` — typically the old
 * plugin label — until the index loads or when no id resolves, so a slow or
 * missing index never blanks the label.
 */
export function SkillLinks({
    ids,
    fallback,
    className,
    separator = ", ",
}: {
    ids: string[];
    fallback?: ReactNode;
    className?: string;
    separator?: string;
}) {
    const idx = useSkillIndex();
    const known = ids.map((id) => ({ id, entry: idx.get(id) })).filter((x) => x.entry);
    if (!known.length) return <>{fallback ?? ids.join(separator)}</>;
    return (
        <>
            {known.map((x, i) => (
                <span key={x.id}>
                    {i > 0 && separator}
                    <a
                        href={skillHref(x.entry!.pluginId, x.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={x.entry!.name}
                        className={className}
                        // These often sit INSIDE another link (run cards, rows
                        // that navigate to the run): cancel the bubbled
                        // activation and open the skill ourselves so exactly
                        // one new tab appears.
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            window.open(e.currentTarget.href, "_blank", "noopener,noreferrer");
                        }}
                    >
                        {x.entry!.name}
                    </a>
                </span>
            ))}
        </>
    );
}

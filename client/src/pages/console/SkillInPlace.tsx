import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BadgeCheck } from "lucide-react";
import { PluginService, type PluginDetail } from "@/db";
import { SkillMarkdown } from "@/components/skills/SkillMarkdown";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { Button } from "@/components/ui/button";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * One skill, read-only, in place: opened from the Plugins & Skills drawer, so
 * it opens back into the same card — the rail stays put and the panel takes
 * the SKILL.md. Never a new tab, never a new page.
 */
export default function SkillInPlace() {
    const { pluginId = "", skillId = "" } = useParams();
    const [plugin, setPlugin] = useState<PluginDetail | null>(null);
    const [markdown, setMarkdown] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let alive = true;
        setError(null);
        const id = decodeURIComponent(pluginId);
        PluginService.read(id)
            .then((p) => { if (alive) setPlugin(p); })
            .catch(() => { if (alive) setError("This knowledge could not be loaded."); });
        // One SKILL.md, not the plugin's whole tree — that payload used to be
        // tens of megabytes for a single page.
        const readSkillFile = async (): Promise<string | null> => {
            const first = await PluginService.readFile(id, `skills/${skillId}/SKILL.md`);
            if (first != null) return first;
            let alt = skillId;
            try {
                alt = decodeURIComponent(skillId);
            } catch {
                return null;
            }
            return alt === skillId ? null : PluginService.readFile(id, `skills/${alt}/SKILL.md`);
        };
        readSkillFile()
            .then((md) => {
                if (!alive) return;
                if (md != null) setMarkdown(md);
                else setError("That skill file is not in this knowledge anymore.");
            })
            .catch(() => { if (alive) setError("This skill could not be loaded."); });
        return () => { alive = false; };
    }, [pluginId, skillId]);

    const name = plugin?.skills.find((s) => s.id === skillId)?.name || skillId;

    return (
        <WorkspaceDesk section="knowledge">
            <DeskPanel
                heading={
                    <span className="flex min-w-0 items-center gap-2.5">
                        {plugin && <PluginAvatar plugin={plugin} size={26} />}
                        <span className="truncate">{name}</span>
                        {!!plugin?.verified && (
                            <BadgeCheck className="size-4 shrink-0 text-[var(--accent-primary)]" aria-label="Verified" />
                        )}
                        <span className="shrink-0 font-app-mono text-[12px] text-[var(--ink-tertiary)]">{skillId}</span>
                    </span>
                }
                actions={
                    <Link
                        to="/workspace/knowledge"
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 font-app-body text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/50"
                    >
                        <ArrowLeft className="size-3.5" aria-hidden /> All skills
                    </Link>
                }
            >
                <div className="px-4 pb-8 pt-1">
                    {plugin && (
                        <p className="mb-4 font-app-body text-[13px] text-[var(--ink-tertiary)]">
                            {plugin.display_name} · SKILL.md
                        </p>
                    )}

                    {error ? (
                        <div className="flex flex-col items-center justify-center py-12 text-center">
                            <p className="font-app-body text-[15px] text-[var(--ink-primary)]">{error}</p>
                            <Button variant="outline" size="sm" className="mt-4" asChild>
                                <Link to="/workspace/knowledge">Back to All skills</Link>
                            </Button>
                        </div>
                    ) : markdown == null ? (
                        <div className="space-y-3" role="status" aria-label="Loading skill">
                            {Array.from({ length: 6 }).map((_, i) => (
                                <div
                                    key={i}
                                    className="h-5 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]"
                                    style={{ width: `${90 - (i % 3) * 18}%` }}
                                />
                            ))}
                        </div>
                    ) : (
                        <SkillMarkdown>{markdown}</SkillMarkdown>
                    )}
                </div>
            </DeskPanel>
        </WorkspaceDesk>
    );
}

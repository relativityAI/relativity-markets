import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
    FileText, FilePlus, Folder, FolderOpen, ChevronRight, Trash2, Save,
} from "lucide-react";
import { PluginService } from "@/db";
import { buildTree, deletePath, parentDir, type SkillFiles, type TreeNode } from "@/lib/skillFiles";
import { SkillMarkdown } from "@/components/skills/SkillMarkdown";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";

/**
 * The plugin navigator — the skill workspace's file tree, plugin-scoped.
 *
 * Left: the plugin directory (plugin.json, skills dirs, scripts…) with
 * add/delete. Right: the selected file, rendered as markdown when it is one,
 * raw otherwise. The tree loads as paths and each file's contents only when
 * it's opened — a plugin can hold thousands of files. Edits live in one
 * in-memory map; Save merge-writes only the changed paths (and `deleted`) —
 * the API keeps the rest untouched. Relativity plugins open read-only.
 */
export interface PluginFilesProps {
    pluginId: string;
    editable: boolean;
    /** Open this path first (skill drill-in from the Overview). */
    initialPath?: string;
}

type Issue = { line: number; message: string };

function cleanPath(raw: string): string | null {
    const path = raw.trim().replace(/^\/+/, "");
    if (!path || path.includes("..") || path.includes("\\")) return null;
    const segments = path.split("/");
    if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
    return path;
}

export default function PluginFiles({ pluginId, editable, initialPath }: PluginFilesProps) {
    // The tree is paths; contents arrive one file at a time (a plugin can be
    // thousands of files / tens of MB — never all of them at once).
    const [paths, setPaths] = useState<string[] | null>(null);
    /** Paths the server already holds — anything missing from `paths` is a delete. */
    const [savedPaths, setSavedPaths] = useState<string[]>([]);
    /** Loaded (and edited) contents, keyed by path. */
    const [contents, setContents] = useState<SkillFiles>({});
    /** Last persisted copy of each loaded path — the diff Save sends. */
    const [saved, setSaved] = useState<SkillFiles>({});
    const [active, setActive] = useState("");
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [saving, setSaving] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [preview, setPreview] = useState(true);
    const [adding, setAdding] = useState<null | "file">(null);
    const [newPath, setNewPath] = useState("");
    const [confirmDel, setConfirmDel] = useState<string | null>(null);
    const [issues, setIssues] = useState<Issue[]>([]);

    // 1) the tree — paths only, no contents
    useEffect(() => {
        let cancelled = false;
        PluginService.readTree(pluginId)
            .then(({ paths: list }) => {
                if (cancelled) return;
                setPaths(list);
                setSavedPaths(list);
                // Requested file first (skill drill-in), else the manifest.
                setActive(
                    initialPath && list.includes(initialPath)
                        ? initialPath
                        : list.includes("plugin.json")
                            ? "plugin.json"
                            : list[0] || "",
                );
                setLoadError(false);
            })
            .catch(() => { if (!cancelled) setLoadError(true); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pluginId, initialPath]);

    // 2) the open file's contents, fetched when it's opened
    useEffect(() => {
        if (!active || active.endsWith("/") || !paths) return;
        if (!paths.includes(active) || contents[active] !== undefined) return;
        let cancelled = false;
        PluginService.readFile(pluginId, active)
            .then((text) => {
                if (cancelled || text == null) return;
                // A keystroke can land before this resolves; never clobber it.
                setContents((prev) => (prev[active] !== undefined ? prev : { ...prev, [active]: text }));
                setSaved((prev) => (prev[active] !== undefined ? prev : { ...prev, [active]: text }));
            })
            .catch(() => { /* the viewer falls back to an empty file */ });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pluginId, active, paths]);

    const tree = useMemo(
        () => buildTree(Object.fromEntries((paths ?? []).map((p) => [p, ""]))),
        [paths],
    );
    const content = contents[active] ?? "";
    const isFolder = active.endsWith("/");
    const canPreview = !isFolder && active.endsWith(".md");
    const changed = useMemo(
        () => Object.entries(contents).filter(([path, text]) => saved[path] !== text),
        [contents, saved],
    );
    const removed = useMemo(
        () => savedPaths.filter((path) => !(paths ?? []).includes(path)),
        [savedPaths, paths],
    );
    const dirty = paths !== null && (changed.length > 0 || removed.length > 0);

    const toggleDir = (path: string) =>
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });

    const setActiveFile = (path: string) => {
        setActive(path);
        if (!path.endsWith("/")) {
            setCollapsed((prev) => {
                const next = new Set(prev);
                parentDir(path).split("/").filter(Boolean).reduce<string>((acc, seg) => {
                    const dir = `${acc}${seg}/`;
                    next.delete(dir);
                    return dir;
                }, "");
                return next;
            });
        }
    };

    const commitAdd = () => {
        if (!paths) return;
        const path = cleanPath(newPath);
        if (!path) {
            toaster.create({ title: "Invalid file path", description: "Use a relative path — no leading / or ..", type: "error" });
            return;
        }
        if (paths.includes(path)) {
            toaster.create({ title: "Already exists", description: path, type: "error" });
            return;
        }
        setPaths([...paths, path]);
        setContents((prev) => ({ ...prev, [path]: "" }));
        setActive(path);
        setAdding(null);
        setNewPath("");
    };

    const remove = (node: TreeNode) => {
        if (!paths) return;
        const prefix = node.path.endsWith("/") ? node.path : node.path + "/";
        const next = paths.filter((p) => p !== node.path && !p.startsWith(prefix));
        setPaths(next);
        setContents((prev) => deletePath(prev, node.path));
        if (active === node.path || active.startsWith(prefix)) {
            setActive(next.includes("plugin.json") ? "plugin.json" : next[0] || "");
        }
        setConfirmDel(null);
    };

    const save = async () => {
        if (!paths || saving) return;
        setSaving(true);
        setIssues([]);
        try {
            // Only what actually changed — merge-write on the server, which
            // answers with just the paths it wrote.
            const payload = Object.fromEntries(changed);
            const deleted = removed;
            if (!Object.keys(payload).length && !deleted.length) {
                setSaving(false);
                return;
            }
            const res = await PluginService.writeFiles(pluginId, payload, deleted);
            const written = res.files;
            setContents((prev) => ({ ...prev, ...written }));
            setSaved((prev) => ({ ...prev, ...written }));
            setSavedPaths(paths);
            if (!paths.includes(active)) setActive(paths.includes("plugin.json") ? "plugin.json" : paths[0] || "");
        } catch (e: any) {
            const data = typeof e === "object" && e !== null && "response" in e
                ? (e as { response?: { data?: { error?: string; issues?: Issue[] } } }).response?.data
                : undefined;
            if (data?.issues) setIssues(data.issues);
            toaster.create({
                title: "Save failed",
                description: data?.error || e?.message || "The files could not be written.",
                type: "error",
            });
        } finally {
            setSaving(false);
        }
    };

    const renderNodes = (nodes: TreeNode[], depth: number): ReactNode =>
        nodes.map((node) => (
            <li key={node.path}>
                <div
                    className={cn(
                        "group mx-1.5 flex items-center gap-1 rounded-[6px] pr-1",
                        active === node.path
                            ? "bg-[color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-primary)]"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:[background-color:var(--surface-raised)]",
                    )}
                    style={{ paddingLeft: 8 + depth * 14 }}
                >
                    <button
                        type="button"
                        onClick={() => (node.kind === "dir" ? (toggleDir(node.path), setActive(node.path)) : setActiveFile(node.path))}
                        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left focus-visible:outline-none"
                        aria-current={active === node.path}
                    >
                        {node.kind === "dir" ? (
                            <>
                                <ChevronRight
                                    aria-hidden
                                    className={cn("size-3.5 shrink-0 text-console-ink-4 transition-transform", !collapsed.has(node.path) && "rotate-90")}
                                />
                                {collapsed.has(node.path) ? (
                                    <Folder aria-hidden className="size-3.5 shrink-0 text-console-ink-4" />
                                ) : (
                                    <FolderOpen aria-hidden className="size-3.5 shrink-0 text-console-ink-4" />
                                )}
                            </>
                        ) : (
                            <FileText aria-hidden className="size-3.5 shrink-0 text-console-ink-4" />
                        )}
                        <span className="truncate font-app-mono text-[12px]">{node.name}</span>
                    </button>
                    {editable && (
                        <button
                            type="button"
                            onClick={() => setConfirmDel(node.path)}
                            aria-label={`Delete ${node.name}`}
                            className="rounded p-1 text-console-ink-4 opacity-0 transition hover:text-console-negative group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-console-accent/40 focus-visible:outline-none"
                        >
                            <Trash2 className="size-3.5" />
                        </button>
                    )}
                </div>
                {confirmDel === node.path && (
                    <div className="my-1 ml-6 flex items-center gap-2 rounded-[6px] border-[0.5px] border-[color:var(--hairline)] px-2 py-1">
                        <span className="min-w-0 flex-1 truncate font-app-body text-[11px] text-console-ink-3">
                            Delete {node.name}{node.kind === "dir" ? " and everything inside it?" : "?"}
                        </span>
                        <button
                            type="button"
                            onClick={() => remove(node)}
                            className="rounded px-1.5 py-0.5 font-app-body text-[11px] text-console-negative transition hover:text-console-ink focus-visible:ring-2 focus-visible:ring-console-accent/40 focus-visible:outline-none"
                        >
                            Delete
                        </button>
                        <button
                            type="button"
                            onClick={() => setConfirmDel(null)}
                            aria-label="Cancel delete"
                            className="rounded p-0.5 font-app-body text-[11px] text-console-ink-4 transition hover:text-console-ink focus-visible:ring-2 focus-visible:ring-console-accent/40 focus-visible:outline-none"
                        >
                            ✕
                        </button>
                    </div>
                )}
                {node.kind === "dir" && !collapsed.has(node.path) && node.children.length > 0 && (
                    <ul>{renderNodes(node.children, depth + 1)}</ul>
                )}
            </li>
        ));

    if (loadError) {
        return <p className="py-8 text-[13px] text-console-negative">Couldn&apos;t load this plugin&apos;s files.</p>;
    }
    if (paths === null) {
        return <p className="py-8 text-[13px] text-console-ink-3" role="status">Loading…</p>;
    }

    return (
        <div className="flex h-full min-h-[520px] overflow-hidden">
            {/* ── File tree ── */}
            <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--hairline)]">
                <div className="flex items-center justify-between border-b border-[var(--hairline)] px-3 py-2">
                    <span className="font-app-body text-[11px] font-normal tracking-[0.08em] text-[var(--ink-tertiary)] uppercase">Files</span>
                    {editable && (
                        <button
                            type="button"
                            onClick={() => { setAdding("file"); setNewPath(""); }}
                            aria-label="New file"
                            className="rounded p-1 text-console-ink-3 transition hover:text-console-ink focus-visible:ring-2 focus-visible:ring-console-accent/40 focus-visible:outline-none"
                        >
                            <FilePlus className="size-3.5" />
                        </button>
                    )}
                </div>
                {adding && (
                    <div className="border-b border-[var(--hairline)] px-2 py-1.5">
                        <input
                            autoFocus
                            value={newPath}
                            onChange={(e) => setNewPath(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") commitAdd();
                                else if (e.key === "Escape") setAdding(null);
                            }}
                            onBlur={() => setAdding(null)}
                            placeholder="path/to/file.md"
                            aria-label="New file path"
                            className="h-7 w-full rounded-[6px] border-[0.5px] border-[color:var(--hairline)] bg-[var(--surface-floating)] px-2 font-app-mono text-[12px] text-console-ink outline-none focus-visible:ring-1 focus-visible:ring-console-accent/40"
                        />
                    </div>
                )}
                <ul className="flex-1 overflow-y-auto py-1.5">
                    {renderNodes(tree, 0)}
                </ul>
            </aside>

            {/* ── Viewer / editor ── */}
            <section className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-center gap-2 border-b border-[var(--hairline)] px-3 py-2">
                    <span className="min-w-0 flex-1 truncate font-app-mono text-[12px] text-console-ink-2">{active || "—"}</span>
                    {canPreview && (
                        <div className="flex shrink-0 items-center gap-0.5 rounded-[11px] bg-[var(--surface-raised)] p-1">
                            <button
                                type="button"
                                aria-label="Rendered"
                                aria-pressed={preview}
                                onClick={() => setPreview(true)}
                                className={cn(
                                    "cursor-pointer rounded-[8px] px-2 py-1 font-app-body text-[11px] transition-colors",
                                    preview
                                        ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-[0_1px_2px_0_rgb(0_0_0_/_0.10)] ring-1 ring-black/[0.06] dark:shadow-none dark:ring-white/[0.07]"
                                        : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                                )}
                            >
                                Rendered
                            </button>
                            <button
                                type="button"
                                aria-label="Source"
                                aria-pressed={!preview}
                                onClick={() => setPreview(false)}
                                className={cn(
                                    "cursor-pointer rounded-[8px] px-2 py-1 font-app-body text-[11px] transition-colors",
                                    !preview
                                        ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-[0_1px_2px_0_rgb(0_0_0_/_0.10)] ring-1 ring-black/[0.06] dark:shadow-none dark:ring-white/[0.07]"
                                        : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                                )}
                            >
                                Source
                            </button>
                        </div>
                    )}
                    {editable && (
                        <span className="flex shrink-0 items-center gap-1.5">
                            <span className={cn("size-1.5 rounded-full", dirty ? "bg-console-negative animate-[pulse_3s_ease-in-out_infinite]" : "bg-console-positive")} />
                            <span className="text-[11px] text-[var(--ink-tertiary)]">{dirty ? "Unsaved" : "Saved"}</span>
                            <button
                                type="button"
                                onClick={save}
                                disabled={saving || !dirty}
                                className="ml-1 inline-flex cursor-pointer items-center gap-1 rounded-full border-0 bg-[var(--primary)] px-3 py-1 font-app-body text-[12px] text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/50"
                            >
                                <Save className="size-3.5" /> {saving ? "Saving…" : "Save"}
                            </button>
                        </span>
                    )}
                </div>

                <div className="flex-1 overflow-y-auto">
                    {isFolder ? (
                        <p className="px-4 py-6 text-[13px] text-console-ink-3">Folder — pick a file.</p>
                    ) : !active ? (
                        <p className="px-4 py-6 text-[13px] text-console-ink-3">No files in this plugin.</p>
                    ) : canPreview && preview && content.trim() ? (
                        <div
                            onClick={() => editable && setPreview(false)}
                            title={editable ? "Click to edit" : undefined}
                            className={cn("min-h-[420px] px-4 py-3", editable && "cursor-text")}
                        >
                            <SkillMarkdown>{content}</SkillMarkdown>
                        </div>
                    ) : editable ? (
                        <textarea
                            value={content}
                            onChange={(e) => setContents((prev) => ({ ...prev, [active]: e.target.value }))}
                            spellCheck={false}
                            aria-label={`Editing ${active}`}
                            className="min-h-[420px] w-full resize-none bg-transparent px-4 py-3 font-app-mono text-[12.5px] leading-relaxed text-console-ink-2 focus:outline-none"
                        />
                    ) : (
                        <pre className="min-h-[420px] whitespace-pre-wrap px-4 py-3 font-app-mono text-[12.5px] leading-relaxed text-console-ink-2">
                            {content || "(empty file)"}
                        </pre>
                    )}
                </div>

                {issues.length > 0 && (
                    <div className="border-t border-[var(--hairline)] px-4 py-2">
                        {issues.map((iss, i) => (
                            <p key={i} className="text-[11.5px] text-console-negative">
                                ✗ line {iss.line}: {iss.message}
                            </p>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}

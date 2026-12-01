import { useState, useEffect, useCallback } from "react";
import { Box } from "@/compat/ui";
import { Check, X, Trash2, Plus, Pencil, Search, Eye, EyeOff, KeyRound } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button as UIButton } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import { PluginService, SettingsService, type McpSource } from "@/db";
import { mcpServerState, MCP_LOGOS } from "@/lib/mcp";
import { useColorMode } from "@/components/ui/color-mode";
import { motion } from "motion/react";
import { dur, ease } from "@/lib/motion";

/** One entry of prefs.mcp_servers: a preconfigured server's on/off state,
 *  or a user-added remote server (custom + url + optional key name). */
interface McpPref {
    name: string;
    url?: string;
    enabled?: boolean;
    custom?: boolean;
    keyName?: string;
}

function parseMcpPrefs(prefs: Record<string, string>): McpPref[] {
    try {
        const list = JSON.parse(prefs.mcp_servers || "[]");
        return Array.isArray(list) ? list.filter((e) => e && typeof e.name === "string" && e.name) : [];
    } catch {
        return [];
    }
}

/** Shared by both dialogs: pill input field and small uppercase label. */
const field =
    "h-9 w-full rounded-full border border-[color:var(--hairline)] bg-[var(--surface-raised)] px-4 text-sm font-normal text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-primary)] focus:border-[var(--accent-primary)]";
const legend =
    "font-app-body text-[11px] font-normal tracking-[0.08em] text-[var(--ink-primary)] uppercase";

/**
 * Add/edit a remote MCP server - the custom-connector form: name, url and
 * an optional API key (sent as the standard static `Authorization: Bearer`
 * credential), validated the way custom providers are (http(s), unique, no
 * shadowing a preconfigured server).
 */
function McpServerDialog({
    open, onOpenChange, initial, existing, onSave, onDelete,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Server being edited, or null to add one. */
    initial: McpSource | null;
    existing: string[];
    onSave: (name: string, url: string, key: string) => Promise<void>;
    onDelete: (name: string) => Promise<void>;
}) {
    const [name, setName] = useState(initial?.name || "");
    const [url, setUrl] = useState(initial?.url || "");
    const [apiKey, setApiKey] = useState("");
    const [busy, setBusy] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

    const reset = () => {
        setName(initial?.name || "");
        setUrl(initial?.url || "");
        setApiKey("");
        setConfirmDelete(false);
        setTestResult(null);
    };
    const close = () => {
        reset();
        onOpenChange(false);
    };
    const fail = (title: string) => toaster.create({ title, type: "error" });

    const handleSave = async () => {
        const id = name.trim();
        const target = url.trim();
        if (!id) return fail("Give the server a name");
        if (/\s/.test(id)) return fail("The name can't contain spaces");
        if (existing.includes(id) && id !== initial?.name) return fail(`"${id}" is already in use`);
        let parsed: URL;
        try {
            parsed = new URL(target);
        } catch {
            return fail("URL must be a full URL, e.g. https://example.com/mcp");
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fail("URL must be http:// or https://");
        setBusy(true);
        try {
            await onSave(id, target, apiKey.trim());
            close();
        } finally {
            setBusy(false);
        }
    };

    /** One fresh probe of the url being saved — same validation, honest result. */
    const runTest = async () => {
        const target = url.trim();
        try {
            const parsed = new URL(target);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fail("URL must be http:// or https://");
        } catch {
            return fail("URL must be a full URL, e.g. https://example.com/mcp");
        }
        setTestResult(null);
        setBusy(true);
        try {
            const r = await PluginService.testMcpSource(target, apiKey.trim() || undefined);
            setTestResult(
                r.status === "up"
                    ? { ok: true, msg: `Connected — ${r.tools.length} tool${r.tools.length === 1 ? "" : "s"}` }
                    : { ok: false, msg: r.error || "Connection failed" },
            );
        } catch (e) {
            const err = e as { response?: { data?: { error?: string } }; message?: string };
            setTestResult({ ok: false, msg: err?.response?.data?.error || err?.message || "Connection failed" });
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async () => {
        if (!initial) return;
        setBusy(true);
        try {
            await onDelete(initial.name);
            close();
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
            <DialogContent showCloseButton={false} className="sm:max-w-xl font-normal">
                <DialogTitle className="flex items-center gap-2.5 font-app-body text-[14px] font-normal text-[var(--ink-primary)]">
                    <span className="truncate">{initial ? initial.name : "Add custom connector"}</span>
                    <span className="ml-auto text-[11px] font-normal text-[var(--ink-primary)]">
                        {initial ? "Edit server" : "Remote MCP"}
                    </span>
                </DialogTitle>

                {confirmDelete ? (
                    <div className="flex flex-col gap-2 rounded-[6px] border-[0.5px] border-[color:color-mix(in_srgb,var(--signal-negative)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--signal-negative)_6%,transparent)] p-3">
                        <p className="text-[12.5px] text-[var(--ink-primary)]">
                            Remove {initial?.name}? Runs lose its tools immediately.
                        </p>
                        <div className="flex gap-2">
                            <UIButton size="sm" variant="destructive" onClick={handleDelete} disabled={busy}>
                                {busy ? "Removing..." : <><Trash2 size={14} /> Confirm remove</>}
                            </UIButton>
                            <UIButton size="sm" variant="ghost" onClick={() => setConfirmDelete(false)} disabled={busy}>
                                <X size={14} /> Cancel
                            </UIButton>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        <p className="text-[12.5px] text-[var(--ink-primary)]">
                            Connect the agent to your data and tools. Only add connectors from developers you trust.
                        </p>

                        <div className="flex flex-col gap-1.5">
                            <label className={legend} htmlFor="mcp-name">Name</label>
                            <input
                                id="mcp-name"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="my-notes"
                                autoFocus
                                className={field}
                            />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label className={legend} htmlFor="mcp-url">Remote MCP server URL</label>
                            <input
                                id="mcp-url"
                                value={url}
                                onChange={(e) => setUrl(e.target.value)}
                                placeholder="https://example.com/mcp"
                                className={field}
                            />
                            <span className="text-[11.5px] text-[var(--ink-primary)]">
                                Streamable HTTP endpoint - http:// or https://.
                            </span>
                            <div className="flex items-center gap-2">
                                <UIButton size="sm" variant="ghost" onClick={runTest} disabled={busy || !url.trim()}>
                                    Test connection
                                </UIButton>
                            </div>
                            {/* Own line, wraps anywhere: a nowrap result would
                                inflate the dialog's intrinsic width and spill
                                out of it (min-w-0 can't help — width here is
                                content-derived, not definite). */}
                            {testResult && (
                                <p
                                    className="text-[11.5px] [overflow-wrap:anywhere]"
                                    style={{ color: testResult.ok ? "var(--signal-positive)" : "var(--signal-negative)" }}
                                    role={testResult.ok ? undefined : "alert"}
                                >
                                    {testResult.msg}
                                </p>
                            )}
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label className={legend} htmlFor="mcp-key">API key (optional)</label>
                            <input
                                id="mcp-key"
                                type="password"
                                value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                placeholder={initial?.hasKey ? "Key saved — type to replace" : "Bearer token, if the server needs one"}
                                autoComplete="off"
                                className={field}
                            />
                            <span className="text-[11.5px] text-[var(--ink-primary)]">
                                Sent as Authorization: Bearer — leave blank for open servers.
                            </span>
                        </div>

                        <div className="flex items-center gap-2">
                            <UIButton size="sm" onClick={handleSave} disabled={busy}>
                                {busy ? "Saving..." : <><Check size={14} /> {initial ? "Save server" : "Add server"}</>}
                            </UIButton>
                            <UIButton size="sm" variant="ghost" onClick={close} disabled={busy}>
                                Cancel
                            </UIButton>
                            {initial && (
                                <UIButton
                                    size="sm"
                                    variant="ghost"
                                    className="ml-auto text-[var(--ink-primary)] hover:text-[var(--signal-negative)]"
                                    onClick={() => setConfirmDelete(true)}
                                    disabled={busy}
                                >
                                    <Trash2 size={14} /> Remove
                                </UIButton>
                            )}
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

/**
 * Key entry for a keyed tool (built-in web search, keyed MCP servers) — a
 * small popup, the Cursor/Linear pattern: the card stays clean, credentials
 * live in a dialog. The stored key is never re-displayed.
 */
function ToolKeyDialog({
    open, onOpenChange, source, onSave, onRemove,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    source: McpSource | null;
    onSave: (keyName: string, key: string) => Promise<boolean>;
    onRemove: (keyName: string) => Promise<boolean>;
}) {
    const [key, setKey] = useState("");
    const [show, setShow] = useState(false);
    const [busy, setBusy] = useState(false);

    if (!source) return null;
    const isTavily = source.name === "tavily";

    const save = async () => {
        const k = key.trim();
        if (!k || !source.keyName) return;
        setBusy(true);
        try {
            if (await onSave(source.keyName, k)) {
                setKey("");
                onOpenChange(false);
                toaster.create({ title: isTavily ? "Tavily key saved" : "Key saved", type: "success" });
            }
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (!source.keyName) return;
        setBusy(true);
        try {
            if (await onRemove(source.keyName)) {
                onOpenChange(false);
                toaster.create({ title: isTavily ? "Tavily key removed" : "Key removed", type: "success" });
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent showCloseButton={false} className="sm:max-w-md font-normal">
                <DialogTitle className="flex items-center gap-2.5 font-app-body text-[14px] font-normal text-[var(--ink-primary)]">
                    {MCP_LOGOS[source.name] ? (
                        <img src={MCP_LOGOS[source.name]} alt="" aria-hidden="true" className="size-4 shrink-0 object-contain" />
                    ) : (
                        <KeyRound size={16} className="shrink-0 text-[var(--ink-tertiary)]" />
                    )}
                    <span className="truncate">{isTavily ? "Web search" : source.name}</span>
                    <span className="ml-auto shrink-0 text-[11px] font-normal text-[var(--ink-primary)]">
                        {source.hasKey ? "Key saved" : "No key"}
                    </span>
                </DialogTitle>

                <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-1.5">
                        <label className={legend} htmlFor="tool-key">
                            API key{source.hasKey ? " (saved — type to replace)" : " (optional)"}
                        </label>
                        <div className="relative">
                            <input
                                id="tool-key"
                                type={show ? "text" : "password"}
                                autoFocus
                                value={key}
                                onChange={(e) => setKey(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter") save(); }}
                                placeholder={source.hasKey ? "••••••••" : isTavily ? "tvly-…" : "Bearer token, if the server needs one"}
                                autoComplete="off"
                                className={`${field} pr-9`}
                            />
                            <button
                                type="button"
                                aria-label={show ? "Hide key" : "Show key"}
                                onClick={() => setShow((v) => !v)}
                                className="absolute top-1/2 right-3 -translate-y-1/2 cursor-pointer text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-primary)]"
                            >
                                {show ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                        </div>
                    </div>

                    <div className="flex items-center gap-2">
                        <UIButton size="sm" onClick={save} disabled={busy || !key.trim()}>
                            <Check size={14} /> {source.hasKey ? "Replace key" : "Save key"}
                        </UIButton>
                        <UIButton size="sm" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
                            Cancel
                        </UIButton>
                        {source.hasKey && (
                            <UIButton
                                size="sm"
                                variant="ghost"
                                className="ml-auto text-[var(--ink-primary)] hover:text-[var(--signal-negative)]"
                                onClick={remove}
                                disabled={busy}
                            >
                                <Trash2 size={14} /> Remove
                            </UIButton>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The MCP section: every server the agent can reach - the preconfigured ones
 * (harness config) plus the user's own - with an on/off switch, the tools it
 * exposes and its endpoint. Only deltas go into prefs.mcp_servers; the server
 * re-merges them with the config on every read.
 */
export function McpPanel({ prefs, savePrefs }: {
    prefs: Record<string, string>;
    savePrefs: (patch: Record<string, string>) => Promise<void>;
}) {
    const [servers, setServers] = useState<McpSource[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [dlg, setDlg] = useState<{ open: boolean; initial: McpSource | null }>({ open: false, initial: null });
    /** Built-in web search: whether the user has a Tavily key (null = unknown). */
    const [searchHasKey, setSearchHasKey] = useState<boolean | null>(null);
    /** The key-entry popup: which tool's key is being edited. */
    const [keyDlg, setKeyDlg] = useState<{ open: boolean; source: McpSource | null }>({ open: false, source: null });
    const { colorMode } = useColorMode();

    useEffect(() => {
        SettingsService.getSettings()
            .then((s) => setSearchHasKey(!!s.llm_keys?.tavily))
            .catch(() => setSearchHasKey(null));
    }, []);

    const load = useCallback((refresh = false) => {
        PluginService.mcpSources(refresh)
            .then((c) => {
                setServers(c.servers);
                setFailed(false);
            })
            .catch(() => {
                setServers((prev) => prev ?? []);
                setFailed(true);
            });
    }, []);

    useEffect(() => {
        load();
    }, [prefs.mcp_servers, load]);

    const write = async (list: McpPref[]) => {
        try {
            await savePrefs({ mcp_servers: JSON.stringify(list) });
        } catch {
            // savePrefs already toasted; without a prefs change no refetch
            // runs, so the shown list stays the last good server response.
        }
    };

    /** Store/remove a tool's API key in llm_keys (encrypted at rest), then
     *  re-probe with a cache bust — the new key changes the status. Returns
     *  success so the key dialog only closes on a real save. */
    const persistKey = async (keyName: string, key: string | null): Promise<boolean> => {
        try {
            if (key) await SettingsService.updateSettings({ llm_keys: { [keyName]: key } });
            else await SettingsService.deleteLLMKey(keyName);
            if (keyName === "tavily") setSearchHasKey(!!key);
            load(true);
            return true;
        } catch {
            toaster.create({ title: key ? "Key not saved" : "Key not removed", type: "error" });
            return false;
        }
    };

    const saveCustom = async (initial: McpSource | null, name: string, url: string, key: string) => {
        const before = parseMcpPrefs(prefs);
        const kept = initial ? before.filter((e) => e.name !== initial.name) : before;
        const was = before.find((e) => e.name === name);
        // keyName is minted once and survives renames — llm_keys hold the secret.
        const keyName = was?.keyName ?? initial?.keyName ?? `mcpkey_${name}`;
        kept.push({ name, url, custom: true, enabled: was?.enabled ?? initial?.enabled ?? true, keyName });
        await write(kept);
        if (key) await persistKey(keyName, key);
    };

    const removeCustom = async (name: string) => {
        await write(parseMcpPrefs(prefs).filter((e) => e.name !== name));
    };

    /** The two built-in web-search rows — free DuckDuckGo (always on) and the
     *  Tavily-keyed upgrade — in the same table as the MCP servers. */
    const builtins: McpSource[] = [
        {
            name: "websearch-free",
            label: "Web search",
            required: false,
            url: "",
            urlEnv: "",
            enabled: true,
            custom: false,
            status: "up",
            tools: ["web_search", "web_read"],
            keyName: null,
        },
        {
            name: "tavily",
            label: "Web search (Tavily)",
            required: false,
            url: "",
            urlEnv: "",
            enabled: true,
            custom: false,
            status: "up",
            tools: ["web_search", "web_read"],
            keyName: "tavily",
            hasKey: searchHasKey ?? false,
        },
    ];

    const q = query.trim().toLowerCase();
    const visible = (servers === null ? [] : [...builtins, ...servers]).filter(
        (s) =>
            !q ||
            s.name.toLowerCase().includes(q) ||
            s.label.toLowerCase().includes(q) ||
            s.tools.some((t) => t.includes(q)),
    );

    return (
        <Box
            as={motion.div}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: dur.base, ease }}
            className="py-5 md:py-6"
        >
            {/* Title on top; search + add on the line below. */}
            <div className="flex flex-col gap-3">
                <h2 className="font-app-body shrink-0 text-[17px] leading-none font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                    Tools and Integrations
                </h2>
                <div className="flex flex-wrap items-center gap-3">
                    <div className="relative min-w-0 flex-1">
                    <Search
                        aria-hidden
                        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-primary)]"
                    />
                    <input
                        type="search"
                        placeholder="Search tools..."
                        aria-label="Search tools"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        className="h-8 w-full max-w-[260px] rounded-full border-0 bg-[var(--surface-raised)] pr-3 pl-8 font-[family-name:var(--font-body)] text-sm font-normal text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-primary)]"
                    />
                </div>
                <button
                    type="button"
                    onClick={() => setDlg({ open: true, initial: null })}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--surface-inverse)] px-4 font-app-body text-[13.5px] font-normal text-[var(--ink-inverse-primary)] transition-opacity hover:opacity-90"
                >
                    <Plus size={15} /> Add MCP server
                </button>
                </div>
            </div>

            {failed && (
                <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 bg-[var(--surface-recessed)] px-3 py-2.5">
                    <span className="font-app-body text-[13px] text-[var(--signal-negative-text)]">
                        Couldn't load MCP servers - the list below may be out of date.
                    </span>
                    <button
                        type="button"
                        onClick={() => load(true)}
                        className="font-app-body ml-auto cursor-pointer text-[13px] font-normal text-[var(--ink-primary)] underline underline-offset-2"
                    >
                        Retry
                    </button>
                </div>
            )}

            {servers === null && !failed && (
                <p className="text-[13.5px] text-[var(--ink-tertiary)]">Loading...</p>
            )}
            {servers && visible.length === 0 && !failed && (
                <p className="text-[13.5px] text-[var(--ink-tertiary)]">
                    {servers.length === 0 ? "No MCP servers configured." : "No tools match."}
                </p>
            )}

            {visible.length > 0 && (
                <table className="mt-3 w-full border-collapse text-[14px]">
                    <thead>
                        <tr>
                            <th scope="col" className="px-4 py-2.5 text-left align-bottom text-[13px] font-normal text-[var(--ink-primary)]">
                                Name
                            </th>
                            <th scope="col" className="w-[180px] px-4 py-2.5 text-left align-bottom text-[13px] font-normal text-[var(--ink-primary)]">
                                Status
                            </th>
                            <th scope="col" className="w-[52px] px-2" />
                        </tr>
                    </thead>
                    <tbody>
                        {visible.map((s) => {
                            const state = mcpServerState(s);
                            const connected =
                                s.name === "websearch-free" ? true : s.name === "tavily" ? !!s.hasKey : state === "active";
                            const canConfigure = s.custom || !!s.keyName;
                            const configure = () => {
                                if (s.custom) setDlg({ open: true, initial: s });
                                else setKeyDlg({ open: true, source: s });
                            };
                            return (
                                <tr
                                    key={s.name}
                                    onClick={canConfigure ? configure : undefined}
                                    className={canConfigure ? "cursor-pointer transition-colors hover:bg-[var(--surface-recessed)]" : ""}
                                >
                                    <td className="px-4 py-3">
                                        <div className="flex items-center gap-3">
                                            {s.name === "websearch-free" ? (
                                                <span className="flex shrink-0 items-center gap-1" title="DuckDuckGo · Jina AI">
                                                    <img src={MCP_LOGOS.duckduckgo} alt="" aria-hidden="true" className="size-9 object-contain" />
                                                    <img src={MCP_LOGOS.jina} alt="" aria-hidden="true" className="h-9 w-auto object-contain" />
                                                </span>
                                            ) : MCP_LOGOS[s.name] ? (
                                                <img
                                                    src={MCP_LOGOS[s.name]}
                                                    alt=""
                                                    aria-hidden="true"
                                                    className={`size-[34px] shrink-0 object-contain${s.name === "tradingview" && colorMode === "dark" ? " invert" : ""}`}
                                                />
                                            ) : (
                                                <span
                                                    aria-hidden="true"
                                                    className="flex size-9 shrink-0 items-center justify-center rounded-full border border-[var(--hairline)] font-app-body text-[13px] text-[var(--ink-tertiary)]"
                                                >
                                                    {s.name.slice(0, 1).toUpperCase()}
                                                </span>
                                            )}
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className="truncate font-app-body text-[14.5px] font-normal text-[var(--ink-primary)]">
                                                        {s.name === "websearch-free" ? "Web search" : s.name === "tavily" ? "Web search (Tavily)" : s.name}
                                                    </span>
                                                    {s.name === "websearch-free" && (
                                                        <span
                                                            className="shrink-0 rounded-full px-2.5 py-0.5 font-app-body text-[12.5px] font-normal"
                                                            style={{ background: "color-mix(in srgb, var(--signal-live) 14%, transparent)", color: "var(--signal-live)" }}
                                                        >
                                                            Built-in
                                                        </span>
                                                    )}
                                                </div>
                                                {s.tools.length > 0 && (
                                                    <span className="group relative w-fit">
                                                        <span className="truncate font-app-body text-[12.5px] font-normal text-[var(--signal-live)]">
                                                            {s.tools.length} tool{s.tools.length === 1 ? "" : "s"} available
                                                        </span>
                                                        {/* Mini hover popup — floats over the table, the row never shifts. */}
                                                        <span className="pointer-events-none invisible absolute left-0 top-full z-20 flex flex-col gap-0.5 rounded-[8px] px-3 py-2 shadow-md opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-hover:pointer-events-auto bg-[var(--surface-canvas)]">
                                                            {s.tools.map((t) => (
                                                                <span key={t} className="font-app-mono text-[11.5px] text-[var(--ink-primary)]">
                                                                    {t}
                                                                </span>
                                                            ))}
                                                        </span>
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    </td>

                                    <td className="px-4 py-3">
                                        {connected ? (
                                            <span
                                                className="inline-flex items-center rounded-full px-2.5 py-0.5 font-app-body text-[12.5px] font-normal"
                                                style={{
                                                    background: "color-mix(in srgb, var(--signal-positive) 14%, transparent)",
                                                    color: "var(--signal-positive-text)",
                                                }}
                                            >
                                                Connected
                                            </span>
                                        ) : (
                                            <span className="text-[13.5px] text-[var(--ink-primary)]">Not connected yet</span>
                                        )}
                                    </td>

                                    <td className="px-2 py-3 text-right">
                                        {canConfigure && (
                                            <button
                                                type="button"
                                                aria-label={`Configure ${s.name}`}
                                                onClick={(e) => { e.stopPropagation(); configure(); }}
                                                className="rounded-[6px] p-1.5 text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)]"
                                            >
                                                <Pencil size={15} />
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}

            <McpServerDialog
                key={dlg.initial?.name ?? "new"}
                open={dlg.open}
                onOpenChange={(o) => setDlg((s) => ({ ...s, open: o }))}
                initial={dlg.initial}
                existing={(servers ?? []).map((s) => s.name)}
                onSave={(name, url, key) => saveCustom(dlg.initial, name, url, key)}
                onDelete={removeCustom}
            />
            <ToolKeyDialog
                key={keyDlg.source?.name ?? "none"}
                open={keyDlg.open}
                onOpenChange={(o) => setKeyDlg((v) => ({ ...v, open: o }))}
                source={keyDlg.source}
                onSave={persistKey}
                onRemove={(keyName) => persistKey(keyName, null)}
            />
        </Box>
    );
}


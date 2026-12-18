import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, ExternalLink, KeyRound, RefreshCw, Trash2 } from "lucide-react";
import { DeskPanel } from "@/components/shared/PageDesk";
import { StatusBadge } from "@/components/shared/StatusBadge";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorCopy } from "@/lib/utils";
import { toaster } from "@/components/ui/toaster";
import { MCP_LOGOS } from "@/lib/mcp";
import { SettingsService, type WebSearchProviderInfo, type WebSearchProviders } from "@/db";

/** One registry entry as GET /web/providers reports it — no secrets. */
type SearchProviderRow = WebSearchProviderInfo;
type ProvidersResponse = WebSearchProviders;

/** The dropdown's "let the backend pick" choice — stored in prefs, read back
 *  by the server as an empty pin. Everything else is a provider id. */
const AUTO = "auto";

/**
 * Platform config for web search: which provider serves `web_search`, and the
 * credential behind it. Mirrors OpenClaw's Settings → Search — a pin (or
 * auto-detect across credentialed providers) plus one row per provider.
 */
export function WebSearchSettings({
    prefs,
    savePrefs,
}: {
    prefs: Record<string, string>;
    savePrefs: (patch: Record<string, string>) => Promise<void>;
}) {
    const [data, setData] = useState<ProvidersResponse | null>(null);
    const [failed, setFailed] = useState(false);
    const [keyDlg, setKeyDlg] = useState<SearchProviderRow | null>(null);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);

    const load = useCallback(() => {
        SettingsService.getWebProviders()
            .then((d) => {
                setData(d);
                setFailed(false);
            })
            .catch(() => setFailed(true));
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    // The server resolves the choice: "" means auto-detect, which is also the
    // default — DuckDuckGo until a keyed provider shows up. One source of
    // truth, so the dropdown and what runs use can’t disagree.
    const pin = data?.provider ?? prefs.web_search_provider ?? "";
    const isAuto = !pin || pin === AUTO;
    // What a search would actually be served by right now.
    const effectiveId = (isAuto ? data?.autoDetect[0] : pin) || "";
    const effective = data?.providers.find((p) => p.id === effectiveId);
    const effectiveLabel = effective?.label ?? (isAuto ? "Auto-detect" : pin);
    const effectiveLogo = MCP_LOGOS[effectiveId];

    // The provider that will actually answer a search right now.
    const servingId = effectiveId;
    // What Auto itself would pick — shown beside it when something is pinned.
    const autoLabel =
        data?.providers.find((p) => p.id === data.autoDetect[0])?.label ?? "DuckDuckGo";

    const setPin = async (id: string) => {
        setData((d) => (d ? { ...d, provider: id === AUTO ? "" : id } : d));
        try {
            await savePrefs({ web_search_provider: id });
            load();
        } catch {
            // savePrefs already toasted.
        }
    };

    const openKey = (row: SearchProviderRow) => {
        setDraft("");
        setKeyDlg(row);
    };

    const saveKey = async () => {
        if (!keyDlg || !draft.trim()) {
            toaster.create({ title: keyDlg?.requiresCredential ? "Value is empty" : "Nothing to save", type: "error" });
            return;
        }
        setBusy(true);
        try {
            await SettingsService.updateSettings({ llm_keys: { [keyDlg.keyName]: draft.trim() } });
            setKeyDlg(null);
            load();
        } catch (e) {
            toaster.create({ title: "Key not saved", description: errorCopy(e, "The key didn’t save — try again."), type: "error" });
        } finally {
            setBusy(false);
        }
    };

    const removeKey = async (row: SearchProviderRow) => {
        setBusy(true);
        try {
            await SettingsService.deleteLLMKey(row.keyName);
            load();
        } catch (e) {
            toaster.create({ title: "Key not removed", description: errorCopy(e, "The key didn’t remove — try again."), type: "error" });
        } finally {
            setBusy(false);
        }
    };

    const keyLabel = (row: SearchProviderRow) =>
        row.id === "searxng" ? "Instance URL" : row.id === "ollama" ? "Ollama host URL" : "API key";
    const keyPlaceholder = (row: SearchProviderRow) =>
        row.id === "searxng" ? "http://localhost:8888" : row.id === "ollama" ? "http://127.0.0.1:11434" : "Paste key";

    return (
        <DeskPanel heading="Web search" count={data ? `${data.providers.length} providers` : undefined}>
            {failed && (
                <div role="alert" className="flex items-center gap-3 px-4 py-3">
                    <span className="font-app-body text-body-sm text-[var(--signal-negative-text)]">
                        Couldn’t load the provider list.
                    </span>
                    <button
                        type="button"
                        onClick={load}
                        className="font-app-body cursor-pointer text-body-sm text-[var(--ink-primary)] underline underline-offset-2"
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* The choice: one control, its own icon, and the provider that
                would actually serve a search right now. */}
            <div className="flex flex-wrap items-center gap-3 px-4 py-3" style={{ borderBottom: "1px solid var(--hairline)" }}>
                <span id="web-provider-label" className="font-app-body text-body-sm text-[var(--ink-secondary)]">
                    Choose provider
                </span>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            data-testid="web-provider-pin"
                            aria-labelledby="web-provider-label"
                            disabled={!data}
                            className="group flex h-11 min-w-[248px] max-w-full cursor-pointer items-center gap-2.5 rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-raised)] pr-2.5 pl-2 text-left transition-colors hover:[background-color:var(--surface-raised-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-default disabled:opacity-60"
                        >
                            {effectiveLogo ? (
                                <img src={effectiveLogo} alt="" aria-hidden className="size-7 shrink-0 object-contain" />
                            ) : (
                                <span
                                    aria-hidden
                                    className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-recessed)]"
                                >
                                    <RefreshCw size={14} className="text-[var(--ink-secondary)]" />
                                </span>
                            )}
                            <span className="flex min-w-0 flex-col">
                                <span className="truncate font-app-body text-body leading-tight font-medium text-[var(--ink-primary)]">
                                    {effectiveLabel}
                                </span>
                                <span className="font-app-body text-caption leading-tight text-[var(--ink-tertiary)]">
                                    {isAuto ? "Auto" : "Pinned"}
                                </span>
                            </span>
                            <ChevronDown
                                size={16}
                                aria-hidden
                                className="ml-auto shrink-0 text-[var(--ink-tertiary)] transition-transform group-data-[state=open]:rotate-180"
                            />
                        </button>
                    </DropdownMenuTrigger>
                    {/* collisionPadding keeps the menu off the viewport edges
                        at any window size; the kit’s max-height already clamps
                        it to the space left and scrolls inside that. */}
                    <DropdownMenuContent align="start" collisionPadding={16} className="w-[276px]">
                        <DropdownMenuItem
                            onSelect={() => void setPin(AUTO)}
                            className="gap-2.5 py-2 font-app-body text-body-sm"
                        >
                            <span
                                aria-hidden
                                className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-recessed)]"
                            >
                                <RefreshCw size={13} className="text-[var(--ink-secondary)]" />
                            </span>
                            <span className="min-w-0 flex-1 truncate">Auto</span>
                            {isAuto ? (
                                <Check className="ml-auto size-4 shrink-0 text-[var(--accent-primary)]" />
                            ) : (
                                <span className="shrink-0 font-app-body text-caption text-[var(--ink-tertiary)]">
                                    {autoLabel}
                                </span>
                            )}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {data?.providers.map((p) => (
                            <DropdownMenuItem
                                key={p.id}
                                onSelect={() => void setPin(p.id)}
                                className="gap-2.5 py-2 font-app-body text-body-sm"
                            >
                                {MCP_LOGOS[p.id] ? (
                                    <img src={MCP_LOGOS[p.id]} alt="" aria-hidden className="size-6 shrink-0 object-contain" />
                                ) : (
                                    <span
                                        aria-hidden
                                        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-recessed)] font-app-body text-caption text-[var(--ink-secondary)]"
                                    >
                                        {p.label.slice(0, 1).toUpperCase()}
                                    </span>
                                )}
                                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                                {pin === p.id && <Check className="ml-auto size-4 text-[var(--accent-primary)]" />}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            {data && (
                <div className="pt-1 pb-3">
                    <table className="w-full table-fixed border-collapse text-body">
                        <thead>
                            <tr>
                                <th scope="col" className="w-[45%] px-4 py-3 text-left align-bottom text-body-sm font-normal text-[var(--ink-primary)]">
                                    Provider
                                </th>
                                <th scope="col" className="w-[27%] px-4 py-3 text-left align-bottom text-body-sm font-normal text-[var(--ink-primary)]">
                                    Status
                                </th>
                                <th scope="col" className="w-[28%] px-4 py-3" />
                            </tr>
                        </thead>
                        <tbody>
                            {data.providers.map((p) => {
                                const needsKey = p.requiresCredential;
                                const stored = needsKey && p.configured;
                                const logo = MCP_LOGOS[p.id];
                                const connected = p.id === servingId;
                                const status = connected
                                    ? "Connected"
                                    : needsKey && !stored
                                        ? "No key"
                                        : needsKey
                                            ? "Configured"
                                            : "Pin to use";
                                return (
                                    <tr key={p.id} data-testid={`web-provider-${p.id}`}>
                                        <td className="px-4 py-4">
                                            <div className="flex items-center gap-3">
                                                {logo ? (
                                                    <img
                                                        src={logo}
                                                        alt=""
                                                        aria-hidden
                                                        className="size-[30px] shrink-0 object-contain"
                                                    />
                                                ) : (
                                                    <span
                                                        aria-hidden
                                                        className="flex size-[30px] shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body text-body-sm font-medium text-[var(--ink-secondary)]"
                                                    >
                                                        {p.label.slice(0, 1).toUpperCase()}
                                                    </span>
                                                )}
                                                <span className="min-w-0 truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                    {p.label}
                                                </span>
                                                {p.signupUrl && (
                                                    <a
                                                        href={p.signupUrl}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        title={`Get a ${p.label} key`}
                                                        aria-label={`Get a ${p.label} key`}
                                                        className="flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-primary)]"
                                                    >
                                                        <ExternalLink size={12} aria-hidden />
                                                    </a>
                                                )}
                                            </div>
                                        </td>

                                        <td className="px-4 py-4">
                                            <StatusBadge tone={connected ? "positive" : "quiet"}>{status}</StatusBadge>
                                        </td>

                                        <td className="px-2 py-4 text-right">
                                            <div className="flex items-center justify-end">
                                                {needsKey && (
                                                    <button
                                                        type="button"
                                                        onClick={() => (stored ? removeKey(p) : openKey(p))}
                                                        title={stored ? `Remove ${keyLabel(p).toLowerCase()}` : `Add ${keyLabel(p).toLowerCase()}`}
                                                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] border border-[var(--hairline)] px-3 font-app-body text-label text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                                    >
                                                        {stored ? <Trash2 size={13} aria-hidden /> : <KeyRound size={13} aria-hidden />}
                                                        {stored ? "Remove" : "Add"}
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            <Dialog open={!!keyDlg} onOpenChange={(o) => { if (!o) setKeyDlg(null); }}>
                <DialogContent showCloseButton={false} className="sm:max-w-md">
                    <DialogTitle className="font-app-body text-body font-normal text-[var(--ink-primary)]">
                        {keyDlg ? `${keyLabel(keyDlg)} — ${keyDlg.label}` : ""}
                    </DialogTitle>
                    <p className="font-app-body text-label text-[var(--ink-tertiary)]">
                        {keyDlg?.id === "searxng"
                            ? "Your SearXNG instance. It must have `json` in search.formats, and `server.limiter` off."
                            : "Stored encrypted. Falls back to the server env var when empty."}
                    </p>
                    <Input
                        autoFocus
                        type="password"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") void saveKey(); }}
                        placeholder={keyDlg ? keyPlaceholder(keyDlg) : ""}
                        aria-label={keyDlg ? keyLabel(keyDlg) : "Value"}
                    />
                    <div className="flex justify-end gap-2">
                        <Button variant="ghost" onClick={() => setKeyDlg(null)}>
                            Cancel
                        </Button>
                        <Button onClick={() => void saveKey()} disabled={busy || !draft.trim()}>
                            Save
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </DeskPanel>
    );
}

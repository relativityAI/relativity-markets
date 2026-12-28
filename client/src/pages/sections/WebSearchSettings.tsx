import { useCallback, useEffect, useState } from "react";
import { ExternalLink, KeyRound, Trash2 } from "lucide-react";
import { DeskPanel } from "@/components/shared/PageDesk";
import { StatusBadge } from "@/components/shared/StatusBadge";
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

/**
 * Platform config for web search: the credential behind each backend, plus
 * which one auto-detect would serve a search with right now. Which provider
 * a run uses is picked per run — New Run's own form — not pinned here.
 */
export function WebSearchSettings() {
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

    // What auto-detect would serve a search with right now — the row marked
    // Connected. Which provider a run actually uses is picked on the run form.
    const servingId = data?.autoDetect[0] ?? "";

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

            {data && (
                <div className="dt-scroll pt-1 pb-3">
                    <table className="dt dt-inset" aria-label="Web search providers">
                        <thead>
                            <tr>
                                <th scope="col">Provider</th>
                                <th scope="col" className="w-[180px]">Status</th>
                                <th scope="col" className="num w-[110px]"><span className="sr-only">Actions</span></th>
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
                                            : "Available";
                                return (
                                    <tr key={p.id} data-testid={`web-provider-${p.id}`}>
                                        <td>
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

                                        <td>
                                            <StatusBadge tone={connected ? "positive" : "quiet"}>{status}</StatusBadge>
                                        </td>

                                        <td className="num">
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

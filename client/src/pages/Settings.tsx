import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import {
    Check, Eye, EyeOff, X, Trash2, Plus, Pencil, ExternalLink,
    Search,
    ChevronsUpDown, ArrowUp, ArrowDown,
    ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight,
    KeyRound, Link2, Newspaper, Globe,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button as UIButton } from "@/components/ui/button";
import { Input as UIInput } from "@/components/ui/input";
import { toaster } from "@/components/ui/toaster";
import { SettingsService } from "@/db";
import { McpPanel } from "./McpPanel";
import { WebSearchSettings } from "./sections/WebSearchSettings";
import { ModelLogo } from "@/lib/modelLogos";
import { PageDesk, DeskPanel, type DeskTab } from "@/components/shared/PageDesk";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { FIELD, FIELD_SEARCH } from "@/lib/fields";

// One card per provider. Every provider the backend can actually route a model
// to is listed here — model_id -> provider is a fixed map server-side, so a
// free-text "custom provider" would be stored but never used.
const MODEL_PROVIDERS = [
    { value: "openai", label: "OpenAI", url: "https://platform.openai.com/api-keys" },
    { value: "gemini", label: "Gemini", url: "https://aistudio.google.com/apikey" },
    { value: "cerebras", label: "Cerebras", url: "https://cloud.cerebras.ai" },
    { value: "groq", label: "Groq", url: "https://console.groq.com/keys" },
    { value: "openrouter", label: "OpenRouter", url: "https://openrouter.ai/keys" },
    { value: "anthropic", label: "Anthropic", url: "https://console.anthropic.com/settings/keys" },
    { value: "mistral", label: "Mistral", url: "https://console.mistral.ai/api-keys" },
    { value: "nvidia", label: "NVIDIA", url: "https://build.nvidia.com/settings/api-keys" },
    { value: "cohere", label: "Cohere", url: "https://dashboard.cohere.com/api-keys" },
    { value: "zai", label: "Z.ai", url: "https://z.ai/manage-apikey/apikey-list" },
    { value: "opencode", label: "OpenCode", url: "https://opencode.ai/auth" },
];

const providerLabel = (value: string) =>
    MODEL_PROVIDERS.find((p) => p.value === value)?.label || value;

interface KeyDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    value: string;
    label: string;
    connected: boolean;
    /** Model ids the provider can route to — listed inside the popup. */
    models: string[];
    onSave: (value: string, key: string) => Promise<void>;
    onRemove: (value: string) => Promise<void>;
}

/** The field chrome every popup input wears: the dialog's own surface behind
 *  --field-line, an ordinary 8px corner — no pill, no second fill. */
const POPUP_FIELD = `${FIELD} h-9 w-full font-app-body`;

/** Field label above a popup input. */
const POPUP_LEGEND =
    "font-app-body text-caption font-normal tracking-[0.08em] text-[var(--ink-primary)] uppercase";

/** Key editor popup — one component shared by every AI Providers table row.
 * Draft state lives here and is cleared on close, so opening
 * a different provider always starts clean. */
function KeyDialog({ open, onOpenChange, value, label, connected, models, onSave, onRemove }: KeyDialogProps) {
    const [draft, setDraft] = useState("");
    const [showKey, setShowKey] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);

    // Clearing a half-typed draft happens on close rather than in an effect.
    const reset = () => {
        setDraft("");
        setShowKey(false);
        setConfirmRemove(false);
    };
    const close = () => {
        reset();
        onOpenChange(false);
    };

    const handleSave = async () => {
        if (!draft.trim()) {
            toaster.create({ title: "API key is empty", type: "error" });
            return;
        }
        setBusy(true);
        try {
            await onSave(value, draft.trim());
            close(); // collapse on success
        } finally {
            setBusy(false);
        }
    };

    const handleRemove = async () => {
        setBusy(true);
        try {
            await onRemove(value);
            close();
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
            <DialogContent showCloseButton={false} className="sm:max-w-xl font-normal">
                <DialogTitle className="flex items-center gap-2.5 font-app-body text-body font-normal text-[var(--ink-primary)]">
                    <ModelLogo model={value} size={26} />
                    <span className="truncate">{label}</span>
                    <span className="ml-auto text-caption font-normal text-[var(--ink-primary)]">
                        {connected ? "Key stored" : "No key"}
                    </span>
                </DialogTitle>

                {confirmRemove ? (
                    <div className="flex flex-col gap-2 rounded-[6px] border border-[color:color-mix(in_srgb,var(--signal-negative)_35%,transparent)] bg-[color-mix(in_srgb,var(--signal-negative)_6%,transparent)] p-3">
                        <p className="text-label text-[var(--ink-primary)]">
                            Remove the {label} key? Runs will stop using it immediately.
                        </p>
                        <div className="flex gap-2">
                            <UIButton size="sm" variant="destructive" onClick={handleRemove} disabled={busy}>
                                {busy ? "Removing…" : <><Trash2 size={14} /> Confirm remove</>}
                            </UIButton>
                            <UIButton size="sm" variant="ghost" onClick={() => setConfirmRemove(false)} disabled={busy}>
                                <X size={14} /> Cancel
                            </UIButton>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-1.5">
                            <label className={POPUP_LEGEND} htmlFor="key-dialog-input">API key</label>
                            <div className="relative">
                                <UIInput
                                    id="key-dialog-input"
                                    type={showKey ? "text" : "password"}
                                    placeholder={connected ? `New ${label} key to replace the saved one` : `Paste your ${label} API key`}
                                    value={draft}
                                    onChange={(e) => setDraft(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === "Enter") handleSave(); }}
                                    autoFocus
                                    className={`${POPUP_FIELD} pr-10`}
                                />
                                <button
                                    type="button"
                                    aria-label={showKey ? "Hide key" : "Show key"}
                                    onClick={() => setShowKey((v) => !v)}
                                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-[4px] p-1 text-[var(--ink-primary)]"
                                >
                                    {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                                </button>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <UIButton size="sm" onClick={handleSave} disabled={busy || !draft.trim()}>
                                {busy ? "Saving…" : <><Check size={14} /> Save key</>}
                            </UIButton>
                            <UIButton size="sm" variant="ghost" onClick={close} disabled={busy}>
                                Cancel
                            </UIButton>
                            {connected && (
                                <UIButton
                                    size="sm"
                                    variant="ghost"
                                    className="ml-auto text-[var(--ink-primary)] hover:text-[var(--signal-negative-text)]"
                                    onClick={() => setConfirmRemove(true)}
                                    disabled={busy}
                                >
                                    <Trash2 size={14} /> Remove
                                </UIButton>
                            )}
                        </div>

                        {/* Everything this provider can route to, listed out. */}
                        <div className="flex flex-col gap-1.5">
                            <span className={POPUP_LEGEND}>Available models</span>
                            <div
                                role="region"
                                aria-label="Available models"
                                tabIndex={0}
                                className="flex max-h-[190px] flex-col gap-1 overflow-y-auto overscroll-contain rounded-[10px] border border-[color:var(--hairline)] bg-[var(--surface-raised)] px-3.5 py-2.5"
                            >
                                {models.length ? (
                                    models.map((m) => (
                                        <span key={m} className="font-app-mono text-label text-[var(--ink-primary)]">
                                            {m}
                                        </span>
                                    ))
                                ) : (
                                    <span className="text-label text-[var(--ink-primary)]">
                                        No models listed for this provider yet.
                                    </span>
                                )}
                            </div>
                            <span className="text-caption text-[var(--ink-primary)]">
                                {models.length} model{models.length === 1 ? "" : "s"} available
                            </span>
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

/** A user-added OpenAI-compatible provider — mirrors the server's CustomProvider. */
interface CustomProvider {
    id: string;
    name: string;
    baseURL: string;
    models: string[];
}

/** Built-in ids a custom provider may not shadow. */
const RESERVED_IDS = new Set(MODEL_PROVIDERS.map((p) => p.value));

function parseCustoms(prefs: Record<string, string>): CustomProvider[] {
    try {
        const list = JSON.parse(prefs.custom_providers || "[]");
        return Array.isArray(list) ? list.filter((c) => c && c.id && c.baseURL) : [];
    } catch {
        return [];
    }
}

const slugify = (name: string) =>
    name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Prefill for the standing local rows (the Ollama entry). */
const PRESETS = [
    { label: "Ollama", name: "Ollama", url: "http://localhost:11434/v1" },
    { label: "LM Studio", name: "LM Studio", url: "http://localhost:1234/v1" },
    { label: "vLLM", name: "vLLM", url: "http://localhost:8000/v1" },
];

/**
 * Add or edit a custom OpenAI-compatible provider (Ollama, vLLM, LiteLLM, a
 * company gateway). Model IDs are never typed in: the endpoint's /models is
 * probed from the browser as soon as the URL is set — the server itself never
 * fetches a user-supplied URL (no SSRF), and local servers reflect CORS —
 * verified. The provider saves only once the endpoint answered with models.
 */
function CustomProviderDialog({
    open, onOpenChange, initial, preset, existing, onSave, onDelete,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Provider being edited, or null to create one. */
    initial: CustomProvider | null;
    /** Prefill for create mode when opened from a standing row (Ollama). */
    preset?: (typeof PRESETS)[number];
    existing: CustomProvider[];
    onSave: (custom: CustomProvider, apiKey: string) => Promise<void>;
    onDelete: (custom: CustomProvider) => Promise<void>;
}) {
    const [name, setName] = useState(initial?.name || preset?.name || "");
    const [baseURL, setBaseURL] = useState(initial?.baseURL || preset?.url || "");
    const [apiKey, setApiKey] = useState("");
    const [showKey, setShowKey] = useState(false);
    /** What the endpoint serves — the only source of the model list. */
    const [models, setModels] = useState<string[]>(initial?.models ?? []);
    const [probe, setProbe] = useState<"idle" | "probing" | "up" | "down">(
        initial?.models.length ? "up" : "idle",
    );
    const [busy, setBusy] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    /** Monotonic probe counter — only the newest fetch may touch state. */
    const seq = useRef(0);

    const reset = () => {
        setName(initial?.name || preset?.name || "");
        setBaseURL(initial?.baseURL || preset?.url || "");
        setApiKey("");
        setShowKey(false);
        setModels(initial?.models ?? []);
        setProbe(initial?.models.length ? "up" : "idle");
        setConfirmDelete(false);
    };
    const close = () => {
        reset();
        onOpenChange(false);
    };
    const fail = (title: string) => toaster.create({ title, type: "error" });

    // Auto-probe /models whenever a full http(s) URL (and optional key) is
    // set; the 500ms debounce keeps it from firing on every keystroke.
    useEffect(() => {
        const target = baseURL.trim();
        let parsed: URL;
        try {
            parsed = new URL(target);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error();
        } catch {
            seq.current++;
            setProbe("idle");
            return;
        }
        const mine = ++seq.current;
        const timer = setTimeout(async () => {
            setProbe("probing");
            try {
                const res = await fetch(`${parsed.toString().replace(/\/+$/, "")}/models`, {
                    headers: apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {},
                    signal: AbortSignal.timeout(8_000),
                });
                // A 404/error JSON body parses fine but carries no models —
                // treat it as down, not as an empty-but-healthy endpoint.
                if (!res.ok) throw new Error(String(res.status));
                const data = (await res.json()) as { data?: Array<{ id?: string }> };
                const ids = (data.data || []).map((m) => m.id).filter(Boolean) as string[];
                if (seq.current !== mine) return;
                setModels(ids);
                setProbe("up");
            } catch {
                if (seq.current !== mine) return;
                setProbe("down");
            }
        }, 500);
        return () => clearTimeout(timer);
    }, [baseURL, apiKey]);

    const handleSave = async () => {
        const id = initial?.id || slugify(name);
        if (!name.trim()) return fail("Give the provider a name");
        if (!id) return fail("Name needs at least one letter or digit");
        if (RESERVED_IDS.has(id) || existing.some((c) => c.id === id && c.id !== initial?.id)) {
            return fail(`"${id}" is already taken — pick another name`);
        }
        let url: URL;
        try {
            url = new URL(baseURL.trim());
        } catch {
            return fail("Base URL must be a full URL, e.g. http://localhost:11434/v1");
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return fail("Base URL must be http:// or https://");
        }
        if (!models.length) return fail("No models found on this endpoint");

        setBusy(true);
        try {
            await onSave({ id, name: name.trim(), baseURL: baseURL.trim(), models }, apiKey.trim());
            close();
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async () => {
        if (!initial) return;
        setBusy(true);
        try {
            await onDelete(initial);
            close();
        } finally {
            setBusy(false);
        }
    };

    const field = POPUP_FIELD;
    const legend = POPUP_LEGEND;

    return (
        <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
            <DialogContent showCloseButton={false} className="sm:max-w-xl font-normal">
                <DialogTitle className="flex items-center gap-2.5 font-app-body text-body font-normal text-[var(--ink-primary)]">
                    <span className="truncate">{initial ? initial.name : "Add provider"}</span>
                </DialogTitle>

                {confirmDelete ? (
                    <div className="flex flex-col gap-2 rounded-[6px] border border-[color:color-mix(in_srgb,var(--signal-negative)_35%,transparent)] bg-[color-mix(in_srgb,var(--signal-negative)_6%,transparent)] p-3">
                        <p className="text-label text-[var(--ink-primary)]">
                            Remove {initial?.name}? Its models disappear from every model picker.
                        </p>
                        <div className="flex gap-2">
                            <UIButton size="sm" variant="destructive" onClick={handleDelete} disabled={busy}>
                                {busy ? "Removing…" : <><Trash2 size={14} /> Confirm remove</>}
                            </UIButton>
                            <UIButton size="sm" variant="ghost" onClick={() => setConfirmDelete(false)} disabled={busy}>
                                <X size={14} /> Cancel
                            </UIButton>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-1.5">
                            <label className={legend} htmlFor="cp-name">Name</label>
                            <input
                                id="cp-name"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="My local Llama"
                                autoFocus
                                className={field}
                            />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label className={legend} htmlFor="cp-url">Base URL</label>
                            <input
                                id="cp-url"
                                value={baseURL}
                                onChange={(e) => setBaseURL(e.target.value)}
                                placeholder="http://localhost:11434/v1"
                                className={field}
                            />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label className={legend} htmlFor="cp-key">API key</label>
                            <div className="relative">
                                <input
                                    id="cp-key"
                                    type={showKey ? "text" : "password"}
                                    value={apiKey}
                                    onChange={(e) => setApiKey(e.target.value)}
                                    placeholder={initial ? "Leave blank to keep the stored key" : "Optional — local servers need none"}
                                    className={`${field} pr-9`}
                                />
                                <button
                                    type="button"
                                    aria-label={showKey ? "Hide key" : "Show key"}
                                    onClick={() => setShowKey((v) => !v)}
                                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[4px] p-1 text-[var(--ink-primary)]"
                                >
                                    {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                                </button>
                            </div>
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <span className={legend}>Available models</span>
                            <div
                                role="region"
                                aria-label="Available models"
                                tabIndex={0}
                                className="flex max-h-[190px] flex-col gap-1 overflow-y-auto overscroll-contain rounded-[10px] bg-[var(--surface-raised)] px-3.5 py-2.5"
                            >
                                {probe === "probing" ? (
                                    <span className="text-label text-[var(--ink-primary)]">
                                        Checking the endpoint…
                                    </span>
                                ) : probe === "down" && !models.length ? (
                                    <span className="text-label text-[var(--signal-negative-text)]">
                                        Couldn’t reach the server — check the URL and that it’s running.
                                    </span>
                                ) : models.length ? (
                                    models.map((m) => (
                                        <span key={m} className="font-app-mono text-label text-[var(--ink-primary)]">
                                            {m}
                                        </span>
                                    ))
                                ) : (
                                    <span className="text-label text-[var(--ink-primary)]">
                                        No models running on this endpoint.
                                    </span>
                                )}
                            </div>
                            <span className="text-caption text-[var(--ink-primary)]">
                                {probe === "down" && models.length
                                    ? "Couldn’t refresh — is the server still running?"
                                    : probe === "idle" && !models.length
                                        ? "Models appear here once the URL connects."
                                        : `${models.length} model${models.length === 1 ? "" : "s"} available`}
                            </span>
                        </div>

                        <div className="flex items-center gap-2">
                            <UIButton
                                size="sm"
                                onClick={handleSave}
                                disabled={busy || !models.length}
                                className="bg-[var(--primary)] text-[var(--primary-foreground)] hover:opacity-90"
                            >
                                {busy ? "Saving…" : <><Check size={14} /> {initial ? "Save provider" : "Add provider"}</>}
                            </UIButton>
                            <UIButton size="sm" variant="ghost" onClick={close} disabled={busy}>
                                Cancel
                            </UIButton>
                            {initial && (
                                <UIButton
                                    size="sm"
                                    variant="ghost"
                                    className="ml-auto text-[var(--ink-primary)] hover:text-[var(--signal-negative-text)]"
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

type SortKey = "name" | "status";

interface ProviderRow {
    value: string;
    label: string;
    url?: string;
    connected: boolean;
    /** Curated catalog size; undefined = catalog not loaded yet. */
    models?: number;
    /** Set when the row is a user-added OpenAI-compatible provider. */
    custom?: CustomProvider;
    /** Standing entry for a provider not yet added (Ollama) — opens the dialog prefilled. */
    preset?: (typeof PRESETS)[number];
}

function SortTh({
    label, k, sort, onSort, className,
}: {
    label: string;
    k: SortKey;
    sort: { key: SortKey; dir: "asc" | "desc" } | null;
    onSort: (k: SortKey) => void;
    className?: string;
}) {
    const active = sort?.key === k;
    return (
        <th
            scope="col"
            aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
            className={className}
        >
            <button type="button" className="dt-sort" onClick={() => onSort(k)}>
                {label}
                <span className="dt-caret" aria-hidden="true">
                    {active ? (
                        sort.dir === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} />
                    ) : (
                        <ChevronsUpDown size={13} />
                    )}
                </span>
            </button>
        </th>
    );
}

/**
 * The "AI Providers" card: a search field + sortable, paginated table of
 * every provider the backend can route to, each row opening the shared key
 * editor. Mirrors the reference design; type and colour stay in app tokens.
 */
function ModelProvidersPanel({
    savedKeys, prefs, catalog, modelIds, onSave, onRemove, onSaveCustom, onDeleteCustom,
}: {
    savedKeys: Record<string, string>;
    prefs: Record<string, string>;
    catalog: Record<string, number>;
    /** Model ids per provider — what the key popup lists. */
    modelIds: Record<string, string[]>;
    onSave: (value: string, key: string) => Promise<void>;
    onRemove: (value: string) => Promise<void>;
    onSaveCustom: (custom: CustomProvider, apiKey: string) => Promise<void>;
    onDeleteCustom: (custom: CustomProvider) => Promise<void>;
}) {
    const [query, setQuery] = useState("");
    const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" } | null>(null);
    const [page, setPage] = useState(0);
    const [perPage, setPerPage] = useState(10);
    const [editing, setEditing] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const [customDlg, setCustomDlg] = useState<{ open: boolean; initial: CustomProvider | null; preset?: (typeof PRESETS)[number] }>({
        open: false,
        initial: null,
    });

    const customs = parseCustoms(prefs);

    const rows: ProviderRow[] = [
        // Ollama is listed out of the box so local users find it without
        // knowing "Add provider" exists; the row opens the dialog prefilled.
        // Rides first so it lands on page 1 of the paginated table.
        ...(customs.some((c) => c.id === "ollama")
            ? []
            : [{ value: "ollama", label: "Ollama", connected: false, preset: PRESETS[0] }]),
        ...MODEL_PROVIDERS.map((p) => ({
            ...p,
            connected: !!savedKeys[p.value],
            models: catalog[p.value],
        })),
        // A custom provider is configured by virtue of existing: you do not
        // add a base URL you never intend to call. Its count prefers the live
        // catalog (the endpoint re-probed) over the saved snapshot.
        ...customs.map((c) => ({
            value: c.id,
            label: c.name,
            connected: true,
            models: catalog[c.id] ?? c.models.length,
            custom: c,
        })),
    ];

    const q = query.trim().toLowerCase();
    const filtered = rows.filter((r) => !q || r.label.toLowerCase().includes(q) || r.value.includes(q));

    // Connected providers ride the top by default; an explicit column sort
    // runs over this base order (Array#sort is stable, so ties keep it).
    filtered.sort((a, b) => Number(b.connected) - Number(a.connected));

    if (sort) {
        const dir = sort.dir === "asc" ? 1 : -1;
        const cmp = (a: ProviderRow, b: ProviderRow) =>
            sort.key === "status"
                ? Number(a.connected) - Number(b.connected)
                : a.label.localeCompare(b.label);
        filtered.sort((a, b) => cmp(a, b) * dir);
    }

    const pageCount = Math.max(1, Math.ceil(filtered.length / perPage));
    const safePage = Math.min(page, pageCount - 1);
    const pageRows = filtered.slice(safePage * perPage, safePage * perPage + perPage);
    const colCount = 3;

    const onSort = (key: SortKey) =>
        setSort((s) =>
            s?.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null,
        );
    const openEditor = (row: ProviderRow) => {
        // Standing rows (Ollama) open the custom dialog prefilled; custom rows
        // edit their own config; built-ins open the key editor.
        if (row.preset) {
            setCustomDlg({ open: true, initial: null, preset: row.preset });
            return;
        }
        if (row.custom) {
            setCustomDlg({ open: true, initial: row.custom });
            return;
        }
        setEditing(row.value);
        setOpen(true);
    };

    const target = editing ? MODEL_PROVIDERS.find((p) => p.value === editing) : null;

    return (
        <DeskPanel
            strip={
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                        <div className="relative w-52 sm:w-60">
                            <Search
                                aria-hidden
                                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-tertiary)]"
                            />
                            <input
                                type="search"
                                placeholder="Search providers…"
                                aria-label="Search providers"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                data-testid="provider-search"
                                className={`${FIELD_SEARCH} h-8 w-full font-app-body`}
                            />
                        </div>
                        <span className="shrink-0 font-app-body text-body tabular-nums text-[var(--ink-tertiary)]">
                            {filtered.length} provider{filtered.length === 1 ? "" : "s"}
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setCustomDlg({ open: true, initial: null })}
                        data-testid="provider-add"
                        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--primary)] px-3.5 font-app-body text-body-sm font-normal text-[var(--primary-foreground)] transition-opacity hover:opacity-90"
                    >
                        <Plus size={14} /> Add provider
                    </button>
                </>
            }
        >
            {/* Table */}
            <div className="dt-scroll pt-1 pb-3">
                <table className="dt dt-inset stack-sm" aria-label="Model providers">
                    <thead>
                        <tr>
                            <SortTh label="Name" k="name" sort={sort} onSort={onSort} />
                            <SortTh label="Status" k="status" sort={sort} onSort={onSort} className="w-[180px]" />
                            <th scope="col" className="num w-[52px]"><span className="sr-only">Actions</span></th>
                        </tr>
                    </thead>
                    <tbody>
                        {pageRows.length === 0 ? (
                            <tr>
                                <td colSpan={colCount} className="dt-message text-body-sm">
                                    No providers match.
                                </td>
                            </tr>
                        ) : (
                            pageRows.map((r) => (
                                <tr
                                    key={r.value}
                                    onClick={() => openEditor(r)}
                                    className="cursor-pointer transition-colors"
                                >
                                    <td>
                                        <div className="flex items-center gap-2.5">
                                            <ModelLogo model={r.value} size={30} className="transition-transform hover:-translate-y-0.5" />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                        {r.label}
                                                    </span>
                                                    {r.url && (
                                                        <a
                                                            href={r.url}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            title={`Get your ${r.label} API key`}
                                                            aria-label={`Get your ${r.label} API key`}
                                                            onClick={(e) => e.stopPropagation()}
                                                            className="text-[var(--ink-primary)] transition-opacity hover:opacity-60"
                                                        >
                                                            <ExternalLink size={13} />
                                                        </a>
                                                    )}
                                                </div>
                                                {r.models != null && (
                                                    <div className="truncate font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                                                        {r.models} model{r.models === 1 ? "" : "s"} available
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </td>

                                    <td>
                                        <StatusBadge tone={r.connected ? "positive" : "quiet"}>
                                            {r.connected ? "Connected" : "Not configured yet"}
                                        </StatusBadge>
                                    </td>

                                    <td className="num">
                                        <button
                                            type="button"
                                            aria-label={r.preset ? `Set up ${r.label}` : `Edit ${r.label} key`}
                                            onClick={(e) => { e.stopPropagation(); openEditor(r); }}
                                            className="rounded-[6px] p-1.5 text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)]"
                                        >
                                            <Pencil size={15} />
                                        </button>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* Footer — count, rows per page, pagination */}
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[var(--hairline)] px-4 py-2.5 text-body-sm text-[var(--ink-tertiary)]">
                <span className="tabular-nums">
                    {filtered.length} of {rows.length} row(s)
                </span>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <label className="flex items-center gap-2">
                        Rows per page
                        <select
                            value={perPage}
                            onChange={(e) => { setPerPage(Number(e.target.value)); setPage(0); }}
                            className={`${FIELD} h-8 cursor-pointer px-2 font-app-body`}
                        >
                            <option value={10}>10</option>
                            <option value={25}>25</option>
                            <option value={50}>50</option>
                        </select>
                    </label>
                    <span className="text-[var(--ink-primary)]">
                        Page <span className="font-normal tabular-nums">{safePage + 1}</span> of{" "}
                        <span className="font-normal tabular-nums">{pageCount}</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                        {([
                            { label: "First page", icon: ChevronsLeft, to: 0, disabled: safePage === 0 },
                            { label: "Previous page", icon: ChevronLeft, to: safePage - 1, disabled: safePage === 0 },
                            { label: "Next page", icon: ChevronRight, to: safePage + 1, disabled: safePage >= pageCount - 1 },
                            { label: "Last page", icon: ChevronsRight, to: pageCount - 1, disabled: safePage >= pageCount - 1 },
                        ]).map(({ label, icon: Icon, to, disabled }) => (
                            <button
                                key={label}
                                type="button"
                                aria-label={label}
                                disabled={disabled}
                                onClick={() => setPage(to)}
                                className="inline-flex size-8 items-center justify-center rounded-[6px] border border-[var(--hairline)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-recessed)] disabled:pointer-events-none disabled:opacity-40"
                            >
                                <Icon size={15} />
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            <KeyDialog
                open={open}
                onOpenChange={setOpen}
                value={target?.value ?? ""}
                label={target?.label ?? ""}
                connected={target ? !!savedKeys[target.value] : false}
                models={target ? modelIds[target.value] ?? [] : []}
                onSave={onSave}
                onRemove={onRemove}
            />

            <CustomProviderDialog
                key={customDlg.initial?.id ?? customDlg.preset?.name ?? "new"}
                open={customDlg.open}
                onOpenChange={(o) => setCustomDlg((s) => ({ ...s, open: o }))}
                initial={customDlg.initial}
                preset={customDlg.preset}
                existing={customs}
                onSave={onSaveCustom}
                onDelete={onDeleteCustom}
            />
        </DeskPanel>
    );
}

/** Settings' drawers — the same desk the workspace wears. Channels is built
 *  later: it stays on the rail, greyed, with its own note. */
const SETTINGS_TABS: DeskTab[] = [
    { key: "providers", label: "Model Providers", icon: KeyRound, testid: "settings-tab-providers" },
    { key: "websearch", label: "Web Search", icon: Globe, testid: "settings-tab-websearch" },
    { key: "tools", label: "Tools & Integrations", icon: Link2, testid: "settings-tab-tools" },
    { key: "channels", label: "Channels", icon: Newspaper, disabled: true, note: "Soon", testid: "settings-tab-channels" },
];

type SettingsTab = "providers" | "websearch" | "tools" | "channels";

export default function Settings() {
    const [savedKeys, setSavedKeys] = useState<Record<string, string>>({});
    const [prefs, setPrefs] = useState<Record<string, string>>({});
    const [catalog, setCatalog] = useState<Record<string, number>>({});
    const [modelIds, setModelIds] = useState<Record<string, string[]>>({});
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    // The active drawer lives in the URL (?tab=) so a re-share lands in the
    // same one; the rail is the only thing that changes it.
    const [searchParams, setSearchParams] = useSearchParams();
    const rawTab = searchParams.get("tab");
    const tab: SettingsTab =
        rawTab === "tools" || rawTab === "channels" || rawTab === "websearch" ? rawTab : "providers";
    const selectTab = (key: string) => {
        const next = new URLSearchParams(searchParams);
        if (key === "providers") next.delete("tab");
        else next.set("tab", key);
        setSearchParams(next, { replace: true });
    };

    const loadSettings = () => {
        setLoading(true);
        setLoadError(false);
        SettingsService.getSettings()
            .then((data) => {
                setSavedKeys({ ...(data.llm_keys || {}) });
                setPrefs({ ...(data.prefs || {}) });
            })
            // Fail loudly: a silent catch here painted every provider
            // "Not connected" with no hint that the fetch never landed.
            .catch(() => setLoadError(true))
            .finally(() => setLoading(false));
        // Model counts are cosmetic — a failed catalog fetch leaves the
        // count line blank rather than blocking the page.
        SettingsService.getModelCatalog()
            .then(({ counts, models }) => {
                setCatalog(counts || {});
                setModelIds(models || {});
            })
            .catch(() => undefined);
    };

    useEffect(() => {
        loadSettings();
    }, []);

    /** Merge-write one prefs patch; rethrows so a caller can skip its refetch. */
    const savePrefs = async (patch: Record<string, string>) => {
        try {
            await SettingsService.updateSettings({ prefs: patch });
            setPrefs((prev) => ({ ...prev, ...patch }));
        } catch (e) {
            toaster.create({ title: `Failed to save: ${(e as Error).message}`, type: "error" });
            throw e;
        }
    };

    const handleSaveKey = async (provider: string, key: string) => {
        try {
            const savedAt = new Date().toISOString();
            await SettingsService.updateSettings({
                llm_keys: { [provider]: key },
                prefs: { [`key_ts_${provider}`]: savedAt },
            });
            setSavedKeys((prev) => ({ ...prev, [provider]: key }));
            setPrefs((prev) => ({ ...prev, [`key_ts_${provider}`]: savedAt }));
            toaster.create({ title: `${providerLabel(provider)} API key saved`, type: "success" });
        } catch (e) {
            toaster.create({ title: `Failed to save: ${(e as Error).message}`, type: "error" });
        }
    };

    const handleRemoveKey = async (keyName: string) => {
        try {
            await SettingsService.deleteLLMKey(keyName);
            setSavedKeys((prev) => {
                const next = { ...prev };
                delete next[keyName];
                return next;
            });
            // Timestamp stays in prefs; the row hides it once disconnected.
            setPrefs((prev) => ({ ...prev, [`key_ts_${keyName}`]: "" }));
            toaster.create({ title: `${providerLabel(keyName)} key removed`, type: "info" });
        } catch (e) {
            toaster.create({ title: `Failed to remove: ${(e as Error).message}`, type: "error" });
        }
    };

    const handleSaveCustom = async (custom: CustomProvider, apiKey: string) => {
        try {
            const savedAt = new Date().toISOString();
            const list = prefs.custom_providers ? parseCustoms(prefs) : [];
            const exists = list.some((c) => c.id === custom.id);
            const next = exists ? list.map((c) => (c.id === custom.id ? custom : c)) : [...list, custom];
            await SettingsService.updateSettings({
                // A blank key on edit means "keep the stored one" — never send
                // an empty string, which the API would write over the real key.
                ...(apiKey ? { llm_keys: { [custom.id]: apiKey } } : {}),
                prefs: { custom_providers: JSON.stringify(next), [`key_ts_${custom.id}`]: savedAt },
            });
            setPrefs((prev) => ({
                ...prev,
                custom_providers: JSON.stringify(next),
                [`key_ts_${custom.id}`]: savedAt,
            }));
            if (apiKey) setSavedKeys((prev) => ({ ...prev, [custom.id]: apiKey }));
            toaster.create({
                title: `${custom.name} ${exists ? "updated" : "added"}`,
                type: "success",
            });
        } catch (e) {
            toaster.create({ title: `Failed to save: ${(e as Error).message}`, type: "error" });
        }
    };

    const handleDeleteCustom = async (custom: CustomProvider) => {
        try {
            const next = parseCustoms(prefs).filter((c) => c.id !== custom.id);
            await SettingsService.updateSettings({
                prefs: { custom_providers: JSON.stringify(next), [`key_ts_${custom.id}`]: "" },
            });
            setPrefs((prev) => ({ ...prev, custom_providers: JSON.stringify(next) }));
            // The key is stored separately from the definition; drop it too.
            if (savedKeys[custom.id]) await SettingsService.deleteLLMKey(custom.id);
            setSavedKeys((prev) => {
                const copy = { ...prev };
                delete copy[custom.id];
                return copy;
            });
            toaster.create({ title: `${custom.name} removed`, type: "info" });
        } catch (e) {
            toaster.create({ title: `Failed to remove: ${(e as Error).message}`, type: "error" });
        }
    };

    return (
        <PageDesk
            title="Settings"
            subtitle="Model providers and keys, web search, and the tools this app is wired into."
            tabs={SETTINGS_TABS}
            active={tab}
            onSelect={selectTab}
            railLabel="Settings sections"
            testid="settings-rail"
        >
            {loading ? (
                <DeskPanel>
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading settings">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
                    </div>
                </DeskPanel>
            ) : (
                <>
                    {loadError && (
                        <div
                            role="alert"
                            className="mb-3 flex flex-wrap items-center gap-3 rounded-[10px] bg-[var(--surface-recessed)] px-4 py-2.5"
                        >
                            <span className="font-app-body text-body-sm text-[var(--signal-negative-text)]">
                                Couldn’t load your settings — the statuses below may be out of date.
                            </span>
                            <button
                                type="button"
                                onClick={loadSettings}
                                className="font-app-body ml-auto cursor-pointer text-body-sm text-[var(--ink-primary)] underline underline-offset-2 focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)]"
                            >
                                Retry
                            </button>
                        </div>
                    )}

                    {tab === "providers" && (
                        <ModelProvidersPanel
                            savedKeys={savedKeys}
                            prefs={prefs}
                            catalog={catalog}
                            modelIds={modelIds}
                            onSave={handleSaveKey}
                            onRemove={handleRemoveKey}
                            onSaveCustom={handleSaveCustom}
                            onDeleteCustom={handleDeleteCustom}
                        />
                    )}

                    {tab === "websearch" && <WebSearchSettings prefs={prefs} savePrefs={savePrefs} />}

                    {tab === "tools" && <McpPanel prefs={prefs} savePrefs={savePrefs} />}

                    {/* Built but not wired: the drawer is on the rail, greyed,
                        so the shape of what's coming stays visible. */}
                    {tab === "channels" && (
                        <DeskPanel heading="Channels">
                            <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                                <p className="font-app-body text-body-lg text-[var(--ink-primary)]">
                                    Channels are on their way.
                                </p>
                                <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                    Email and chat notifications for run verdicts and schedule failures will land here.
                                </p>
                            </div>
                        </DeskPanel>
                    )}
                </>
            )}
        </PageDesk>
    );
}

import { Children, Fragment, cloneElement, isValidElement, useId, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { ChevronRight, Pencil, SquareArrowOutUpRight, User, X, ZoomIn } from "lucide-react";
import {
    AgentService,
    AnalysisService,
    AGENT_TYPE_IDS,
    agentTypeLabel as typeLabel,
    listAgentTypes,
    SettingsService,
    ToolService,
    type AgentCardSummary,
    type AgentTypeId,
} from "@/db";
import { useSkillIndex, type SkillIndexEntry } from "@/lib/skillLinks";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { pluginAvatarUri } from "@/lib/pluginIdentity";
import { useDefaultModel } from "@/lib/useDefaultModel";
import { ModelLogo, modelProvider, providerDisplayName } from "@/lib/modelLogos";
import { MenuDropdown, DropdownItem } from "@/pages/shared/AnalysisControls";
import { FIELD, FIELD_AREA } from "@/lib/fields";
import { sourceForTool } from "@/lib/sourceLogos";
import { Switch, toaster } from "@/compat/ui";
import { Button } from "@/components/ui/button";
import { cn, errorCopy } from "@/lib/utils";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * Agent create/edit — three short sections: who it is, what it does, how it
 * behaves. Identity and capabilities stay on the surface; rate limits sit
 * behind Advanced. Nothing that needs a paragraph of explanation is in here:
 * file permissions and sub-agent definitions are left out entirely (the API
 * merges a partial update, so a card keeps whatever it already had).
 *
 * Built-in cards never open this in edit mode (the API refuses them anyway).
 */

/** Every field bar wears the shared field chrome: the form's own surface
 *  behind --field-line and an ordinary 8px corner — no fill, no pill. */
const FIELD_BAR = `${FIELD} h-9 w-full min-w-0 font-app-body`;
const FIELD_INPUT = FIELD_BAR;
const AREA_CLS = `${FIELD_AREA} min-h-[80px] w-full leading-[1.5] font-app-body`;
const LABEL_CLS = "font-app-body text-label font-normal text-[var(--ink-tertiary)]";
const HINT_CLS = "font-app-body text-caption font-normal text-console-ink-3";
const COUNT_CLS = "font-app-body text-caption font-normal tabular-nums text-console-ink-3";
const QUIET_CLS = "font-app-body text-caption font-normal text-console-ink-3";
const LINK_CLS =
    "inline-flex items-center gap-1 font-app-body text-caption font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";

/** One field: the label (and its quiet hint) above the control, an optional
 *  count or link on the same line. Clicking the words focuses the control. */
function Field({
    label,
    hint,
    htmlFor,
    meta,
    errorText,
    children,
}: {
    label: string;
    hint?: string;
    htmlFor?: string;
    meta?: ReactNode;
    errorText?: string;
    children: ReactNode;
}) {
    const errId = useId();
    // An error marks the control invalid and describes it with the message.
    const kids = Children.map(children, (c) =>
        isValidElement(c) && c.type !== Fragment
            ? cloneElement(c, {
                  ...(errorText ? { "aria-invalid": true, "aria-describedby": errId } : {}),
              })
            : c,
    );
    const words = (
        <>
            <span className={LABEL_CLS}>{label}</span>
            {hint && <span className={HINT_CLS}>{hint}</span>}
        </>
    );
    return (
        <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
                {htmlFor ? (
                    <label htmlFor={htmlFor} className="flex items-baseline gap-2">
                        {words}
                    </label>
                ) : (
                    <span className="flex items-baseline gap-2">{words}</span>
                )}
                {meta && <span className="flex shrink-0 items-baseline gap-2">{meta}</span>}
            </div>
            {kids}
            {errorText && (
                <p id={errId} role="alert" className="mt-1 font-app-body text-caption text-[var(--signal-negative-text)]">
                    {errorText}
                </p>
            )}
        </div>
    );
}

/** A disclosure: one line with a chevron, its content on the same reading
 *  edge. Keeps the knobs out of the way until someone reaches for them. */
function Disclosure({
    label,
    open,
    onToggle,
    children,
}: {
    label: string;
    open: boolean;
    onToggle: () => void;
    children: ReactNode;
}) {
    return (
        <div>
            <button
                type="button"
                aria-expanded={open}
                onClick={onToggle}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-[6px] py-0.5 text-left font-app-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
            >
                <ChevronRight
                    aria-hidden
                    className={cn("size-4 shrink-0 text-[var(--ink-tertiary)] transition-transform", open && "rotate-90")}
                />
                <span className="text-label font-normal text-[var(--ink-primary)]">{label}</span>
            </button>
            {open && <div className="mt-3 space-y-3">{children}</div>}
        </div>
    );
}

/** The picture's framing — how far it is zoomed and where it sits inside
 *  the circle. `null` means untouched: the icon string is saved as typed. */
type Crop = { scale: number; x: number; y: number };

/** The preview box, in px — the editor's own coordinate space; the bake
 *  scales it up to `OUT`. */
const CROP_BOX = 160;

/** The mark's diameter on the form — the box's framing, scaled to it. */
const MARK = 72;

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const attempt = (cors: boolean) => {
            const im = new Image();
            if (cors) im.crossOrigin = "anonymous";
            im.onload = () => resolve(im);
            // A host without CORS headers loads it the plain way — the bake
            // then taints and `toDataURL` throws, which save() reports.
            im.onerror = () => (cors ? attempt(false) : reject(new Error("image failed to load")));
            im.src = src;
        };
        attempt(true);
    });
}

/** Bake what the editor shows into a square JPEG. Cover-fit first (so the
 *  canvas is fully painted, no black rim), then the user's zoom and pan. */
async function bakeIcon(src: string, crop: Crop): Promise<string> {
    const img = await loadImage(src);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("empty image");
    const k = Math.max(CROP_BOX / img.naturalWidth, CROP_BOX / img.naturalHeight) * crop.scale;
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    const maxX = Math.max(0, (w - CROP_BOX) / 2);
    const maxY = Math.max(0, (h - CROP_BOX) / 2);
    const x = Math.min(maxX, Math.max(-maxX, crop.x));
    const y = Math.min(maxY, Math.max(-maxY, crop.y));
    const OUT = 256;
    const cv = document.createElement("canvas");
    cv.width = OUT;
    cv.height = OUT;
    const g = cv.getContext("2d");
    if (!g) throw new Error("no 2d context");
    const s = OUT / CROP_BOX;
    g.drawImage(img, ((CROP_BOX - w) / 2 + x) * s, ((CROP_BOX - h) / 2 + y) * s, w * s, h * s);
    return cv.toDataURL("image/jpeg", 0.85);
}

/** The profile mark WITH its editor: drag the picture inside the circle,
 *  zoom with the slider, swap in a file. Adjustments bake to a square on
 *  save, so the mark is a circle wherever it is shown. The pencil is the
 *  only affordance — no prose under the field. */
function IconEditor({
    icon,
    crop,
    setCrop,
    onPickFile,
}: {
    icon: string;
    crop: Crop | null;
    setCrop: (c: Crop | null) => void;
    onPickFile: (dataUrl: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [failed, setFailed] = useState(false);
    const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const dragRef = useRef<{ x: number; y: number } | null>(null);

    const isImg = !!icon && /^(https?:|data:|\/)/.test(icon) && !failed;
    const scale = crop?.scale ?? 1;

    // A new picture starts a new framing.
    useEffect(() => {
        setFailed(false);
        setNat(null);
    }, [icon]);

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    /** Cover-fit at the current zoom, clamped so the circle never shows
     *  past the picture's edge. */
    const geom = nat
        ? (() => {
              const k = Math.max(CROP_BOX / nat.w, CROP_BOX / nat.h) * scale;
              const w = nat.w * k;
              const h = nat.h * k;
              const maxX = Math.max(0, (w - CROP_BOX) / 2);
              const maxY = Math.max(0, (h - CROP_BOX) / 2);
              const x = Math.min(maxX, Math.max(-maxX, crop?.x ?? 0));
              const y = Math.min(maxY, Math.max(-maxY, crop?.y ?? 0));
              return { w, h, left: (CROP_BOX - w) / 2 + x, top: (CROP_BOX - h) / 2 + y, maxX, maxY };
          })()
        : null;

    /** The same framing at the mark's own size, so the circle on the form
     *  is the box's picture, scaled — never a different crop. */
    const markGeom = geom
        ? {
              w: (geom.w * MARK) / CROP_BOX,
              h: (geom.h * MARK) / CROP_BOX,
              left: (geom.left * MARK) / CROP_BOX,
              top: (geom.top * MARK) / CROP_BOX,
          }
        : null;

    // Can this picture be baked at all? A host without CORS headers shows
    // fine but can’t be read back into a canvas — say so before they save.
    const [bakeOk, setBakeOk] = useState<boolean | null>(null);
    useEffect(() => {
        if (!open || !isImg) {
            setBakeOk(null);
            return;
        }
        let alive = true;
        bakeIcon(icon, { scale: 1, x: 0, y: 0 })
            .then(() => alive && setBakeOk(true))
            .catch(() => alive && setBakeOk(false));
        return () => {
            alive = false;
        };
    }, [open, isImg, icon]);

    const move = (dx: number, dy: number) => {
        if (!geom) return;
        setCrop({
            scale,
            x: Math.min(geom.maxX, Math.max(-geom.maxX, (crop?.x ?? 0) + dx)),
            y: Math.min(geom.maxY, Math.max(-geom.maxY, (crop?.y ?? 0) + dy)),
        });
    };

    const btn =
        "cursor-pointer rounded-[7px] px-2 py-1 font-app-body text-caption font-normal text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";

    return (
        <div ref={rootRef} className="relative shrink-0">
            {/* The mark IS the box's framing at 72px: same zoom, same
                pan, same circle — what you frame is what the form wears. */}
            <span
                aria-hidden
                style={{ width: MARK, height: MARK, background: "var(--surface-recessed)" }}
                className="relative block overflow-hidden rounded-full"
            >
                {isImg ? (
                    markGeom ? (
                        <img
                            src={icon}
                            alt=""
                            onError={() => setFailed(true)}
                            style={{
                                position: "absolute",
                                width: markGeom.w,
                                height: markGeom.h,
                                left: markGeom.left,
                                top: markGeom.top,
                                maxWidth: "none",
                            }}
                            draggable={false}
                        />
                    ) : (
                        <img
                            src={icon}
                            alt=""
                            onError={() => setFailed(true)}
                            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
                            draggable={false}
                        />
                    )
                ) : (
                    <span className="grid h-full w-full place-items-center text-[var(--ink-tertiary)]">
                        <User size={30} />
                    </span>
                )}
            </span>

            <button
                type="button"
                aria-label="Adjust the agent image"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                className="absolute -right-1 -bottom-1 grid size-5 cursor-pointer place-items-center rounded-full border border-[var(--hairline)] bg-[var(--surface-floating)] text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
            >
                <Pencil className="size-3" aria-hidden />
            </button>

            {open && (
                <div className="absolute top-full right-0 z-50 mt-2 w-[244px] rounded-[12px] border border-[var(--hairline)] bg-[var(--surface-canvas)] p-3">
                    <div
                        onPointerDown={(e) => {
                            if (!geom) return;
                            // Synthetic pointers (and a stale pointerId) have
                            // no capture target — dragging still works.
                            try {
                                (e.target as HTMLElement).setPointerCapture(e.pointerId);
                            } catch {
                                /* not capturable — move events still arrive */
                            }
                            dragRef.current = { x: e.clientX, y: e.clientY };
                        }}
                        onPointerMove={(e) => {
                            const last = dragRef.current;
                            if (!last) return;
                            const dx = e.clientX - last.x;
                            const dy = e.clientY - last.y;
                            if (!dx && !dy) return;
                            dragRef.current = { x: e.clientX, y: e.clientY };
                            move(dx, dy);
                        }}
                        onPointerUp={() => {
                            dragRef.current = null;
                        }}
                        onPointerCancel={() => {
                            dragRef.current = null;
                        }}
                        className="relative mx-auto overflow-hidden rounded-full bg-[var(--surface-recessed)]"
                        style={{ width: CROP_BOX, height: CROP_BOX, cursor: geom ? "grab" : "default" }}
                    >
                        {isImg ? (
                            <img
                                src={icon}
                                alt=""
                                draggable={false}
                                onLoad={(e) =>
                                    setNat({
                                        w: e.currentTarget.naturalWidth,
                                        h: e.currentTarget.naturalHeight,
                                    })
                                }
                                style={
                                    geom
                                        ? {
                                              position: "absolute",
                                              width: geom.w,
                                              height: geom.h,
                                              left: geom.left,
                                              top: geom.top,
                                              touchAction: "none",
                                              // The global `img { max-width: 100% }`
                                              // would clamp the zoomed width back to
                                              // the box and squish the picture.
                                              maxWidth: "none",
                                          }
                                        : {
                                              position: "absolute",
                                              inset: 0,
                                              width: "100%",
                                              height: "100%",
                                              objectFit: "cover",
                                          }
                                }
                            />
                        ) : (
                            <span className="grid h-full w-full place-items-center text-[var(--ink-tertiary)]">
                                <User size={56} />
                            </span>
                        )}
                    </div>

                    <div className="mt-3 flex items-center gap-2">
                        <ZoomIn className="size-3.5 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
                        <input
                            type="range"
                            min={100}
                            max={400}
                            step={5}
                            value={Math.round(scale * 100)}
                            disabled={!isImg}
                            aria-label="Zoom"
                            onChange={(e) =>
                                setCrop({ scale: Number(e.target.value) / 100, x: crop?.x ?? 0, y: crop?.y ?? 0 })
                            }
                            className="w-full accent-[var(--accent-primary)]"
                        />
                        <span className="w-9 shrink-0 text-right font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">
                            {Math.round(scale * 100)}%
                        </span>
                    </div>

                    {bakeOk === false && (
                        <p
                            className="mt-1.5 font-app-body text-caption font-normal text-[var(--signal-negative-text)]"
                            role="alert"
                        >
                            This host blocks downloads — the framing can&rsquo;t be saved.
                        </p>
                    )}

                    <div className="mt-2.5 flex items-center justify-between gap-2">
                        <button type="button" className={btn} onClick={() => fileRef.current?.click()}>
                            Choose image…
                        </button>
                        <span className="flex gap-1.5">
                            <button
                                type="button"
                                className={btn}
                                onClick={() => setCrop({ scale: 1, x: 0, y: 0 })}
                                disabled={!isImg}
                            >
                                Reset
                            </button>
                            <button
                                type="button"
                                className={`${btn} bg-[var(--surface-raised)] text-[var(--ink-primary)] dark:bg-[var(--surface-raised-hover)]`}
                                onClick={() => setOpen(false)}
                            >
                                Done
                            </button>
                        </span>
                    </div>

                    <input
                        ref={fileRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (!f) return;
                            const rd = new FileReader();
                            rd.onload = () => onPickFile(String(rd.result));
                            rd.readAsDataURL(f);
                        }}
                    />
                </div>
            )}
        </div>
    );
}

/** One chosen skill: the owning plugin's mark, its name, a way out. It lives
 *  INSIDE the field bar, so it takes the floating fill to read against the
 *  bar's raised one, and it keeps the bar's own click from re-toggling the
 *  list. */
function SkillChip({ name, pluginId, onRemove }: { name: string; pluginId?: string; onRemove: () => void }) {
    return (
        <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-[var(--surface-floating)] pr-1 pl-1">
            <PluginAvatar plugin={pluginId || "local"} size={16} animated={false} />
            <span className="max-w-[190px] truncate font-app-body text-label text-[var(--ink-primary)]">{name}</span>
            <button
                type="button"
                aria-label={`Remove ${name}`}
                onClick={(e) => {
                    e.stopPropagation();
                    onRemove();
                }}
                className="grid size-4 shrink-0 cursor-pointer place-items-center rounded-full text-console-ink-3 hover:text-console-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
            >
                <X className="size-3" aria-hidden />
            </button>
        </span>
    );
}

/** One setting on a line of its own: the words left, the switch right. */
function SwitchRow({
    label,
    hint,
    checked,
    onChange,
    divided,
}: {
    label: string;
    hint: string;
    checked: boolean;
    onChange: (v: boolean) => void;
    divided?: boolean;
}) {
    return (
        <label
            className={cn(
                "flex cursor-pointer items-center justify-between gap-4 py-2",
                divided && "border-t border-[var(--hairline)]",
            )}
        >
            <span className="min-w-0">
                <span className="block font-app-body text-body-sm font-normal text-[var(--ink-primary)]">{label}</span>
                <span className="block font-app-body text-caption font-normal leading-[1.4] text-console-ink-3">
                    {hint}
                </span>
            </span>
            <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
        </label>
    );
}

interface Draft {
    name: string;
    description: string;
    type: AgentTypeId;
    icon: string;
    skills: string[];
    llm: string;
    instructions: string;
    tools: string[];
    max_rpm: string;
    max_retry_limit: string;
    allow_code_execution: boolean;
    todo_list: boolean;
}

/** New cards start on the schema's own defaults (default-agent.json): a
 *  60/min ceiling and 3 retries, shown rather than implied. */
const emptyDraft = (): Draft => ({
    name: "",
    description: "",
    type: "equity-analyst",
    icon: "",
    skills: [],
    llm: "default_llm",
    instructions: "",
    tools: [],
    max_rpm: "60",
    max_retry_limit: "3",
    allow_code_execution: true,
    todo_list: false,
});

function draftFrom(a: AgentCardSummary): Draft {
    return {
        name: a.name,
        description: a.description ?? "",
        type: AGENT_TYPE_IDS.includes(a.type as AgentTypeId) ? (a.type as AgentTypeId) : "equity-analyst",
        icon: a.icon,
        skills: [...a.skills],
        llm: a.llm,
        instructions: a.instructions,
        tools: [...a.tools],
        max_rpm: a.max_rpm != null ? String(a.max_rpm) : "",
        max_retry_limit: a.max_retry_limit != null ? String(a.max_retry_limit) : "",
        allow_code_execution: a.allow_code_execution,
        todo_list: a.todo_list,
    };
}

export default function AgentForm() {
    const { id } = useParams();
    const editing = !!id;
    const navigate = useNavigate();
    const skillIdx = useSkillIndex();
    const defaultModel = useDefaultModel();

    const [draft, setDraft] = useState<Draft>(emptyDraft);
    const [loaded, setLoaded] = useState(!editing);
    const [saving, setSaving] = useState(false);
    const [instructionsOpen, setInstructionsOpen] = useState(true);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [models, setModels] = useState<string[]>([]);
    const [catalog, setCatalog] = useState<{ name: string; description: string }[] | null>(null);
    const [typeDescriptions, setTypeDescriptions] = useState<Record<string, string>>({});
    const [toolsNote, setToolsNote] = useState<string | null>(null);
    const [skillQuery, setSkillQuery] = useState("");
    const skillsFieldRef = useRef<HTMLDivElement>(null);
    const [crop, setCrop] = useState<Crop | null>(null);
    const [modelQuery, setModelQuery] = useState("");
    const [openProvider, setOpenProvider] = useState<string | null>(null);
    const [modelCatalog, setModelCatalog] = useState<Record<string, string[]> | null>(null);

    const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

    useEffect(() => {
        let alive = true;
        listAgentTypes()
            .then((types) => {
                if (alive) setTypeDescriptions(Object.fromEntries(types.map((t) => [t.id, t.description])));
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, []);

    useEffect(() => {
        let alive = true;
        AnalysisService.getAvailableModels()
            .then((m: unknown) => {
                if (alive && Array.isArray(m)) setModels(m.map(String));
            })
            .catch(() => {
                /* the empty list renders the "add a key" line instead */
            });
        return () => {
            alive = false;
        };
    }, []);

    useEffect(() => {
        let alive = true;
        ToolService.getCatalog()
            .then((rows) => {
                // yfinance tools are the run's own default toolbox — the New
                // Run form's toggle gates them, so they are not card config.
                if (alive) setCatalog(Array.isArray(rows) ? rows.filter((t) => sourceForTool(t.name) !== "yahoo") : []);
            })
            .catch(() => {
                if (alive) setCatalog([]);
            });
        return () => {
            alive = false;
        };
    }, []);

    // The whole menu of models, grouped by provider — the curated catalog,
    // plus whatever the key chain can actually reach right now.
    useEffect(() => {
        let alive = true;
        SettingsService.getModelCatalog()
            .then(({ models: byProvider }) => {
                if (alive) setModelCatalog(byProvider || {});
            })
            .catch(() => {
                if (alive) setModelCatalog({});
            });
        return () => {
            alive = false;
        };
    }, []);

    useEffect(() => {
        if (!editing) return;
        let alive = true;
        AgentService.list()
            .then((all) => {
                if (!alive) return;
                const card = all.find((a) => a.id === id);
                if (!card) {
                    toaster.create({ title: "Agent not found", description: "This agent no longer exists — you’re back on the agent list.", type: "error" });
                    navigate("/workspace/agents", { replace: true });
                } else if (card.built_in) {
                    toaster.create({ title: "Built-in agents are read-only.", type: "info" });
                    navigate("/workspace/agents", { replace: true });
                } else {
                    setDraft(draftFrom(card));
                    setLoaded(true);
                }
            })
            .catch((e) => {
                if (!alive) return;
                toaster.create({ title: "The Workspace could not reach the server.", description: errorCopy(e, "The local service isn’t answering — retry in a moment."), type: "error" });
                navigate("/workspace/agents", { replace: true });
            });
        return () => {
            alive = false;
        };
    }, [editing, id, navigate]);

    const skillOptions = useMemo(
        () => [...skillIdx.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name)),
        [skillIdx],
    );

    const filteredSkills = useMemo(() => {
        const q = skillQuery.trim().toLowerCase();
        if (!q) return skillOptions;
        return skillOptions.filter(
            ([sid, e]) =>
                e.name.toLowerCase().includes(q) ||
                (e.pluginId || "").toLowerCase().includes(q) ||
                sid.toLowerCase().includes(q),
        );
    }, [skillOptions, skillQuery]);

    const toggleSkill = (sid: string) => {
        setDraft((d) => ({
            ...d,
            skills: d.skills.includes(sid) ? d.skills.filter((s) => s !== sid) : [...d.skills, sid],
        }));
        // The panel stays open for the next pick — put the caret back in the
        // search box, which the clicked row took.
        queueMicrotask(() => skillsFieldRef.current?.querySelector("input")?.focus());
    };

    // ── tools: an empty list means every tool, so an untouched grid reads
    // all-on and a card still picks up tools added to the catalog later. ──
    const catalogNames = useMemo(() => (catalog ?? []).map((t) => t.name), [catalog]);
    const toolsAll = draft.tools.length === 0;
    const isToolOn = (name: string) => toolsAll || draft.tools.includes(name);
    const toolMeta = catalog ? (toolsAll ? `all ${catalog.length}` : `${draft.tools.length} of ${catalog.length}`) : "";

    const toggleTool = (name: string) => {
        const base = toolsAll ? catalogNames : draft.tools;
        if (base.includes(name) && base.length <= 1) {
            setToolsNote("An agent needs at least one tool.");
            return;
        }
        setToolsNote(null);
        setDraft((d) => {
            const current = d.tools.length === 0 ? catalogNames : d.tools;
            const next = current.includes(name) ? current.filter((t) => t !== name) : [...current, name];
            return { ...d, tools: next };
        });
    };

    /** Every model id worth offering: the catalog per provider, whatever
     *  the key chain reaches now, the resolved default and the card's own
     *  pick — grouped under the provider they belong to. */
    const { modelGroups, allModelIds } = useMemo(() => {
        const avail = new Set(models);
        const ids = new Map<string, Set<string>>();
        const add = (id: string) => {
            if (!id) return;
            // gemini/* is Google's mark; modelProvider keeps it as its own
            // prefix, so fold it here where the logo and label come from.
            const p = modelProvider(id) === "gemini" ? "google" : modelProvider(id);
            if (!ids.has(p)) ids.set(p, new Set());
            ids.get(p)!.add(id);
        };
        Object.values(modelCatalog ?? {}).forEach((list) => list.forEach(add));
        models.forEach(add);
        if (defaultModel) add(defaultModel);
        if (draft.llm && draft.llm !== "default_llm") add(draft.llm);
        const groups = [...ids.entries()]
            .map(([provider, set]) => {
                const list = [...set].sort();
                return { provider, list, hasKey: list.some((m) => avail.has(m)) };
            })
            // Providers that work right now first, then alphabetically.
            .sort(
                (a, b) =>
                    Number(b.hasKey) - Number(a.hasKey) ||
                    providerDisplayName(a.provider).localeCompare(providerDisplayName(b.provider)),
            );
        return { modelGroups: groups, allModelIds: groups.flatMap((g) => g.list) };
    }, [modelCatalog, models, defaultModel, draft.llm]);

    /** The bar's own words: the real model id, never the word "default". */
    const displayModel = draft.llm === "default_llm" ? defaultModel : draft.llm;
    const modelDisplay = displayModel || "";

    const [nameErr, setNameErr] = useState<string | null>(null);
    const save = async () => {
        if (!draft.name.trim()) {
            setNameErr("Name is required.");
            requestAnimationFrame(() => document.getElementById("agent-name")?.focus());
            toaster.create({ title: "Name is required.", type: "error" });
            return;
        }
        setNameErr(null);
        const int = (s: string) => (s.trim() === "" ? null : Number.parseInt(s, 10));
        const maxRpm = int(draft.max_rpm);
        const maxRetry = int(draft.max_retry_limit);
        if (maxRpm != null && (!Number.isFinite(maxRpm) || maxRpm < 1)) {
            toaster.create({ title: "Calls per minute must be 1 or more.", type: "error" });
            return;
        }
        if (maxRetry != null && (!Number.isFinite(maxRetry) || maxRetry < 0)) {
            toaster.create({ title: "Retries must be zero or more.", type: "error" });
            return;
        }
        // A list naming every tool is the same as naming none — send the empty
        // list so the card keeps picking up tools added to the catalog later.
        const tools =
            catalogNames.length > 0 &&
            draft.tools.length === catalogNames.length &&
            catalogNames.every((t) => draft.tools.includes(t))
                ? []
                : draft.tools;
        // A crop was set in the editor → bake it into a square, so what was
        // framed is what every list shows. Untouched icons save as typed.
        let icon = draft.icon.trim();
        if (crop && /^(https?:|data:|\/)/.test(icon)) {
            try {
                icon = await bakeIcon(icon, crop);
            } catch {
                toaster.create({
                    title: "That image couldn’t be adjusted.",
                    description: "Its host doesn’t allow downloads — the original was saved instead.",
                    type: "info",
                });
            }
        }
        const payload = {
            name: draft.name.trim(),
            description: draft.description.trim(),
            type: draft.type,
            icon,
            skills: draft.skills,
            llm: draft.llm,
            instructions: draft.instructions,
            tools,
            max_rpm: maxRpm,
            max_retry_limit: maxRetry,
            allow_code_execution: draft.allow_code_execution,
            todo_list: draft.todo_list,
            // `permissions` and `subagents` are deliberately absent: create
            // falls back to the schema default, update merges over what the
            // card already has, so neither is silently cleared.
        };
        setSaving(true);
        try {
            if (editing && id) await AgentService.update(id, payload);
            else await AgentService.create(payload);
            toaster.create({ title: `Saved ${payload.name}`, type: "success" });
            navigate("/workspace/agents");
        } catch (e: any) {
            toaster.create({
                title: "Save failed",
                description: e?.response?.data?.error || e?.message || "The agent card was rejected.",
                type: "error",
            });
        } finally {
            setSaving(false);
        }
    };

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel heading={editing ? "Edit agent" : "New agent"}>
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    {!loaded ? (
                        <div className="w-full px-4 pt-4 pb-5" role="status" aria-label="Loading agent">
                            <div className="h-3.5 w-24 animate-pulse rounded-full bg-console-recessed/40" />
                            <div className="mt-3 space-y-3">
                                {Array.from({ length: 3 }).map((_, i) => (
                                    <div key={i} className="h-9 animate-pulse rounded-[8px] bg-console-recessed/40" />
                                ))}
                            </div>
                        </div>
                    ) : (
                        // Full-bleed like the other tabs: the fields run the
                        // card's own width, no centered measure.
                        <div className="w-full space-y-4 px-4 pt-4 pb-5">
                            {/* The two bars keep the form's left edge; the
                                mark hangs at their right, so every label
                                below still starts on the same line. */}
                            <div className="flex items-center gap-4">
                                <div className="min-w-0 flex-1 space-y-3">
                                    <Field label="Name" htmlFor="agent-name" errorText={nameErr ?? undefined}>
                                        <input
                                            id="agent-name"
                                            value={draft.name}
                                            onChange={(e) => set("name", e.target.value)}
                                            placeholder="e.g. Dividend Hunter"
                                            aria-label="Agent name"
                                            required
                                            className={FIELD_INPUT}
                                            data-testid="agent-name"
                                        />
                                    </Field>
                                    <Field label="Description" htmlFor="agent-description">
                                        <input
                                            id="agent-description"
                                            value={draft.description}
                                            onChange={(e) => set("description", e.target.value)}
                                            placeholder="One line on what this agent does"
                                            aria-label="Agent description"
                                            className={FIELD_INPUT}
                                            data-testid="agent-description"
                                        />
                                    </Field>
                                    <Field label="Icon" htmlFor="agent-icon">
                                        <input
                                            id="agent-icon"
                                            value={draft.icon}
                                            onChange={(e) => {
                                                set("icon", e.target.value);
                                                setCrop(null);
                                            }}
                                            placeholder="Image URL (optional)"
                                            aria-label="Agent icon URL"
                                            className={FIELD_INPUT}
                                        />
                                    </Field>
                                </div>
                                <IconEditor
                                    icon={draft.icon}
                                    crop={crop}
                                    setCrop={setCrop}
                                    onPickFile={(dataUrl) => {
                                        set("icon", dataUrl);
                                        setCrop(null);
                                    }}
                                />
                            </div>

                            <Field label="Type">
                                <div
                                    role="group"
                                    aria-label="Agent type"
                                    className="flex flex-wrap items-stretch gap-1 rounded-[11px] bg-[var(--surface-raised)] p-1"
                                >
                                    {AGENT_TYPE_IDS.map((t) => (
                                        <button
                                            key={t}
                                            type="button"
                                            aria-pressed={draft.type === t}
                                            title={typeDescriptions[t]}
                                            onClick={() => set("type", t)}
                                            className={cn(
                                                "flex cursor-pointer items-center rounded-[8px] px-3 py-1.5 font-app-body text-label font-normal leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                                                draft.type === t
                                                    ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] ring-1 ring-black/[0.06] dark:bg-[var(--surface-raised-hover)] dark:shadow-none dark:ring-white/[0.07]"
                                                    : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                                            )}
                                        >
                                            {typeLabel(t)}
                                        </button>
                                    ))}
                                </div>
                                <p className={HINT_CLS}>{typeDescriptions[draft.type]}</p>
                            </Field>

                            <Disclosure
                                label="Custom instructions"
                                open={instructionsOpen}
                                onToggle={() => setInstructionsOpen((o) => !o)}
                            >
                                <textarea
                                    value={draft.instructions}
                                    onChange={(e) => set("instructions", e.target.value)}
                                    rows={5}
                                    aria-label="Agent instructions"
                                    placeholder="Leave empty to run the built-in default prompt."
                                    className={AREA_CLS}
                                />
                            </Disclosure>

                            <Field
                                label="Model"
                                meta={
                                    <Link to="/settings" data-testid="add-models-link" className={LINK_CLS}>
                                        Add models
                                        <SquareArrowOutUpRight className="size-3" aria-hidden />
                                    </Link>
                                }
                            >
                                <div data-testid="agent-model">
                                    <MenuDropdown
                                        value={modelDisplay}
                                        placeholder="Select a model…"
                                        search={{
                                            value: modelQuery,
                                            onChange: setModelQuery,
                                            placeholder: "Search all models…",
                                        }}
                                        logo={
                                            displayModel ? <ModelLogo model={displayModel} size={16} /> : undefined
                                        }
                                    >
                                        {(close) => {
                                            const q = modelQuery.trim().toLowerCase();
                                            if (q) {
                                                // One flat list across every provider — never all
                                                // of them at once, and never past the first page.
                                                const hits = allModelIds.filter(
                                                    (m) =>
                                                        m.toLowerCase().includes(q) ||
                                                        providerDisplayName(m).toLowerCase().includes(q),
                                                );
                                                return (
                                                    <>
                                                        {hits.slice(0, 40).map((m) => (
                                                            <DropdownItem
                                                                key={m}
                                                                quiet
                                                                label={m}
                                                                sub={providerDisplayName(m)}
                                                                logo={<ModelLogo model={m} size={16} />}
                                                                selected={draft.llm === m}
                                                                onClick={() => {
                                                                    set("llm", m);
                                                                    close();
                                                                }}
                                                            />
                                                        ))}
                                                        <p className={QUIET_CLS} role="status">
                                                            {hits.length === 0
                                                                ? <>No model matches &ldquo;{modelQuery}&rdquo;.</>
                                                                : hits.length > 40
                                                                  ? <>{hits.length - 40} more — keep typing.</>
                                                                  : null}
                                                        </p>
                                                    </>
                                                );
                                            }
                                            return (
                                                <>
                                                    <DropdownItem
                                                        label="My default model"
                                                        sub={defaultModel || "Not set yet"}
                                                        logo={
                                                            defaultModel ? (
                                                                <ModelLogo model={defaultModel} size={16} />
                                                            ) : undefined
                                                        }
                                                        selected={draft.llm === "default_llm"}
                                                        onClick={() => {
                                                            set("llm", "default_llm");
                                                            close();
                                                        }}
                                                    />
                                                    {modelGroups.length > 0 && (
                                                        <div className="my-1 h-px bg-[var(--hairline)]" />
                                                    )}
                                                    {modelGroups.map((g) => (
                                                        <Fragment key={g.provider}>
                                                            <DropdownItem
                                                                label={providerDisplayName(g.provider)}
                                                                sub={`${g.list.length} model${
                                                                    g.list.length === 1 ? "" : "s"
                                                                }`}
                                                                tag={g.hasKey ? undefined : "no key"}
                                                                logo={
                                                                    <ModelLogo model={g.list[0]} size={16} />
                                                                }
                                                                active={openProvider === g.provider}
                                                                onClick={() =>
                                                                    setOpenProvider((p) =>
                                                                        p === g.provider ? null : g.provider,
                                                                    )
                                                                }
                                                            />
                                                            {openProvider === g.provider &&
                                                                g.list.map((m) => (
                                                                    <div key={m} className="pl-4">
                                                                        <DropdownItem
                                                                            quiet
                                                                            label={m}
                                                                            selected={draft.llm === m}
                                                                            onClick={() => {
                                                                                set("llm", m);
                                                                                close();
                                                                            }}
                                                                        />
                                                                    </div>
                                                                ))}
                                                        </Fragment>
                                                    ))}
                                                    <p className={QUIET_CLS} role="status">
                                                        {modelGroups.length === 0 ? "No models yet — add an API key in Settings." : null}
                                                    </p>
                                                </>
                                            );
                                        }}
                                    </MenuDropdown>
                                </div>
                            </Field>

                            <Field
                                label="Skills"
                                meta={
                                    draft.skills.length ? (
                                        <span className={COUNT_CLS}>{draft.skills.length} selected</span>
                                    ) : undefined
                                }
                            >
                                <>
                                    <div ref={skillsFieldRef} data-testid="agent-skills">
                                        <MenuDropdown
                                            value=""
                                            placeholder="Add a skill…"
                                            search={{
                                                value: skillQuery,
                                                onChange: setSkillQuery,
                                                placeholder: "Search skills…",
                                            }}
                                            chips={
                                                draft.skills.length ? (
                                                    <span className="flex flex-wrap gap-1.5">
                                                        {draft.skills.map((s) => {
                                                            const entry = skillIdx.get(s);
                                                            return (
                                                                <SkillChip
                                                                    key={s}
                                                                    name={entry?.name || s}
                                                                    pluginId={entry?.pluginId}
                                                                    onRemove={() =>
                                                                        set(
                                                                            "skills",
                                                                            draft.skills.filter((x) => x !== s),
                                                                        )
                                                                    }
                                                                />
                                                            );
                                                        })}
                                                    </span>
                                                ) : undefined
                                            }
                                        >
                                            {() =>
                                                <>
                                                {filteredSkills.length ? (
                                                    filteredSkills.map(([sid, entry]: [string, SkillIndexEntry]) => (
                                                        <DropdownItem
                                                            key={sid}
                                                            quiet
                                                            label={entry.name}
                                                            sub={entry.pluginId || "local"}
                                                            logo={
                                                                <img
                                                                    src={pluginAvatarUri(
                                                                        entry.pluginId || sid,
                                                                    )}
                                                                    width={16}
                                                                    height={16}
                                                                    alt=""
                                                                    aria-hidden
                                                                    className="size-4 shrink-0 rounded-[20%]"
                                                                />
                                                            }
                                                            selected={draft.skills.includes(sid)}
                                                            onClick={() => toggleSkill(sid)}
                                                        />
                                                    ))
                                                ) : null}
                                                <p className={QUIET_CLS} role="status">
                                                    {filteredSkills.length ? null : <>No skill matches &ldquo;{skillQuery}&rdquo;.</>}
                                                </p>
                                                </>
                                            }
                                        </MenuDropdown>
                                    </div>
                                </>
                            </Field>

                            <Field label="Default tools" meta={<span className={COUNT_CLS}>{toolMeta}</span>}>
                                <p className={QUIET_CLS} role="status">
                                    {catalog === null
                                        ? "Loading tools…"
                                        : catalog.length === 0
                                          ? "The tool list didn’t load."
                                          : null}
                                </p>
                                {catalog === null || catalog.length === 0 ? null : (
                                    /* Columns size themselves to the longest
                                       tool name, so nothing wraps mid-word and
                                       nothing can reach past the card. */
                                    <div
                                        className="grid gap-x-3 gap-y-1"
                                        style={{
                                            gridTemplateColumns:
                                                "repeat(auto-fill, minmax(min(100%, 205px), 1fr))",
                                        }}
                                        data-testid="agent-tools"
                                    >
                                        {catalog.map((t) => (
                                            <label
                                                key={t.name}
                                                title={`${t.name} — ${t.description}`}
                                                className="flex min-w-0 cursor-pointer items-start gap-1.5 rounded-[6px] px-1.5 py-1 transition-colors hover:bg-[var(--surface-recessed)]"
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={isToolOn(t.name)}
                                                    onChange={() => toggleTool(t.name)}
                                                    aria-label={t.name}
                                                    className="size-4 shrink-0 cursor-pointer accent-[var(--accent-primary)]"
                                                />
                                                <span
                                                    title={t.name}
                                                    className="min-w-0 truncate font-app-body text-label leading-[1.35] text-[var(--ink-primary)]"
                                                >
                                                    {t.name}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                )}
                                {toolsNote && (
                                    <p
                                        className="mt-1 font-app-body text-caption font-normal text-[var(--signal-negative-text)]"
                                        role="alert"
                                    >
                                        {toolsNote}
                                    </p>
                                )}
                            </Field>

                            <div>
                                <SwitchRow
                                    label="Run shell commands"
                                    hint="Lets the agent run code inside its own workspace."
                                    checked={draft.allow_code_execution}
                                    onChange={(v) => set("allow_code_execution", v)}
                                />
                                <SwitchRow
                                    label="Plan its work"
                                    hint="Keeps a visible to-do list while it runs."
                                    checked={draft.todo_list}
                                    onChange={(v) => set("todo_list", v)}
                                    divided
                                />
                            </div>

                            <Disclosure
                                label="Advanced"
                                open={advancedOpen}
                                onToggle={() => setAdvancedOpen((o) => !o)}
                            >
                                <Field label="Calls per minute" hint="blank = no limit" htmlFor="agent-rpm">
                                    <input
                                        id="agent-rpm"
                                        value={draft.max_rpm}
                                        onChange={(e) => set("max_rpm", e.target.value.replace(/[^0-9]/g, ""))}
                                        inputMode="numeric"
                                        placeholder="60"
                                        aria-label="Agent rate limit"
                                        className={FIELD_INPUT}
                                    />
                                </Field>
                                <Field label="Retries" hint="blank = none" htmlFor="agent-retries">
                                    <input
                                        id="agent-retries"
                                        value={draft.max_retry_limit}
                                        onChange={(e) =>
                                            set("max_retry_limit", e.target.value.replace(/[^0-9]/g, ""))
                                        }
                                        inputMode="numeric"
                                        placeholder="3"
                                        aria-label="Agent retries"
                                        className={FIELD_INPUT}
                                    />
                                </Field>
                            </Disclosure>
                        </div>
                    )}

                    {/* Action bar — ruled off across the card, the run form's bar. */}
                    <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] px-4 py-3">
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => navigate("/workspace/agents")}
                            disabled={saving}
                        >
                            Cancel
                        </Button>
                        <Button type="submit" disabled={saving || !loaded} data-testid="agent-save">
                            {saving ? "Saving…" : editing ? "Save changes" : "Create agent"}
                        </Button>
                    </div>
                </form>
            </DeskPanel>
        </WorkspaceDesk>
    );
}

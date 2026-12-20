/**
 * Import flow — the +Add menu's upload path, its broker-help sheet and the
 * upload history, in one file because they share one state machine and one
 * `save`.
 *
 *   ImportDialog     drop a file → detect → preview → commit (tagged rows)
 *   BrokerHelpDialog how to export from your broker, per platform
 *   UploadsDialog    previous imports, remove one with its trades
 *
 * Nothing is written until the preview's confirm: parse first, show the
 * counts, let the user back out.
 */

import { useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  History,
  Upload,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toaster } from "@/compat/ui";
import { downloadRows, ADAPTERS, adapterById, mapSheet, parseFile, splitNew, type Currency, type MappedTrade, type ParsedImport, type RawSheet } from "@/lib/portfolio/importer";
import { BROKERS, BROKER_GROUPS, type Platform } from "@/lib/portfolio/brokers";
import type { PortfolioData } from "@/lib/portfolio/types";

/** Max rows the server's zod schema accepts per portfolio. */
const TRADE_CAP = 5000;
const MAX_BYTES = 10 * 1024 * 1024;

const uid = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** The downloadable template — same columns as the reference workbook. */
export function downloadTemplate(): void {
  downloadRows("portfolio-template.csv", [
    ["Date", "Type", "Name", "Buy/Sell", "Quantity", "Price", "Charges", "Folio"],
    ["17-03-2024", "Stock", "RELIANCE", "Buy", "10", "2850", "12.5", ""],
  ]);
}

type Phase = "idle" | "parsing" | "preview" | "unknown" | "error";

interface Preview {
  parsed: ParsedImport;
  fresh: MappedTrade[];
  dup: number;
  /** Empty portfolio — commit adopts the file's currency as the book's. */
  adopt: boolean;
  /** Populated portfolio in another currency — tag each trade with the file's
   *  currency so prices convert at display time instead of failing the import. */
  tag?: Currency;
}

/** The seeded default (or no benchmarks at all) — only then is it safe to
 *  swap the benchmark for the adopted currency's index. */
const isDefaultBenchmarks = (b: PortfolioData["benchmarks"]): boolean =>
  b.length === 0 || (b.length === 1 && b[0].symbol === "^NSEI" && b[0].label === "Nifty 50");

export default function ImportDialog({
  open,
  onOpenChange,
  data,
  save,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  data: PortfolioData;
  save: (d: PortfolioData) => Promise<void>;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [raw, setRaw] = useState<RawSheet | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [fileName, setFileName] = useState("");
  const [err, setErr] = useState("");
  const [forced, setForced] = useState("generic");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setPhase("idle");
    setRaw(null);
    setPreview(null);
    setFileName("");
    setErr("");
    setBusy(false);
    setDragging(false);
  };

  const close = (v: boolean) => {
    if (!v) reset();
    onOpenChange(v);
  };

  const fail = (msg: string) => {
    setErr(msg);
    setPhase("error");
  };

  /** Parse → dedupe → the cap gate → preview. Currency adopts or tags, never fails. */
  const evaluate = (parsed: ParsedImport, name: string, sheet: RawSheet | null) => {
    const { fresh, dup } = splitNew(data.trades, parsed.trades);
    const empty = data.trades.length === 0;

    // An empty portfolio adopts the file's currency on commit (and its default
    // benchmark follows). A populated one keeps its own currency: a file from
    // another market tags its trades with the file's currency so prices
    // convert at display time — mixed IN/US books import fine.
    const portCcy: Currency = data.currency ?? (empty ? parsed.currency : "INR");
    if (data.trades.length + fresh.length > TRADE_CAP) {
      fail(
        `That file adds ${fresh.length} trades — this portfolio already has ${data.trades.length}, ` +
          `over the ${TRADE_CAP} limit. Export a shorter period and import it separately.`,
      );
      return;
    }

    setRaw(sheet);
    setFileName(name);
    setPreview({
      parsed,
      fresh,
      dup,
      adopt: empty,
      ...(empty || portCcy === parsed.currency ? {} : { tag: parsed.currency }),
    });
    setPhase("preview");
  };

  const handleFile = async (file: File) => {
    if (file.size > MAX_BYTES) {
      fail(`“${file.name}” is ${(file.size / 1024 / 1024).toFixed(1)} MB. Broker exports are usually well under 10 MB.`);
      return;
    }
    setFileName(file.name);
    setErr("");
    setPhase("parsing");
    try {
      const { raw: sheet, result } = await parseFile(file);
      if (!result) {
        setRaw(sheet);
        setPhase("unknown");
        return;
      }
      evaluate(result, file.name, sheet);
    } catch (e) {
      fail(`Couldn't read “${file.name}”: ${e instanceof Error ? e.message : "unknown format"}`);
    }
  };

  const commit = async () => {
    if (!preview || busy || !preview.fresh.length) return;
    setBusy(true);
    const uploadId = uid();
    try {
      const { adopt, tag } = preview;
      await save({
        ...data,
        // The portfolio currency only changes when an empty book adopts the
        // file's; a populated book keeps its own and tags the new trades.
        ...(adopt ? { currency: preview.parsed.currency } : {}),
        benchmarks:
          adopt && isDefaultBenchmarks(data.benchmarks)
            ? [preview.parsed.currency === "USD" ? { symbol: "^GSPC", label: "S&P 500" } : { symbol: "^NSEI", label: "Nifty 50" }]
            : data.benchmarks,
        trades: [
          ...data.trades,
          ...preview.fresh.map((t) => ({
            ...t,
            id: uid(),
            source: "tradebook" as const,
            upload: uploadId,
            ...(tag ? { currency: tag } : {}),
          })),
        ],
        uploads: [
          {
            id: uploadId,
            file: fileName,
            broker: preview.parsed.label,
            at: new Date().toISOString(),
            rows: preview.fresh.length,
          },
          ...(data.uploads ?? []),
        ],
      });
      toaster.create({ title: `${preview.fresh.length} trades imported`, description: preview.parsed.label, type: "success" });
      close(false);
    } catch (e) {
      setBusy(false);
      fail(`Couldn't save the import: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  };

  const skipList = preview?.parsed.skipped ?? [];

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-[560px] pf-dialog">
        <DialogHeader>
          <DialogTitle>Import a tradebook</DialogTitle>
          <DialogDescription>
            A broker export or our template — nothing is saved until you confirm the preview.
          </DialogDescription>
        </DialogHeader>

        {phase === "idle" && (
          <label
            className={`pf-drop${dragging ? " on" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.xls,.xlsx,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
                e.target.value = "";
              }}
            />
            <Upload size={18} aria-hidden="true" />
            <span className="pf-drop-title">Drop a CSV or Excel file here, or choose one</span>
            <span className="pf-drop-note">Broker export or our template</span>
          </label>
        )}

        {phase === "parsing" && (
          <p className="pf-empty" aria-busy="true">
            Reading {fileName}…
          </p>
        )}

        {phase === "preview" && preview && (
          <div className="pf-imp">
            <div className="pf-imp-head">
              <span className="pf-badge">{preview.parsed.label}</span>
              <span className="pf-imp-file">{fileName}</span>
              <span className="pf-imp-ccy">{preview.parsed.currency}</span>
            </div>

            <p className="pf-imp-counts" aria-live="polite">
              <strong>{preview.fresh.length}</strong> new · {preview.dup} already here · {skipList.length} skipped
            </p>

            {preview.fresh.length ? (
              <table className="dt dense pf-imp-table" aria-label="Import preview">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Symbol</th>
                    <th scope="col">Side</th>
                    <th scope="col" className="num">Qty</th>
                    <th scope="col" className="num">Price</th>
                    <th scope="col" className="num">Charges</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.fresh.slice(0, 8).map((t, i) => (
                    <tr key={`${t.date}-${t.symbol}-${i}`}>
                      <td>{t.date}</td>
                      <th scope="row">{t.symbol}</th>
                      <td>{t.side}</td>
                      <td className="num pf-nums">{t.qty}</td>
                      <td className="num pf-nums">{t.price}</td>
                      <td className="num pf-nums">{t.charges ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="pf-empty">Every row in this file is already in the portfolio.</p>
            )}

            {preview.fresh.length > 8 && (
              <p className="pf-imp-more">…and {preview.fresh.length - 8} more</p>
            )}

            {skipList.length > 0 && (
              <details className="pf-imp-skips">
                <summary>
                  Why {skipList.length} {skipList.length === 1 ? "row was" : "rows were"} skipped
                </summary>
                <ul>
                  {skipList.slice(0, 30).map((s, i) => (
                    <li key={`${s.row}-${i}`}>
                      <span className="pf-imp-row">Row {s.row}</span> {s.reason}
                    </li>
                  ))}
                  {skipList.length > 30 && <li>…and {skipList.length - 30} more</li>}
                </ul>
              </details>
            )}
          </div>
        )}

        {phase === "unknown" && (
          <div className="pf-imp">
            <p className="pf-empty">
              We couldn't recognise the columns in {fileName || "this file"}. Pick the broker it came from
              and we'll read it anyway.
            </p>
            <label className="pf-imp-pick">
              <span className="pf-kicker">Broker</span>
              <select className="pf-select" value={forced} onChange={(e) => setForced(e.target.value)}>
                {ADAPTERS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
                <option value="generic">Any other broker (generic CSV)</option>
              </select>
            </label>
          </div>
        )}

        {phase === "error" && (
          <p className="pf-imp-error" role="alert">
            {err}
          </p>
        )}

        <DialogFooter>
          {phase === "preview" ? (
            <>
              <button type="button" className="pf-btn" onClick={reset} disabled={busy}>
                Start over
              </button>
              <button type="button" className="pf-btn primary" onClick={() => void commit()} disabled={busy || !preview?.fresh.length}>
                {busy ? "Importing…" : `Import ${preview?.fresh.length ?? 0} trades`}
              </button>
            </>
          ) : phase === "unknown" ? (
            <>
              <button type="button" className="pf-btn" onClick={downloadTemplate}>
                Download template
              </button>
              <button
                type="button"
                className="pf-btn primary"
                onClick={() => raw && evaluate(mapSheet(raw, adapterById(forced)), fileName, raw)}
              >
                Read as {adapterById(forced).label}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="pf-btn" onClick={() => close(false)}>
                Cancel
              </button>
              <button type="button" className="pf-btn primary" onClick={() => inputRef.current?.click()} disabled={phase === "parsing"}>
                {phase === "error" ? "Choose another file" : "Choose a file"}
              </button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ── How to export from your broker ───────────────────────────────────── */

export function BrokerHelpDialog({
  open,
  onOpenChange,
  onUpload,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onUpload: () => void;
}) {
  const [platform, setPlatform] = useState<Platform>("desktop");
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] pf-dialog">
        <DialogHeader>
          <DialogTitle>How to export from your broker</DialogTitle>
          <DialogDescription>Steps for each broker, then upload the file here.</DialogDescription>
        </DialogHeader>

        <div className="pf-imp-steps-for">
          <span className="pf-kicker">Steps for</span>
          <div className="pf-chips" role="group" aria-label="Platform">
            {(["phone", "desktop"] as Platform[]).map((p) => (
              <button
                key={p}
                type="button"
                className="pf-chip"
                aria-pressed={platform === p}
                onClick={() => setPlatform(p)}
              >
                {p === "phone" ? "Phone app" : "Desktop"}
              </button>
            ))}
          </div>
        </div>

        <div className="pf-imp-brokers">
          {BROKER_GROUPS.map((g) => {
            const list = BROKERS.filter((b) => b.region === g.region);
            if (!list.length) return null;
            return (
              <section key={g.region}>
                <span className="pf-kicker">{g.label}</span>
                {list.map((b) => {
                  const isOpen = expanded === b.id;
                  const steps = b.steps[platform] ?? b.steps.desktop ?? [];
                  const ledger = b.ledger?.[platform] ?? b.ledger?.desktop;
                  return (
                    <div className="pf-broker" key={b.id}>
                      <button
                        type="button"
                        className="pf-broker-head"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded(isOpen ? null : b.id)}
                      >
                        <span className="pf-broker-mark" aria-hidden="true">
                          {b.name.replace(/[^A-Za-z]/g, "").slice(0, 1).toUpperCase()}
                        </span>
                        <span className="pf-broker-id">
                          <b>{b.name}</b>
                          <small>{b.domain}</small>
                        </span>
                        <ChevronDown size={15} aria-hidden="true" className={isOpen ? "pf-caret on" : "pf-caret"} />
                      </button>
                      {isOpen && (
                        <div className="pf-broker-body">
                          <a href={`https://${b.domain}`} target="_blank" rel="noreferrer noopener">
                            {b.domain} <ArrowUpRight size={12} aria-hidden="true" />
                          </a>
                          <div className="pf-steps">
                            <span className="pf-kicker">Trades</span>
                            <ol>
                              {steps.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ol>
                          </div>
                          {ledger && (
                            <div className="pf-steps">
                              <span className="pf-kicker">Funds ledger</span>
                              <ol>
                                {ledger.map((s, i) => (
                                  <li key={i}>{s}</li>
                                ))}
                              </ol>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>

        <DialogFooter>
          <button type="button" className="pf-btn" onClick={() => onOpenChange(false)}>
            Close
          </button>
          <button
            type="button"
            className="pf-btn primary"
            onClick={() => {
              onOpenChange(false);
              onUpload();
            }}
          >
            <Upload size={13} aria-hidden="true" /> Upload a file
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ── Previous uploads ─────────────────────────────────────────────────── */

export function UploadsDialog({
  open,
  onOpenChange,
  data,
  save,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  data: PortfolioData;
  save: (d: PortfolioData) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const list = data.uploads ?? [];

  const remove = async (id: string) => {
    const ref = list.find((u) => u.id === id);
    if (!ref || busy) return;
    const held = data.trades.filter((t) => t.upload === id).length;
    if (!window.confirm(`Remove ${held} trades imported from ${ref.file}? This cannot be undone.`)) return;
    setBusy(true);
    try {
      await save({
        ...data,
        trades: data.trades.filter((t) => t.upload !== id),
        uploads: list.filter((u) => u.id !== id),
      });
      toaster.create({ title: "Import removed", description: `${held} trades from ${ref.file}`, type: "success" });
    } catch (e) {
      toaster.create({ title: "Couldn't remove the import", description: e instanceof Error ? e.message : undefined, type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px] pf-dialog">
        <DialogHeader>
          <DialogTitle>Previous uploads</DialogTitle>
          <DialogDescription>Files imported into this portfolio — remove one with its trades.</DialogDescription>
        </DialogHeader>

        {list.length === 0 ? (
          <p className="pf-empty">
            <History size={14} aria-hidden="true" /> No uploads yet — import a broker export to see it here.
          </p>
        ) : (
          <ul className="pf-uploads">
            {list.map((u) => (
              <li key={u.id}>
                <span className="pf-upload-id">
                  <b>{u.file}</b>
                  <small>
                    {u.broker} · {u.rows} trades · {new Date(u.at).toLocaleDateString("en-GB")}
                  </small>
                </span>
                <button type="button" className="pf-btn" disabled={busy} onClick={() => void remove(u.id)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <button type="button" className="pf-btn" onClick={() => onOpenChange(false)}>
            Close
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

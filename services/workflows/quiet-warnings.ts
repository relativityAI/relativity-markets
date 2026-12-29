/**
 * Silence node:sqlite's ExperimentalWarning — imported FIRST by the CLI
 * (ESM evaluates imports in order, so this patch is installed before any
 * module in the graph loads `node:sqlite`). Everything else passes through.
 */
const orig = process.emitWarning.bind(process);

(process as { emitWarning: (...args: unknown[]) => void }).emitWarning = (
  warning: unknown,
  ...args: unknown[]
): void => {
  const msg =
    typeof warning === "string"
      ? warning
      : warning instanceof Error
        ? warning.message
        : String(warning ?? "");
  if (/SQLite is an experimental feature/i.test(msg)) return;
  orig(warning as never, ...(args as never[]));
};

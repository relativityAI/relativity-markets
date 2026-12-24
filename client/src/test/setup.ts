import "@testing-library/jest-dom/vitest";

// jsdom has no ResizeObserver — the flow diagram observes its container to
// pack nodes into bands, so any suite that renders it would crash on mount.
// Stubbed once, globally; files that declare their own keep working (the
// guard makes theirs a no-op).
if (!globalThis.ResizeObserver) {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

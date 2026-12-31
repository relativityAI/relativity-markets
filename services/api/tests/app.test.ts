/**
 * The composition root's contract.
 *
 * `api/index.ts` used to boot on import (tracing, plugins, timers, listen,
 * gateway, signal handlers), which made its ~89 routes untestable: any import
 * started a server. Now importing it builds `app` and nothing else; boot lives
 * in `main()` and runs only when the file is the process entry point.
 *
 * Timeouts are generous on purpose: a fresh evaluation of this module pulls in
 * the whole API graph (express, multer, the gateway, the harness's light
 * modules), which alone can take 30s+ on a loaded machine.
 */
import { describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";

const HEAVY = 120_000;
const LIGHT = 60_000;

describe("api/index.ts as a composition root", () => {
  it("imports without booting: no signal handlers, app is just the route table", async () => {
    vi.resetModules(); // evaluate api/index.ts from scratch — this is the import under test
    const sigint = process.listenerCount("SIGINT");
    const sigterm = process.listenerCount("SIGTERM");

    const mod = await import("../index.js");

    expect(mod.app).toBeDefined();
    expect(typeof mod.app.listen).toBe("function");
    // main() exists for the entry point, but importing must not run it —
    // boot is what registers these two.
    expect(typeof mod.main).toBe("function");
    expect(process.listenerCount("SIGINT")).toBe(sigint);
    expect(process.listenerCount("SIGTERM")).toBe(sigterm);
  }, HEAVY);

  it("answers a route through the exported app", async () => {
    const { app } = await import("../index.js");

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/tool-catalog`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { name: string }[];
      expect(Array.isArray(body)).toBe(true);
      expect(body.length).toBeGreaterThan(0);
      expect(typeof body[0].name).toBe("string");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, LIGHT);

  it("answers an escaped error with a JSON 500", async () => {
    const { apiErrorHandler } = await import("../index.js");
    const next = vi.fn();
    const req: any = { method: "GET", originalUrl: "/boom", _reqId: "deadbeef" };
    const res: any = { headersSent: false, status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);

    apiErrorHandler(new Error("boom"), req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal server error", request_id: "deadbeef" });
    expect(next).not.toHaveBeenCalled();
  }, LIGHT);
});

import { describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { attachHub, publish } from "../hub.js";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const open = (ws: WebSocket) =>
  new Promise<void>((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });

const closed = (ws: WebSocket) =>
  new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));

async function startHub() {
  const server: Server = createServer();
  // token "u1"/"u2" → that user; anything else → rejected.
  attachHub(server, async (token) =>
    token === "u1" || token === "u2" ? { id: token, email: `${token}@t` } : null,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `ws://127.0.0.1:${port}/gateway` };
}

describe("gateway hub", () => {
  it("handshakes with hello-ok, pushes only the subscriber's events with a seq", async () => {
    const { server, url } = await startHub();
    try {
      const ws = new WebSocket(`${url}?token=u1`);
      const frames: any[] = [];
      ws.on("message", (d) => frames.push(JSON.parse(String(d))));
      await open(ws);
      await tick();

      expect(frames[0]).toMatchObject({ type: "hello-ok", seq: expect.any(Number) });

      publish("cron", "u2", { job_id: "other" }); // different user — must not arrive
      publish("agent", "u1", { run_id: "r1", event: "started" });
      await tick();

      expect(frames).toHaveLength(2);
      expect(frames[1]).toMatchObject({
        type: "event",
        event: "agent",
        seq: frames[0].seq + 1,
        payload: { run_id: "r1", event: "started" },
      });
      ws.close();
      await tick();
    } finally {
      server.close();
    }
  });

  it("rejects an unauthorized upgrade with close code 4401", async () => {
    const { server, url } = await startHub();
    try {
      const ws = new WebSocket(`${url}?token=nope`);
      // The upgrade completes before the async auth resolves — the client
      // opens, then gets closed. Wait for the close, not the open.
      expect(await closed(ws)).toBe(4401);
    } finally {
      server.close();
    }
  });
});

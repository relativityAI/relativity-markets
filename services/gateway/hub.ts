/**
 * Gateway event hub — OpenClaw's server-push plane, on the app's own HTTP
 * server (same port, path /gateway). Phase 1 is push-only: clients subscribe
 * and receive seq-numbered events; CRUD stays on REST. Events are never
 * replayed (OpenClaw's invariant) — a client that sees a seq gap refreshes
 * over REST.
 *
 * Auth rides `?token=` (browsers can't set headers on a WS upgrade); the
 * resolver is injected so this module never pulls in config/jose.
 */

import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { laneSize } from "./lanes.js";

export interface HubUser {
  id: string;
  email: string;
}

type Sub = { ws: WebSocket; userId: string };

const subs = new Set<Sub>();
/** Per-user event counter — each client's stream is gap-free (a global seq
 *  would show phantom gaps whenever another user's events interleave). */
const seqs = new Map<string, number>();

/** Mount the hub on an existing HTTP server. Non-matching upgrade paths are
 *  left alone (the `ws` server only claims `/gateway`). */
export function attachHub(
  server: Server,
  resolveUser: (token: string | null) => Promise<HubUser | null>,
): void {
  const wss = new WebSocketServer({ server, path: "/gateway" });
  wss.on("connection", (ws, req) => {
    const token = new URL(req.url || "/", "http://x").searchParams.get("token");
    void resolveUser(token).then((user) => {
      if (!user) {
        ws.close(4401, "unauthorized");
        return;
      }
      const sub: Sub = { ws, userId: user.id };
      subs.add(sub);
      ws.on("close", () => subs.delete(sub));
      ws.on("error", () => subs.delete(sub));
      ws.send(
        JSON.stringify({
          type: "hello-ok",
          seq: seqs.get(user.id) ?? 0,
          lanes: { main: laneSize("main"), cron: laneSize("cron") },
        }),
      );
    });
  });
}

/** Seq-numbered push to every connection of `userId`. No replay: dropped or
 *  missed frames are the client's cue to refresh (hello-ok carries the seq). */
export function publish(
  event: "agent" | "cron",
  userId: string,
  payload: Record<string, unknown>,
): void {
  if (!subs.size) return; // nobody connected — skip the JSON entirely
  const seq = (seqs.get(userId) ?? 0) + 1;
  seqs.set(userId, seq);
  const frame = JSON.stringify({ type: "event", event, seq, payload });
  for (const sub of subs) {
    if (sub.userId !== userId) continue;
    if (sub.ws.readyState === WebSocket.OPEN) sub.ws.send(frame);
  }
}

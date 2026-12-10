/**
 * The gateway kernel: event hub + scheduler, mounted on the app's own HTTP
 * server. One process, one port — the OpenClaw shape, with REST kept for CRUD
 * (phase 1: WS is push-only).
 */

import type { Server } from "node:http";
import { attachHub, type HubUser } from "./hub.js";
import { startCronService } from "./scheduler.js";

export function createGateway(
  server: Server,
  resolveUser: (token: string | null) => Promise<HubUser | null>,
): void {
  attachHub(server, resolveUser);
  startCronService();
}

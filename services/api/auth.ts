import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { config } from "./config.js";
import { ensureUserSettings } from "./provision.js";
import { recordActivity } from "../db/settings.js";
import { log } from "../shared/log.js";

export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthedRequest extends Request {
  user: AuthUser;
}

const PROJECT_URL = config.supabaseProjectUrl.replace(/\/+$/, "");

const DEFAULT_USER: AuthUser = { id: config.localUser.id, email: config.localUser.email };

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let issuer = "";

function ensureJwks() {
  if (!PROJECT_URL) return null;
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${PROJECT_URL}/auth/v1/.well-known/jwks.json`));
    issuer = `${PROJECT_URL}/auth/v1`;
  }
  return jwks;
}

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(/\s+/);
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  return token;
}

function extractUser(payload: JWTPayload): AuthUser | null {
  const id = payload.sub;
  if (!id) return null;
  return {
    id,
    email: typeof payload.email === "string" ? payload.email : "",
  };
}

/** Shared JWT check — requireAuth's supabase branch and the WS hub both use
 *  it (null = missing/unverifiable/not configured). */
async function verifyToken(token: string): Promise<AuthUser | null> {
  const keyset = ensureJwks();
  if (!keyset) return null;
  try {
    const { payload } = await jwtVerify(token, keyset, {
      issuer,
      audience: "authenticated",
    });
    return extractUser(payload);
  } catch {
    return null;
  }
}

/** Gateway WS handshake auth: the same rules as requireAuth, over `?token=`
 *  (browsers cannot set headers on a WebSocket upgrade). Local mode: the
 *  default user, always — same loopback-first UX as the REST API. */
export async function resolveUserFromToken(token: string | null): Promise<AuthUser | null> {
  if (config.authMode !== "supabase") return DEFAULT_USER;
  return token ? verifyToken(token) : null;
}

/**
 * Express middleware that resolves the request's user. Two modes:
 *  - local (default): no sign-in — every request is the single default user.
 *  - supabase: verifies the Supabase access token (JWT) via the project's
 *    public JWKS endpoint; no secret is stored server-side.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (config.authMode !== "supabase") {
    (req as AuthedRequest).user = DEFAULT_USER;
    ensureUserSettings(DEFAULT_USER.id).catch((e) =>
      log.error("[auth]", `ensureUserSettings failed for ${DEFAULT_USER.id}: ${e.message}`),
    );
    void recordActivity(DEFAULT_USER.id, req.method, req.originalUrl || req.url);
    next();
    return;
  }

  const token = bearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Missing Authorization: Bearer token" });
    return;
  }

  if (!ensureJwks()) {
    res.status(503).json({
      error: "Auth is not configured. Set SUPABASE_PROJECT_URL on the API server.",
    });
    return;
  }

  const user = await verifyToken(token);
  if (!user) {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }
  (req as AuthedRequest).user = user;
  ensureUserSettings(user.id).catch((e) =>
    log.error("[auth]", `ensureUserSettings failed for ${user.id}: ${e.message}`),
  );
  // Every authenticated hit is user activity — local Postgres, best-effort.
  void recordActivity(user.id, req.method, req.originalUrl || req.url);
  next();
}
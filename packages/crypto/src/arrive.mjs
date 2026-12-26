// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** One-time arrive tokens (SHP v0.2 security, section 8). All state is in memory and bounded. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fromBase64url, isObject } from "./encoding.mjs";
import { CryptoError } from "./errors.mjs";

const WINDOW_MS = 10 * 60_000;
export const hashSecret = (secret) => `sha256:${createHash("sha256").update(fromBase64url(secret, 32)).digest("hex")}`;
const no = (status, error) => ({ ok: false, status, error });

export function createArriveStore({ ttlMs = 5000, sessionQuota = 3, clientQuota = 300, capacity = 100_000, now = Date.now } = {}) {
  const tokens = new Map(), nonces = new Map(), sessions = new Map(), clients = new Map();
  const sweep = () => {
    const t = now();
    for (const [k, v] of tokens) if (v.expiresAt + 60_000 < t) tokens.delete(k);
    for (const [k, v] of nonces) if (v < t) nonces.delete(k);
    for (const m of [sessions, clients]) for (const [k, v] of m) if (v.start + WINDOW_MS < t) m.delete(k);
  };
  /** Session ids are chosen by the visitor, so only the per-client count keeps one visitor from filling the store. */
  const counter = (map, key, t) => {
    let c = map.get(key);
    if (!c || t - c.start > WINDOW_MS) map.set(key, (c = { start: t, count: 0 }));
    return c;
  };
  const full = () => Math.max(tokens.size, nonces.size, sessions.size, clients.size) >= capacity;
  return {
    sweep,
    issue(world, body, client = "") {
      if (!isObject(body)) return no(400, "E_BAD_REQUEST");
      const { sessionId, nonce, proofHash } = body;
      if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(sessionId)) return no(400, "E_BAD_SESSION");
      if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return no(400, "E_BAD_NONCE");
      if (typeof proofHash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(proofHash)) return no(400, "E_BAD_PROOF");
      if (nonces.has(nonce)) return no(409, "E_NONCE_REPLAY");
      if (full()) { sweep(); if (full()) return no(503, "E_BUSY"); }
      const t = now();
      const visitor = counter(clients, client, t);
      if (visitor.count >= clientQuota) return no(429, "E_RATE_LIMITED");
      const session = counter(sessions, sessionId, t);
      if (session.count >= sessionQuota) return no(429, "E_SESSION_QUOTA");
      session.count += 1;
      visitor.count += 1;
      nonces.set(nonce, t + WINDOW_MS);
      const token = randomBytes(32).toString("base64url"), expiresAt = t + ttlMs;
      tokens.set(token, { world, sessionId, proofHash: Buffer.from(proofHash), expiresAt, used: false });
      return { ok: true, status: 200, token, expiresAt, world, sessionId };
    },
    /** Synchronous, so two requests cannot both pass. A wrong secret does not use up the token. */
    consume(body) {
      if (!isObject(body) || typeof body.token !== "string" || typeof body.secret !== "string") return no(400, "E_BAD_REQUEST");
      const record = tokens.get(body.token);
      if (!record) return no(404, "E_TOKEN_UNKNOWN");
      let given;
      try { given = Buffer.from(hashSecret(body.secret)); } catch (err) { if (err instanceof CryptoError) return no(400, "E_BAD_PROOF"); throw err; }
      if (!timingSafeEqual(given, record.proofHash)) return no(403, "E_TOKEN_PROOF");
      if (record.used) return no(409, "E_TOKEN_REPLAY");
      if (now() > record.expiresAt) return no(410, "E_TOKEN_EXPIRED");
      record.used = true;
      return { ok: true, status: 200, world: record.world, sessionId: record.sessionId };
    },
  };
}

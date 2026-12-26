// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * P0 mock session used by the conformance suite.
 * It models the SHP traversal contract (not a network stack); P0-2 wires the
 * same assertions to the real runtime.
 */

import { createArriveStore } from "@choroweave/crypto/node";
import { isWritable } from "./manifest.mjs";

export const MiB = 1024 * 1024;

export function createMockSession(opts = {}) {
  const cfg = {
    target: "ok", // ok | 404 | timeout | signature-invalid | version-unsupported
    handoff: "cross-instance",
    tokenTtl: 1000,
    roomFull: false,
    privateWorld: false,
    unsigned: false,
    carryAvatar: true,
    gestureRequired: true,
    maxPrefetchBytes: 8 * MiB,
    ...opts,
  };
  let clock = 0;
  // The node's own token store, not a model of it.
  const arrivals = createArriveStore({ ttlMs: cfg.tokenTtl, now: () => clock });
  const written = [];
  let prefetched = 0;

  return {
    cfg,
    issueToken(body, now = 0) {
      clock = now;
      return arrivals.issue("https://check.example/w.json", body);
    },
    traverse({ gesture = true } = {}) {
      if (cfg.gestureRequired && !gesture) return { status: "error", code: "E_GESTURE_REQUIRED" };
      if (cfg.target === "404") return { status: "error", code: "E_TARGET_NOT_FOUND" };
      if (cfg.target === "timeout") return { status: "error", code: "E_TARGET_TIMEOUT" };
      if (cfg.target === "signature-invalid") return { status: "error", code: "E_SIGNATURE_INVALID" };
      if (cfg.target === "version-unsupported") return { status: "error", code: "E_VERSION_UNSUPPORTED" };
      if (cfg.privateWorld) return { status: "error", code: "E_NOT_FOUND" }; // indistinguishable from 404
      if (cfg.roomFull) return { status: "fallback", mode: "single-player", stages: ["discover", "capability", "confirm", "local-session"] };
      const stages = ["discover", "capability", "confirm", "join", "swap"];
      return { status: "ok", stages, handoff: cfg.handoff, elapsedMs: cfg.handoff === "new-session" ? 4800 : 1360 };
    },
    consumeToken(body, now = 0) {
      clock = now;
      return arrivals.consume(body);
    },
    writePointer(pointer, whitelist, nodeIndex) {
      if (!isWritable(pointer, whitelist, nodeIndex)) return { ok: false, code: "E_NOT_WRITABLE" };
      written.push(pointer);
      return { ok: true };
    },
    prefetch(bytes) {
      if (prefetched + bytes > cfg.maxPrefetchBytes) {
        return { ok: false, code: "E_PREFETCH_BUDGET", accepted: cfg.maxPrefetchBytes - prefetched };
      }
      prefetched += bytes;
      return { ok: true, accepted: bytes };
    },
    get prefetched() {
      return prefetched;
    },
    get written() {
      return written.slice();
    },
    carry(kind) {
      if (cfg.unsigned) return { ok: false, code: "E_UNVERIFIED_NO_CARRY" };
      if (kind === "avatar" && !cfg.carryAvatar) return { ok: false, code: "E_CARRY_DENIED" };
      return { ok: true };
    },
  };
}

/** Portal cycle detector used by WC-SHP-022. */
export function cycleGuard(visitLimitWarn = 3, visitLimitBlock = 8) {
  const visits = new Map();
  return function visit(worldId) {
    const n = (visits.get(worldId) || 0) + 1;
    visits.set(worldId, n);
    if (n >= visitLimitBlock) return { ok: false, code: "E_PORTAL_CYCLE_BLOCK" };
    if (n >= visitLimitWarn) return { ok: true, warning: "E_PORTAL_CYCLE_WARN" };
    return { ok: true };
  };
}

#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * One-click P0 two-node launcher (test-only TLS fixture).
 * Creates the fixture if needed, builds the live client with its trust anchors,
 * starts Alice + Hana and serves the client from Alice.
 *
 *   pnpm p0:up
 *
 * Stop with Ctrl-C. For automated verification use `P0_LIVE=1 pnpm test:e2e`.
 */
import { join } from "node:path";
import { ORIGINS, TLS, buildLiveClient, startNode, stopAll, waitHealth } from "./lib/live.mjs";

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => stopAll().then(() => process.exit(0)));
console.log("p0: building the live client…");
const client = await buildLiveClient();

console.log("p0: starting Alice (8443) + Hana (8444)…");
for (const p of [startNode("alice", 8443, ["--client-dist", client]), startNode("hana", 8444)]) { p.stdout.pipe(process.stdout); p.stderr.pipe(process.stderr); }
const up = await Promise.all(["alice", "hana"].map((n) => waitHealth(ORIGINS[n], n)));
if (!up.every(Boolean)) { console.error(`p0: nodes failed to start (alice=${up[0]}, hana=${up[1]})`); await stopAll(); process.exit(1); }

console.log(`
P0 nodes are up (test-only TLS fixture).

  Client (Alice origin):  https://alice.example:8443/
  Node A descriptor:      https://alice.example:8443/.well-known/weave-node.json
  Node B descriptor:      https://hana.example:8444/.well-known/weave-node.json
  Trust anchors:          ${join(TLS, "trust.json")} (compiled into the client)

Browsers must resolve alice.example / hana.example to 127.0.0.1 and trust (or pin) the
fixture certificates; Chrome 131+ is needed for the hybrid TLS group and a browser with native
ML-DSA for verification. Automated runs do this for you:

  P0_LIVE=1 pnpm test:e2e
  node scripts/live-conformance.mjs
  node scripts/node-hardening.mjs

Press Ctrl-C to stop.
`);

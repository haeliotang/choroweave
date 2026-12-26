#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * LIVE hardening: rate limit, room-full, private world, quota, hostile requests,
 * key rotation, recovery and downgrade attempts against real node processes.
 *
 *   node scripts/node-hardening.mjs [--json-out FILE]
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { GROUP, TLS, anchorOf, arrive, ca, createReport, openNode, openWorld, request, sleep, startNode, stopAll, stopNode, waitHealth, worldUrl } from "./lib/live.mjs";
import { DESCRIPTOR_PATH, IDENTITY_PATH } from "../packages/crypto/src/index.mjs";
import { stateFor } from "./tls-fixture.mjs";
import { readdirSync } from "node:fs";

const t = createReport("live-hardening");
const at = (name, port) => `https://${name}.example:${port}`;
const HANA = worldUrl("hana"), ALICE = worldUrl("alice");
const work = mkdtempSync(join(tmpdir(), "chw-hardening-"));

async function withNode(name, port, args, env, action) {
  const p = startNode(name, port, args, env);
  try {
    if (!(await waitHealth(at(name, port), name))) throw new Error(`node on ${port} did not start: ${p.log}`);
    await action(at(name, port), p);
  } finally { await stopNode(p); }
}
/** Send bytes that an HTTP library would refuse to send. */
const rawRequest = (port, text) => new Promise((resolve) => {
  let out = "";
  const s = tlsConnect({ host: "127.0.0.1", port, servername: "alice.example", ca, minVersion: "TLSv1.3", ecdhCurve: GROUP, timeout: 3000 }, () => s.end(text));
  s.on("data", (d) => { out += d; });
  for (const e of ["close", "timeout", "error"]) s.on(e, () => { s.destroy(); resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(out)?.[1] ?? 0)); });
});

const cases = [
  () => withNode("alice", 9543, [], { P0_RATE_LIMIT: "2" }, async (o) => {
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await arrive(o, ALICE, `sess-rate-${i}`, `nonce-rate-${String(i).padStart(6, "0")}`)).status);
    t.add("LIVE-11 rate limit", codes.join() === "200,200,429,429", `codes=${codes}`);
    const spoofed = await request(o, "/arrive", { method: "POST", body: {}, headers: { "x-forwarded-for": "203.0.113.9" } });
    t.add("LIVE-11b forwarded header", spoofed.status === 429, "X-Forwarded-For is ignored without --trusted-proxy");
  }),
  () => withNode("alice", 9549, ["--trusted-proxy", "127.0.0.1"], { P0_RATE_LIMIT: "1" }, async (o) => {
    const from = (ip) => request(o, "/arrive", { method: "POST", body: {}, headers: { "x-forwarded-for": ip } }).then((r) => r.status);
    const codes = [await from("203.0.113.1"), await from("203.0.113.2"), await from("198.51.100.7, 203.0.113.1")];
    t.add("LIVE-11c clients behind a proxy", codes.join() === "404,404,429", `separate buckets; a forged first entry does not help (${codes})`);
    const six = [await from("2001:db8::1"), await from("2001:db8::2:3"), await from("2001:db8:0:1::1"), await from("::1"), await from("2001:db8:0:0:9:9:9:9")];
    t.add("LIVE-11d IPv6 /64", six.join() === "404,429,404,404,429", `one /64 is one client in every spelling (${six})`);
    const forms = [await from("192.0.2.1:4000"), await from("192.0.2.1:4001"), await from("::ffff:192.0.2.2"), await from("192.0.2.2"), await from("[2001:db8:7::1]:443"), await from("2001:db8:7::2")];
    t.add("LIVE-11e address spellings", forms.join() === "404,429,404,429,404,429", `ports, brackets and mapped addresses do not make new clients (${forms})`);
  }),
  () => withNode("hana", 9544, ["--room-full"], {}, async (o) => {
    const r = await arrive(o, HANA, "sess-full-01", "nonce-full-000001");
    t.add("LIVE-12 room full", r.status === 409 && r.json.error === "E_ROOM_FULL", `status=${r.status} code=${r.json?.error}`);
  }),
  () => withNode("hana", 9545, ["--private"], {}, async (o) => {
    const r = await arrive(o, HANA, "sess-priv-01", "nonce-priv-000001"), unknown = await arrive(o, `${HANA}x`, "sess-priv-02", "nonce-priv-000002");
    t.add("LIVE-13 private world", r.status === 404 && r.json.error === "E_NOT_FOUND" && r.text === unknown.text, `status=${r.status} code=${r.json?.error}`);
    const { descriptor } = await openNode(o, "hana"), path = new URL(HANA).pathname, nothing = await request(o, "/worlds/none/world.json");
    const same = await Promise.all([path, path.replace("world.json", "scene/world.glb")].map((p) => request(o, p)));
    t.add("LIVE-13b private world leaks nothing", descriptor.worlds.length === 0 && !JSON.stringify(descriptor).includes("rivate") && same.every((s) => s.status === 404 && s.text === nothing.text), "manifest, scene and descriptor look like an unknown world");
  }),
  () => withNode("hana", 9547, [], { P0_SESSION_QUOTA: "1" }, async (o) => {
    const q1 = await arrive(o, HANA, "sess-quota-01", "nonce-quota-000001"), q2 = await arrive(o, HANA, "sess-quota-01", "nonce-quota-000002");
    t.add("LIVE-14 session quota", q1.status === 200 && q2.status === 429 && q2.json.error === "E_SESSION_QUOTA", `first=${q1.status} second=${q2.status}`);
  }),
  () => withNode("alice", 9551, [], { P0_RATE_LIMIT: "1000" }, async (o, p) => {
    const line = (path) => `GET ${path} HTTP/1.1\r\nHost: alice.example\r\nConnection: close\r\n\r\n`;
    const paths = ["//", "http://[", "/%", "/%2e%2e/%2e%2e/etc/passwd", "/worlds/pixel-rooftop/../../package.json", "/worlds/pixel-rooftop/%2e%2e/node.key.json", "/worlds/pixel-rooftop/scene/", "/__proto__", "*"];
    const codes = [];
    for (const path of paths) codes.push(await rawRequest(9551, line(path)));
    t.add("LIVE-21 hostile paths", codes.every((c) => c === 404) && p.exitCode === null, `codes=${codes}; process alive`);
    const post = (raw, type = "application/json") => request(o, "/arrive", { method: "POST", raw, headers: { "content-type": type } }).then((r) => r.status);
    const bodies = [await post("null"), await post("[]"), await post("{"), await post('{"targetWorld":["x"]}'), await post(JSON.stringify({ targetWorld: ALICE, sessionId: ["session-1"], nonce: { length: 20 } })), await post("x".repeat(5000)), await post("{}", "text/plain")];
    t.add("LIVE-22 hostile bodies", bodies.join() === "404,404,400,404,400,413,415" && (await waitHealth(o, "alice", 3)), `codes=${bodies}`);
    const method = await request(o, DESCRIPTOR_PATH, { method: "DELETE" });
    t.add("LIVE-23 methods", method.status === 405, `DELETE -> ${method.status}`);
  }),
  async () => {
    const dist = join(work, "dist"), size = 8 << 20;
    mkdirSync(dist); writeFileSync(join(dist, "index.html"), "x"); writeFileSync(join(dist, "big.bin"), Buffer.alloc(size, 1));
    await withNode("alice", 9554, ["--client-dist", dist], { P0_STALL_MS: "4000" }, async (o, p) => {
      const memory = () => Number(execFileSync("ps", ["-o", "rss=", "-p", String(p.pid)], { encoding: "utf8" })) / 1024;
      const before = memory();
      // Clients that ask for a large file and never read it.
      const stalled = await Promise.all(Array.from({ length: 70 }, () => new Promise((resolve) => {
        const s = tlsConnect({ host: "127.0.0.1", port: 9554, servername: "alice.example", ca, minVersion: "TLSv1.3", ecdhCurve: GROUP }, () => { s.pause(); s.write("GET /big.bin HTTP/1.1\r\nHost: alice.example\r\n\r\n"); resolve({ s, open: true }); });
        s.on("error", () => resolve({ s, open: false }));
      })));
      const accepted = stalled.filter((c) => c.open).length;
      await sleep(1000);
      const grown = memory() - before;
      t.add("LIVE-26 clients that do not read", grown < 150, `${accepted} times 8 MiB requested, node grew by ${Math.round(grown)} MiB`);
      t.add("LIVE-26b connections per client", accepted === 64, `${accepted} of 70 accepted`);
      let freed = false;
      for (let i = 0; i < 40 && !freed; i++) { await sleep(500); freed = (await request(o, "/healthz", { timeout: 1500 })).status === 200; }
      t.add("LIVE-26c stalled connections end", freed, "the node closes them and serves this client again");
      for (const { s } of stalled) s.destroy();
    });
  },
  // Identity changes run on a copy of the fixture so that other suites keep their state.
  async () => {
    const dir = join(work, "tls");
    cpSync(TLS, dir, { recursive: true, verbatimSymlinks: true });
    const env = { P0_TLS_DIR: dir }, state = stateFor("hana", dir), shipped = anchorOf("hana"), recoveryDir = join(dir, "recovery");
    let old, rotatedPin, oldLog;
    await withNode("hana", 9546, [], env, async (o) => {
      old = await openNode(o, "hana");
      oldLog = (await request(o, IDENTITY_PATH)).bytes;
    });
    cpSync(dir, join(work, "stolen"), { recursive: true, verbatimSymlinks: true }); // everything the operator had before the change
    await state.rotate();
    await withNode("hana", 9546, [], env, async (o) => {
      const node = await openNode(o, "hana", { pin: shipped });
      rotatedPin = node.identity.pin;
      const retired = old.identity.keys.map((k) => k.kid);
      t.add("LIVE-15 key rotation", node.identity.change === "extended" && node.identity.id === old.identity.id && !node.identity.keys.some((k) => retired.includes(k.kid)), `same identity, all keys replaced, original anchor still valid (seq ${rotatedPin.seq})`);
      t.add("LIVE-15b worlds after rotation", (await openWorld(o, "hana", node)).id === HANA, "world signed by the new author key");
      const { verifyDescriptor, POLICY } = await import("../packages/crypto/src/index.mjs"), { provider } = await import("./lib/live.mjs");
      await t.refuses("LIVE-15c retired node key", ["E_KEY_UNKNOWN"], () => verifyDescriptor(provider, POLICY, old.bytes, { origin: "https://hana.example:8444", identity: node.identity, now: Date.now() }), "fresh descriptor signed by the retired key");
    });
    // The thief replays the complete old state, still with valid certificates and keys.
    await withNode("hana", 9552, [], { P0_TLS_DIR: join(work, "stolen") }, async (o) => {
      await t.refuses("LIVE-24 rollback", "E_PIN_CONFLICT", () => openNode(o, "hana", { pin: rotatedPin }), "old log and descriptor against an advanced pin");
      const stale = await openNode(o, "hana", { pin: shipped });
      t.add("LIVE-24b documented limit", stale.identity.pin.seq === shipped.seq && oldLog.length > 0, "a client that never saw the rotation accepts the old state until its anchor expires");
    });
    // The thief also rotates with the stolen admin key; the owner recovers offline.
    const thief = stateFor("hana", join(work, "stolen")), stolenPin = (await thief.rotate()).pin;
    const recoveryPath = join(recoveryDir, readdirSync(recoveryDir).find((f) => f.startsWith("hana-")));
    await state.recover({ recoveryPath, nextRecoveryPath: join(recoveryDir, "hana-next.key.json"), keep: 1 });
    await withNode("hana", 9546, [], env, async (o) => {
      const node = await openNode(o, "hana", { pin: stolenPin });
      t.add("LIVE-25 recovery after theft", node.identity.change === "recovered" && node.identity.pin.generation === 1 && node.identity.id === old.identity.id, "a client on the thief's branch returns to the owner");
      t.add("LIVE-25b worlds after recovery", (await openWorld(o, "hana", node)).id === HANA, "world signed again");
      const later = node.identity.pin;
      await withNode("hana", 9552, [], { P0_TLS_DIR: join(work, "stolen") }, (s) => t.refuses("LIVE-25c thief after recovery", "E_PIN_CONFLICT", () => openNode(s, "hana", { pin: later }), "stolen admin and node keys are dead"));
    });
  },
];
try {
  // Independent nodes on their own ports; a few at a time.
  const queue = [...cases];
  await Promise.all(Array.from({ length: 3 }, async () => { for (let c; (c = queue.shift());) await c().catch((err) => t.add("LIVE-HARDENING-FATAL", false, err.stack)); }));
} finally {
  await stopAll();
  rmSync(work, { recursive: true, force: true });
}
t.results.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
await t.finish("HARDENING");

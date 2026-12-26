// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/** Shared harness for the live suites: fixture, node processes and strict HTTPS requests. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, createServer as createTcpServer } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { randomBytes } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DESCRIPTOR_PATH, IDENTITY_PATH, POLICY, toBase64url, verifyDescriptor, verifyIdentity, verifyWorld } from "../../packages/crypto/src/index.mjs";
import { createNodeProvider, hashSecret } from "../../packages/crypto/src/node.mjs";
import { DIR as TLS, ORIGINS, WORLDS, ensureFixture } from "../tls-fixture.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
export { TLS, ORIGINS };
export const GROUP = POLICY.tls.groups.join(":");
export const worldUrl = (name) => `${ORIGINS[name]}/worlds/${WORLDS[name]}/world.json`;
export const provider = createNodeProvider();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const lookup = (host, opts, cb) => (opts?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4));

const { anchors } = await ensureFixture();
export const anchorOf = (name) => anchors.find((a) => a.id.includes(`:${name}.`));
export const ca = readFileSync(join(TLS, "ca.crt"));

/** Resolves with {status: 0, error} on a transport failure. `path` is sent exactly as given. */
export function request(origin, path, { method = "GET", body, raw, headers = {}, timeout = 4000, tls = {} } = {}) {
  const { hostname, port } = new URL(origin), payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  return new Promise((resolve) => {
    const r = httpsRequest({ hostname, port, path, method, lookup, ca, servername: hostname, timeout, agent: false, minVersion: "TLSv1.3", ecdhCurve: GROUP, ...tls, headers: { ...(payload === undefined ? {} : { "content-type": "application/json" }), ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("error", (e) => resolve({ status: 0, error: e.code }));
      res.on("end", () => {
        const bytes = new Uint8Array(Buffer.concat(chunks)), text = Buffer.from(bytes).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, bytes, text, json });
      });
    });
    r.on("timeout", () => { r.destroy(); resolve({ status: 0, error: "timeout" }); });
    r.on("error", (e) => resolve({ status: 0, error: e.code || e.message }));
    r.end(payload);
  });
}

const procs = new Set();
process.on("exit", () => { for (const p of procs) p.kill("SIGKILL"); }); // also after a crash of the suite
export function startNode(name, port, args = [], env = {}) {
  const p = spawn(process.execPath, [join(ROOT, "scripts/serve-node.mjs"), "--name", name, "--port", String(port), ...args], { cwd: ROOT, env: { ...process.env, P0_TLS_DIR: TLS, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  p.log = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { p.log += d; });
  procs.add(p);
  p.once("exit", () => procs.delete(p));
  return p;
}
export async function stopNode(p) {
  if (p.exitCode !== null || p.signalCode !== null) return;
  const gone = new Promise((r) => p.once("exit", r));
  p.kill("SIGTERM");
  await Promise.race([gone, sleep(3000).then(() => p.kill("SIGKILL"))]);
  await gone;
}
export const stopAll = () => Promise.all([...procs].map(stopNode));
export async function waitHealth(origin, name, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const r = await request(origin, "/healthz", { timeout: 1000 });
    if (r.status === 200 && r.json?.name === name) return true;
    await sleep(100);
  }
  return false;
}

/** The checks a client makes before it trusts a node, against a given pin. */
export async function openNode(at, name, { pin = anchorOf(name), now = Date.now() } = {}) {
  const { expires, ...rest } = pin;
  const [log, doc] = await Promise.all([request(at, IDENTITY_PATH), request(at, DESCRIPTOR_PATH)]);
  const identity = await verifyIdentity(provider, POLICY, log.bytes, { pin: rest, now });
  return { identity, descriptor: await verifyDescriptor(provider, POLICY, doc.bytes, { origin: ORIGINS[name], identity, now }), bytes: doc.bytes };
}
export async function openWorld(at, name, node) {
  const url = worldUrl(name), res = await request(at, new URL(url).pathname);
  return verifyWorld(provider, POLICY, res.bytes, { url, descriptor: node.descriptor, issuer: node.identity.id, identity: node.identity, now: Date.now() });
}

export const newSecret = () => toBase64url(randomBytes(32));
export const arrive = (at, targetWorld, sessionId, nonce, secret = newSecret()) =>
  request(at, "/arrive", { method: "POST", body: { targetWorld, sessionId, nonce, proofHash: hashSecret(secret) } }).then((r) => ({ ...r, secret }));

/** Handshake with explicit client options. Returns {ok, protocol, cipher, group}; `group` is read from the ServerHello on the wire. */
export async function handshake(host, port, options = {}) {
  let seen = Buffer.alloc(0);
  const tap = createTcpServer((c) => {
    const s = netConnect(port, "127.0.0.1");
    s.on("data", (d) => { if (seen.length < 4096) seen = Buffer.concat([seen, d]); c.write(d); });
    c.on("data", (d) => s.write(d));
    for (const [a, b] of [[c, s], [s, c]]) { a.on("error", () => b.destroy()); a.on("close", () => b.destroy()); }
  });
  await new Promise((r) => tap.listen(0, "127.0.0.1", r));
  const result = await new Promise((resolve) => {
    const socket = tlsConnect({ host: "127.0.0.1", port: tap.address().port, servername: host, ca, timeout: 3000, ...options }, () => {
      resolve({ ok: true, protocol: socket.getProtocol(), cipher: socket.getCipher().name });
      socket.destroy();
    });
    socket.on("timeout", () => { resolve({ ok: false, error: "timeout" }); socket.destroy(); });
    socket.on("error", (e) => resolve({ ok: false, error: e.code || e.message }));
  });
  tap.close();
  return { ...result, group: serverGroup(seen) };
}

const GROUPS = { 0x11ec: "X25519MLKEM768", 0x001d: "x25519", 0x0017: "secp256r1" };
/** key_share group of a TLS 1.3 ServerHello (RFC 9846), or null. */
export function serverGroup(b) {
  if (b.length < 48 || b[0] !== 22 || b[5] !== 2) return null;
  let at = 5 + 4 + 2 + 32;
  at += 1 + b[at] + 2 + 1; // session id, cipher suite, compression
  const end = at + 2 + b.readUInt16BE(at);
  for (at += 2; at + 4 <= end && at + 6 <= b.length; at += 4 + b.readUInt16BE(at + 2)) {
    if (b.readUInt16BE(at) === 51) { const id = b.readUInt16BE(at + 4); return GROUPS[id] ?? `0x${id.toString(16)}`; }
  }
  return null;
}

export function createReport(suite) {
  const results = [];
  return {
    results,
    add(id, ok, detail) { results.push({ id, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${detail}`); },
    /** Expect a rejection with one of these codes. */
    async refuses(id, codes, action, detail) {
      let got = "accepted";
      try { await action(); } catch (err) { got = err.code ?? err.message; }
      this.add(id, [codes].flat().includes(got), `${detail} (${got})`);
    },
    async finish(label) {
      const { writeFileSync } = await import("node:fs");
      const i = process.argv.indexOf("--json-out");
      if (i >= 0) writeFileSync(process.argv[i + 1], JSON.stringify({ suite, generatedAt: new Date().toISOString(), node: process.version, openssl: process.versions.openssl, results }, null, 2));
      const passed = results.filter((r) => r.ok).length;
      console.log(`\n${label} RESULT: ${passed === results.length ? "PASS" : "FAIL"} (${passed}/${results.length})`);
      process.exitCode = passed === results.length ? 0 : 1;
    },
  };
}

/** Build the live client for this fixture's trust file into apps/playground/dist-live. */
export async function buildLiveClient() {
  const { execFileSync } = await import("node:child_process");
  execFileSync("pnpm", ["--silent", "--filter", "@choroweave/playground", "build"], { cwd: ROOT, env: { ...process.env, CHOROWEAVE_TRUST_FILE: join(TLS, "trust.json") }, stdio: ["ignore", "ignore", "inherit"] });
  return "apps/playground/dist-live";
}
/** Chrome's allow list for the two fixture certificates. Host name checks are therefore proven in live-conformance, not here. */
export async function spkiPins() {
  const { X509Certificate, createHash } = await import("node:crypto");
  return Object.keys(ORIGINS).map((n) => createHash("sha256").update(new X509Certificate(readFileSync(join(TLS, `${n}.crt`))).publicKey.export({ type: "spki", format: "der" })).digest("base64")).join(",");
}

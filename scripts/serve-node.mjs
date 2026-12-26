#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * SHP v0.2 node: signed descriptor, identity log, signed static worlds, one-time arrive tokens.
 *
 *   node scripts/serve-node.mjs --name alice --port 8443 --client-dist apps/playground/dist-live
 *   node scripts/serve-node.mjs --state /srv/choroweave/server --cert fullchain.pem --key key.pem --passphrase-file /run/secrets/node
 *
 * The process loads only the node signing key and public files, reads them once
 * and never touches the file system for a request. Restart it after a rotation.
 */
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { POLICY, VERSION, canonicalBytes, DESCRIPTOR_PATH, IDENTITY_PATH, digest, originForDid, signDocument } from "../packages/crypto/src/index.mjs";
import { createArriveStore, createNodeProvider, loadServerSnapshot } from "../packages/crypto/src/node.mjs";
import { checkRuntime } from "./lib/runtime.mjs";

checkRuntime();
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TLS = process.env.P0_TLS_DIR || join(ROOT, ".p0-tls");
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const integer = (text, name, min, max) => {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
};
const NAME = arg("name", "alice");
if (!/^[a-z][a-z0-9-]{0,31}$/.test(NAME)) throw new Error("--name must be a simple lowercase name");
const TOKEN_TTL_MS = integer(process.env.P0_TOKEN_TTL_MS ?? 5000, "P0_TOKEN_TTL_MS", 100, 60_000);
const RATE_LIMIT = integer(process.env.P0_RATE_LIMIT ?? 60, "P0_RATE_LIMIT", 1, 100_000); // POST requests per 10 s and client
const SESSION_QUOTA = integer(process.env.P0_SESSION_QUOTA ?? 3, "P0_SESSION_QUOTA", 1, 100); // tokens per session and 10 min
const STALL_MS = integer(process.env.P0_STALL_MS ?? 30_000, "P0_STALL_MS", 100, 600_000); // a connection without progress is closed
const MAX_CONNECTIONS_PER_CLIENT = 64; // browsers use about 6
const TRUSTED_PROXY = arg("trusted-proxy", null); // its last X-Forwarded-For entry names the client
const HOST = arg("host", "127.0.0.1");
const ROOM_FULL = args.includes("--room-full");
const PRIVATE = args.includes("--private");
const REPO_URL = process.env.CHOROWEAVE_SOURCE_URL || "https://github.com/haeliotang/choroweave";
const SOURCE_COMMIT = process.env.CHOROWEAVE_COMMIT || (() => { try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } })();
const SOURCE_URL = process.env.CHOROWEAVE_SOURCE_URL || `${REPO_URL}${SOURCE_COMMIT ? `/tree/${SOURCE_COMMIT}` : ""}`;

const provider = createNodeProvider();
const passphraseFile = arg("passphrase-file", null);
const { id, identity, identityBytes, key, worlds } = await loadServerSnapshot(arg("state", join(TLS, "identity", NAME, "current", "server")), {
  provider, policy: POLICY, passphrase: passphraseFile ? readFileSync(passphraseFile, "utf8").trim() : null,
});
const ORIGIN = originForDid(id);
const PORT = integer(arg("port", new URL(ORIGIN).port || 443), "--port", 1, 65535);
const listed = PRIVATE ? [] : await Promise.all(worlds.map(async (w) => ({ url: w.manifest.id, title: w.manifest.title, digest: await digest(provider, "SHA-384", w.bytes) })));

// ------------------------------------------------------------------ static files, all in memory

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".glb": "model/gltf-binary", ".png": "image/png", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".map": "application/json" };
// A trusted client is the root of content verification, so nothing else may run in it.
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https: data: blob:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const files = new Map();
const addFile = (path, bytes, headers = {}) => files.set(path, { bytes, headers: { "Content-Type": MIME[extname(path)] ?? "application/octet-stream", ...headers } });
const CLIENT = arg("client-dist", null);
if (CLIENT) {
  const base = resolve(ROOT, CLIENT);
  if (!existsSync(join(base, "index.html"))) throw new Error(`no client build in ${base}`);
  for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name), path = `/${relative(base, file).split(sep).join("/")}`;
    addFile(path, readFileSync(file), extname(file) === ".html" ? { "Content-Security-Policy": CSP } : {});
  }
  files.set("/", files.get("/index.html"));
}
for (const path of files.keys()) if (path.startsWith("/worlds/")) files.delete(path); // only signed worlds below /worlds/
if (!PRIVATE) for (const w of worlds) {
  const base = new URL(w.manifest.id).pathname.replace(/world\.json$/, "");
  addFile(`${base}world.json`, w.bytes);
  addFile(base + w.manifest.entry.scene, w.scene);
}
addFile(IDENTITY_PATH, identityBytes);

let current = null;
async function descriptor() {
  const now = Date.now();
  if (!current || current.renewAt <= now) {
    const { generation, seq, head } = identity.pin;
    const document = {
      type: "node-descriptor", schemaVersion: VERSION, protocol: { name: "SHP", versions: [VERSION] }, node: { id, origin: ORIGIN },
      identity: { generation, seq, head }, capabilities: { arrive: true, maxPlayers: 20, roomFull: ROOM_FULL }, worlds: listed,
    };
    const bytes = canonicalBytes(await signDocument(provider, POLICY, { document, type: "node-descriptor", issuer: id, key, created: now, expires: now + 15 * 60_000 }));
    current = { bytes, renewAt: now + 5 * 60_000 };
  }
  return current.bytes;
}
await descriptor(); // fail at start, not at the first request

// ------------------------------------------------------------------ requests

const arrivals = createArriveStore({ ttlMs: TOKEN_TTL_MS, sessionQuota: SESSION_QUOTA });
const RATE_WINDOW_MS = 10_000, MAX_CLIENTS = 10_000, buckets = new Map();
setInterval(() => { arrivals.sweep(); const t = Date.now(); for (const [k, b] of buckets) if (t - b.start > RATE_WINDOW_MS) buckets.delete(k); }, 30_000).unref();

/** Proxies write addresses as ip, ip:port, [ip] or [ip]:port. Returns "" for anything else. */
function plainAddress(text) {
  const ip = text.trim().replace(/^\[(.+)\](?::\d+)?$/, "$1").replace(/^([\d.]+):\d+$/, "$1").replace(/^::ffff:(?=[\d.]+$)/i, "");
  return isIP(ip) ? ip : "";
}
const peerOf = (socket) => plainAddress(socket.remoteAddress ?? "");
function clientOf(req) {
  let ip = peerOf(req.socket);
  if (TRUSTED_PROXY && ip === TRUSTED_PROXY) ip = plainAddress(String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)) || ip;
  return groupOf(ip);
}
function groupOf(ip) {
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::").map((part) => (part ? part.split(":") : [])); // "::" stands for the missing zero groups
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return groups.slice(0, 4).join(":"); // one IPv6 subscriber owns a /64
}
function rateLimited(req) {
  const client = clientOf(req), now = Date.now();
  let b = buckets.get(client);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    if (!b && buckets.size >= MAX_CLIENTS) return true;
    buckets.set(client, (b = { start: now, count: 0 }));
  }
  return ++b.count > RATE_LIMIT;
}

// Responses carry no credentials or cookies, so any origin may read them.
const COMMON = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "content-type", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", Link: `<${SOURCE_URL}>; rel="source"` };
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...COMMON, ...headers, ...(body ? { "Content-Length": body.length } : {}) });
  res.end(body);
}
/** In small pieces, so that a client that does not read holds one piece and not the file. */
function sendFile(req, res, { bytes, headers }) {
  res.writeHead(200, { ...COMMON, ...headers, "Content-Length": bytes.length });
  if (req.method === "HEAD") return res.end();
  const pieces = function* () { for (let at = 0; at < bytes.length; at += 65536) yield bytes.subarray(at, at + 65536); };
  return Readable.from(pieces(), { objectMode: true, highWaterMark: 1 }).pipe(res);
}
const sendJson = (res, status, value) => send(res, status, Buffer.from(JSON.stringify(value)), { "Content-Type": "application/json" });
const notFound = (res) => sendJson(res, 404, { error: "E_NOT_FOUND" });
const httpError = (status, code) => Object.assign(new Error(code), { status });

async function readJson(req, limit = 4096) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) throw httpError(415, "E_CONTENT_TYPE");
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw httpError(413, "E_TOO_LARGE"); chunks.push(c); }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { throw httpError(400, "E_BAD_REQUEST"); }
}

async function handle(req, res) {
  const path = (req.url ?? "").split("?", 1)[0]; // compared as is: no decoding, no normalisation
  if (req.method === "OPTIONS") return send(res, 204);
  if (req.method === "POST" && (path === "/arrive" || path === "/arrive/consume")) {
    if (rateLimited(req)) return sendJson(res, 429, { error: "E_RATE_LIMITED", retryAfterSec: 10 });
    const body = await readJson(req);
    if (path === "/arrive") {
      // Unknown and private worlds get the same answer.
      if (typeof body?.targetWorld !== "string" || !listed.some((w) => w.url === body.targetWorld)) return notFound(res);
      if (ROOM_FULL) return sendJson(res, 409, { error: "E_ROOM_FULL" });
    }
    const { ok, status, ...rest } = path === "/arrive" ? arrivals.issue(body.targetWorld, body, clientOf(req)) : arrivals.consume(body);
    return sendJson(res, status, ok ? { ...rest, node: ORIGIN } : rest);
  }
  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "E_METHOD" });
  if (path === "/healthz") return sendJson(res, 200, { ok: true, name: NAME, origin: ORIGIN });
  if (path === "/source") return sendJson(res, 200, { name: "choroweave", license: "AGPL-3.0-or-later", repository: REPO_URL, source: SOURCE_URL, commit: SOURCE_COMMIT || null });
  if (path === DESCRIPTOR_PATH) return send(res, 200, Buffer.from(await descriptor()), { "Content-Type": "application/json" });
  const file = files.get(path);
  return file ? sendFile(req, res, file) : notFound(res);
}

const server = createServer(
  {
    key: readFileSync(arg("key", join(TLS, `${NAME}.key`))),
    cert: readFileSync(arg("cert", join(TLS, `${NAME}.crt`))),
    // An explicit list with one hybrid group: a client without it fails the handshake.
    minVersion: POLICY.tls.minVersion,
    ecdhCurve: POLICY.tls.groups.join(":"),
    headersTimeout: 10_000,
    requestTimeout: 15_000,
    handshakeTimeout: 10_000,
  },
  (req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) console.error(`[p0-node ${NAME}] ${err.stack}`);
      if (res.headersSent) return res.destroy();
      return sendJson(res, err.status ?? 500, { error: err.status ? err.message : "E_INTERNAL" });
    });
  },
);
server.maxConnections = 2000;
server.timeout = STALL_MS; // no byte moved in either direction, also while a client does not read a response
const open = new Map();
server.on("connection", (socket) => {
  const peer = peerOf(socket), client = groupOf(peer), count = (open.get(client) ?? 0) + 1;
  if (count > MAX_CONNECTIONS_PER_CLIENT && peer !== TRUSTED_PROXY) return socket.destroy();
  open.set(client, count);
  return socket.once("close", () => { const left = open.get(client) - 1; if (left) open.set(client, left); else open.delete(client); });
});
server.listen(PORT, HOST, () => {
  console.log(`[p0-node ${NAME}] ${ORIGIN} on ${HOST}:${PORT}; generation ${identity.pin.generation} seq ${identity.pin.seq}; ${POLICY.tls.minVersion} ${POLICY.tls.groups}; policy ${POLICY.version}`);
  console.log(`[p0-node ${NAME}] token ttl ${TOKEN_TTL_MS}ms; rate ${RATE_LIMIT}/10s; quota ${SESSION_QUOTA}/session; roomFull=${ROOM_FULL} private=${PRIVATE}; pid ${process.pid}`);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { server.close(() => process.exit(0)); server.closeIdleConnections(); setTimeout(() => server.closeAllConnections(), 5000); });

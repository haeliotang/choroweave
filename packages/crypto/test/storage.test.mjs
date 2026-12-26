// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes } from "../src/index.mjs";
import { createArriveStore, generateKey, hashSecret, openKey, readKeyFile, sealKey, withLock, writeKeyFile } from "../src/node.mjs";
import { clone, policy, provider } from "./helpers.mjs";

const TMP = mkdtempSync(join(tmpdir(), "chw-crypto-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const ID = "did:web:alice.example%3A8443", PASS = "correct horse battery";
const scene = new Uint8Array(readFileSync(new URL("../../../worlds/pixel-rooftop/scene/world.glb", import.meta.url)));
const manifest = {
  schemaVersion: "0.2", protocol: { name: "SHP", version: "0.2" }, id: "https://alice.example:8443/worlds/pixel-rooftop/world.json", title: "T", author: { name: "Alice" },
  entry: { scene: "scene/world.glb", format: "gltf-2.0" }, portals: [{ id: "p", target: { url: "https://hana.example:8444/worlds/neon-alley/world.json", issuer: "did:web:hana.example%3A8444" } }],
};
const worlds = [{ name: "pixel-rooftop", manifest, scene }];

test("sealed keys: round trip, wrong passphrase, every edited field", async () => {
  const key = await generateKey(provider, policy, "node");
  const bytes = await sealKey(provider, policy, "did:web:real.org", key, PASS);
  const open = (b, over) => openKey(provider, policy, b, { id: "did:web:real.org", purpose: "node", passphrase: PASS, ...over });
  assert.deepEqual((await open(bytes)).secret, key.secret);
  assert.ok(!Buffer.from(bytes).includes(Buffer.from(key.secret).toString("base64url")));
  await assert.rejects(open(bytes, { passphrase: `${PASS}x` }), { code: "E_KEYSTORE_AUTH" });
  await assert.rejects(open(bytes, { passphrase: null }), { code: "E_PASSPHRASE" });
  await assert.rejects(open(bytes, { purpose: "author" }), { code: "E_PURPOSE" });
  const e = JSON.parse(Buffer.from(bytes));
  const edits = [
    ["E_PURPOSE", (x) => { x.purpose = "identity-admin"; }], ["E_KEYSTORE_AUTH", (x) => { x.created = "2020-01-01T00:00:00Z"; }],
    ["E_KEYSTORE", (x) => { x.protection.kdf.memoryKiB = 8; }], ["E_KEYSTORE", (x) => { x.protection.kdf.memoryKiB = 2 ** 31; }], ["E_KEYSTORE", (x) => { x.protection.kdf.passes = 1; }],
    ["E_KEYSTORE", (x) => { x.protection.aead = "none"; }], ["E_PLAINTEXT_KEY", (x) => { x.protection = { name: "none-test-only" }; }],
    ["E_KEYSTORE_AUTH", (x) => { x.secret = `${x.secret[0] === "A" ? "B" : "A"}${x.secret.slice(1)}`; }], ["E_VERSION_UNSUPPORTED", (x) => { x.keystore = 2; }],
  ];
  for (const [code, edit] of edits) { const x = clone(e); edit(x); await assert.rejects(open(canonicalBytes(x)), { code }, String(edit)); }
});

test("a key without passphrase is refused outside test identities", async () => {
  const key = await generateKey(provider, policy, "node");
  for (const id of ["did:web:real.org", "did:web:example.org", "did:web:notexample", "did:web:x.example.com"]) await assert.rejects(sealKey(provider, policy, id, key, null), { code: "E_PLAINTEXT_KEY" }, id);
});

test("key files: mode 0600, symlinks and loose permissions refused", async () => {
  const path = join(TMP, "k.json"), key = await generateKey(provider, policy, "node"), opts = { id: ID, purpose: "node" };
  await writeKeyFile(path, provider, policy, ID, key, null);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  symlinkSync(path, join(TMP, "link.json"));
  await assert.rejects(readKeyFile(join(TMP, "link.json"), provider, policy, opts), { code: "ELOOP" });
  chmodSync(path, 0o644);
  await assert.rejects(readKeyFile(path, provider, policy, opts), { code: "E_KEYSTORE_PERMISSIONS" });
});

test("concurrent changes: one wins, the other is told", async () => {
  const dir = join(TMP, "lock");
  let release;
  const held = withLock(dir, () => new Promise((r) => { release = r; }));
  await assert.rejects(withLock(dir, async () => {}), { code: "E_LOCKED" });
  release(); await held;
  await withLock(dir, async () => {});
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, ".lock"), "999999999");
  await withLock(dir, async () => {});
  // Several processes find the same dead lock at once: never two inside.
  const worker = `import { withLock } from ${JSON.stringify(new URL("../src/files.mjs", import.meta.url).href)}; import { appendFileSync, writeFileSync } from "node:fs";
    const [base, start] = process.argv.slice(1);
    while (Date.now() < Number(start));
    for (let i = 0; i < 30; i++) { const d = base + i; await withLock(d, async () => { appendFileSync(d + ".log", "+"); await new Promise((r) => setTimeout(r, 3)); appendFileSync(d + ".log", "-"); }).catch((e) => { if (e.code !== "E_LOCKED") throw e; }); }`;
  for (let i = 0; i < 30; i++) { mkdirSync(join(TMP, `race${i}`)); writeFileSync(join(TMP, `race${i}`, ".lock"), "999999999"); }
  const codes = await Promise.all(Array.from({ length: 4 }, () => new Promise((r) => spawn(process.execPath, ["--input-type=module", "-e", worker, join(TMP, "race"), String(Date.now() + 700)], { stdio: "inherit" }).once("exit", r))));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  for (let i = 0; i < 30; i++) assert.match(readFileSync(join(TMP, `race${i}.log`), "utf8"), /^(\+-)+$/);
});

test("arrive tokens: secret, single use, expiry, replay, bounds and type confusion", () => {
  let t = 0;
  const s = createArriveStore({ ttlMs: 100, now: () => t, capacity: 5, sessionQuota: 2 });
  const secret = Buffer.alloc(32, 7).toString("base64url"), wrong = Buffer.alloc(32, 8).toString("base64url");
  const req = (n, session = `session-${n}`) => ({ sessionId: session, nonce: `nonce-000000000${n}`, proofHash: hashSecret(secret) });
  const a = s.issue("w", req(1));
  assert.equal(s.consume({ token: a.token, secret: wrong }).error, "E_TOKEN_PROOF");
  assert.deepEqual(s.consume({ token: a.token, secret }), { ok: true, status: 200, world: "w", sessionId: "session-1" });
  assert.equal(s.consume({ token: a.token, secret }).error, "E_TOKEN_REPLAY");
  assert.equal(s.issue("w", req(1)).error, "E_NONCE_REPLAY");
  const b = s.issue("w", req(2)); t = 101;
  assert.equal(s.consume({ token: b.token, secret }).error, "E_TOKEN_EXPIRED");
  assert.ok(s.issue("w", req(3, "session-q")).ok && s.issue("w", req(4, "session-q")).ok);
  assert.equal(s.issue("w", req(5, "session-q")).error, "E_SESSION_QUOTA");
  assert.ok(s.issue("w", req(6)).ok);
  assert.equal(s.issue("w", req(7)).error, "E_BUSY");
  const shared = createArriveStore({ clientQuota: 2, now: () => 0 });
  assert.deepEqual([1, 2, 3].map((n) => shared.issue("w", req(n), "a").status), [200, 200, 429], "new session ids do not help one client");
  assert.equal(shared.issue("w", req(4), "b").status, 200);
  for (const bad of [null, [], "x", 1, {}, { ...req(8), sessionId: ["session-8"] }, { ...req(8), nonce: ["nonce-0000000008"] }, { ...req(8), proofHash: undefined }]) assert.equal(s.issue("w", bad).status, 400);
  for (const bad of [null, {}, { token: ["x"], secret }, { token: a.token }, { token: a.token, secret: "short" }]) assert.equal(s.consume(bad).status, 400);
});

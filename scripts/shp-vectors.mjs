#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Test vectors for SHP v0.2 and the signed example world.
 *
 *   node scripts/shp-vectors.mjs            check the committed files with the JavaScript implementation
 *   node scripts/shp-vectors.mjs --write    create new ones (new throwaway keys; private keys are discarded)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  POLICY, appendEntry, canonicalBytes, canonicalize, digest, encodeLog, fromBase64url, inspectIdentity, keyId, originForDid, parseCanonical, parseTimestamp, signDocument, signedDigest, toUtf8, verifyDocument, verifyIdentity,
} from "../packages/crypto/src/index.mjs";
import { createNodeProvider, generateKey, publicRecord } from "../packages/crypto/src/node.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = join(ROOT, "fixtures/shp-0.2/vectors.json"), EXAMPLE = join(ROOT, "examples/pixel-rooftop");
const provider = createNodeProvider(), policy = POLICY;
const text = (bytes) => new TextDecoder().decode(bytes);
const codeOf = (promise) => promise.then(() => "ok", (e) => e.code ?? "crash");

const accepts = (f) => { try { f(); return true; } catch { return false; } };
const CHECKS = { did: originForDid, timestamp: parseTimestamp, base64url32: (t) => fromBase64url(t, 32) };

const makeKeys = () => Promise.all(["identity-admin", "node", "author"].map((p) => generateKey(provider, policy, p)));
async function start(id, now) {
  const [recovery, keys] = await Promise.all([generateKey(provider, policy, "recovery"), makeKeys()]);
  const log = await appendEntry(provider, policy, { id, type: "inception", keys: keys.map(publicRecord), recovery, signer: keys[0], now });
  return { id, log, keys, recovery };
}
async function next(from, type, signer, now, keys) {
  keys ??= await makeKeys();
  const recovery = type === "recovery" ? await generateKey(provider, policy, "recovery") : from.recovery;
  const log = await appendEntry(provider, policy, { id: from.id, log: from.log, type, keys: keys.map(publicRecord), recovery, signer, now });
  return { ...from, log, keys, recovery };
}

async function write() {
  const NOW = Date.parse("2026-12-26T00:00:00Z"), now = "2026-12-26T00:00:00Z", id = "did:web:alice.example";
  const pinOf = async (s) => (await inspectIdentity(provider, policy, encodeLog(s.log), id, NOW)).pin;
  const s0 = await start(id, NOW), s1 = await next(s0, "rotation", s0.keys[0], NOW), thief = await next(s1, "rotation", s1.keys[0], NOW);
  const recovered = await next(s1, "recovery", s1.recovery, NOW), after = await next(recovered, "rotation", recovered.keys[0], NOW);
  const stranger = await start(id, NOW), forged = await next(stranger, "recovery", stranger.recovery, NOW);
  const wrongSigner = await next(s1, "rotation", stranger.keys[0], NOW);
  const returning = await next(s1, "rotation", s1.keys[0], NOW, [s1.keys[0], s0.keys[1], s1.keys[2]]);
  const [p0, p1, pThief, pAfter] = await Promise.all([s0, s1, thief, after].map(pinOf));
  const edit = (s, change) => { const log = structuredClone(s.log); change(log); return canonicalize(log); };
  const flip = (v) => v.slice(0, -2) + (v.at(-2) === "A" ? "Q" : "A") + v.at(-1);

  const identity = [];
  const addLog = async (name, pin, log) => {
    const got = await verifyIdentity(provider, policy, toUtf8(log), { pin, now: NOW }).then((r) => ({ pin: r.pin }), (e) => ({ error: e.code }));
    identity.push({ name, pin, now, log, expect: got });
  };
  await addLog("unchanged log", p0, canonicalize(s0.log));
  await addLog("extension by one rotation", p0, canonicalize(s1.log));
  await addLog("extension across a recovery", p0, canonicalize(after.log));
  await addLog("recovery from a thief's branch", pThief, canonicalize(after.log));
  await addLog("pin after the recovery", pAfter, canonicalize(after.log));
  await addLog("rollback to a shorter log", p1, canonicalize(s0.log));
  await addLog("thief's branch after the recovery", pAfter, canonicalize(thief.log));
  await addLog("forged inception with its own recovery", p0, canonicalize(forged.log));
  await addLog("rotation signed by a stranger", p1, canonicalize(wrongSigner.log));
  await addLog("retired key returns", p1, canonicalize(returning.log));
  await addLog("modified signature after the pin", p0, edit(s1, (l) => { l.entries[1].proof.value = flip(l.entries[1].proof.value); }));
  await addLog("modified signature before the pin", p1, edit(s1, (l) => { l.entries[0].proof.value = flip(l.entries[0].proof.value); }));
  await addLog("modified recovery signature", p1, edit(recovered, (l) => { l.entries[2].proof.value = flip(l.entries[2].proof.value); }));
  await addLog("purpose changed", p0, edit(s1, (l) => { l.entries[1].keys[1].purpose = "identity-admin"; }));
  await addLog("unknown member", p0, edit(s0, (l) => { l.entries[0].note = "x"; }));
  await addLog("not canonical", p0, `${canonicalize(s0.log)}\n`);
  // Entries that a correct tool never writes, signed with the right key so that only the rule under test fails.
  const illegal = async (from, type, signer, edit) => {
    const before = from.log.entries.at(-1);
    const document = { type, id, generation: before.generation + (type === "recovery" ? 1 : 0), seq: before.seq + 1, prev: await signedDigest(provider, before), keys: structuredClone(before.keys), recovery: structuredClone(before.recovery) };
    edit(document);
    return { ...from, log: { ...from.log, entries: [...from.log.entries, await signDocument(provider, policy, { document, type: "identity-entry", issuer: id, key: signer, created: NOW })] } };
  };
  const fresh = (await makeKeys()).map(publicRecord), future = { alg: "FUTURE-SUITE", pub: "A".repeat(64), purpose: "node" };
  future.kid = await keyId(provider, future);
  const half = (a, b) => Buffer.concat([Buffer.from(a.pub, "base64url").subarray(0, 1952), Buffer.from(b.pub, "base64url").subarray(1952)]).toString("base64url");
  const mixed = { alg: fresh[1].alg, pub: half(s0.keys[1], fresh[1]), purpose: "node" };
  mixed.kid = await keyId(provider, mixed);
  const other = { alg: stranger.recovery.alg, pub: stranger.recovery.pub }, admin = s0.keys[0];
  for (const [name, type, signer, change] of [
    ["key of an unknown suite is ignored", "rotation", admin, (d) => { d.keys.push(future); }],
    ["overlap: old and new keys listed together", "rotation", admin, (d) => { d.keys.push(...fresh); }],
    ["rotation changes the recovery key", "rotation", admin, (d) => { d.keys = fresh; d.recovery = other; }],
    ["rotation without an admin key", "rotation", admin, (d) => { d.keys = fresh.slice(1); }],
    ["rotation raises the generation", "rotation", admin, (d) => { d.keys = fresh; d.generation = 1; }],
    ["rotation signed by the node key", "rotation", { ...s0.keys[1], purpose: "identity-admin" }, (d) => { d.keys = fresh; }],
    ["key listed twice", "rotation", admin, (d) => { d.keys.push(d.keys[1]); }],
    ["half of a key reused in another", "rotation", admin, (d) => { d.keys = [fresh[0], mixed, fresh[2]]; }],
    ["key id does not match", "rotation", admin, (d) => { d.keys = structuredClone(fresh); d.keys[1].kid = fresh[2].kid; }],
    ["entry for another identity", "rotation", admin, (d) => { d.id = "did:web:bob.example"; }],
    ["recovery keeps an old key", "recovery", s0.recovery, (d) => { d.keys = [fresh[0], fresh[1], publicRecord(s0.keys[2])]; d.recovery = other; }],
    ["recovery reuses the recovery key", "recovery", s0.recovery, (d) => { d.keys = fresh; }],
    ["recovery signed by the admin key", "recovery", admin, (d) => { d.keys = fresh; d.recovery = other; }],
  ]) await addLog(name, p0, canonicalize((await illegal(s0, type, signer, change)).log));
  await addLog("wrong signer named before the pin", { ...p1, seq: 2, head: await signedDigest(provider, wrongSigner.log.entries[2]) }, canonicalize(wrongSigner.log));
  await addLog("another identity", { ...p0, id: "did:web:bob.example" }, canonicalize(s0.log));

  const keys = s1.keys.map(publicRecord), documents = [];
  const base = { type: "node-descriptor", schemaVersion: "0.2", note: "\u20ac \u05d3\u05bc \ud83d\ude00", n: [0.1, 1e-7, 123456789012] };
  const signed = await signDocument(provider, policy, { document: base, type: "node-descriptor", issuer: id, key: s1.keys[1], created: NOW, expires: NOW + 600_000 });
  const manifest = await signDocument(provider, policy, { document: { schemaVersion: "0.2" }, type: "world-manifest", issuer: id, key: s1.keys[2], created: NOW });
  const addDoc = async (name, document, over = {}) => {
    const c = { name, type: "node-descriptor", issuer: id, now, keys, document, ...over };
    documents.push({ ...c, expect: await codeOf(verifyDocument(provider, policy, toUtf8(c.document), { type: c.type, issuer: c.issuer, keys: c.keys, now: parseTimestamp(c.now) })) });
  };
  const change = (doc, f) => { const d = structuredClone(doc); f(d); return canonicalize(d); };
  await addDoc("valid descriptor", canonicalize(signed));
  await addDoc("valid manifest", canonicalize(manifest), { type: "world-manifest" });
  await addDoc("manifest presented as descriptor", canonicalize(manifest));
  await addDoc("last valid second", canonicalize(signed), { now: "2026-12-26T00:09:59Z" });
  await addDoc("expired", canonicalize(signed), { now: "2026-12-26T00:10:00Z" });
  await addDoc("created too far in the future", canonicalize(signed), { now: "2026-12-25T23:57:59Z" });
  await addDoc("unexpected issuer", canonicalize(signed), { issuer: "did:web:bob.example" });
  await addDoc("key not in the current set", canonicalize(signed), { keys: s0.keys.map(publicRecord) });
  await addDoc("changed content", change(signed, (d) => { d.n[0] = 0.2; }));
  await addDoc("changed proof time", change(signed, (d) => { d.proof.created = "2026-12-25T23:59:59Z"; }));
  await addDoc("proof removed", change(signed, (d) => { delete d.proof; }));
  await addDoc("algorithm named in the proof", change(signed, (d) => { d.proof.alg = "none"; }));
  const bytes = Buffer.from(signed.proof.value, "base64url");
  for (const [name, at] of [["ML-DSA component broken", 100], ["Ed25519 component broken", 3320]]) { const b = Buffer.from(bytes); b[at] ^= 1; await addDoc(name, change(signed, (d) => { d.proof.value = b.toString("base64url"); })); }
  await addDoc("only the ML-DSA component", change(signed, (d) => { d.proof.value = bytes.subarray(0, 3309).toString("base64url"); }));

  const canonical = [];
  for (const [name, t] of Object.entries({
    "sorted by UTF-16 code unit": '{"\\r":5,"1":4,"\u20ac":3,"\ud83d\ude00":1,"\ufb33":2}', "sorted by code point": '{"\\r":5,"1":4,"\u20ac":3,"\ufb33":2,"\ud83d\ude00":1}',
    "number forms": "[333333333.3333333,1e+30,4.5,0.002,1e-27,-1]", "whitespace": '{"a": 1}', "duplicate member": '{"a":1,"a":1}', "minus zero": "[-0]", "1.0": "[1.0]", "1E2": "[1E2]", "largest safe integer": "[9007199254740991]", "integer beyond 2^53-1": "[9007199254740992]", "overflow": "[1e400]",
    "needless escape": '["\\u0041"]', "control character escape": '["\\u001f\\n"]', "lone surrogate": '["\\ud800"]', "slash": '["/"]', "reserved name": '{"__proto__":1}', "byte order mark": "\ufeff{}", "depth 64": `${"[".repeat(64)}0${"]".repeat(64)}`, "depth 64, empty": "[".repeat(64) + "]".repeat(64), "depth 65, empty": "[".repeat(65) + "]".repeat(65), "depth 65": `${"[".repeat(65)}0${"]".repeat(65)}`,
  })) { let ok = true; try { parseCanonical(toUtf8(t), 65536); } catch { ok = false; } canonical.push({ name, utf8: Buffer.from(toUtf8(t)).toString("base64"), ok }); }

  const texts = {
    did: ["did:web:alice.example", "did:web:alice.example%3A8443", "did:web:xn--4ca.example", "did:web:Alice.example", "did:web:alice.example.", "did:web:alice", "did:web:alice.example%3a8443", "did:web:alice.example%3A443", "did:web:alice.example%3A08443", "did:web:alice.example%3A65536", "did:web:alice.example:8443", "did:web:alice.example:path", "did:web:127.0.0.1", "did:web:1.0x7f", "did:web:-a.example", "did:web:a..example", "did:web:a_b.example", "did:web:", "did:key:alice.example"],
    timestamp: ["2026-12-26T00:00:00Z", "2024-02-29T23:59:59Z", "2026-02-29T00:00:00Z", "2100-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-01-01T24:00:00Z", "2026-12-31T23:59:60Z", "2026-12-26T00:00:00.000Z", "2026-12-26T00:00:00+00:00", "2026-12-26t00:00:00z", "2026-12-26 00:00:00Z"],
    base64url32: [`${"A".repeat(42)}A`, `${"_".repeat(42)}8`, `${"A".repeat(42)}B`, `${"A".repeat(43)}=`, "A".repeat(42), "A".repeat(44), `${"A".repeat(41)}+A`, `${"A".repeat(42)}\n`],
  };
  const encodings = Object.fromEntries(Object.entries(texts).map(([group, list]) => [group, list.map((t) => ({ text: t, ok: accepts(() => CHECKS[group](t)) }))]));

  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, `${JSON.stringify({
    description: "SHP 0.2 test vectors (docs/en/09-shp-v0.2-security.md). Throwaway keys; private keys were discarded. `log` and `document` are the exact UTF-8 text received. An error name is informative; an implementation must reject, but may use its own names.",
    canonical, ...encodings, keyId: s1.keys.slice(0, 1).map(({ alg, pub, kid }) => ({ alg, pub, kid })), entryDigest: { entry: s0.log.entries[0], digest: p0.head }, identity, documents,
  }, null, 1)}\n`);

  // The example world, signed by a throwaway owner. Its scene is a placeholder, so only the manifest is signed.
  const owner = await start("did:web:alice.example", NOW), source = JSON.parse(readFileSync(join(EXAMPLE, "world.json"), "utf8"));
  mkdirSync(join(EXAMPLE, "signed"), { recursive: true });
  writeFileSync(join(EXAMPLE, "signed/world.json"), canonicalBytes(await signDocument(provider, policy, { document: source, type: "world-manifest", issuer: owner.id, key: owner.keys[2], created: NOW })));
  writeFileSync(join(EXAMPLE, "signed/weave-identity.json"), encodeLog(owner.log));
  writeFileSync(join(EXAMPLE, "signed/pin.json"), canonicalize(await pinOf(owner)));
}

export async function check() {
  const v = JSON.parse(readFileSync(FILE, "utf8")), bad = [];
  const expect = (what, got, want) => { if (canonicalize(got) !== canonicalize(want)) bad.push(`${what}: got ${canonicalize(got)}, expected ${canonicalize(want)}`); };
  for (const c of v.canonical) { let ok = true; try { parseCanonical(new Uint8Array(Buffer.from(c.utf8, "base64")), 65536); } catch { ok = false; } expect(`canonical/${c.name}`, ok, c.ok); }
  for (const group of Object.keys(CHECKS)) for (const c of v[group]) expect(`${group}/${c.text}`, accepts(() => CHECKS[group](c.text)), c.ok);
  for (const k of v.keyId) expect("keyId", await keyId(provider, k), k.kid);
  const { proof: { value, ...proof }, ...rest } = v.entryDigest.entry;
  expect("entryDigest", await digest(provider, "SHA-384", canonicalBytes({ ...rest, proof })), v.entryDigest.digest);
  for (const c of v.identity) expect(`identity/${c.name}`, await verifyIdentity(provider, policy, toUtf8(c.log), { pin: c.pin, now: parseTimestamp(c.now) }).then((r) => ({ pin: r.pin }), (e) => ({ error: e.code })), c.expect);
  for (const c of v.documents) expect(`document/${c.name}`, await codeOf(verifyDocument(provider, policy, toUtf8(c.document), { type: c.type, issuer: c.issuer, keys: c.keys, now: parseTimestamp(c.now) })), c.expect);

  const read = (n) => new Uint8Array(readFileSync(join(EXAMPLE, "signed", n)));
  const owner = await verifyIdentity(provider, policy, read("weave-identity.json"), { pin: JSON.parse(text(read("pin.json"))) });
  const { proof: _, ...world } = await verifyDocument(provider, policy, read("world.json"), { type: "world-manifest", issuer: owner.id, keys: owner.keys });
  expect("example source", world, JSON.parse(readFileSync(join(EXAMPLE, "world.json"), "utf8")));
  return { total: v.canonical.length + Object.keys(CHECKS).reduce((n, g) => n + v[g].length, 0) + v.keyId.length + 1 + v.identity.length + v.documents.length + 1, bad, identity: v.identity, documents: v.documents };
}

if (process.argv.includes("--write")) await write();
const { total, bad, identity, documents } = await check();
if (process.argv.includes("--write")) for (const c of [...identity, ...documents]) console.log(`${c.name}: ${typeof c.expect === "string" ? c.expect : c.expect.error ?? `ok seq ${c.expect.pin.seq}`}`);
for (const b of bad) console.error(`FAIL  ${b}`);
console.log(`VECTORS RESULT: ${bad.length ? "FAIL" : "PASS"} (${total - bad.length}/${total})`);
process.exit(bad.length ? 1 : 0);

// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { canonicalBytes, didForOrigin, digest, isWorldUrl, originForDid, signDocument, verifyDescriptor, verifyWorld } from "../src/index.mjs";
import { NOW, clone, newIdentity, policy, provider } from "./helpers.mjs";

test("world URLs: only canonical public https names", () => {
  for (const ok of ["https://hana.example/worlds/neon-alley/world.json", "https://10.example.com/w.json", "https://hana.example:8444/w.json", "https://xn--bcher-kva.example/w.json"]) assert.ok(isWorldUrl(ok), ok);
  for (const bad of ["http://x.example/w.json", "ipfs://cid", "https://localhost/w.json", "https://a.localhost/w.json", "https://127.0.0.1/w.json", "https://10.0.0.1/w.json", "https://2130706433/w.json", "https://0x7f.1/w.json", "https://100.64.0.1/w.json",
    "https://[::1]/w.json", "https://[::ffff:127.0.0.1]/w.json", "https://[fd00::1]/w.json", "https://[fe80::1]/w.json", "https://printer.local/w.json", "https://db.internal/w.json", "https://x.example./w.json", "https://user:pw@x.example/w.json",
    "https://x.example:443/w.json", "https://X.example/w.json", "https://x.example/a/../w.json", "https://x.example/%2e%2e/w.json", "https://x.example//w.json", "https://x.example/w.json?rev=1", "https://x.example/w.json#a", "https://x.example/w.json?", "https://x.example/", " https://x.example/w.json", "https://bücher.example/w.json", null, {}, ""]) assert.ok(!isWorldUrl(bad), String(bad));
});

test("origin and identity map one to one", () => {
  for (const [o, d] of [["https://alice.example", "did:web:alice.example"], ["https://alice.example:8443", "did:web:alice.example%3A8443"]]) { assert.equal(didForOrigin(o), d); assert.equal(originForDid(d), o); }
  for (const bad of ["did:web:alice.example%3a8443", "did:web:alice.example%3A443", "did:web:Alice.example", "did:web:alice.example.", "did:web:alice.example:users:mallory", "did:web:127.0.0.1", "did:key:z6Mk", "did:web:alice.example%3A99999", undefined]) assert.throws(() => originForDid(bad), { code: "E_ISSUER" }, String(bad));
});

const ORIGIN = "https://alice.example", URL_A = `${ORIGIN}/worlds/a/world.json`;
const alice = await newIdentity(), bob = await newIdentity("did:web:bob.example");
const [, node, author] = alice.privateKeys;
const manifest = { schemaVersion: "0.2", protocol: { name: "SHP", version: "0.2" }, id: URL_A, author: { name: "A", did: alice.id }, entry: { scene: "scene/w.glb", digest: `sha256:${"0".repeat(64)}` }, portals: [] };
const signWorld = async (doc, id = alice.id, key = author) => canonicalBytes(await signDocument(provider, policy, { document: doc, type: "world-manifest", issuer: id, key, created: NOW }));
const world = await signWorld(manifest);
const listing = async (bytes, url = URL_A) => ({ url, title: "A", digest: await digest(provider, "SHA-384", bytes) });
const { id: _id, recovery: _r, ...head } = alice.pin;
const describe = async (over = {}, id = alice.id, key = node) => canonicalBytes(await signDocument(provider, policy, {
  document: { type: "node-descriptor", schemaVersion: "0.2", protocol: { name: "SHP", versions: ["0.2"] }, node: { id: alice.id, origin: ORIGIN }, identity: head, capabilities: {}, worlds: [await listing(world)], ...over },
  type: "node-descriptor", issuer: id, key, created: NOW, expires: NOW + 600_000,
}));
const openNode = (bytes, over = {}) => verifyDescriptor(provider, policy, bytes, { origin: ORIGIN, identity: alice, now: NOW, ...over });
const descriptor = await openNode(await describe());
const openWorld = (bytes, over = {}) => verifyWorld(provider, policy, bytes, { url: URL_A, descriptor, issuer: alice.id, identity: alice, now: NOW, ...over });

test("descriptor: another trusted identity cannot speak for this origin", async () => {
  const byBob = await describe({ identity: { generation: 0, seq: 0, head: bob.pin.head } }, bob.id, bob.privateKeys[1]);
  await assert.rejects(openNode(byBob), { code: "E_ISSUER" });
  await assert.rejects(openNode(byBob, { identity: bob }), { code: "E_ISSUER" });
  await assert.rejects(openNode(await describe({ node: { id: alice.id, origin: "https://evil.example" } })), { code: "E_ISSUER" });
  await assert.rejects(openNode(await describe({ identity: { ...head, seq: 1 } })), { code: "E_IDENTITY_STALE" });
  await assert.rejects(openNode(await describe({ schemaVersion: "0.1" })), { code: "E_VERSION_UNSUPPORTED" });
  await assert.rejects(openNode(await describe(), { now: NOW + 600_000 }), { code: "E_EXPIRED" });
  const entry = await listing(world);
  for (const over of [{ capabilities: 5 }, { node: { id: alice.id, origin: ORIGIN, x: 1 } }, { identity: { ...head, x: 1 } }, { protocol: { name: "SHP", versions: ["0.2"], x: 1 } },
    { worlds: [null] }, { worlds: [{ ...entry, x: 1 }] }, { worlds: [{ ...entry, url: 7 }] }, { worlds: [{ ...entry, digest: "sha256:00" }] }]) await assert.rejects(openNode(await describe(over)), { code: "E_FORMAT" }, JSON.stringify(over).slice(0, 80));
  await assert.rejects(openNode(await describe({ protocol: { name: "SHP", versions: "0.2" } })), { code: "E_VERSION_UNSUPPORTED" });
});

test("world: must be listed, unchanged, signed by the expected author and served at its id", async () => {
  assert.equal((await openWorld(world)).id, URL_A);
  const old = await signWorld({ ...manifest, title: "older version" });
  await assert.rejects(openWorld(old), { code: "E_WORLD_MISMATCH" }, "an older signed manifest is stale");
  await assert.rejects(openWorld(world, { url: `${ORIGIN}/worlds/b/world.json` }), { code: "E_WORLD_UNLISTED" });
  await assert.rejects(openWorld(world, { descriptor: { ...descriptor, worlds: [...descriptor.worlds, ...descriptor.worlds] } }), { code: "E_WORLD_UNLISTED" });
  await assert.rejects(openWorld(world, { issuer: bob.id, identity: bob }), { code: "E_ISSUER" });
  const listed = async (bytes) => ({ descriptor: { ...descriptor, worlds: [await listing(bytes)] } });
  const unsigned = canonicalBytes(manifest);
  await assert.rejects(openWorld(unsigned, await listed(unsigned)), { code: "E_UNSIGNED" });
  const mutate = async (code, edit) => { const m = clone(manifest); edit(m); const b = await signWorld(m); await assert.rejects(openWorld(b, await listed(b)), { code }, String(edit)); };
  await mutate("E_WORLD_MISMATCH", (m) => { m.id = `${ORIGIN}/worlds/b/world.json`; });
  await mutate("E_ISSUER", (m) => { m.author.did = bob.id; });
  await mutate("E_VERSION_UNSUPPORTED", (m) => { m.protocol.version = "0.1"; });
  await mutate("E_FORMAT", (m) => { delete m.entry.digest; });
  for (const scene of ["scene/../../x.glb", "scene//x.glb", "/scene/x.glb", "scene/./x.glb", "scene/x.gltf"]) await mutate("E_FORMAT", new Function("m", `m.entry.scene=${JSON.stringify(scene)}`));
  await mutate("E_TARGET", (m) => { m.portals = [{ target: { url: "https://127.0.0.1/w.json", issuer: "did:web:x.example" } }]; });
  await mutate("E_ISSUER", (m) => { m.portals = [{ target: { url: "https://x.example/w.json" } }]; });
});

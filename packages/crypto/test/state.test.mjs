// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyIdentity, verifyScene } from "../src/index.mjs";
import { currentRevision, keyPath, loadServerSnapshot, openState } from "../src/node.mjs";
import { policy, provider } from "./helpers.mjs";

const TMP = mkdtempSync(join(tmpdir(), "chw-crypto-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const ID = "did:web:alice.example%3A8443", PASS = "correct horse battery";
const scene = new Uint8Array(readFileSync(new URL("../../../worlds/pixel-rooftop/scene/world.glb", import.meta.url)));
const manifest = {
  schemaVersion: "0.2", protocol: { name: "SHP", version: "0.2" }, id: "https://alice.example:8443/worlds/pixel-rooftop/world.json", title: "T", author: { name: "Alice" },
  entry: { scene: "scene/world.glb", format: "gltf-2.0" }, portals: [{ id: "p", target: { url: "https://hana.example:8444/worlds/neon-alley/world.json", issuer: "did:web:hana.example%3A8444" } }],
};
const worlds = [{ name: "pixel-rooftop", manifest, scene }];

test("identity state: init, rotate, recover; the server part holds only the node key", async () => {
  const dir = join(TMP, "state"), recoveryPath = join(TMP, "offline", "r0.json"), next = join(TMP, "offline", "r1.json");
  const state = openState(dir, { provider, policy });
  await assert.rejects(state.init({ id: ID, recoveryPath: join(dir, "r.json"), worlds }), { code: "E_RECOVERY_LOCATION" });
  const first = await state.init({ id: ID, recoveryPath, worlds });
  await assert.rejects(state.init({ id: ID, recoveryPath, worlds }), { code: "E_EXISTS" });
  const rev0 = currentRevision(dir);
  assert.deepEqual(readdirSync(join(rev0, "server")).sort(), ["identity.json", "node.key.json", "pin.json", "worlds"]);
  const before = await loadServerSnapshot(join(dir, "current", "server"), { provider, policy });
  assert.equal(before.key.purpose, "node");

  const rotated = await state.rotate();
  assert.equal(rotated.change, "extended");
  for (const p of ["identity-admin", "node", "author"]) assert.ok(!existsSync(keyPath(rev0, p)), `retired ${p} key is removed`);
  const partial = await state.rotate({ purposes: ["node"] });
  const kidOf = (i, p) => i.keys.find((k) => k.purpose === p).kid;
  assert.notEqual(kidOf(partial, "node"), kidOf(rotated, "node"));
  assert.equal(kidOf(partial, "author"), kidOf(rotated, "author"));

  await assert.rejects(state.recover({ recoveryPath: keyPath(currentRevision(dir), "node"), nextRecoveryPath: next }), { code: "E_PURPOSE" });
  const recovered = await state.recover({ recoveryPath, nextRecoveryPath: next, keep: 1 });
  const log = readFileSync(join(currentRevision(dir), "server", "identity.json"));
  for (const pin of [first.pin, rotated.pin, partial.pin]) assert.equal((await verifyIdentity(provider, policy, new Uint8Array(log), { pin })).pin.head, recovered.pin.head);
  await loadServerSnapshot(join(dir, "current", "server"), { provider, policy });
});

test("signed worlds cannot contain unsigned references", async () => {
  const external = Buffer.from(scene); // same length edit inside the JSON chunk
  const at = external.indexOf('"generator":"choroweave'); external.write('"uri":"https://evil.io/', at);
  await assert.rejects(openState(join(TMP, "ext"), { provider, policy }).init({ id: ID, recoveryPath: join(TMP, "ext-r.json"), worlds: [{ name: "w", manifest, scene: new Uint8Array(external) }] }), { code: "E_SCENE_EXTERNAL" });
  // A second JSON chunk could hide a reference from a check that reads only the first.
  const extra = Buffer.from(JSON.stringify({ images: [{ uri: "https://evil.io/x.png" }] }).padEnd(48)), chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(extra.length, 0); chunk.writeUInt32LE(0x4e4f534a, 4);
  const twice = Buffer.concat([scene, chunk, extra]), check = async (b) => verifyScene(provider, new Uint8Array(b), `sha256:${createHash("sha256").update(b).digest("hex")}`);
  await check(scene);
  await assert.rejects(check(twice), { code: "E_FORMAT" });
  twice.writeUInt32LE(twice.length, 8);
  await assert.rejects(check(twice), { code: "E_FORMAT" });
  await assert.rejects(check(scene.subarray(0, scene.length - 4)), { code: "E_FORMAT" });
});


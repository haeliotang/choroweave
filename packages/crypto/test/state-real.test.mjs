// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentRevision, keyPath, loadServerSnapshot, openState, readKeyFile } from "../src/node.mjs";
import { writeNewFile } from "../src/files.mjs";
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

test("a real identity: separate passphrases for owner, node and recovery", async () => {
  const dir = join(TMP, "real"), id = "did:web:real.org", recoveryPath = join(TMP, "offline", "real.json");
  const secrets = { passphrase: "owner passphrase 1", nodePassphrase: "node passphrase 22", recoveryPassphrase: "recovery phrase 333" };
  const open = (over) => openState(dir, { provider, policy, ...secrets, ...over });
  await assert.rejects(open({ nodePassphrase: secrets.passphrase }).init({ id, recoveryPath, worlds }), { code: "E_PASSPHRASE" });
  await assert.rejects(open({ passphrase: null, recoveryPassphrase: null }).init({ id, recoveryPath, worlds }), { code: "E_PLAINTEXT_KEY" });
  const at = (url) => [{ ...worlds[0], manifest: { ...manifest, id: url } }], own = at("https://real.org/worlds/w/world.json");
  for (const bad of [worlds, at("https://real.org/worlds/w/w.json"), [...own, { ...own[0], name: "again" }]]) await assert.rejects(open().init({ id, recoveryPath: join(TMP, `bad${Math.random()}.json`), worlds: bad }), { code: "E_TARGET" });
  await open().init({ id, recoveryPath, worlds: own });
  const server = join(dir, "current", "server"), owner = keyPath(currentRevision(dir), "identity-admin");
  await loadServerSnapshot(server, { provider, policy, passphrase: secrets.nodePassphrase });
  await assert.rejects(loadServerSnapshot(server, { provider, policy, passphrase: secrets.passphrase }), { code: "E_KEYSTORE_AUTH" });
  await assert.rejects(readKeyFile(owner, provider, policy, { id, purpose: "identity-admin", passphrase: secrets.nodePassphrase }), { code: "E_KEYSTORE_AUTH" });
  await assert.rejects(readKeyFile(recoveryPath, provider, policy, { id, purpose: "recovery", passphrase: secrets.nodePassphrase }), { code: "E_KEYSTORE_AUTH" });
  await open().recover({ recoveryPath, nextRecoveryPath: join(TMP, "offline", "real2.json") });
});

test("the recovery key never lands in the identity directory and never replaces a file", async () => {
  const dir = join(TMP, "real dir"), link = join(TMP, "link");
  mkdirSync(dir); symlinkSync(dir, link);
  const state = openState(link, { provider, policy });
  const otherCase = join(TMP, "REAL DIR"); // the same directory where file names ignore case, as on macOS
  for (const path of [...(existsSync(otherCase) ? [join(otherCase, "r.json")] : []), join(link, "offline", "r.json"), join(dir, "a", "b", "r.json"), join(link, "r.json")]) await assert.rejects(state.init({ id: ID, recoveryPath: path, worlds }), { code: "E_RECOVERY_LOCATION" });
  const shared = join(TMP, "shared.json"); // two identities, one output path, at the same time
  const runs = await Promise.allSettled(["one", "two"].map((n) => openState(join(TMP, n), { provider, policy }).init({ id: ID, recoveryPath: shared, worlds })));
  assert.deepEqual(runs.map((r) => r.reason?.code ?? r.status).sort(), ["E_EXISTS", "fulfilled"]);
});

test("a new file is exclusive on file systems without hard links too", () => {
  const path = join(TMP, "usb.json"), noLinks = { link: () => { throw Object.assign(new Error("no links"), { code: "ENOTSUP" }); } };
  writeNewFile(path, Buffer.from("one"), 0o600, noLinks);
  assert.throws(() => writeNewFile(path, Buffer.from("two"), 0o600, noLinks), { code: "EEXIST" });
  assert.equal(readFileSync(path, "utf8"), "one");
});

test("an anchor is only exported from a fully verified log, and a node refuses a damaged scene", async () => {
  const dir = join(TMP, "anchor"), state = openState(dir, { provider, policy });
  const { pin } = await state.init({ id: ID, recoveryPath: join(TMP, "anchor-r.json"), worlds });
  assert.deepEqual((await state.inspectForAnchor()).pin, pin);
  const server = join(currentRevision(dir), "server"), log = join(server, "identity.json"), good = readFileSync(log, "utf8");
  writeFileSync(log, good.replace(/("value":")(.)/, (_, k, c) => k + (c === "A" ? "B" : "A")));
  await assert.rejects(state.inspectForAnchor(), { code: "E_SIGNATURE_INVALID" });
  writeFileSync(log, good);
  writeFileSync(join(server, "worlds", "pixel-rooftop", "scene", "world.glb"), "corrupt");
  await assert.rejects(loadServerSnapshot(server, { provider, policy }), { code: "E_ASSET_MISMATCH" });
});

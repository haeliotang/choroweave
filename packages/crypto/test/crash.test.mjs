// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyIdentity } from "../src/index.mjs";
import { currentRevision, keyPath, loadServerSnapshot, openState } from "../src/node.mjs";
import { policy, provider } from "./helpers.mjs";

const TMP = mkdtempSync(join(tmpdir(), "chw-crypto-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const ID = "did:web:alice.example%3A8443";
const scene = new Uint8Array(readFileSync(new URL("../../../worlds/pixel-rooftop/scene/world.glb", import.meta.url)));
const manifest = {
  schemaVersion: "0.2", protocol: { name: "SHP", version: "0.2" }, id: "https://alice.example:8443/worlds/pixel-rooftop/world.json", title: "T", author: { name: "Alice" },
  entry: { scene: "scene/world.glb", format: "gltf-2.0" }, portals: [{ id: "p", target: { url: "https://hana.example:8444/worlds/neon-alley/world.json", issuer: "did:web:hana.example%3A8444" } }],
};
const worlds = [{ name: "pixel-rooftop", manifest, scene }];

const WORKER = `
import { openState, createNodeProvider } from ${JSON.stringify(new URL("../src/node.mjs", import.meta.url).href)};
import { POLICY } from ${JSON.stringify(new URL("../src/index.mjs", import.meta.url).href)};
const [dir, at] = process.argv.slice(1);
await openState(dir, { provider: createNodeProvider(), policy: POLICY, step: (s) => { if (s === at) process.kill(process.pid, "SIGKILL"); } }).rotate();`;

const keyHolders = (dir) => readdirSync(join(dir, "revisions")).filter((r) => existsSync(keyPath(join(dir, "revisions", r), "identity-admin")));

test("SIGKILL at every step leaves a complete state, and the next rotation succeeds", async () => {
  const dir = join(TMP, "crash");
  const state = openState(dir, { provider, policy });
  let { pin } = await state.init({ id: ID, recoveryPath: join(TMP, "crash-recovery.json"), worlds });
  for (const at of ["keys", "worlds", "verified", "renamed", "switched"]) {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", WORKER, dir, at]);
    assert.equal(run.signal, "SIGKILL", `${at}: ${run.stderr}`);
    const { identity } = await state.inspect();
    assert.equal(identity.pin.seq, pin.seq + (at === "switched" ? 1 : 0), at);
    await loadServerSnapshot(join(dir, "current", "server"), { provider, policy });
    const log = new Uint8Array(readFileSync(join(currentRevision(dir), "server", "identity.json")));
    await verifyIdentity(provider, policy, log, { pin });
    if (at === "switched") await state.updateWorlds(worlds).then(() => assert.deepEqual(keyHolders(dir), [currentRevision(dir).split("/").pop()]));
    pin = (await state.rotate()).pin; // takes over the dead process's lock
  }
  const revisions = readdirSync(join(dir, "revisions"));
  assert.ok(!revisions.includes("pending"));
  assert.equal(revisions.filter((r) => existsSync(keyPath(join(dir, "revisions", r), "identity-admin"))).length, 1, "only the current revision keeps private keys");
});


// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { validateManifest, isEnterableTarget, escapeText } from "../src/manifest.mjs";
import { openWorld, runConformance, signedCopy, testIdentity } from "../src/cases.mjs";

const CHECK = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(CHECK, "../..");
const WORLDS = ["pixel-rooftop", "neon-alley"];
const load = (w) => JSON.parse(readFileSync(join(ROOT, "worlds", w, "world.json"), "utf8"));

test("generated P0 worlds exist and carry frozen canonical IDs", () => {
  const a = load("pixel-rooftop");
  const b = load("neon-alley");
  assert.equal(a.id, "https://alice.example/worlds/pixel-rooftop/world.json");
  assert.equal(b.id, "https://hana.example/worlds/neon-alley/world.json");
  assert.equal(a.portals[0].target.url, b.id);
  assert.equal(b.portals[0].target.url, a.id);
});

test("both P0 worlds pass the 22 SHP conformance cases", async () => {
  for (const w of WORLDS) {
    const results = await runConformance(load(w));
    assert.equal(results.length, 22, `${w}: expected 22 cases`);
    const failed = results.filter((r) => !r.ok);
    assert.deepEqual(failed.map((r) => r.id), [], `${w}: failed ${failed.map((r) => `${r.id} (${r.detail})`).join(", ")}`);
  }
});

test("manifest validator rejects missing fields, bad targets, version mismatch, duplicate portals", () => {
  const base = load("pixel-rooftop");
  const cases = [
    (m) => { delete m.title; },
    (m) => { m.portals[0].target.url = "http://insecure.example/w.json"; },
    (m) => { m.protocol.version = "2.0"; },
    (m) => { m.portals.push(JSON.parse(JSON.stringify(m.portals[0]))); },
    (m) => { m.capabilities.sync.whitelist = ["nope"]; },
    (m) => { delete m.entry.digest; },
    (m) => { m.entry.scene = "scene/../../secret.glb"; },
    (m) => { m.entry.scene = ["scene/world.glb"]; },
    (m) => { delete m.portals[0].target.issuer; },
    (m) => { m.portals[0].target.issuer = "did:web:Hana.example"; },
    (m) => { m.protocol.version = "0.1"; },
    (m) => { m.schemaVersion = "0.1"; },
    (m) => { m.signature = { alg: "ed25519" }; },
  ];
  for (const mutate of cases) {
    const m = JSON.parse(JSON.stringify(base));
    mutate(m);
    const v = validateManifest(m);
    assert.ok(v.errors.length > 0, `expected validation error for mutation: ${mutate}`);
  }
});

test("signature: valid accepted, tamper and key swap rejected", async () => {
  const alice = await testIdentity(), mallory = await testIdentity(alice.id);
  const good = await signedCopy(load("pixel-rooftop"), alice);
  assert.equal((await openWorld(good, alice)).ok, true);
  assert.equal((await openWorld(await signedCopy(load("pixel-rooftop"), mallory), alice)).code, "E_KEY_UNKNOWN");
  const text = new TextDecoder().decode(good.bytes).replace("Pixel Rooftop", "Pixel Roofto0");
  assert.equal((await openWorld({ ...good, bytes: new TextEncoder().encode(text) }, alice)).code, "E_WORLD_MISMATCH");
});

test("the historical v0.1 example is refused although its Ed25519 signature is genuine", async () => {
  const old = JSON.parse(readFileSync(join(ROOT, "fixtures/shp-0.1/world.json"), "utf8"));
  const errors = validateManifest(old).errors.join();
  for (const part of ["schemaVersion", "unsupported SHP version 0.1", "signature is not part of SHP 0.2"]) assert.ok(errors.includes(part), part);
  const result = await openWorld({ bytes: new TextEncoder().encode(JSON.stringify(old)), descriptor: { worlds: [] } }, await testIdentity());
  assert.equal(result.ok, false);
});

test("--strict fails for an unsigned world; without it the status is reported", () => {
  const run = (...args) => spawnSync(process.execPath, [join(CHECK, "src/cli.mjs"), join(ROOT, "worlds/pixel-rooftop"), "--json", ...args], { encoding: "utf8" });
  assert.equal(run("--strict").status, 1);
  const lax = run();
  assert.equal(lax.status, 0);
  assert.equal(JSON.parse(lax.stdout).manifest.signature.status, "unsigned");
});

test("the CLI reports a changed scene", () => {
  const dir = mkdtempSync(join(tmpdir(), "chw-check-"));
  try {
    const m = load("pixel-rooftop");
    m.entry.digest = `sha256:${"0".repeat(64)}`;
    execFileSync("cp", ["-R", join(ROOT, "worlds/pixel-rooftop/scene"), dir]);
    writeFileSync(join(dir, "world.json"), JSON.stringify(m));
    const r = spawnSync(process.execPath, [join(CHECK, "src/cli.mjs"), dir, "--json"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stdout).manifest.scene, /E_ASSET_MISMATCH/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a world without portals passes; a manifest that is not an object is reported", () => {
  const dir = mkdtempSync(join(tmpdir(), "chw-edge-"));
  try {
    execFileSync("cp", ["-R", join(ROOT, "worlds/pixel-rooftop/scene"), dir]);
    const run = (value) => {
      writeFileSync(join(dir, "world.json"), JSON.stringify(value));
      const r = spawnSync(process.execPath, [join(CHECK, "src/cli.mjs"), dir, "--conformance", "--json"], { encoding: "utf8" });
      return { status: r.status, report: JSON.parse(r.stdout) };
    };
    const closed = run({ ...load("pixel-rooftop"), portals: [] });
    assert.deepEqual([closed.status, closed.report.conformance.passed], [0, 22]);
    for (const bad of [null, {}, []]) assert.equal(run(bad).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the schema requires what the shared checks need", () => {
  const { required } = JSON.parse(readFileSync(join(ROOT, "schemas/world-manifest.schema.json"), "utf8"));
  for (const name of ["schemaVersion", "protocol", "id", "author", "entry", "portals"]) assert.ok(required.includes(name), name);
});

test("with a log or a pin, unsigned worlds and expired pins fail without --strict", () => {
  const dir = join(ROOT, "examples/pixel-rooftop/signed"), work = mkdtempSync(join(tmpdir(), "chw-pin-"));
  try {
    const run = (world, pin) => spawnSync(process.execPath, [join(CHECK, "src/cli.mjs"), world, "--json", "--identity", join(dir, "weave-identity.json"), "--pin", pin], { encoding: "utf8" });
    const signature = (r) => JSON.parse(r.stdout).manifest.signature;
    execFileSync("cp", [join(dir, "world.json"), work]); // the example has no scene file
    const good = run(work, join(dir, "pin.json"));
    assert.deepEqual([good.status, signature(good).status], [0, "trusted"]);
    writeFileSync(join(work, "pin.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "pin.json"), "utf8")), expires: "2020-01-01T00:00:00Z" }));
    const expired = run(work, join(work, "pin.json"));
    assert.equal(expired.status, 1);
    assert.match(signature(expired).reason, /E_ANCHOR_EXPIRED/);
    assert.equal(run(join(ROOT, "worlds/pixel-rooftop"), join(dir, "pin.json")).status, 1);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("whitelists may use any node name", async () => {
  for (const whitelist of [["/nodes/{other}/translation"], ["/nodes/{radio}/translation", "/nodes/{other}/translation"]]) {
    const m = load("pixel-rooftop"); m.capabilities.sync.whitelist = whitelist;
    assert.equal((await runConformance(m, await testIdentity())).find((c) => c.id === "WC-SHP-015").ok, true, whitelist.join());
  }
});

test("hostile portal targets are not enterable", () => {
  for (const u of ["http://x/w.json", "ipfs://cid", "https://localhost/w.json", "https://10.0.0.1/w.json", "https://192.168.1.9/w.json"]) {
    assert.equal(isEnterableTarget(u), false, u);
  }
  assert.equal(isEnterableTarget("https://hana.example/worlds/neon-alley/world.json"), true);
});

test("preview text is escaped", () => {
  assert.equal(escapeText('<script>"x"</script>'), "&lt;script&gt;&quot;x&quot;&lt;/script&gt;");
});

test("CLI returns 0 for both worlds and prints 22/22", () => {
  for (const w of WORLDS) {
    const out = execFileSync(process.execPath, [join(CHECK, "src/cli.mjs"), join(ROOT, "worlds", w), "--conformance", "--json"], {
      encoding: "utf8",
    });
    const report = JSON.parse(out);
    assert.equal(report.ok, true);
    assert.equal(report.conformance.total, 22);
    assert.equal(report.conformance.passed, 22);
  }
});

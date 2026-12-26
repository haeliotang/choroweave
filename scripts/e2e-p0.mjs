#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * P0 e2e: actual portal UI interaction (teleport → E → confirm dialog → Enter),
 * 10 bidirectional traversals, rollback, live prefetch budget + whitelist checks.
 *
 *   pnpm dev                          # fixture mode, dev server at :5173
 *   pnpm test:e2e
 *   P0_LIVE=1 pnpm test:e2e
 *
 * Live mode builds the client with the fixture's trust anchors and starts two
 * independent HTTPS nodes (alice/hana) itself. The fixture leaf keys are allowed
 * through Chrome's SPKI list, so this suite is no evidence for certificate or
 * host name checks; live-conformance covers those.
 */
import { chromium } from "playwright-core";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalize } from "../packages/crypto/src/index.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIVE = process.env.P0_LIVE === "1" || process.argv.includes("--live");
const HEADED = process.env.P0_HEADED === "1";
const BASE = process.env.P0_URL || (LIVE ? "https://alice.example:8443/" : "http://localhost:5173/");
const LOAD_MS = 60_000; // patience for a busy machine; the cold start time is reported, not judged, here
const live = LIVE ? await import("./lib/live.mjs") : null;
const { stateFor } = LIVE ? await import("./tls-fixture.mjs") : {};

const nodeProcs = {};
const startNode = (name, port, extra = []) => (nodeProcs[name] = live.startNode(name, port, extra));
const waitNodes = async () => (await Promise.all(["alice", "hana"].map((n) => live.waitHealth(live.ORIGINS[n], n)))).every(Boolean);

/** Door pose read straight from the world's GLB: node named by portals[0].entity. */
function doorPose(id) {
  const dir = join(ROOT, "worlds", id);
  const { entity } = JSON.parse(readFileSync(join(dir, "world.json"), "utf8")).portals[0];
  const glb = readFileSync(join(dir, "scene/world.glb"));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8"));
  const node = gltf.nodes.find((n) => n.name === entity && n.extensions?.CHW_portal);
  if (!node) throw new Error(`${id}: no CHW_portal node named ${entity}`);
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  // Quaternion applied to +Z.
  return { position: node.translation ?? [0, 0, 0], forward: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)] };
}

let browser = null;
const report = { mode: LIVE ? "live" : "fixture", coldStartMs: null, jumps: [], pose: [], p50: null, p95: null, rollback: null, liveChecks: null, gesture: null, roomFull: null, errors: [] };
let failed = 0;

try {
  let args = ["--no-sandbox", ...(HEADED ? [] : ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"])];
  if (LIVE) {
    const client = await live.buildLiveClient(), pins = await live.spkiPins();
    // Kill leftovers from previous runs on the fixture ports.
    const portsFree = await Promise.all([8443, 8444].map((port) => new Promise((resolve) => {
      const s = createServer();
      s.once("error", () => resolve(false));
      s.once("listening", () => s.close(() => resolve(true)));
      s.listen(port, "127.0.0.1");
    })));
    if (portsFree.some((free) => !free)) throw new Error("port 8443/8444 in use; stop existing P0 nodes first (this harness never kills unrelated processes)");
    startNode("alice", 8443, ["--client-dist", client]);
    startNode("hana", 8444);
    if (!(await waitNodes())) throw new Error("live nodes failed to start");
    args.push(
      "--host-resolver-rules=MAP alice.example 127.0.0.1,MAP hana.example 127.0.0.1",
      `--ignore-certificate-errors-spki-list=${pins}`,
    );
  } else {
    // Fixture mode expects `pnpm dev` (Vite) at :5173.
    const probe = await fetch(BASE).catch(() => null);
    if (!probe?.ok) throw new Error(`dev server not reachable at ${BASE}; run pnpm dev`);
  }

  const executablePath = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(executablePath)) throw new Error(`Chrome not found at ${executablePath}; set CHROME_PATH`);
  browser = await chromium.launch({ executablePath, headless: !HEADED, args });
  let page = await browser.newPage();
  const attach = (p) => { p.on("pageerror", (e) => report.errors.push(String(e))); p.on("console", (m) => { if (m.type() === "error" && !m.text().includes("favicon")) report.errors.push(m.text()); }); };
  attach(page);
  /** Runs `use` on a fresh page at A. The query string must not be able to leave live mode. */
  async function withPage(use, prepare = async () => {}) {
    const p = await browser.newPage();
    try {
      await prepare(p);
      await p.goto(`${BASE}?live=0&mode=fixture`, { waitUntil: "load", timeout: LOAD_MS });
      await p.waitForFunction(() => window.__P0__?.status().world, null, { timeout: LOAD_MS });
      return await use(p);
    } finally { await p.close(); }
  }
  const groups = new Map();
  if (LIVE) {
    // Chrome's own report of each negotiated connection.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    cdp.on("Network.responseReceived", ({ response: { url, securityDetails: d } }) => { if (d) groups.set(new URL(url).origin, `${d.protocol} ${d.keyExchangeGroup}`); });
  }

  const started = Date.now();
  const document = await page.goto(BASE, { waitUntil: "load", timeout: LOAD_MS });
  await page.waitForFunction(() => window.__P0__?.status().world, null, { timeout: LOAD_MS });
  report.coldStartMs = Date.now() - started;
  console.log(`boot (${report.mode}): ${report.coldStartMs}ms`);

  // SHP §5.5 / ADR-15: spawn faces the door, no prompt at spawn, prompt in front of the door.
  async function checkPose(worldUrl) {
    const id = worldUrl.includes("pixel-rooftop") ? "pixel-rooftop" : "neon-alley";
    const door = doorPose(id);
    const read = () => page.evaluate(() => ({ ...window.__P0__.cameraPose(), near: window.__P0__.status().nearPortal }));
    const spawn = await read();
    await page.evaluate(() => window.__P0__.teleportToPortal());
    const atDoor = await read();
    const flat = ([x, , z]) => { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
    const sub = (a, b) => a.map((v, i) => v - b[i]);
    const facing = dot(flat(spawn.forward), flat(sub(door.position, spawn.position)));
    const offset = sub(atDoor.position, door.position);
    const result = {
      world: id,
      facesDoor: facing > 0.9,
      quietAtSpawn: spawn.near === false,
      promptAtDoor: atDoor.near === true && Math.hypot(offset[0], offset[2]) < 2 && dot(flat(offset), flat(door.forward)) > 0.9,
    };
    result.ok = result.facesDoor && result.quietAtSpawn && result.promptAtDoor;
    if (!result.ok) failed++;
    report.pose.push(result);
    console.log(`pose ${id}: ${result.ok ? "PASS" : "FAIL"} facesDoor=${result.facesDoor} quietAtSpawn=${result.quietAtSpawn} promptAtDoor=${result.promptAtDoor}`);
  }

  async function jump(n) {
    const before = await page.evaluate(() => window.__P0__.status());
    if (n <= 2) await checkPose(before.world);
    await page.evaluate(() => window.__P0__.teleportToPortal());
    await page.waitForFunction(() => window.__P0__.status().nearPortal === true, null, { timeout: 5000 });
    await page.keyboard.press("KeyE");
    await page.waitForFunction(() => document.querySelector("#portalDialog")?.open === true, null, { timeout: 5000 });
    const t0 = Date.now();
    await page.locator("#enterBtn").click();
    const expected = before.world.includes("pixel-rooftop") ? "neon-alley" : "pixel-rooftop";
    try {
      await page.waitForFunction((e) => window.__P0__?.status().world?.includes(e), expected, { timeout: 25000 });
    } catch (e) {
      const dbg = await page.evaluate(() => ({ status: window.__P0__?.status(), toast: document.querySelector("#toast").textContent, dialog: document.querySelector("#portalDialog").open, loading: document.querySelector("#loading").className }));
      console.log("jump debug", JSON.stringify(dbg));
      throw e;
    }
    const elapsed = Date.now() - t0;
    const after = await page.evaluate(() => window.__P0__.status());
    const ok = after.world.includes(expected) && elapsed < 5000;
    if (!ok) failed++;
    report.jumps.push({ n, from: before.world, to: after.world, elapsedMs: elapsed, ok });
    console.log(`jump ${String(n).padStart(2, "0")}: ${ok ? "PASS" : "FAIL"} ${elapsed}ms`);
  }

  for (let i = 1; i <= 10; i++) await jump(i);

  const perfTimes = report.jumps.filter((j) => j.ok).map((j) => j.elapsedMs).sort((a, b) => a - b);
  if (perfTimes.length) {
    const q = (p) => perfTimes[Math.min(perfTimes.length - 1, Math.floor(p * (perfTimes.length - 1)))];
    report.p50 = q(0.5);
    report.p95 = q(0.95);
    console.log(`warm traversal p50=${report.p50}ms p95=${report.p95}ms; cold start=${report.coldStartMs}ms`);
  }

  if (LIVE) {
    // Real prefetch at the door, with a limit below the size of the target's identity log.
    const budget = await withPage(async (p) => {
      await p.evaluate(() => { window.__P0__.lowerPrefetchLimit(4000); window.__P0__.teleportToPortal(); });
      await p.waitForFunction(() => window.__P0__.status().budget.aborted, null, { timeout: 15000 }).catch(() => {});
      return p.evaluate(() => window.__P0__.status().budget);
    });
    const write = await page.evaluate(() => ({
      allowed: window.__P0__.tryWritePointer("/nodes/radio/translation"),
      denied: window.__P0__.tryWritePointer("/nodes/radio/scale"),
      otherNode: window.__P0__.tryWritePointer("/nodes/floor/translation"),
    }));
    const writeOk = write.allowed.ok && !write.denied.ok && !write.otherNode.ok;
    report.liveChecks = { budget, write };
    if (!budget.aborted || !writeOk) failed++;
    console.log(`live checks: budget=${budget.aborted ? "PASS" : "FAIL"} whitelist=${writeOk ? "PASS" : "FAIL"}`);

    // Security: what Chrome negotiated, what the client stored, and what it refuses.
    const security = (report.security = {});
    const check = (name, ok, detail) => { security[name] = { ok, detail }; if (!ok) failed++; console.log(`security ${name}: ${ok ? "PASS" : "FAIL"} ${detail}`); };
    const seen = [...groups].map(([o, g]) => `${new URL(o).host}=${g}`).sort().join("; ");
    check("hybrid key agreement", groups.size === 2 && [...groups.values()].every((g) => g === "TLS 1.3 X25519MLKEM768"), seen);
    const pins = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("choroweave.pin.1:")).length);
    check("pins stored", pins === 2, `${pins} identities`);

    const csp = document.headers()["content-security-policy"] ?? "";
    check("content security policy", ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'"].every((d) => csp.includes(d)), csp.slice(0, 60));

    // Gesture guard: a programmatic auto-traversal must be rejected and must not move.
    const g0 = await page.evaluate(() => window.__P0__.status());
    // Playwright's own call counts as a gesture, so wait inside the page until Chrome's 5 s activation is over.
    const gcode = await page.evaluate(() => new Promise((done) => setTimeout(() => window.__P0__.traverse().then(() => "resolved", (e) => e.code || "rejected").then(done), 5500)));
    const g1 = await page.evaluate(() => window.__P0__.status());
    report.gesture = { code: gcode, unchanged: g0.world === g1.world };
    const gestureOk = gcode === "E_GESTURE_REQUIRED" && g0.world === g1.world;
    if (!gestureOk) failed++;
    console.log(`gesture guard: ${gestureOk ? "PASS" : "FAIL"}`);
    await page.close(); // it renders all the time, and the checks below use pages of their own

    /** Open a fresh page at A with one response from the network replaced, try the door, expect to stay. */
    async function hostile(name, code, pattern, change, { sent = 2 } = {}) {
      let replaced = 0;
      const posts = [];
      await withPage(async (p) => {
        const before = await p.evaluate(() => window.__P0__.status());
        const message = await p.evaluate(() => window.__P0__.traverse().then(() => "entered", (e) => e.message));
        const after = await p.evaluate(() => window.__P0__.status());
        const to = posts.map((u) => new URL(u).pathname).join();
        check(name, replaced > 0 && before.mode === "live" && message.includes(code) && after.world === before.world && posts.length === sent, `${message.slice(0, 90)}; sent: ${to || "nothing"}`);
      }, async (p) => {
        p.on("request", (q) => { if (q.method() === "POST") posts.push(q.url()); });
        await p.route(pattern, async (route) => {
          replaced++;
          await route.fulfill(await change(route.request()).catch((err) => ({ status: 500, body: err.message })));
        });
      });
    }
    const bytesOf = async (name) => Buffer.from((await live.request(live.ORIGINS[name], new URL(live.worldUrl(name)).pathname)).bytes);
    const json = (body) => ({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
    const world = await bytesOf("hana"), unsigned = JSON.parse(world); delete unsigned.proof;
    const { proof, ...changed } = JSON.parse(world);
    const scene = Buffer.from((await live.request(live.ORIGINS.hana, new URL(changed.entry.scene, changed.id).pathname)).bytes); scene[scene.length - 9] ^= 1;
    const descriptorA = Buffer.from((await live.request(live.ORIGINS.alice, "/.well-known/weave-node.json")).bytes);
    const at = "https://hana.example:8444/**";
    const forged = (await live.request(live.ORIGINS.hana, "/.well-known/weave-node.json")).json; // correct in every field but the signature
    const flipped = Buffer.from(forged.proof.value, "base64url"); flipped[50] ^= 1; forged.proof.value = flipped.toString("base64url");
    await hostile("unsigned world refused", "E_WORLD_MISMATCH", `${at}/world.json`, async () => json(JSON.stringify(unsigned)));
    await hostile("modified world refused", "E_WORLD_MISMATCH", `${at}/world.json`, async () => json(JSON.stringify({ ...changed, title: "x", proof })));
    await hostile("modified scene refused", "E_ASSET_MISMATCH", `${at}/world.glb`, async () => ({ ...json(scene), contentType: "model/gltf-binary" }));
    await hostile("descriptor of another node refused", "E_ISSUER", `${at}/weave-node.json`, async () => json(descriptorA), { sent: 0 });
    await hostile("forged descriptor signature refused", "E_SIGNATURE_INVALID", `${at}/weave-node.json`, async () => json(canonicalize(forged)), { sent: 0 });
    await hostile("grant for another world refused", "another world or session", `${at}/arrive/consume`, async (request) => {
      // The node really grants the token; only the world in its answer changes.
      const real = await live.request(live.ORIGINS.hana, "/arrive/consume", { method: "POST", raw: request.postData() });
      if (real.status !== 200) throw new Error(`node answered ${real.status}`);
      return json(JSON.stringify({ ...real.json, world: "https://hana.example:8444/worlds/other/world.json" }));
    });

    await hostile("redirect refused", "Failed to fetch", `${at}/weave-node.json`, async () => ({ status: 302, headers: { location: "https://alice.example:8443/.well-known/weave-node.json", "access-control-allow-origin": "*" } }), { sent: 0 });

    // B changes its keys, on a copy of its state. The compiled-in anchor stays the same.
    const copy = mkdtempSync(join(tmpdir(), "chw-e2e-"));
    try {
      cpSync(live.TLS, copy, { recursive: true, verbatimSymlinks: true });
      const state = stateFor("hana", copy), recoveryDir = join(copy, "recovery");
      const restart = async () => { await live.stopNode(nodeProcs.hana); nodeProcs.hana = live.startNode("hana", 8444, [], { P0_TLS_DIR: copy }); if (!(await waitNodes())) throw new Error("node B failed to restart"); };
      const enter = () => withPage((p) => p.evaluate(async () => {
        const message = await window.__P0__.traverse().then(() => "entered", (e) => e.message);
        const key = Object.keys(localStorage).find((k) => k.includes("hana"));
        return { message, world: window.__P0__.status().world, seq: key ? JSON.parse(localStorage.getItem(key)).seq : null };
      }));
      const { pin } = await state.rotate();
      await restart();
      const rotated = await enter();
      check("follows a key rotation", rotated.message === "entered" && rotated.world.includes("neon-alley") && rotated.seq === pin.seq, `${rotated.message}; pin moved to seq ${rotated.seq}`);
      await state.recover({ recoveryPath: join(recoveryDir, readdirSync(recoveryDir).find((f) => f.startsWith("hana-"))), nextRecoveryPath: join(recoveryDir, "hana-next.key.json") });
      await restart();
      const recovered = await enter();
      check("recovery needs a new anchor", recovered.message.includes("E_RECOVERY_UNVERIFIABLE") && recovered.world.includes("pixel-rooftop"), recovered.message.slice(0, 110));
    } finally { rmSync(copy, { recursive: true, force: true }); }

    // Room-full fallback: new page, B restarted with --room-full, expect single-player entry.
    try {
      page = await browser.newPage();
      attach(page);
      await live.stopNode(nodeProcs.hana);
      startNode("hana", 8444, ["--room-full"]);
      if (!(await waitNodes())) throw new Error("room-full node failed to start");
      await page.goto(BASE, { waitUntil: "load", timeout: LOAD_MS });
      await page.waitForFunction(() => window.__P0__?.status().world, null, { timeout: LOAD_MS });
      await page.evaluate(() => window.__P0__.teleportToPortal());
      await page.keyboard.press("KeyE");
      await page.waitForFunction(() => document.querySelector("#portalDialog")?.open === true, null, { timeout: 5000 });
      await page.locator("#enterBtn").click();
      await page.waitForFunction(() => window.__P0__?.status().world?.includes("neon-alley"), null, { timeout: 20000 });
      const rf = await page.evaluate(() => window.__P0__.status());
      report.roomFull = { world: rf.world, singlePlayer: rf.singlePlayer };
      if (!rf.singlePlayer) failed++;
      console.log(`room-full fallback: ${rf.singlePlayer ? "PASS" : "FAIL"}`);
      await page.close();
    } catch (err) {
      failed++;
      report.roomFull = { error: err.message };
      console.log(`room-full fallback: FAIL (${err.message})`);
    }

    // Rollback: fresh page at A, node B down, attempt traversal.
    try {
      page = await browser.newPage();
      attach(page);
      await live.stopNode(nodeProcs.hana);
      await page.goto(BASE, { waitUntil: "load", timeout: LOAD_MS });
      await page.waitForFunction(() => window.__P0__?.status().world, null, { timeout: LOAD_MS });
      await page.evaluate(() => window.__P0__.teleportToPortal());
      await page.keyboard.press("KeyE");
      await page.waitForFunction(() => document.querySelector("#portalDialog")?.open === true, null, { timeout: 5000 });
      const before = await page.evaluate(() => window.__P0__.status());
      await page.locator("#enterBtn").click();
      await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("traversal failed"), null, { timeout: 15000 });
      const after = await page.evaluate(() => window.__P0__.status());
      report.rollback = { before: before.world, after: after.world, toast: await page.locator("#toast").textContent() };
      const ok = after.world === before.world;
      if (!ok) failed++;
      console.log(`rollback (node B down): ${ok ? "PASS" : "FAIL"}`);
    } catch (err) {
      failed++;
      report.rollback = { error: err.message };
      console.log(`rollback: FAIL (${err.message})`);
    }
  } else {
    await page.goto(`${BASE}?failPortal=1`, { waitUntil: "load", timeout: 20000 });
    await page.waitForFunction(() => window.__P0__?.status().world, null, { timeout: 20000 });
    await page.evaluate(() => window.__P0__.teleportToPortal());
    await page.keyboard.press("KeyE");
    await page.waitForFunction(() => document.querySelector("#portalDialog")?.open === true, null, { timeout: 5000 });
    const before = await page.evaluate(() => window.__P0__.status());
    await page.locator("#enterBtn").click();
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("traversal failed"), null, { timeout: 15000 });
    const after = await page.evaluate(() => window.__P0__.status());
    report.rollback = { before: before.world, after: after.world, toast: await page.locator("#toast").textContent() };
    if (after.world !== before.world) failed++;
    console.log(`rollback (simulated): ${after.world === before.world ? "PASS" : "FAIL"}`);
  }

  const times = report.jumps.filter((j) => j.ok).map((j) => j.elapsedMs).sort((a, b) => a - b);
  if (times.length) {
    const q = (p) => times[Math.min(times.length - 1, Math.floor(p * (times.length - 1)))];
    report.p50 = q(0.5);
    report.p95 = q(0.95);
    console.log(`warm traversal p50=${report.p50}ms p95=${report.p95}ms; cold start=${report.coldStartMs}ms`);
  }
} catch (err) {
  failed++;
  console.error("e2e error:", err.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  await live?.stopAll();
}

report.ok = failed === 0;
if (process.env.P0_REPORT_OUT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.env.P0_REPORT_OUT, JSON.stringify({ suite: "live-browser", generatedAt: new Date().toISOString(), ...report }, null, 2));
}
console.log(`\nRESULT: ${failed === 0 ? "PASS" : "FAIL"} (${report.jumps.filter((j) => j.ok).length}/10 jumps, ${report.mode}, cold ${report.coldStartMs}ms, p95 ${report.p95}ms)`);
if (failed) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

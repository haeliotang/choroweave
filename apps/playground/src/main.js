// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import "@babylonjs/loaders/glTF";
import { checkManifest } from "@choroweave/crypto";
import { createTrust, fetchBytes, newArriveProof, openScene, randomId } from "./trust.js";

/**
 * P0 playground: load a World Bundle, roam, and traverse a CHW_portal.
 * The mode is fixed when the client is built, never by the URL:
 *  - fixture (default build and `pnpm dev`): local unsigned /worlds paths only.
 *  - live (built with CHOROWEAVE_TRUST_FILE): real HTTPS nodes, everything
 *    verified against the compiled-in trust anchors, one-time arrive tokens.
 */

const FIXTURES = {
  "https://alice.example/worlds/pixel-rooftop/world.json": "/pixel-rooftop/world.json",
  "https://hana.example/worlds/neon-alley/world.json": "/neon-alley/world.json",
};
const LIVE = {
  "pixel-rooftop": "https://alice.example:8443/worlds/pixel-rooftop/world.json",
  "neon-alley": "https://hana.example:8444/worlds/neon-alley/world.json",
};
const SHORT_IDS = { "pixel-rooftop": "/pixel-rooftop/world.json", "neon-alley": "/neon-alley/world.json" };
const PORTAL_RADIUS = 3.4;
const PREFETCH_RADIUS = 7.0;
const params = new URLSearchParams(location.search);
const TRUST_FILE = __CHOROWEAVE_TRUST__; // null in fixture builds
const IS_LIVE = TRUST_FILE !== null;
const FAIL_DEMO = params.has("failPortal");
const DEFAULT_LIMIT = 8 * 1024 * 1024;

const canvas = document.getElementById("renderCanvas");
const engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: true, antialias: true });
const state = { active: null, busy: false, prefetched: new Map(), failedOnce: false, trust: null, mode: IS_LIVE ? "live" : "fixture" };
const budget = { used: 0, limit: DEFAULT_LIMIT, aborted: false };
const SOURCE_URL = typeof __CHOROWEAVE_SOURCE_URL__ !== "undefined" ? __CHOROWEAVE_SOURCE_URL__ : "https://github.com/haeliotang/choroweave";
document.getElementById("sourceLink")?.setAttribute("href", SOURCE_URL);
const ui = {
  loading: document.getElementById("loading"),
  loadingText: document.getElementById("loadingText"),
  toast: document.getElementById("toast"),
  title: document.getElementById("worldTitle"),
  sub: document.getElementById("worldSub"),
  prompt: document.getElementById("portalPrompt"),
  promptTitle: document.getElementById("portalTitle"),
  fps: document.getElementById("fps"),
  dialog: document.getElementById("portalDialog"),
  dialogTitle: document.getElementById("dialogTitle"),
  dialogMeta: document.getElementById("dialogMeta"),
  enter: document.getElementById("enterBtn"),
  cancel: document.getElementById("cancelBtn"),
};

function showLoading(text) { ui.loadingText.textContent = text; ui.loading.classList.add("show"); }
function hideLoading() { ui.loading.classList.remove("show"); }
let toastTimer;
function showToast(message) {
  ui.toast.textContent = message;
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), 7000);
}

/** Fixture mode only: worlds come from the same origin as the client and carry no signature. */
async function fetchLocalManifest(url) {
  const manifest = JSON.parse(new TextDecoder().decode(await fetchBytes(new URL(url, location.href).href, 65536)));
  return checkManifest(manifest, manifest.id);
}

function resolveLocal(canonicalUrl) {
  if (IS_LIVE) return canonicalUrl;
  return FIXTURES[canonicalUrl] ?? (() => { throw new Error("target is not part of the local P0 fixture"); })();
}

async function loadWorld(url, { issuer, canonicalHint } = {}) {
  const manifest = IS_LIVE ? await state.trust.openWorld(url, { issuer }) : await fetchLocalManifest(url);
  const sceneBytes = await openScene(new URL(manifest.entry.scene, new URL(url, location.href)).href, manifest.entry.digest);
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0.04, 0.05, 0.08, 1);

  const hemi = new HemisphericLight("hemi", new Vector3(0.3, 1, 0.2), scene);
  hemi.intensity = 0.85;
  const sun = new DirectionalLight("sun", new Vector3(-0.4, -1, 0.5), scene);
  sun.intensity = 1.1;

  const spawn = manifest.spawn.position;
  const camera = new UniversalCamera("camera", new Vector3(spawn[0], spawn[1] + 1.65, spawn[2]), scene);
  camera.minZ = 0.05;
  camera.maxZ = 400;
  camera.speed = 0.18;
  camera.inertia = 0.55;
  camera.angularSensibility = 1400;
  camera.keysUp = [38, 87];
  camera.keysDown = [40, 83];
  camera.keysLeft = [37, 65];
  camera.keysRight = [39, 68];
  // SHP §5.5: rotationY 0 faces +Z, right-handed about +Y.
  const yaw = ((manifest.spawn.rotationY ?? 0) * Math.PI) / 180;
  camera.setTarget(new Vector3(spawn[0] + Math.sin(yaw), spawn[1] + 1.55, spawn[2] + Math.cos(yaw)));
  camera.attachControl(canvas, true);
  scene.activeCamera = camera;

  try {
    const container = await LoadAssetContainerAsync(sceneBytes, scene, { pluginExtension: ".glb" });
    container.addAllToScene();
  } catch (err) {
    scene.dispose();
    throw new Error(`failed to load ${manifest.entry.scene}: ${err.message}`);
  }

  // The portal's place in this world is its `entity` node; `anchor` is a pose in the target world (SHP §5.5).
  let portal = manifest.portals[0] || null;
  const portalPose = portal ? findPortalPose(scene, portal.entity) : null;
  if (portal && !portalPose) {
    showToast(`portal ${portal.id} disabled: scene has no node "${portal.entity}"`);
    portal = null;
  }
  budget.limit = portal?.policy?.maxPrefetchBytes ?? DEFAULT_LIMIT;
  budget.used = 0;
  budget.aborted = false;

  return {
    id: (canonicalHint || manifest.id).replace(/^https:\/\/[^/]+/, "").replace(/\/world\.json$/, "").split("/").pop(),
    canonicalId: manifest.id,
    localUrl: url,
    manifest,
    scene,
    camera,
    portal,
    portalPose,
  };
}

function updateHud(world) {
  ui.title.textContent = world.manifest.title;
  ui.sub.textContent = `${world.manifest.id} · ${world.manifest.portals.length} portal(s)${IS_LIVE ? " · LIVE" : ""}`;
}
function updateUrl(world) {
  const url = new URL(location.href);
  url.searchParams.set("world", world.id);
  history.replaceState(null, "", url);
}
function findPortalPose(scene, entity) {
  const node = scene.getNodeByName(entity);
  if (!node) return null;
  const matrix = node.computeWorldMatrix(true);
  const forward = Vector3.TransformNormal(new Vector3(0, 0, 1), matrix);
  forward.y = 0;
  return { position: matrix.getTranslation(), forward: forward.normalize() };
}
function portalDistance(world) {
  const { x, y, z } = world.portalPose.position;
  return Vector3.Distance(world.camera.position, new Vector3(x, y + 1.2, z));
}
function nearPortal(world) {
  return Boolean(world.portal) && portalDistance(world) < PORTAL_RADIUS;
}

function openPortalDialog(world) {
  const portal = world.portal;
  if (!portal || state.busy) return;
  ui.dialogTitle.textContent = `Enter ${portal.title || "another world"}?`;
  let host = "unknown";
  try { host = new URL(portal.target.url).host; } catch { /* keep */ }
  ui.dialogMeta.textContent = `${portal.target.url} · handoff: ${portal.handoff} · policy: confirm ${portal.policy.confirm}${host ? ` · ${host}` : ""}`;
  ui.enter.disabled = false;
  ui.enter.textContent = "Enter";
  ui.enter.onclick = () => { ui.dialog.close(); traverse(world.portal).catch(() => {}); };
  ui.cancel.onclick = () => ui.dialog.close();
  ui.dialog.showModal();
}

/** `/nodes/{radio}/translation` allows exactly the node named radio. */
function tryWritePointer(pointer) {
  const wl = state.active?.manifest?.capabilities?.sync?.whitelist || [];
  return { ok: wl.some((p) => p.replace(/^\/nodes\/\{([A-Za-z_][A-Za-z0-9_]*)\}\//, "/nodes/$1/") === pointer), pointer };
}

const PREFETCH_RETRY_MS = 30_000;
async function prefetch(world) {
  const portal = world.portal;
  if (!portal || portal.policy?.prefetch === "none") return;
  const url = portal.target.url, last = state.prefetched.get(url);
  if (last && !(last.failedAt && Date.now() - last.failedAt > PREFETCH_RETRY_MS)) return;
  state.prefetched.set(url, { inflight: true });
  try {
    if (IS_LIVE) await state.trust.openWorld(url, { issuer: portal.target.issuer, budget });
    else await fetchLocalManifest(resolveLocal(url));
    state.prefetched.set(url, { ok: true });
  } catch (err) {
    if (err.code === "E_PREFETCH_BUDGET") { budget.aborted = true; state.prefetched.set(url, { aborted: err.code }); }
    else state.prefetched.set(url, { failedAt: Date.now() });
  }
}

async function postJson(url, body) {
  const res = await fetch(url, { method: "POST", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const doc = await res.json();
  if (!res.ok) throw Object.assign(new Error(`arrive failed: ${doc.error || res.status}`), { code: doc.error });
  return doc;
}
async function arrive(origin, targetWorld) {
  const sessionId = randomId(), { secret, proofHash } = await newArriveProof();
  const { token } = await postJson(`${origin}/arrive`, { targetWorld, sessionId, nonce: randomId(), proofHash });
  const granted = await postJson(`${origin}/arrive/consume`, { token, secret });
  if (granted.world !== targetWorld || granted.sessionId !== sessionId) throw new Error("node granted another world or session");
  return { sessionId };
}

async function traverse(portal) {
  // The browser's own record of a recent click or key press; no caller can claim one.
  if (!navigator.userActivation.isActive) throw Object.assign(new Error("E_GESTURE_REQUIRED"), { code: "E_GESTURE_REQUIRED" });
  if (state.busy) return;
  state.busy = true;
  showLoading(`traversing to ${portal.title || "target world"}…`);
  const previous = state.active;
  let next = null;
  try {
    if (FAIL_DEMO && !state.failedOnce) { state.failedOnce = true; throw new Error("simulated target node offline (demo)"); }
    let singlePlayer = false;
    if (IS_LIVE) {
      const target = new URL(portal.target.url);
      await state.trust.openNode(target.origin); // before anything is sent to the target
      try {
        await arrive(target.origin, portal.target.url);
      } catch (err) {
        if (err.code === "E_ROOM_FULL") {
          singlePlayer = true;
          showToast("target room is full — entering single-player preview");
        } else {
          throw err;
        }
      }
    }
    const local = resolveLocal(portal.target.url);
    next = await loadWorld(local, { issuer: portal.target.issuer, canonicalHint: portal.target.url });
    next.singlePlayer = singlePlayer;
    state.active = next;
    if (previous && previous !== next) previous.scene.dispose();
    updateHud(next);
    updateUrl(next);
    ui.prompt.classList.remove("show");
  } catch (err) {
    if (next) next.scene.dispose();
    showToast(`traversal failed: ${err.message} — stayed in ${previous ? previous.manifest.title : "current world"}`);
    throw err;
  } finally {
    state.busy = false;
    hideLoading();
  }
}

function frame() {
  const world = state.active;
  if (!world) return;
  const pos = world.camera.position;
  ui.fps.textContent = `${engine.getFps().toFixed(0)} fps · ${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)}`;
  if (!world.portal || state.busy) { ui.prompt.classList.remove("show"); return; }
  const dist = portalDistance(world);
  if (dist < PREFETCH_RADIUS) prefetch(world);
  if (dist < PORTAL_RADIUS) { ui.promptTitle.textContent = world.portal.title || "portal"; ui.prompt.classList.add("show"); }
  else ui.prompt.classList.remove("show");
}

function interact() {
  const world = state.active;
  if (!world || state.busy || ui.dialog.open) return;
  if (nearPortal(world)) openPortalDialog(world);
}
document.addEventListener("keydown", (e) => {
  if (e.code === "KeyE") { e.preventDefault(); interact(); }
  if (e.code === "Escape" && ui.dialog.open) ui.dialog.close();
});
canvas.addEventListener("click", () => { if (!ui.dialog.open) interact(); });

engine.runRenderLoop(() => { if (state.active) state.active.scene.render(); frame(); });
window.addEventListener("resize", () => engine.resize());
window.addEventListener("error", (e) => showToast(e.message || "runtime error"));

async function boot() {
  const short = params.get("world") || "pixel-rooftop";
  showLoading("loading world…");
  try {
    if (IS_LIVE) {
      state.trust = await createTrust(TRUST_FILE);
      state.active = await loadWorld(LIVE[short] || LIVE["pixel-rooftop"]);
    } else {
      state.active = await loadWorld(SHORT_IDS[short] || SHORT_IDS["pixel-rooftop"]);
    }
    updateHud(state.active);
    ui.prompt.classList.remove("show");
  } catch (err) {
    showToast(`failed to load P0 world: ${err.message}`);
  } finally { hideLoading(); }

  window.__P0__ = {
    status: () => ({
      mode: state.mode,
      world: state.active?.manifest.id ?? null,
      busy: state.busy,
      nearPortal: state.active ? nearPortal(state.active) : false,
      singlePlayer: Boolean(state.active?.singlePlayer),
      prefetched: [...state.prefetched.keys()],
      budget: { used: budget.used, limit: budget.limit, aborted: budget.aborted },
      trust: state.trust?.anchors ?? [],
    }),
    traverse: () => (state.active?.portal ? traverse(state.active.portal) : Promise.reject(new Error("no portal"))),
    enterDialog: () => (state.active ? openPortalDialog(state.active) : null),
    teleportToPortal: () => {
      const w = state.active;
      if (!w?.portal) return false;
      const { position: p, forward: f } = w.portalPose;
      w.camera.position = new Vector3(p.x + f.x * 1.6, p.y + 1.65, p.z + f.z * 1.6);
      w.camera.setTarget(new Vector3(p.x, p.y + 1.2, p.z));
      return true;
    },
    cameraPose: () => {
      const c = state.active?.camera;
      if (!c) return null;
      c.computeWorldMatrix(true);
      return { position: c.position.asArray(), forward: c.getDirection(Vector3.Forward(true)).asArray() };
    },
    lowerPrefetchLimit: (bytes) => { budget.limit = Math.min(budget.limit, bytes); },
    tryWritePointer,
  };
  window.dispatchEvent(new CustomEvent("p0-ready"));
}
boot();

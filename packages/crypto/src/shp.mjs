// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** SHP v0.2 checks shared by the node, the browser client and weave-check. */
import { digest, verifyDocument } from "./document.mjs";
import { fromBase64url, isObject, requireMembers } from "./encoding.mjs";
import { fail } from "./errors.mjs";

export const VERSION = "0.2";
export const IDENTITY_PATH = "/.well-known/weave-identity.json";
export const DESCRIPTOR_PATH = "/.well-known/weave-node.json";
export const LIMITS = Object.freeze({ manifest: 65536, descriptor: 65536, identity: 1024 * 1024, scene: 64 * 1024 * 1024 });

const HOST = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOCAL = /(?:^|\.)(?:localhost|local|internal|lan|home|corp|intranet|arpa)$/;

/**
 * A world URL that a client may open: canonical https, public DNS name, no
 * credentials, query, fragment, escapes or dot segments. IP addresses are refused
 * because an identity is always a name. DNS rebinding is not covered here.
 */
export function isWorldUrl(text) {
  if (typeof text !== "string" || text.length > 2048) return false;
  let u;
  try { u = new URL(text); } catch { return false; }
  return u.href === text && u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash
    && HOST.test(u.hostname) && !LOCAL.test(u.hostname)
    && /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/.test(u.pathname) && !/[?#]$/.test(text);
}

/** The one spelling of the identity of an origin: did:web:<host>[%3A<port>]. */
export function didForOrigin(origin) {
  let u;
  try { u = new URL(origin); } catch { fail("E_ORIGIN", "malformed origin"); }
  if (u.origin !== origin || u.protocol !== "https:" || !HOST.test(u.hostname)) fail("E_ORIGIN", "origin must be https with a plain host name");
  return `did:web:${u.hostname}${u.port ? `%3A${u.port}` : ""}`;
}
export function originForDid(did) {
  const m = /^did:web:([a-z0-9.-]+)(?:%3A([1-9]\d{0,4}))?$/.exec(did);
  const origin = m && `https://${m[1]}${m[2] ? `:${m[2]}` : ""}`;
  let same = false;
  try { same = Boolean(origin) && didForOrigin(origin) === did; } catch { /* rejected below */ }
  if (!same) fail("E_ISSUER", "identity must be did:web:<host>[%3A<port>]");
  return origin;
}

const isPath = (p) => typeof p === "string" && /^scene\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.glb$/.test(p);

export async function verifyDescriptor(provider, policy, bytes, { origin, identity, now }) {
  const did = didForOrigin(origin);
  if (identity.id !== did) fail("E_ISSUER", "identity does not belong to this origin");
  const d = await verifyDocument(provider, policy, bytes, { type: "node-descriptor", issuer: did, keys: identity.keys, now });
  requireMembers(d, ["type", "schemaVersion", "protocol", "node", "identity", "capabilities", "worlds", "proof"], "descriptor");
  if (d.type !== "node-descriptor" || d.schemaVersion !== VERSION || d.protocol?.name !== "SHP" || !Array.isArray(d.protocol.versions) || !d.protocol.versions.includes(VERSION)) fail("E_VERSION_UNSUPPORTED", "not an SHP 0.2 descriptor");
  if (d.node?.id !== did || d.node.origin !== origin) fail("E_ISSUER", "descriptor names another node");
  requireMembers(d.protocol, ["name", "versions"], "protocol");
  requireMembers(d.node, ["id", "origin"], "node");
  requireMembers(d.identity, ["generation", "seq", "head"], "identity");
  const { generation, seq, head } = identity.pin;
  if (d.identity?.generation !== generation || d.identity.seq !== seq || d.identity.head !== head) fail("E_IDENTITY_STALE", "descriptor and identity log do not match");
  if (!Array.isArray(d.worlds) || d.worlds.length > 256) fail("E_FORMAT", "malformed worlds list");
  if (!isObject(d.capabilities)) fail("E_FORMAT", "capabilities must be an object");
  for (const w of d.worlds) {
    requireMembers(w, ["url", "title", "digest"], "listed world");
    if (!isWorldUrl(w.url) || typeof w.title !== "string" || !/^sha384:[0-9a-f]{96}$/.test(w.digest)) fail("E_FORMAT", "malformed listed world");
  }
  return d;
}

/** Fields that decide what is loaded and trusted. The full format is schemas/world-manifest.schema.json. */
export function checkManifest(m, url) {
  if (!isObject(m)) fail("E_FORMAT", "manifest must be an object");
  if (m.schemaVersion !== VERSION || m.protocol?.name !== "SHP" || m.protocol.version !== VERSION) fail("E_VERSION_UNSUPPORTED", "not an SHP 0.2 manifest");
  if (m.id !== url) fail("E_WORLD_MISMATCH", "manifest id differs from its URL");
  if (!isPath(m.entry?.scene) || !/^sha256:[0-9a-f]{64}$/.test(m.entry.digest)) fail("E_FORMAT", "entry needs a scene path and its digest");
  if (!Array.isArray(m.portals)) fail("E_FORMAT", "portals must be an array");
  for (const p of m.portals) {
    if (!isWorldUrl(p?.target?.url)) fail("E_TARGET", "portal target is not an enterable world URL");
    originForDid(p.target.issuer);
  }
  return m;
}

/**
 * Accept a world only if the origin's verified descriptor lists exactly these
 * bytes and the expected issuer signed them. There is no unsigned success.
 */
export async function verifyWorld(provider, policy, bytes, { url, descriptor, issuer, identity, now }) {
  if (bytes.length > LIMITS.manifest) fail("E_TOO_LARGE", "manifest too large");
  const listed = descriptor.worlds.filter((w) => w?.url === url);
  if (listed.length !== 1) fail("E_WORLD_UNLISTED", "world is not listed by its node");
  if (listed[0].digest !== (await digest(provider, "SHA-384", bytes))) fail("E_WORLD_MISMATCH", "manifest differs from the one its node lists");
  const m = await verifyDocument(provider, policy, bytes, { type: "world-manifest", issuer, keys: identity.keys, now });
  if (m.author?.did !== issuer) fail("E_ISSUER", "author and signer differ");
  return checkManifest(m, url);
}

/** Check scene bytes against the signed digest and refuse references to unsigned files. */
export async function verifyScene(provider, bytes, expected) {
  if ((await digest(provider, "SHA-256", bytes)) !== expected) fail("E_ASSET_MISMATCH", "scene digest does not match the manifest");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let gltf;
  try {
    if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) throw 0;
    let at = 12;
    for (; at < bytes.length; at += 8 + view.getUint32(at, true)) {
      const isJson = view.getUint32(at + 4, true) === 0x4e4f534a;
      if (isJson !== (at === 12)) throw 0; // exactly one JSON chunk, and it comes first
      if (isJson) gltf = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(20, 20 + view.getUint32(at, true))));
    }
    if (at !== bytes.length || !gltf) throw 0;
  } catch { fail("E_FORMAT", "scene is not a glTF 2.0 binary"); }
  const visit = (v) => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!isObject(v)) return undefined;
    if (Object.hasOwn(v, "uri") && !(typeof v.uri === "string" && v.uri.startsWith("data:"))) fail("E_SCENE_EXTERNAL", "scene must be self-contained");
    return Object.values(v).forEach(visit);
  };
  visit(gltf);
  return bytes;
}

export const checkSecret = (text) => fromBase64url(text, 32);


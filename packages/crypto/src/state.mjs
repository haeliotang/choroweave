// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * Owner state of one identity. A change builds a complete new revision, verifies
 * it with the ordinary verifier and then switches one symlink. A crash leaves
 * either the old or the new state; an unswitched revision was never published
 * and is discarded.
 *
 *   <dir>/current -> revisions/<n>
 *   revisions/<n>/owner/{identity-admin,author}.key.json   stays with the owner
 *   revisions/<n>/server/{node.key.json,identity.json,pin.json,worlds/<name>/...}   goes to the node
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { canonicalBytes, parseCanonical } from "./encoding.mjs";
import { digest, signDocument, verifyDocument } from "./document.mjs";
import { fail } from "./errors.mjs";
import { syncDirectory, withLock, writeFileAtomic } from "./files.mjs";
import { MAX_ENTRIES, appendEntry, checkPin, encodeLog, inspectIdentity, verifyIdentity } from "./identity.mjs";
import { generateKey, publicRecord, readKeyFile, writeKeyFile, writeNewKeyFile } from "./keystore.mjs";
import { checkManifest, isWorldUrl, LIMITS, originForDid, verifyScene } from "./shp.mjs";

const PURPOSES = ["identity-admin", "node", "author"];
const place = { "identity-admin": "owner", author: "owner", node: "server" };
export const keyPath = (revision, purpose) => join(revision, place[purpose], `${purpose}.key.json`);
export const currentRevision = (dir) => join(dir, "revisions", readlinkSync(join(dir, "current")).split("/").pop());
const read = (path) => new Uint8Array(readFileSync(path));
const readPin = (server) => checkPin(parseCanonical(read(join(server, "pin.json")), 4096));

/** Worlds are plain manifests plus their scene. Signing binds the exact bytes that will be served. */
async function writeWorlds(ctx, revision, id, author, worlds) {
  const urls = new Set();
  for (const { name, manifest, scene } of worlds) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) fail("E_FORMAT", "invalid world name");
    if (!isWorldUrl(manifest.id)) fail("E_TARGET", "world id is not an enterable URL");
    // Otherwise the node would list a world that nobody can enter.
    if (new URL(manifest.id).origin !== originForDid(id) || !manifest.id.endsWith("/world.json")) fail("E_TARGET", `world id must be ${originForDid(id)}/…/world.json`);
    if (urls.has(manifest.id)) fail("E_TARGET", "two worlds have the same id");
    urls.add(manifest.id);
    const { proof, ...unsigned } = manifest;
    const document = { ...unsigned, author: { ...unsigned.author, did: id }, entry: { ...unsigned.entry, digest: await digest(ctx.provider, "SHA-256", scene) } };
    checkManifest(document, document.id);
    await verifyScene(ctx.provider, scene, document.entry.digest);
    const signed = canonicalBytes(await signDocument(ctx.provider, ctx.policy, { document, type: "world-manifest", issuer: id, key: author, created: ctx.now() }));
    if (signed.length > LIMITS.manifest) fail("E_TOO_LARGE", "manifest too large");
    const base = join(revision, "server", "worlds", name);
    mkdirSync(dirname(join(base, document.entry.scene)), { recursive: true });
    writeFileAtomic(join(base, "world.json"), signed);
    writeFileAtomic(join(base, document.entry.scene), scene);
  }
}
export function readWorlds(revision) {
  return readServedWorlds(join(revision, "server"));
}
function readServedWorlds(server) {
  const base = join(server, "worlds");
  return readdirSync(base).sort().map((name) => {
    const bytes = read(join(base, name, "world.json")), manifest = JSON.parse(new TextDecoder().decode(bytes));
    return { name, bytes, manifest, scene: read(join(base, name, manifest.entry.scene)) };
  });
}

/**
 * `passphrase` protects the owner keys. The node process must know `nodePassphrase`, so the two must differ.
 */
export function openState(dir, { provider, policy, passphrase = null, nodePassphrase = null, recoveryPassphrase = passphrase, now = Date.now, step = () => {} }) {
  const ctx = { provider, policy, now };
  const passphraseFor = (purpose) => (purpose === "node" ? nodePassphrase : passphrase);
  const checkPassphrases = () => { if (passphrase !== null && [passphrase, recoveryPassphrase].includes(nodePassphrase)) fail("E_PASSPHRASE", "the node passphrase must differ from the owner and recovery passphrases"); };
  const loadKey = (revision, id, purpose) => readKeyFile(keyPath(revision, purpose), provider, policy, { id, purpose, passphrase: passphraseFor(purpose) });
  const loadLog = (revision) => JSON.parse(readFileSync(join(revision, "server", "identity.json"), "utf8"));

  /** Build, verify, switch, then destroy private keys that are no longer active. */
  async function publish({ id, log, keys, worlds, previous }) {
    checkPassphrases();
    const revisions = join(dir, "revisions"), pending = join(revisions, "pending");
    rmSync(pending, { recursive: true, force: true });
    for (const sub of ["owner", "server/worlds"]) mkdirSync(join(pending, sub), { recursive: true, mode: 0o700 });
    for (const key of keys) await writeKeyFile(keyPath(pending, key.purpose), provider, policy, id, key, passphraseFor(key.purpose));
    step("keys");
    const bytes = encodeLog(log);
    writeFileAtomic(join(pending, "server", "identity.json"), bytes);
    await writeWorlds(ctx, pending, id, keys.find((k) => k.purpose === "author"), worlds);
    step("worlds");
    const identity = previous
      ? await verifyIdentity(provider, policy, read(join(pending, "server", "identity.json")), { pin: previous.pin, now: now() })
      : await inspectIdentity(provider, policy, read(join(pending, "server", "identity.json")), id, now());
    writeFileAtomic(join(pending, "server", "pin.json"), canonicalBytes(identity.pin));
    for (const w of readWorlds(pending)) await verifyDocument(provider, policy, w.bytes, { type: "world-manifest", issuer: id, keys: identity.keys, now: now() });
    for (const purpose of PURPOSES) {
      const { kid } = await loadKey(pending, id, purpose);
      if (!identity.keys.some((k) => k.kid === kid && k.purpose === purpose)) fail("E_KEYSTORE", "stored key is not in the log");
    }
    step("verified");
    const name = String(previous ? Number(readlinkSync(join(dir, "current")).split("/").pop()) + 1 : 0), target = join(revisions, name);
    rmSync(target, { recursive: true, force: true }); // left by a crash between rename and switch; never published
    renameSync(pending, target);
    syncDirectory(revisions);
    step("renamed");
    rmSync(join(dir, ".next"), { force: true });
    symlinkSync(join("revisions", name), join(dir, ".next"));
    renameSync(join(dir, ".next"), join(dir, "current"));
    syncDirectory(dir);
    step("switched");
    destroyRetiredKeys();
    return identity;
  }
  function destroyRetiredKeys() {
    const active = currentRevision(dir), revisions = join(dir, "revisions");
    for (const name of readdirSync(revisions)) {
      const revision = join(revisions, name);
      if (revision !== active) for (const purpose of PURPOSES) rmSync(keyPath(revision, purpose), { force: true });
    }
  }
  /** Every change also finishes what a crash after the last switch left undone. */
  const locked = (action) => withLock(dir, () => { if (existsSync(join(dir, "current"))) destroyRetiredKeys(); return action(); });
  const newKeys = (purposes) => Promise.all(purposes.map((p) => generateKey(provider, policy, p)));

  function checkRecoveryPath(path) {
    // Compare the directories themselves: names can differ in case or lead through symlinks.
    const own = statSync(dir);
    let at = dirname(resolve(path));
    while (!existsSync(at)) at = dirname(at);
    let inside = false;
    for (at = realpathSync(at); ; at = dirname(at)) {
      const st = statSync(at);
      inside ||= st.dev === own.dev && st.ino === own.ino;
      if (at === dirname(at)) break;
    }
    if (inside) fail("E_RECOVERY_LOCATION", "the recovery key must be stored outside the identity directory");
    if (existsSync(path)) fail("E_EXISTS", "recovery key file already exists");
  }
  async function newRecoveryKey(id, path) {
    checkPassphrases();
    checkRecoveryPath(path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const key = await generateKey(provider, policy, "recovery");
    try { await writeNewKeyFile(path, provider, policy, id, key, recoveryPassphrase); } catch (err) { if (err.code === "EEXIST") fail("E_EXISTS", "recovery key file already exists"); throw err; }
    return readKeyFile(path, provider, policy, { id, purpose: "recovery", passphrase: recoveryPassphrase }); // proves the stored copy works before it is relied on
  }
  async function inspect() {
    const revision = currentRevision(dir), log = loadLog(revision);
    return { revision, log, identity: await verifyIdentity(provider, policy, read(join(revision, "server", "identity.json")), { pin: readPin(join(revision, "server")), now: now() }) };
  }

  /**
   * The state that a new trust anchor may name. Checks every signature from the first entry, because the
   * anchor will be the only authority. An entry whose suite the policy no longer allows needs
   * `trustStoredPin`: the owner then relies on the pin stored at the last change.
   */
  async function inspectForAnchor({ trustStoredPin = false } = {}) {
    const { revision, log, identity } = await inspect();
    if (trustStoredPin) return identity;
    const full = await inspectIdentity(provider, policy, read(join(revision, "server", "identity.json")), log.id, now());
    if (full.pin.head !== identity.pin.head) fail("E_PIN_CONFLICT", "stored pin and log differ");
    return full;
  }

  return {
    inspect,
    inspectForAnchor,
    init: ({ id, recoveryPath, worlds }) => locked(async () => {
      if (existsSync(join(dir, "current"))) fail("E_EXISTS", "identity already exists");
      const recovery = await newRecoveryKey(id, recoveryPath);
      const keys = await newKeys(PURPOSES);
      const log = await appendEntry(provider, policy, { id, type: "inception", keys: keys.map(publicRecord), recovery, signer: keys[0], now: now() });
      return publish({ id, log, keys, worlds });
    }),
    /** Planned change. Needs the current admin key; keeps the recovery key. */
    rotate: ({ purposes = PURPOSES } = {}) => locked(async () => {
      if (!purposes.length || purposes.some((p) => !PURPOSES.includes(p))) fail("E_PURPOSE", "unknown key purpose");
      const { revision, log, identity } = await inspect();
      const admin = await loadKey(revision, log.id, "identity-admin");
      const keys = await Promise.all(PURPOSES.map((p) => (purposes.includes(p) ? generateKey(provider, policy, p) : loadKey(revision, log.id, p))));
      const next = await appendEntry(provider, policy, { id: log.id, log, type: "rotation", keys: keys.map(publicRecord), recovery: log.entries.at(-1).recovery, signer: admin, now: now() });
      return publish({ id: log.id, log: next, keys, worlds: readWorlds(revision), previous: identity });
    }),
    /**
     * After theft, loss or an algorithm break. Uses only the offline recovery key.
     * By default everything after the first entry of the current generation is dropped. That removes
     * a thief's entries and keeps the log short; every pin of this generation can still follow.
     */
    recover: ({ recoveryPath, nextRecoveryPath, keep }) => locked(async () => {
      const revision = currentRevision(dir), log = loadLog(revision);
      const shortest = log.entries.findIndex((e) => e.generation === log.entries.at(-1).generation) + 1;
      const entries = log.entries.slice(0, keep ?? shortest);
      if (entries.length > shortest && entries.length + 1 >= MAX_ENTRIES) fail("E_LOG_FULL", "the log would have no room for a later change; use a smaller keep");
      const signer = await readKeyFile(recoveryPath, provider, policy, { id: log.id, purpose: "recovery", passphrase: recoveryPassphrase });
      const last = entries.at(-1) ?? fail("E_FORMAT", "keep must leave at least the inception");
      if (last.recovery.pub !== signer.pub || last.generation !== log.entries.at(-1).generation) fail("E_RECOVERY_KEY", "this is not the committed recovery key");
      const recovery = await newRecoveryKey(log.id, nextRecoveryPath);
      const keys = await newKeys(PURPOSES);
      const next = await appendEntry(provider, policy, { id: log.id, log: { ...log, entries }, type: "recovery", keys: keys.map(publicRecord), recovery, signer, now: now() });
      const pin = { id: log.id, generation: last.generation, seq: last.seq, head: next.entries.at(-1).prev, recovery: signer.kid };
      return publish({ id: log.id, log: next, keys, worlds: readWorlds(revision), previous: { pin } });
    }),
    /** Re-sign changed worlds with the current author key. */
    updateWorlds: (worlds) => locked(async () => {
      const { revision, log, identity } = await inspect();
      const keys = await Promise.all(PURPOSES.map((p) => loadKey(revision, log.id, p)));
      return publish({ id: log.id, log, keys, worlds, previous: identity });
    }),
    isInitialised: () => { try { return lstatSync(join(dir, "current")).isSymbolicLink(); } catch { return false; } },
  };
}

/** What a node process may load: its own signing key and public files. Never admin, author or recovery keys. */
export async function loadServerSnapshot(serverDir, { provider, policy, passphrase = null, now = Date.now }) {
  const root = realpathSync(serverDir); // one revision for the life of the process
  const identityBytes = read(join(root, "identity.json"));
  // The pin written at publication; older entries may use suites that are forbidden by now.
  const identity = await verifyIdentity(provider, policy, identityBytes, { pin: readPin(root), now: now() }), { id } = identity;
  const key = await readKeyFile(join(root, "node.key.json"), provider, policy, { id, purpose: "node", passphrase });
  if (!identity.keys.some((k) => k.kid === key.kid)) fail("E_KEYSTORE", "node key is not active in the identity log");
  const worlds = readServedWorlds(root);
  for (const w of worlds) {
    const manifest = await verifyDocument(provider, policy, w.bytes, { type: "world-manifest", issuer: id, keys: identity.keys, now: now() });
    await verifyScene(provider, w.scene, manifest.entry.digest); // do not list a world that no client can enter
  }
  return { id, identity, identityBytes, key, worlds };
}

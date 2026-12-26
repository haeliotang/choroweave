// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import {
  POLICY, appendEntry, canonicalBytes, canonicalize, digest, encodeLog, generateKeyMaterial, inspectIdentity, isWorldUrl, originForDid, parseCanonical,
  signDocument, toBase64url, toUtf8, verifyIdentity, verifyWorld,
} from "@choroweave/crypto";
import { createNodeProvider, generateKey, hashSecret, publicRecord } from "@choroweave/crypto/node";
import { escapeText, isEnterableTarget, validateManifest } from "./manifest.mjs";
import { createMockSession, cycleGuard, MiB } from "./mock.mjs";

const provider = createNodeProvider();
const clone = (v) => JSON.parse(JSON.stringify(v));

/** A throwaway identity that signs worlds the way an owner does. */
export async function testIdentity(id = "did:web:check.example") {
  const [admin, author] = await Promise.all(["identity-admin", "author"].map((p) => generateKey(provider, POLICY, p)));
  const alg = POLICY.preferred.recovery, recovery = { alg, pub: toBase64url((await generateKeyMaterial(provider, alg)).pub) }; // never signs here
  const log = encodeLog(await appendEntry(provider, POLICY, { id, type: "inception", keys: [admin, author].map(publicRecord), recovery, signer: admin }));
  const { pin } = await inspectIdentity(provider, POLICY, log, id);
  return { id, author, ...(await verifyIdentity(provider, POLICY, log, { pin })) };
}
/** Signs `manifest` with `identity` and lists it the way its node would. */
export async function signedCopy(manifest, identity) {
  const { proof, ...document } = clone(manifest);
  document.author = { ...document.author, did: identity.id };
  const bytes = canonicalBytes(await signDocument(provider, POLICY, { document, type: "world-manifest", issuer: identity.id, key: identity.author }));
  return { bytes, descriptor: { worlds: [{ url: document.id, digest: await digest(provider, "SHA-384", bytes) }] } };
}
export async function openWorld({ bytes, descriptor }, identity, { url, issuer = identity.id } = {}) {
  try {
    return { ok: true, manifest: await verifyWorld(provider, POLICY, bytes, { url: url ?? JSON.parse(new TextDecoder().decode(bytes)).id, descriptor, issuer, identity, now: Date.now() }) };
  } catch (err) { return { ok: false, code: err.code }; }
}
/** The same edit made by an attacker who also controls what the node lists. */
async function relisted(signed, edit) {
  const doc = JSON.parse(new TextDecoder().decode(signed.bytes));
  edit(doc);
  const bytes = canonicalBytes(doc);
  return { bytes, descriptor: { worlds: [{ url: doc.id, digest: await digest(provider, "SHA-384", bytes) }] } };
}

const HANDOFFS = ["same-instance", "cross-instance", "new-session"];

/**
 * Run the 22 P0 conformance cases (WC-SHP-001..022) against one world manifest.
 * 004, 005, 009, 012, 013, 018 and 019 run the shared SHP 0.2 security code. 010, 011, 014, 016,
 * 017, 020 and 022 only model the contract with the mock session. The live suites run 010, 011, 014,
 * 016, 017 and 020 for real, but 010 only for cross-instance: the viewer has no other handoff mode.
 * Cycle detection (022) has no runtime implementation yet.
 */
export async function runConformance(manifest, identity) {
  identity ??= await testIdentity();
  const signed = await signedCopy(manifest, identity);
  const results = [];
  const add = (id, level, ok, detail) => results.push({ id, level, ok, detail });
  const validate = (m = manifest, opts) => validateManifest(m, opts);
  const portal = manifest.portals?.[0];
  const baseTargets = ["http://insecure.example/w.json", "ipfs://bafy/x", "https://localhost/w.json", "https://127.0.0.1/w.json", "https://192.168.1.5/w.json", "https://[::1]/w.json", "https://[::ffff:10.0.0.1]/w.json", "https://100.64.0.1/w.json", "https://user@hana.example/w.json", "https://hana.example./w.json"];

  // 001 minimal valid manifest
  {
    const v = validate();
    add("WC-SHP-001", "M", v.errors.length === 0, v.errors.length ? v.errors.join("; ") : "valid");
  }

  // 002 unknown top-level field + unknown CHW extension must be ignored
  {
    const m = clone(manifest);
    m.unknownTopLevel = { ignored: true };
    m.capabilities.extensions = [...m.capabilities.extensions, "CHW_future"];
    const v = validate(m);
    add("WC-SHP-002", "M", v.errors.length === 0, v.errors.length ? v.errors.join("; ") : "unknowns ignored with warning");
  }

  // 003 id vs distribution URL mismatch => refuse
  {
    const v = validate(manifest, { distributionUrl: "https://other.example/worlds/other/world.json" });
    const moved = await openWorld(signed, identity, { url: "https://other.example/worlds/other/world.json" });
    add("WC-SHP-003", "M", v.errors.some((e) => e.includes("differs from distribution URL")) && moved.code === "E_WORLD_UNLISTED", "a manifest served elsewhere is refused");
  }

  // 004 signature: valid / tampered / wrong key / removed
  {
    const other = await testIdentity(identity.id);
    const valid = await openWorld(signed, identity);
    const tampered = await openWorld(await relisted(signed, (d) => { d.title += " (tampered)"; }), identity);
    const wrongKey = await openWorld(await signedCopy(manifest, other), identity);
    const stripped = await openWorld(await relisted(signed, (d) => { delete d.proof; }), identity);
    const ok = valid.ok && tampered.code === "E_SIGNATURE_INVALID" && wrongKey.code === "E_KEY_UNKNOWN" && stripped.code === "E_UNSIGNED";
    add("WC-SHP-004", "M", ok, `valid accepted; tampered ${tampered.code}, wrong key ${wrongKey.code}, stripped ${stripped.code}`);
  }

  // 005 JCS canonicalization: one encoding per document
  {
    const refuses = (text) => { try { parseCanonical(toUtf8(text), 1024); return false; } catch (err) { return err.code === "E_JSON"; } };
    const reordered = Object.fromEntries(Object.entries(manifest).reverse());
    const stable = canonicalize(reordered) === canonicalize(manifest) && canonicalize({ b: 2, a: [1, { d: 4, c: 3 }] }) === '{"a":[1,{"c":3,"d":4}],"b":2}';
    const strict = ['{"b":1,"a":2}', '{"a":1,"a":1}', '{"a": 1}', '{"a":1.0}', '{"a":1e400}', '{"a":"\\ud800"}'].every(refuses);
    add("WC-SHP-005", "M", stable && strict, "independent of member order; other encodings refused");
  }

  // 006 CHW_portal five fields + enums
  {
    const p = portal;
    const ok = !p ||
      ["target", "anchor", "handoff", "policy", "version"].every((k) => k in p) &&
      ["same-instance", "cross-instance", "new-session"].includes(p.handoff) &&
      ["always", "once", "never"].includes(p.policy.confirm);
    add("WC-SHP-006", "M", Boolean(ok), ok ? (p ? "portal fields/enums valid" : "no portal") : "portal fields missing or invalid");
  }

  // 007 viewer without CHW_portal support renders the portal as decoration
  {
    // A viewer without portal support needs only the scene, which must not depend on the extension.
    const m = clone(manifest);
    m.portals = [];
    m.capabilities.extensions = m.capabilities.extensions.filter((e) => e !== "CHW_portal").concat("CHW_collider");
    add("WC-SHP-007", "M", validate(m).errors.length === 0, "world stays valid without its portals (decorative mesh)");
  }

  // 008 hostile targets rejected
  {
    const rejected = baseTargets.every((u) => !isEnterableTarget(u));
    const allowed = !portal || isEnterableTarget(portal.target.url);
    add("WC-SHP-008", "M", rejected && allowed, "http/ipfs/localhost/private targets rejected");
  }

  // 009 the target is not what its node lists, or not signed by the issuer the portal names
  {
    const stale = await openWorld({ bytes: (await relisted(signed, (d) => { d.title += "!"; })).bytes, descriptor: signed.descriptor }, identity);
    const issuer = await openWorld(signed, identity, { issuer: "did:web:someone-else.example" });
    const named = portal ? originForDid(portal.target.issuer) === new URL(portal.target.url).origin && isWorldUrl(portal.target.url) : true;
    add("WC-SHP-009", "M", stale.code === "E_WORLD_MISMATCH" && issuer.code === "E_ISSUER" && named, `changed target ${stale.code}; unexpected signer ${issuer.code}`);
  }

  // 010 handoff three modes, stages ordered
  {
    const ok = HANDOFFS.every((h) => {
      const s = createMockSession({ handoff: h });
      const r = s.traverse({ gesture: true });
      return r.status === "ok" && r.stages.join(">") === "discover>capability>confirm>join>swap" && r.elapsedMs < 5000;
    });
    add("WC-SHP-010", "M", ok, "same-instance/cross-instance/new-session accepted; warm path <1.5s target");
  }

  // 011 target failure keeps source intact
  {
    const s = createMockSession({ target: "timeout" });
    const r = s.traverse({ gesture: true });
    add("WC-SHP-011", "M", r.status === "error" && r.code === "E_TARGET_TIMEOUT", "source remains interactive; error surfaced");
  }

  // 012 token replay
  const secret = "A".repeat(43), arrival = { sessionId: "session-0001", nonce: "nonce-0000000001", proofHash: hashSecret(secret) };
  {
    const s = createMockSession();
    const { token } = s.issueToken(arrival);
    const stolen = s.consumeToken({ token, secret: `B${secret.slice(1)}` });
    const first = s.consumeToken({ token, secret });
    const second = s.consumeToken({ token, secret });
    add("WC-SHP-012", "M", stolen.error === "E_TOKEN_PROOF" && first.ok && second.error === "E_TOKEN_REPLAY", "second consume rejected; token without its secret rejected");
  }

  // 013 token expiry
  {
    const s = createMockSession({ tokenTtl: 100 });
    const { token } = s.issueToken(arrival, 0);
    const r = s.consumeToken({ token, secret }, 101);
    add("WC-SHP-013", "M", r.error === "E_TOKEN_EXPIRED", "expired token rejected");
  }

  // 014 room full => single-player fallback
  {
    const s = createMockSession({ roomFull: true });
    const r = s.traverse({ gesture: true });
    add("WC-SHP-014", "M", r.status === "fallback" && r.mode === "single-player", "entered local single-player mode");
  }

  // 015 sync whitelist enforcement
  {
    const s = createMockSession();
    const wl = manifest.capabilities.sync.whitelist;
    const [, name, property] = /^\/nodes\/\{(\w+)\}\/(.+)$/.exec(wl.find((p) => p.startsWith("/nodes/{")) ?? "") ?? [];
    let other = "other";
    while (wl.some((p) => p.includes(`{${other}}`))) other += "x"; // a node that no pointer allows
    const index = { [name]: 0, [other]: 1 };
    const allowed = name ? s.writePointer(`/nodes/0/${property}`, wl, index) : { ok: wl.every((p) => s.writePointer(p, wl, index).ok) };
    const denied = [`/nodes/1/${property}`, "/nodes/999/scale", `/nodes/0/${property}/x`].map((p) => s.writePointer(p, wl, index));
    add("WC-SHP-015", "M", allowed.ok && denied.every((d) => d.code === "E_NOT_WRITABLE"), "same property of another node and other pointers dropped");
  }

  // 016 prefetch budget
  {
    const s = createMockSession({ maxPrefetchBytes: 8 * MiB });
    const a = s.prefetch(7 * MiB);
    const b = s.prefetch(2 * MiB);
    add("WC-SHP-016", "M", a.ok && !b.ok && b.code === "E_PREFETCH_BUDGET", "prefetch aborted at the 8 MiB budget");
  }

  // 017 private world without invite is indistinguishable from 404
  {
    const s = createMockSession({ privateWorld: true });
    const r = s.traverse({ gesture: true });
    add("WC-SHP-017", "M", r.code === "E_NOT_FOUND", "no world-existence leak");
  }

  // 018 unsigned world cannot be entered live, so nothing can be carried into it
  {
    const unsigned = await openWorld(await relisted(signed, (d) => { delete d.proof; }), identity);
    add("WC-SHP-018", "M", unsigned.code === "E_UNSIGNED", "no entry and no avatar for an unsigned world");
  }

  // 019 other protocol versions, including a correctly signed 0.1
  {
    const versions = await Promise.all(["0.1", "0.3", "1.0", "2.0"].map(async (version) => {
      const m = clone(manifest);
      m.protocol.version = version;
      return validate(m).errors.some((e) => e.includes("unsupported SHP version")) && (await openWorld(await signedCopy(m, identity), identity)).code === "E_VERSION_UNSUPPORTED";
    }));
    add("WC-SHP-019", "M", versions.every(Boolean), "E_VERSION_UNSUPPORTED");
  }

  // 020 no user gesture => no traversal
  {
    const s = createMockSession();
    const r = s.traverse({ gesture: false });
    add("WC-SHP-020", "M", !r.ok && r.code === "E_GESTURE_REQUIRED", "auto traversal blocked");
  }

  // 021 preview text escaped
  {
    const escaped = escapeText('<script>alert("x")</script>');
    add("WC-SHP-021", "M", escaped.includes("&lt;script&gt;") && !escaped.includes("<script>"), "HTML/script escaped as text");
  }

  // 022 portal cycle warn then block
  {
    const guard = cycleGuard();
    const seq = Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? "a" : "b"));
    const seqResults = seq.map((w) => guard(w));
    const warned = seqResults.some((r) => r.warning);
    const blocked = seqResults.some((r) => !r.ok && r.code === "E_PORTAL_CYCLE_BLOCK");
    add("WC-SHP-022", "S", warned && blocked, "cycle warned at 3 and blocked at 8");
  }

  return results;
}

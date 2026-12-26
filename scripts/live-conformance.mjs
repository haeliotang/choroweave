#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * LIVE conformance: two HTTPS node processes, verified exactly as a client verifies them.
 * Separate from the mock unit suite in packages/check.
 *
 *   node scripts/live-conformance.mjs [--json-out FILE]
 */
import { createServer as createTcpServer } from "node:net";
import { ORIGINS, anchorOf, arrive, createReport, handshake, newSecret, openNode, openWorld, request, sleep, startNode, stopAll, waitHealth, worldUrl } from "./lib/live.mjs";
import { DESCRIPTOR_PATH, POLICY, canonicalBytes, verifyDescriptor, verifyScene, verifyWorld } from "../packages/crypto/src/index.mjs";
import { provider } from "./lib/live.mjs";

const { alice: A, hana: B } = ORIGINS;
const t = createReport("live-node");
const consume = (body) => request(B, "/arrive/consume", { method: "POST", body });
try {
  startNode("alice", 8443, [], { P0_TOKEN_TTL_MS: "500" });
  startNode("hana", 8444, [], { P0_TOKEN_TTL_MS: "500" });
  const [okA, okB] = await Promise.all([waitHealth(A, "alice"), waitHealth(B, "hana")]);
  t.add("LIVE-00 nodes up", okA && okB, `A=${okA} B=${okB} (two processes, two HTTPS origins)`);
  if (!okA || !okB) throw new Error("nodes failed to start");

  const nodes = {};
  for (const name of ["alice", "hana"]) {
    nodes[name] = await openNode(ORIGINS[name], name);
    t.add(`LIVE-01.${name} descriptor`, nodes[name].descriptor.node.id === anchorOf(name).id, `hybrid signature verified through the pinned identity log (${nodes[name].identity.keys.length} keys)`);
  }

  const a = await openWorld(A, "alice", nodes.alice), b = await openWorld(B, "hana", nodes.hana);
  t.add("LIVE-02 manifests", a.portals[0].target.url === b.id && a.portals[0].target.issuer === anchorOf("hana").id && b.portals[0].target.url === a.id, "signed bytes served unchanged; portals name URL and issuer");
  const scene = await request(B, new URL(b.entry.scene, b.id).pathname);
  await verifyScene(provider, scene.bytes, b.entry.digest);
  t.add("LIVE-02b scene", scene.status === 200, "scene bytes match the signed digest and are self-contained");

  const targetB = worldUrl("hana"), nonce = "nonce-live-00000001";
  const normal = await arrive(B, targetB, "sess-live-0001", nonce);
  t.add("LIVE-03 arrive token", normal.status === 200 && normal.json.token && normal.json.expiresAt > Date.now() && normal.json.world === targetB, "token issued and bound to world, session and secret hash");
  const stolen = await consume({ token: normal.json.token, secret: newSecret() });
  const first = await consume({ token: normal.json.token, secret: normal.secret });
  const second = await consume({ token: normal.json.token, secret: normal.secret });
  t.add("LIVE-04 token replay", first.status === 200 && second.status === 409 && second.json.error === "E_TOKEN_REPLAY", "second consume rejected");
  t.add("LIVE-04b token without its secret", stolen.status === 403 && stolen.json.error === "E_TOKEN_PROOF" && first.status === 200, "refused, and the rightful holder can still use it");
  const dup = await arrive(B, targetB, "sess-live-0002", nonce);
  t.add("LIVE-05 nonce replay", dup.status === 409 && dup.json.error === "E_NONCE_REPLAY", "nonce reuse rejected");
  const late = await arrive(B, targetB, "sess-live-0003", "nonce-live-00000003");
  await sleep(600);
  const expired = await consume({ token: late.json.token, secret: late.secret });
  t.add("LIVE-06 token expiry", expired.status === 410 && expired.json.error === "E_TOKEN_EXPIRED", "expired token rejected");
  const wrong = await arrive(B, worldUrl("alice"), "sess-live-0004", "nonce-live-00000004");
  t.add("LIVE-07 wrong world", wrong.status === 404 && wrong.json.error === "E_NOT_FOUND", "a world of another node is unknown here");

  const refused = await request("https://hana.example:9", "/healthz", { timeout: 800 });
  t.add("LIVE-08 node unreachable", refused.status === 0 && /ECONNREFUSED|EAI_AGAIN|timeout/.test(refused.error), `error=${refused.error}`);
  const blackhole = createTcpServer(() => {}); // accepts, never answers the handshake
  await new Promise((r) => blackhole.listen(9555, "127.0.0.1", r));
  const hung = await request("https://hana.example:9555", "/healthz", { timeout: 500 });
  blackhole.close();
  t.add("LIVE-09 timeout", hung.status === 0 && hung.error === "timeout", "hung TLS handshake aborted by client timeout");

  // Trust: identities cannot stand in for each other, and nothing unsigned or old passes.
  await t.refuses("LIVE-10 trust mismatch", "E_ISSUER", () => verifyDescriptor(provider, POLICY, nodes.alice.bytes, { origin: A, identity: nodes.hana.identity, now: Date.now() }), "A's descriptor under B's identity");
  await t.refuses("LIVE-10b relayed descriptor", "E_ISSUER", () => verifyDescriptor(provider, POLICY, nodes.alice.bytes, { origin: B, identity: nodes.hana.identity, now: Date.now() }), "A's genuine descriptor served at B");
  await t.refuses("LIVE-10c old descriptor", "E_EXPIRED", () => openNode(A, "alice", { now: Date.now() + 16 * 60_000 }), "descriptor after its 15 minutes");
  const doc = JSON.parse(Buffer.from(nodes.alice.bytes)); delete doc.proof;
  await t.refuses("LIVE-10d stripped proof", "E_UNSIGNED", () => verifyDescriptor(provider, POLICY, canonicalBytes(doc), { origin: A, identity: nodes.alice.identity, now: Date.now() }), "descriptor without proof");
  await t.refuses("LIVE-10e other world", "E_WORLD_MISMATCH", async () => verifyWorld(provider, POLICY, (await request(B, new URL(targetB).pathname)).bytes, { url: worldUrl("alice"), descriptor: nodes.alice.descriptor, issuer: nodes.alice.identity.id, identity: nodes.alice.identity, now: Date.now() }), "B's signed manifest in place of A's");

  // Transport: the group is read from the ServerHello, not inferred.
  const host = "alice.example", hybrid = await handshake(host, 8443, { ecdhCurve: "X25519MLKEM768:X25519" });
  t.add("LIVE-16 hybrid group", hybrid.ok && hybrid.group === "X25519MLKEM768" && hybrid.protocol === "TLSv1.3", `${hybrid.protocol} ${hybrid.cipher} group=${hybrid.group}`);
  for (const [name, options, alert] of [["X25519 only", { ecdhCurve: "X25519" }, /HANDSHAKE_FAILURE/], ["P-256 only", { ecdhCurve: "P-256" }, /HANDSHAKE_FAILURE/], ["TLS 1.2", { maxVersion: "TLSv1.2", ecdhCurve: "X25519:P-256" }, /PROTOCOL_VERSION/]]) {
    const r = await handshake(host, 8443, options);
    t.add(`LIVE-17 no fallback: ${name}`, !r.ok && alert.test(r.error), `handshake refused (${r.error})`);
  }
  const badHost = await handshake("hana.example", 8443, {});
  t.add("LIVE-18 host name check", !badHost.ok && badHost.error === "ERR_TLS_CERT_ALTNAME_INVALID", `A's certificate for another name: ${badHost.error}`);
  const noCa = await handshake(host, 8443, { ca: undefined });
  t.add("LIVE-19 unknown CA", !noCa.ok && /UNABLE_TO|SELF_SIGNED/.test(noCa.error), `error=${noCa.error}`);
  const raw = await request(A, DESCRIPTOR_PATH);
  t.add("LIVE-20 no key material served", !/"secret"|PRIVATE/.test(raw.text + (await request(A, "/.well-known/weave-identity.json")).text) && (await request(A, "/node.key.json")).status === 404, "public endpoints carry public keys only");
} catch (err) {
  t.add("LIVE-FATAL", false, err.stack);
} finally {
  await stopAll();
}
await t.finish("LIVE");

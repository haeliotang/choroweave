#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Test fixture for the two P0 nodes. Never use its keys or trust anchors in production.
 *
 * Outputs (gitignored) under .p0-tls/ (or P0_TLS_DIR):
 *   ca.crt, alice.crt/key, hana.crt/key   ECDSA P-256, 3 days; the CA key is never written to disk for longer than the signing
 *   identity/<name>/                      owner state (packages/crypto/src/state.mjs)
 *   recovery/<name>.key.json              offline recovery key; kept apart from the state
 *   trust.json                            pins, built into the live client
 *
 * Running it again renews expired certificates and pins but keeps the identities.
 * --reset creates new identities.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { X509Certificate, generateKeyPairSync, randomBytes } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { POLICY, canonicalBytes, canonicalize, didForOrigin, formatTimestamp } from "../packages/crypto/src/index.mjs";
import { createNodeProvider, openState, readWorlds, writeFileAtomic } from "../packages/crypto/src/node.mjs";
import { checkRuntime } from "./lib/runtime.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DIR = process.env.P0_TLS_DIR || join(ROOT, ".p0-tls");
export const ORIGINS = { alice: "https://alice.example:8443", hana: "https://hana.example:8444" };
export const WORLDS = { alice: "pixel-rooftop", hana: "neon-alley" };
const ANCHOR_DAYS = 90, CERT_DAYS = 3;

function certificatesValid() {
  try {
    return ["ca", "alice", "hana"].every((n) => {
      const c = new X509Certificate(readFileSync(join(DIR, `${n}.crt`)));
      return Date.parse(c.validTo) > Date.now() + 3_600_000 && c.publicKey.asymmetricKeyDetails.namedCurve === "prime256v1";
    });
  } catch { return false; }
}

function issueCertificates() {
  const work = mkdtempSync(join(DIR, ".issue-"));
  try {
    const sh = (...args) => execFileSync("openssl", args, { cwd: work, stdio: ["ignore", "pipe", "pipe"] });
    // Keys come from Node: LibreSSL writes explicit curve parameters, which browsers reject.
    const key = (name) => writeFileSync(join(work, `${name}.key`), generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const names = Object.values(ORIGINS).map((o) => `permitted;DNS:${new URL(o).hostname}`).join(",");
    writeFileSync(join(work, "ca.cnf"), `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=P0 Fixture CA\n[v3]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\nnameConstraints=critical,${names}\n`);
    key("ca");
    sh("req", "-x509", "-new", "-key", "ca.key", "-sha256", "-days", String(CERT_DAYS), "-config", "ca.cnf", "-out", "ca.crt");
    for (const [name, origin] of Object.entries(ORIGINS)) {
      const host = new URL(origin).hostname;
      key(name);
      writeFileSync(join(work, "leaf.cnf"), `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=${host}\n`);
      writeFileSync(join(work, "leaf.ext"), `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${host}\n`);
      sh("req", "-new", "-key", `${name}.key`, "-config", "leaf.cnf", "-out", `${name}.csr`);
      sh("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.crt", "-CAkey", "ca.key", "-set_serial", `0x4${randomBytes(15).toString("hex")}`, "-out", `${name}.crt`, "-days", String(CERT_DAYS), "-sha256", "-extfile", "leaf.ext");
    }
    for (const f of ["ca.crt", "alice.crt", "alice.key", "hana.crt", "hana.key"]) renameSync(join(work, f), join(DIR, f));
  } finally { rmSync(work, { recursive: true, force: true }); } // includes the CA key
}

/** Bind the local test origins into the manifests before they are signed. */
export function fixtureWorld(name) {
  const dir = join(ROOT, "worlds", WORLDS[name]);
  const bind = (text) => Object.values(ORIGINS).reduce((t, origin) => {
    const u = new URL(origin);
    return t.replaceAll(`https://${u.hostname}/`, `${origin}/`).replaceAll(`"https://${u.hostname}"`, `"${origin}"`).replaceAll(`"did:web:${u.hostname}"`, `"${didForOrigin(origin)}"`);
  }, text);
  const manifest = JSON.parse(bind(readFileSync(join(dir, "world.json"), "utf8")));
  return [{ name: WORLDS[name], manifest, scene: new Uint8Array(readFileSync(join(dir, manifest.entry.scene))) }];
}

export const stateFor = (name, dir = DIR) => openState(join(dir, "identity", name), { provider: createNodeProvider(), policy: POLICY });
export const anchorFor = (pin, days = ANCHOR_DAYS) => ({ ...pin, epoch: 0, expires: formatTimestamp(Date.now() + days * 86_400_000) });

export async function ensureFixture({ reset = false } = {}) {
  mkdirSync(DIR, { recursive: true });
  chmodSync(DIR, 0o700);
  if (!certificatesValid()) issueCertificates();
  if (reset) for (const d of ["identity", "recovery"]) rmSync(join(DIR, d), { recursive: true, force: true });
  const anchors = await Promise.all(Object.entries(ORIGINS).map(async ([name, origin]) => {
    const state = stateFor(name), worlds = fixtureWorld(name);
    if (!state.isInitialised()) return anchorFor((await state.init({ id: didForOrigin(origin), recoveryPath: join(DIR, "recovery", `${name}-${Date.now()}.key.json`), worlds })).pin);
    const { identity, revision } = await state.inspect();
    const strip = ({ manifest: { proof, ...m } }) => canonicalize(m);
    const same = strip(readWorlds(revision)[0]) === strip({ manifest: worlds[0].manifest });
    return anchorFor(same ? identity.pin : (await state.updateWorlds(worlds)).pin);
  }));
  writeFileAtomic(join(DIR, "trust.json"), canonicalBytes({ trust: 1, anchors }));
  return { dir: DIR, anchors };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkRuntime();
  const { dir, anchors } = await ensureFixture({ reset: process.argv.includes("--reset") });
  console.log(JSON.stringify({ dir, origins: ORIGINS, identities: anchors.map(({ id, generation, seq, head }) => ({ id, generation, seq, head: `${head.slice(0, 23)}…` })), ca: existsSync(join(dir, "ca.crt")) && join(dir, "ca.crt") }, null, 2));
}

#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Crypto and supply-chain gate. Needs no install and no network.
 *
 *   node scripts/crypto-gate.mjs
 *
 *  - every file that touches a cryptographic API is listed in security/CRYPTO-INVENTORY.json, and the reverse
 *  - the inventory agrees with the policy in code
 *  - no algorithm, API or TLS setting outside the approved list
 *  - no private key in a tracked or untracked, non-ignored file
 *  - no cryptographic package dependency; CI actions pinned to a commit; pinned Node version agrees everywhere
 *
 * The text rules find mistakes. They do not stop someone who hides a call on purpose; review does that.
 * Each text rule is first run on a planted violation, so a rule that stops matching fails the gate.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { POLICY, suiteNames } from "../packages/crypto/src/index.mjs";
import { RECOMMENDED } from "./lib/runtime.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "scripts/crypto-gate.mjs";
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"], { cwd: ROOT, encoding: "utf8" })
  .split("\0").filter(Boolean).filter((f) => { try { readFileSync(join(ROOT, f)); return true; } catch { return false; } });

const isCode = (f) => /\.(?:[cm]?[jt]sx?|rs|html)$/.test(f) && f !== SELF;
const isRuntime = (f) => isCode(f) && !f.includes("/test/") && !f.startsWith("conformance/");
const isWorkflow = (f) => /^\.github\/(?:workflows|actions)\//.test(f);
const USES_CRYPTO = /["'](?:node:)?(?:crypto|tls|https)["']|\bcrypto\.(?:subtle|getRandomValues|randomUUID)\b|["']openssl["']/;

/** [id, files it applies to, forbidden pattern, planted violation, {file: reason}] */
const RULES = [
  ["legacy-hash", isCode, /["'](?:md5|sha-?1|ripemd\w*|sha-?224)["']/i, 'createHash("sha1")'],
  ["legacy-signature", isRuntime, /["'](?:rsa|rsa-pss|dsa|RSASSA-PKCS1-v1_5|RSA-PSS|RSA-OAEP|ECDSA|ECDH|ec|ed448|x448|x25519|secp256k1)["']|namedCurve/i, 'generateKeyPairSync("rsa")',
    { "scripts/tls-fixture.mjs": "P-256 server certificate of the test fixture; no public CA issues another kind yet",
      "scripts/lib/live.mjs": "offers X25519 to prove that the node refuses it", "scripts/live-conformance.mjs": "offers X25519 to prove that the node refuses it" }],
  ["legacy-cipher", isCode, /["'](?:aes-\d+-(?:cbc|ecb|ctr)|des(?:-[\w-]+)?|rc4|chacha20)["']|createCipher\(/i, 'createCipheriv("aes-256-cbc", k, iv)'],
  ["password-kdf", isCode, /\b(?:pbkdf2|scrypt)(?:Sync)?\b/i, "pbkdf2Sync(p, s, 1, 32)"],
  ["tls-verification-off", isCode, /rejectUnauthorized\s*:(?!\s*true\b)|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity|danger_accept|--ignore-certificate-errors(?!-spki-list)/, "{ rejectUnauthorized: false }"],
  ["weak-random", (f) => isRuntime(f) && !f.startsWith("scripts/build-"), /Math\.random\(/, "const token = Math.random()"],
  ["dynamic-code", isRuntime, /\beval\(|new Function\(/, 'eval("1")'],
  ["unpinned-action", isWorkflow, /uses:\s*(?!\.\/)(?!docker:\/\/\S+@sha256:[0-9a-f]{64}\b)(?![^\s#@]+@[0-9a-f]{40}\b)[^\s#]+/, "- uses: actions/checkout@v4"],
  ["untrusted-trigger", isWorkflow, /pull_request_target|permissions:\s*write-all/, "on: pull_request_target"],
  ["skipped-check", isWorkflow, /continue-on-error:\s*true|\|\|\s*true\b/, "run: test || true"],
  ["private-key", () => true, /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\s*\\?n?[A-Za-z0-9+/=]{16}|"keystore"[:]1,/, `-----BEGIN ${"PRIVATE"} KEY-----\nMC4CAQAwBQYDK2VwBCIEIA`],
];

let failed = 0;
const report = (id, problems, detail = "") => {
  if (problems.length) failed++;
  console.log(`${problems.length ? "FAIL" : "PASS"}  ${id}${detail ? `  ${detail}` : ""}`);
  for (const p of problems) console.log(`      ${p}`);
};

for (const [id, applies, pattern, planted, exceptions = {}] of RULES) {
  const problems = pattern.test(planted) ? [] : ["the rule does not find its planted violation"];
  let n = 0;
  for (const f of files) {
    if (!applies(f)) continue;
    n++;
    const m = pattern.exec(read(f));
    if (m && !exceptions[f]) problems.push(`${f}:${read(f).slice(0, m.index).split("\n").length}  ${m[0].slice(0, 60)}`);
    if (!m && exceptions[f]) problems.push(`${f}: exception is no longer needed`);
  }
  if (!n) problems.push("no file checked");
  report(id, problems, `${n} files`);
}
report("key-files", files.filter((f) => /(?:\.key|\.pem|\.p12|\.pfx|\.key\.json)$/.test(f)));

const inventory = JSON.parse(read("security/CRYPTO-INVENTORY.json"));
{
  const problems = [], listed = new Set(), refs = new Set(inventory.components.map((c) => c["bom-ref"]));
  if (inventory.bomFormat !== "CycloneDX" || inventory.specVersion !== "1.6") problems.push("not a CycloneDX 1.6 document");
  if (refs.size !== inventory.components.length) problems.push("duplicate bom-ref");
  for (const c of inventory.components) {
    if (!c.cryptoProperties && c.type === "cryptographic-asset") problems.push(`${c.name}: no cryptoProperties`);
    const state = c.properties?.find((p) => p.name === "choroweave:status")?.value;
    if (!["approved", "classical-boundary", "removed"].includes(state)) problems.push(`${c.name}: no status`);
    for (const o of c.evidence?.occurrences ?? []) {
      listed.add(o.location);
      if (!files.includes(o.location)) problems.push(`${c.name}: ${o.location} does not exist`);
    }
    if (state !== "removed" && !c.evidence?.occurrences?.length) problems.push(`${c.name}: no location`);
  }
  for (const d of inventory.dependencies ?? []) for (const r of [d.ref, ...(d.dependsOn ?? [])]) if (!refs.has(r)) problems.push(`unknown reference ${r}`);
  const using = files.filter((f) => isCode(f) && !f.endsWith(".rs") && !f.includes("/test/") && USES_CRYPTO.test(read(f)));
  for (const f of using) if (!listed.has(f)) problems.push(`${f} uses a cryptographic API but is not in the inventory`);
  report("inventory-files", problems, `${inventory.components.length} assets, ${using.length} files with crypto APIs`);
}
{
  const names = new Set(inventory.components.filter((c) => c.properties.some((p) => p.value === "approved")).map((c) => c.name)), problems = [];
  const expected = [...Object.keys(POLICY.signatures), ...Object.values(POLICY.digests), ...POLICY.tls.groups, POLICY.keyWrap.aead, "Argon2id"];
  for (const n of expected) if (!names.has(n)) problems.push(`${n} is in the policy but not approved in the inventory`);
  for (const s of suiteNames()) if (!POLICY.signatures[s]) problems.push(`${s} is implemented but has no policy entry`);
  for (const [purpose, s] of Object.entries(POLICY.preferred)) if (POLICY.signatures[s]?.[purpose] !== "allowed") problems.push(`preferred suite for ${purpose} is not allowed`);
  if (inventory.metadata.properties.find((p) => p.name === "choroweave:policy")?.value !== POLICY.version) problems.push("inventory was made for another policy version");
  if (!read("security/CRYPTO-POLICY.md").includes(POLICY.version)) problems.push("CRYPTO-POLICY.md describes another policy version");
  report("inventory-policy", problems, `policy ${POLICY.version}`);
}
{
  const problems = [];
  const crypto = /^\s{2}'?(@noble\/|@stablelib\/|crypto-js|node-forge|elliptic|tweetnacl|libsodium|sodium-|jose@|jsonwebtoken|jsrsasign|bcrypt|argon2|openpgp|ed25519|liboqs|pqc|mlkem|crystals)/gm;
  if (!crypto.test("  '@noble/curves@1.0.0':")) problems.push("the rule does not find its planted violation");
  crypto.lastIndex = 0;
  for (const m of read("pnpm-lock.yaml").matchAll(crypto)) problems.push(`${m[1]} in pnpm-lock.yaml: add it to the inventory and the policy first`);
  for (const f of files.filter((f) => f.endsWith("package.json"))) {
    const { scripts = {} } = JSON.parse(read(f));
    for (const s of ["preinstall", "install", "postinstall", "prepare"]) if (scripts[s]) problems.push(`${f}: install script ${s}`);
  }
  for (const f of files.filter(isWorkflow)) for (const [, v] of read(f).matchAll(/node-version:\s*"?([\d.]+)/g)) if (v !== RECOMMENDED.join(".")) problems.push(`${f}: Node ${v}, expected ${RECOMMENDED.join(".")}`);
  report("dependencies", problems);
}

console.log(`\nCRYPTO GATE: ${failed ? "FAIL" : "PASS"}`);
process.exit(failed ? 1 : 0);

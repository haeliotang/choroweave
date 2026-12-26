#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * weave-check: validate an SHP 0.2 World Bundle and run the 22 conformance cases.
 *
 *   weave-check ./worlds/pixel-rooftop
 *   weave-check ./worlds/neon-alley --conformance --json
 *   weave-check ./signed --identity weave-identity.json --pin pin.json --strict
 *
 * A signature is only reported as trusted against an identity log and a pin that
 * you supply. --strict, or giving a log or a pin, fails for anything else,
 * including an unsigned world. --strict also needs the scene.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { POLICY, checkPin, parseTimestamp, verifyDocument, verifyIdentity, verifyScene } from "@choroweave/crypto";
import { createNodeProvider } from "@choroweave/crypto/node";
import { validateManifest } from "./manifest.mjs";
import { runConformance } from "./cases.mjs";

const args = process.argv.slice(2);
const option = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const path = args.find((a, i) => !a.startsWith("-") && !["--identity", "--pin"].includes(args[i - 1]));
const asJson = args.includes("--json");
const conformance = args.includes("--conformance");
const strict = args.includes("--strict");
const mustTrust = strict || args.includes("--identity") || args.includes("--pin");

if (!path) {
  console.error("usage: weave-check <world-dir> [--conformance] [--json] [--strict] [--identity FILE --pin FILE]");
  process.exit(2);
}

let manifest, bytes;
try {
  bytes = new Uint8Array(readFileSync(join(path, "world.json")));
  manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
} catch (err) {
  console.error(`weave-check: cannot read ${join(path, "world.json")}: ${err.message}`);
  process.exit(2);
}

const v = validateManifest(manifest, { distributionUrl: manifest?.id });

/** trusted | unsigned | unverified (nothing to check against) | invalid */
async function signatureStatus() {
  if (manifest?.proof === undefined) return { status: "unsigned", reason: "no proof; local authoring only" };
  if (!option("--identity") || !option("--pin")) return { status: "unverified", reason: "signed, but no --identity and --pin to check it against" };
  try {
    const provider = createNodeProvider(), pin = checkPin(JSON.parse(readFileSync(option("--pin"), "utf8")));
    if (pin.expires !== undefined && parseTimestamp(pin.expires) <= Date.now()) return { status: "invalid", reason: "E_ANCHOR_EXPIRED: the pin has expired" };
    const { keys, id } = await verifyIdentity(provider, POLICY, new Uint8Array(readFileSync(option("--identity"))), { pin });
    await verifyDocument(provider, POLICY, bytes, { type: "world-manifest", issuer: id, keys });
    return { status: "trusted", reason: `signed by ${id}` };
  } catch (err) { return { status: "invalid", reason: err.message }; }
}
async function sceneStatus() {
  let scene;
  try { scene = new Uint8Array(readFileSync(join(path, manifest.entry.scene))); } catch { return "missing"; }
  try { await verifyScene(createNodeProvider(), scene, manifest.entry.digest); return "matches"; } catch (err) { return err.message; }
}
const sig = await signatureStatus();
const scene = v.errors.length ? "not checked" : await sceneStatus();
// The cases edit copies of a valid manifest, so they say nothing about an invalid one.
const cases = conformance && !v.errors.length ? await runConformance(manifest) : [];
const failedCases = cases.filter((c) => !c.ok);
const errors = [...v.errors];
if (conformance && !cases.length) errors.push("conformance: not run, the manifest is invalid");
if (sig.status === "invalid" || (mustTrust && sig.status !== "trusted")) errors.push(`signature: ${sig.status} (${sig.reason})`);
if (!["matches", "missing", "not checked"].includes(scene) || (strict && scene !== "matches")) errors.push(`scene: ${scene}`);

const report = {
  world: path,
  id: manifest?.id ?? null,
  ok: errors.length === 0 && failedCases.length === 0,
  manifest: { errors, warnings: v.warnings, signature: sig, scene },
  conformance: { total: cases.length, passed: cases.length - failedCases.length, failed: failedCases.map((c) => c.id), cases },
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`weave-check ${path}`);
  console.log(`  manifest: ${v.errors.length === 0 ? "OK" : "FAIL"}${v.warnings.length ? ` (${v.warnings.length} warning)` : ""}`);
  for (const w of v.warnings) console.log(`    warn: ${w}`);
  for (const e of errors) console.log(`    error: ${e}`);
  console.log(`  signature: ${sig.status} — ${sig.reason}\n  scene: ${scene}`);
  if (conformance) {
    console.log(`  conformance: ${report.conformance.passed}/${report.conformance.total}`);
    for (const c of cases) console.log(`    ${c.ok ? "PASS" : "FAIL"}  ${c.id} [${c.level}]  ${c.detail}`);
  }
  console.log(`  RESULT: ${report.ok ? "PASS" : "FAIL"}`);
}

process.exit(report.ok ? 0 : 1);

// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkPin, parseTimestamp } from "@choroweave/crypto";

const APP = resolve(fileURLToPath(new URL(".", import.meta.url)));
const ROOT = resolve(APP, "../..");
function gitCommit() {
  if (process.env.CHOROWEAVE_COMMIT) return process.env.CHOROWEAVE_COMMIT;
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(); } catch { return ""; }
}
const SOURCE_URL = process.env.CHOROWEAVE_SOURCE_URL
  || `https://github.com/haeliotang/choroweave${gitCommit() ? `/tree/${gitCommit()}` : ""}`;

/** Trust anchors are compiled in. Without a trust file the build has no live mode at all. */
function trustFile() {
  const path = process.env.CHOROWEAVE_TRUST_FILE;
  if (!path) return null;
  const doc = JSON.parse(readFileSync(resolve(ROOT, path), "utf8"));
  if (doc.trust !== 1 || !Array.isArray(doc.anchors) || !doc.anchors.length) throw new Error(`${path} is not a trust file`);
  for (const a of doc.anchors) if (parseTimestamp(checkPin(a).expires) <= Date.now()) throw new Error(`trust anchor for ${a.id} has expired`);
  return doc;
}
const TRUST = trustFile();

export default defineConfig({
  // The two P0 worlds live at the repo root and are served at /pixel-rooftop/...
  publicDir: TRUST ? false : resolve(ROOT, "worlds"),
  server: {
    port: 5173,
    strictPort: true,
    // The repository root holds test keys (.p0-tls), so only the needed directories are served.
    fs: { strict: true, allow: [APP, resolve(ROOT, "worlds"), resolve(ROOT, "packages/crypto/src"), resolve(ROOT, "node_modules")], deny: [".env", ".env.*", "*.{crt,pem,key}", "*.key.json", "**/.p0-tls/**", "**/.git/**"] },
  },
  build: { outDir: TRUST ? "dist-live" : "dist", emptyOutDir: true },
  define: { __CHOROWEAVE_SOURCE_URL__: JSON.stringify(SOURCE_URL), __CHOROWEAVE_TRUST__: JSON.stringify(TRUST) },
});

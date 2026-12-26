#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Owner tool for a node identity. Run it on the owner's machine, not on the node.
 *
 *   identity.mjs init    --state DIR --id did:web:HOST --recovery-out FILE --world NAME=BUNDLE_DIR [...] --passphrase-file FILE
 *   identity.mjs rotate  --state DIR [--purposes node,author,identity-admin] --passphrase-file FILE
 *   identity.mjs recover --state DIR --recovery FILE --next-recovery-out FILE [--keep N] --passphrase-file FILE
 *   identity.mjs publish --state DIR --world NAME=BUNDLE_DIR [...] --passphrase-file FILE
 *   identity.mjs export-pin --state DIR [--days 90] [--epoch 0] [--trust-stored-pin]
 *
 * All commands but export-pin also take --node-passphrase-file FILE, which must hold a different
 * passphrase: the node has to know it. --recovery-passphrase-file FILE is optional.
 *
 * Copy DIR/current/server (and nothing else) to the node. export-pin prints the
 * anchor for the client's trust file and first checks every signature of the log. When the policy no longer
 * allows a suite of an old entry, --trust-stored-pin relies on the pin of the last change instead.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { POLICY, canonicalize, formatTimestamp } from "../packages/crypto/src/index.mjs";
import { createNodeProvider, openState } from "../packages/crypto/src/node.mjs";
import { checkRuntime } from "./lib/runtime.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command || command === "help" || process.argv.includes("--help")) { // the comment above is the manual
  console.log(readFileSync(new URL(import.meta.url), "utf8").match(/\/\*\*\n([\s\S]*?)\n \*\//)[1].replace(/^ \* ?/gm, ""));
  process.exit(0);
}
const all = (k) => args.flatMap((a, i) => (a === `--${k}` && args[i + 1] !== undefined ? [args[i + 1]] : []));
const need = (k) => all(k)[0] ?? (() => { throw new Error(`--${k} is required`); })();
const worlds = () => all("world").map((w) => {
  const [name, dir] = w.split(/=(.*)/s), manifest = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"));
  return { name, manifest, scene: new Uint8Array(readFileSync(join(dir, manifest.entry.scene))) };
});
const secretFrom = (k) => (all(k)[0] ? readFileSync(all(k)[0], "utf8").trim() : null);
const passphrase = secretFrom("passphrase-file"), nodePassphrase = secretFrom("node-passphrase-file");

try {
  checkRuntime();
  const state = openState(need("state"), { provider: createNodeProvider(), policy: POLICY, passphrase, nodePassphrase, recoveryPassphrase: secretFrom("recovery-passphrase-file") ?? passphrase });
  const run = {
    init: () => state.init({ id: need("id"), recoveryPath: need("recovery-out"), worlds: worlds() }),
    rotate: () => state.rotate(all("purposes")[0] ? { purposes: all("purposes")[0].split(",") } : {}),
    recover: () => state.recover({ recoveryPath: need("recovery"), nextRecoveryPath: need("next-recovery-out"), keep: all("keep")[0] ? Number(all("keep")[0]) : undefined }),
    publish: () => state.updateWorlds(worlds()),
    "export-pin": () => state.inspectForAnchor({ trustStoredPin: args.includes("--trust-stored-pin") }),
  }[command];
  if (!run) throw new Error("command must be init, rotate, recover, publish or export-pin");
  const { pin, keys } = await run();
  if (command === "export-pin") console.log(canonicalize({ ...pin, epoch: Number(all("epoch")[0] ?? 0), expires: formatTimestamp(Date.now() + Number(all("days")[0] ?? 90) * 86_400_000) }));
  else console.log(JSON.stringify({ command, pin, keys: keys.map(({ kid, alg, purpose }) => ({ kid, alg, purpose })), note: "copy current/server to the node and restart it" }, null, 2));
} catch (err) {
  console.error(`identity: ${err.message}`);
  process.exit(1);
}

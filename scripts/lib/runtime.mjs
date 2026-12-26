// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/** Refuse a runtime without the required primitives; warn about one with known TLS and crypto fixes missing. */

export const MINIMUM = [24, 8, 0]; // first Node 24 with ML-DSA contexts, SLH-DSA and Argon2 in node:crypto
export const RECOMMENDED = [24, 24, 0]; // security release line reviewed on 2026-12-26, see security/CRYPTO-INVENTORY.json

const below = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
export function checkRuntime({ quiet = false } = {}) {
  const v = process.versions.node.split(".").map((n) => parseInt(n, 10));
  if (below(v, MINIMUM)) throw new Error(`Node ${MINIMUM.join(".")} or newer is required (found ${process.version})`);
  const outdated = below(v, RECOMMENDED);
  if (outdated && !quiet) console.error(`warning: Node ${process.version} (OpenSSL ${process.versions.openssl}) lacks security fixes; use ${RECOMMENDED.join(".")} or newer`);
  return { version: process.version, openssl: process.versions.openssl, outdated };
}

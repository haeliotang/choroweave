// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** Official vectors: RFC 10073 Appendix E, NIST ACVP, RFC 9106 and the GCM specification. */
import test from "node:test";
import assert from "node:assert/strict";
import { argon2Sync, createCipheriv, createPrivateKey, createPublicKey, decapsulate, encapsulate } from "node:crypto";
import { readFileSync } from "node:fs";
import { createNodeProvider } from "../src/provider-node.mjs";
import { createSignature, verifySignature } from "../src/suites.mjs";

const provider = createNodeProvider();
const load = (name) => JSON.parse(readFileSync(new URL(`../../../fixtures/shp-0.2/kat/${name}.json`, import.meta.url), "utf8"));
const none = new Uint8Array(0);

test("RFC 10073 id-MLDSA65-Ed25519-SHA512: verify both vectors and re-sign", async () => {
  const v = load("rfc10073-mldsa65-ed25519"), b = (k) => new Uint8Array(Buffer.from(v[k], "base64"));
  const alg = "MLDSA65-Ed25519-SHA512", pub = b("pk"), message = b("m"), ctx = b("ctx");
  await verifySignature(provider, { alg, pub, message, sig: b("s"), ctx: none });
  await verifySignature(provider, { alg, pub, message, sig: b("sWithContext"), ctx });
  await verifySignature(provider, { alg, pub, message, sig: await createSignature(provider, { alg, secret: b("sk"), message, ctx }), ctx });
  await assert.rejects(verifySignature(provider, { alg, pub, message, sig: b("s"), ctx }), { code: "E_SIGNATURE_INVALID" });
});

for (const [file, count] of [["acvp-mldsa65-sigver", 15], ["acvp-slhdsa-sha2-192s-sigver", 8]]) {
  test(`NIST ${file}`, async () => {
    const v = load(file), h = (s) => new Uint8Array(Buffer.from(s, "hex"));
    assert.equal(v.tests.length, count);
    assert.ok(v.tests.some((t) => t.testPassed) && v.tests.some((t) => !t.testPassed));
    for (const t of v.tests) {
      let ok = false;
      try { ok = await provider.verify(v.parameterSet, h(t.pk), h(t.message), h(t.signature), h(t.context)); } catch { /* malformed input */ }
      assert.equal(ok, t.testPassed, `tcId ${t.tcId}: ${t.reason}`);
    }
  });
}

// The project uses ML-KEM only through TLS. This checks the same OpenSSL that serves TLS.
test("NIST acvp-mlkem768: decapsulation with implicit rejection, and public key checks", () => {
  const v = load("acvp-mlkem768"), h = (s) => Buffer.from(s, "hex");
  const der = (tag, body) => { const n = Buffer.alloc(2); n.writeUInt16BE(body.length); return Buffer.concat([Buffer.from([tag, 0x82]), n, body]); };
  const algorithm = h("300b0609608648016503040402"); // id-alg-ml-kem-768
  assert.equal(v.decapsulation.length, 10);
  assert.ok(v.decapsulation.some((t) => t.reason === "modified ciphertext"));
  for (const t of v.decapsulation) {
    const key = createPrivateKey({ key: der(0x30, Buffer.concat([h("020100"), algorithm, der(0x04, der(0x04, h(t.dk)))])), format: "der", type: "pkcs8" });
    assert.equal(decapsulate(key, h(t.c)).toString("hex"), t.k.toLowerCase(), `tcId ${t.tcId}: ${t.reason}`);
  }
  assert.ok(v.encapsulationKeyCheck.length === 10 && v.encapsulationKeyCheck.some((t) => !t.testPassed));
  for (const t of v.encapsulationKeyCheck) {
    let ok = true;
    try { encapsulate(createPublicKey({ key: der(0x30, Buffer.concat([algorithm, der(0x03, Buffer.concat([h("00"), h(t.ek)]))])), format: "der", type: "spki" })); } catch { ok = false; }
    assert.equal(ok, t.testPassed, `tcId ${t.tcId}: ${t.reason}`);
  }
});

test("key file primitives: RFC 9106 section 5.3 and AES-256-GCM test case 14", () => {
  const f = (length, byte) => Buffer.alloc(length, byte);
  const tag = argon2Sync("argon2id", { message: f(32, 1), nonce: f(16, 2), secret: f(8, 3), associatedData: f(12, 4), parallelism: 4, tagLength: 32, memory: 32, passes: 3 });
  assert.equal(tag.toString("hex"), "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659");
  const c = createCipheriv("aes-256-gcm", f(32, 0), f(12, 0));
  assert.equal(Buffer.concat([c.update(f(16, 0)), c.final(), c.getAuthTag()]).toString("hex"), "cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919");
});

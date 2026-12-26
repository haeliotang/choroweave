// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { canonicalize, formatTimestamp, fromBase64url, parseCanonical, parseTimestamp, toBase64url, toUtf8 } from "../src/index.mjs";

const parse = (text) => parseCanonical(toUtf8(text), 65536);

test("canonical documents round-trip; any other encoding of the same value is refused", () => {
  assert.deepEqual(parse('{"a":[1,"\u20ac",null,true],"b":0.1}'), { a: [1, "€", null, true], b: 0.1 });
  for (const bad of ['{"b":1,"a":2}', '{"a":1,"a":1}', '{"a":1, "b":2}', '{"a":-0}', '{"a":1.0}', '{"a":1e2}', '{"a":1e400}', '{"a":9007199254740993}', '{"a":9007199254740992}',
    '\ufeff{}', '{}\n', '{"a":"\\ud800"}', '{"a":"\\u0041"}', '{"__proto__":1}', "", "{", "[".repeat(65) + "]".repeat(65), "[".repeat(65) + "0" + "]".repeat(65), "NaN"]) {
    assert.throws(() => parse(bad), { code: "E_JSON" }, JSON.stringify(bad.slice(0, 40)));
  }
  assert.throws(() => parseCanonical(new Uint8Array([0x22, 0xc3, 0x28, 0x22]), 10), { code: "E_JSON" }, "invalid UTF-8");
  assert.throws(() => parseCanonical(toUtf8('"aaaa"'), 5), { code: "E_TOO_LARGE" });
});

test("JCS sorts by UTF-16 code unit and formats numbers as RFC 8785 requires", () => {
  assert.equal(canonicalize({ "\ud83d\ude00": 1, "\ufb33": 2, "\u20ac": 3, "1": 4, "\r": 5 }), '{"\\r":5,"1":4,"\u20ac":3,"\ud83d\ude00":1,"\ufb33":2}');
  assert.equal(canonicalize([333333333.33333329, 1e30 / 1e10 / 1e10, 4.5, 2e-3, 1e-27]), "[333333333.3333333,10000000000,4.5,0.002,1e-27]");
  for (const v of [NaN, Infinity, -0, 2 ** 53, undefined, () => 1, 1n]) assert.throws(() => canonicalize([v]), { code: "E_JSON" });
});

test("base64url accepts one spelling per value", () => {
  for (let n = 0; n < 70; n++) { const b = crypto.getRandomValues(new Uint8Array(n)); assert.equal(toBase64url(b), Buffer.from(b).toString("base64url")); assert.deepEqual(fromBase64url(toBase64url(b), n), b); }
  for (const bad of ["AB", "AA==", "A+", "A/", "A ", "AAA", "", null, 1]) assert.throws(() => fromBase64url(bad, 1), { code: "E_ENCODING" }, String(bad));
});

test("timestamps have one format and must be real dates", () => {
  assert.equal(formatTimestamp(parseTimestamp("2028-02-29T23:59:59Z")), "2028-02-29T23:59:59Z");
  for (const bad of ["2026-02-29T00:00:00Z", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:60Z", "2026-01-01T24:00:00Z", "2026-01-01T00:00:00+00:00", "2026-01-01t00:00:00z", 0, null]) assert.throws(() => parseTimestamp(bad), { code: "E_FORMAT" }, String(bad));
});

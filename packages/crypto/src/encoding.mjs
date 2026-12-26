// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** Strict encodings shared by Node and browsers: base64url, digests, I-JSON parsing and RFC 8785. */
import { fail } from "./errors.mjs";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));
const utf8 = new TextEncoder();

export const toUtf8 = (text) => utf8.encode(text);

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function toBase64url(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const word = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(bytes.length - i, 3) + 1;
    for (let c = 0; c < chars; c++) out += ALPHABET[(word >> (18 - 6 * c)) & 63];
  }
  return out;
}

/** Only the canonical encoding of exactly `length` bytes is accepted. */
export function fromBase64url(text, length) {
  if (typeof text !== "string" || text.length !== Math.ceil((length * 4) / 3)) fail("E_ENCODING", `expected base64url of ${length} bytes`);
  const out = new Uint8Array(length);
  let word = 0, bits = 0, at = 0;
  for (const c of text) {
    const v = INDEX.get(c);
    if (v === undefined) fail("E_ENCODING", "character outside the base64url alphabet");
    word = ((word << 6) | v) & 0xffffff; bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (word >> bits) & 255; }
  }
  if (word & ((1 << bits) - 1)) fail("E_ENCODING", "non-zero trailing bits");
  return out;
}

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const equalBytes = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};

const isWellFormed = (s) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

const MAX_DEPTH = 64;

/** RFC 8785. Throws on values that have no interoperable representation instead of coercing them. */
export function canonicalize(value, depth = 0) {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "string") {
    if (!isWellFormed(value)) fail("E_JSON", "lone surrogate");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0) || (Number.isInteger(value) && !Number.isSafeInteger(value))) fail("E_JSON", "number outside the interoperable range");
    return JSON.stringify(value);
  }
  if (typeof value === "object" && depth >= MAX_DEPTH) fail("E_JSON", "nesting too deep");
  if (Array.isArray(value)) return `[${Array.from(value, (v) => canonicalize(v, depth + 1)).join(",")}]`;
  if (typeof value !== "object") fail("E_JSON", `unsupported type ${typeof value}`);
  const names = Object.keys(value).sort(); // UTF-16 code unit order, RFC 8785 section 3.2.3
  if (names.includes("__proto__")) fail("E_JSON", "reserved member name");
  return `{${names.map((k) => `${canonicalize(k)}:${canonicalize(value[k], depth + 1)}`).join(",")}}`;
}
export const canonicalBytes = (value) => toUtf8(canonicalize(value));

/**
 * Parse a signed document. The bytes must already be in canonical form, so every
 * document has exactly one encoding. This rejects what JSON.parse hides: duplicate
 * names, -0, 1.0, 1e400, unsafe integers, a byte order mark and extra whitespace.
 */
export function parseCanonical(bytes, maxBytes) {
  if (!(bytes instanceof Uint8Array)) fail("E_JSON", "input must be bytes");
  if (bytes.length > maxBytes) fail("E_TOO_LARGE", `document exceeds ${maxBytes} bytes`);
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)); } catch { fail("E_JSON", "malformed UTF-8 or JSON"); }
  if (!equalBytes(canonicalBytes(value), bytes)) fail("E_JSON", "document is not in canonical form");
  return value;
}

export const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Every member must be listed; members ending in "?" are optional. */
export function requireMembers(value, names, what) {
  if (!isObject(value)) fail("E_FORMAT", `${what} must be an object`);
  const allowed = new Set(names.map((n) => n.replace("?", "")));
  for (const n of Object.keys(value)) if (!allowed.has(n)) fail("E_FORMAT", `${what} has unknown member ${JSON.stringify(n)}`);
  for (const n of names) if (!n.endsWith("?") && !Object.hasOwn(value, n)) fail("E_FORMAT", `${what} lacks ${n}`);
}

/** Exactly YYYY-MM-DDTHH:MM:SSZ. Returns milliseconds. */
export function parseTimestamp(text) {
  const ms = typeof text === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(text) ? Date.parse(text) : NaN;
  if (Number.isNaN(ms) || formatTimestamp(ms) !== text) fail("E_FORMAT", "timestamp must be YYYY-MM-DDTHH:MM:SSZ");
  return ms;
}
export const formatTimestamp = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

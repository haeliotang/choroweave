// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0

//! SHP v0.2 verification, written from docs/en/09-shp-v0.2-security.md (section
//! numbers below refer to it) and RFC 10073. Shares no code with the JavaScript
//! implementation. Error names are informative.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha384, Sha512};
use std::collections::{HashMap, HashSet};

pub type Res<T> = Result<T, &'static str>;
type Object = Map<String, Value>;

pub const COMPOSITE: &str = "MLDSA65-Ed25519-SHA512";
pub const SLH: &str = "SLH-DSA-SHA2-192s";
const MLDSA_PK: usize = 1952;
const MLDSA_SIG: usize = 3309;
const MAX_SAFE: f64 = 9007199254740991.0;

fn ensure(ok: bool, error: &'static str) -> Res<()> {
    ok.then_some(()).ok_or(error)
}

// ---- Primitives and suites (section 1) ----

pub fn mldsa65_verify(pk: &[u8], msg: &[u8], ctx: &[u8], sig: &[u8]) -> bool {
    let (Ok(pk), Ok(sig)) = (
        ml_dsa::EncodedVerifyingKey::<ml_dsa::MlDsa65>::try_from(pk),
        ml_dsa::Signature::<ml_dsa::MlDsa65>::try_from(sig),
    ) else {
        return false;
    };
    ml_dsa::VerifyingKey::<ml_dsa::MlDsa65>::decode(&pk).verify_with_context(msg, ctx, &sig)
}

pub fn slhdsa_verify(pk: &[u8], msg: &[u8], ctx: &[u8], sig: &[u8]) -> bool {
    let (Ok(pk), Ok(sig)) = (
        slh_dsa::VerifyingKey::<slh_dsa::Sha2_192s>::try_from(pk),
        slh_dsa::Signature::<slh_dsa::Sha2_192s>::try_from(sig),
    ) else {
        return false;
    };
    pk.try_verify_with_context(msg, ctx, &sig).is_ok()
}

fn ed25519_verify(pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    let (Ok(pk), Ok(sig)) = (<[u8; 32]>::try_from(pk), <[u8; 64]>::try_from(sig)) else {
        return false;
    };
    ed25519_dalek::VerifyingKey::from_bytes(&pk).is_ok_and(|key| {
        key.verify_strict(msg, &ed25519_dalek::Signature::from_bytes(&sig)).is_ok()
    })
}

/// RFC 10073 id-MLDSA65-Ed25519-SHA512; both components must verify.
pub fn composite_verify(pk: &[u8], msg: &[u8], ctx: &[u8], sig: &[u8]) -> bool {
    const LABEL: &[u8] = b"COMPSIG-MLDSA65-Ed25519-SHA512";
    let Ok(ctx_len) = u8::try_from(ctx.len()) else { return false };
    if pk.len() != MLDSA_PK + 32 || sig.len() != MLDSA_SIG + 64 {
        return false;
    }
    let mut m = b"CompositeAlgorithmSignatures2025".to_vec();
    m.extend_from_slice(LABEL);
    m.push(ctx_len);
    m.extend_from_slice(ctx);
    m.extend_from_slice(&Sha512::digest(msg));
    let pq = mldsa65_verify(&pk[..MLDSA_PK], &m, LABEL, &sig[..MLDSA_SIG]);
    let classical = ed25519_verify(&pk[MLDSA_PK..], &m, &sig[MLDSA_SIG..]);
    pq && classical
}

/// (public key length, signature length) of a known suite.
fn suite_sizes(alg: &str) -> Option<(usize, usize)> {
    match alg {
        COMPOSITE => Some((MLDSA_PK + 32, MLDSA_SIG + 64)),
        SLH => Some((48, 16224)),
        _ => None,
    }
}

/// The verifier's own policy: which suite may serve which purpose.
fn allowed(alg: &str, purpose: &str) -> bool {
    match purpose {
        "identity-admin" | "node" | "author" => alg == COMPOSITE,
        "recovery" => alg == SLH,
        _ => false,
    }
}

// ---- Encodings (section 2) ----

fn canonical_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn canonical_value(value: &Value, depth: usize, out: &mut String) -> Res<()> {
    // `depth` is the level a container would have here; scalars add none.
    ensure(depth <= 64 || !(value.is_array() || value.is_object()), "E_JSON")?;
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::String(s) => canonical_string(s, out),
        Value::Number(n) => {
            let n = n.as_f64().filter(|n| n.is_finite()).ok_or("E_JSON")?;
            ensure(n != 0.0 || n.is_sign_positive(), "E_JSON")?;
            // Every double beyond 2^53-1 is an integer, so 1e+30 is refused as well.
            ensure(n.abs() <= MAX_SAFE, "E_JSON")?;
            out.push_str(ryu_js::Buffer::new().format_finite(n));
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical_value(item, depth + 1, out)?;
            }
            out.push(']');
        }
        Value::Object(members) => {
            let mut members: Vec<_> = members.iter().collect();
            members.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            out.push('{');
            for (i, (name, item)) in members.into_iter().enumerate() {
                ensure(name != "__proto__", "E_JSON")?;
                if i > 0 {
                    out.push(',');
                }
                canonical_string(name, out);
                out.push(':');
                canonical_value(item, depth + 1, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

pub fn canonicalize(value: &Value) -> Res<String> {
    let mut out = String::new();
    canonical_value(value, 1, &mut out)?;
    Ok(out)
}

/// Parses received bytes and refuses them unless they are already canonical.
/// Duplicate members collapse while parsing and so fail the comparison.
pub fn parse_canonical(bytes: &[u8], limit: usize) -> Res<Value> {
    ensure(bytes.len() <= limit, "E_TOO_LARGE")?;
    let value: Value = serde_json::from_slice(bytes).map_err(|_| "E_JSON")?;
    ensure(canonicalize(&value)?.as_bytes() == bytes, "E_JSON")?;
    Ok(value)
}

/// The engine already refuses padding, other characters and non-zero trailing bits.
pub fn base64url(text: &str) -> Res<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| "E_ENCODING")
}

fn sha384(bytes: &[u8]) -> String {
    format!("sha384:{}", hex::encode(Sha384::digest(bytes)))
}

fn is_sha384(text: &str) -> bool {
    text.strip_prefix("sha384:").is_some_and(|h| {
        h.len() == 96 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

pub fn key_id(alg: &str, public: &str) -> Res<String> {
    Ok(sha384(canonicalize(&json!({"alg": alg, "pub": public}))?.as_bytes()))
}

/// Exactly YYYY-MM-DDTHH:MM:SSZ, as seconds since 1970. No leap second.
pub fn timestamp(text: &str) -> Res<i64> {
    let b = text.as_bytes();
    let shape = b.len() == 20
        && b.iter().zip(b"dddd-dd-ddTdd:dd:ddZ").all(|(c, p)| match p {
            b'd' => c.is_ascii_digit(),
            p => c == p,
        });
    ensure(shape, "E_FORMAT")?;
    let n = |from: usize, to: usize| b[from..to].iter().fold(0i64, |n, c| n * 10 + i64::from(c - b'0'));
    let (y, m, d) = (n(0, 4), n(5, 7), n(8, 10));
    let (h, min, s) = (n(11, 13), n(14, 16), n(17, 19));
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let days = match m {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    ensure((1..=days).contains(&d) && h < 24 && min < 60 && s < 60, "E_FORMAT")?;
    // Days since 0000-03-01, with the year starting in March.
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let day = 365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + (153 * m + 2) / 5 + d - 1;
    Ok((day - 719_468) * 86_400 + h * 3600 + min * 60 + s)
}

/// did:web:<host> or did:web:<host>%3A<port> (section 4).
pub fn check_identity(id: &str) -> Res<()> {
    let rest = id.strip_prefix("did:web:").ok_or("E_ISSUER")?;
    let (host, port) = match rest.split_once("%3A") {
        Some((host, port)) => (host, Some(port)),
        None => (rest, None),
    };
    if let Some(port) = port {
        let canonical = port.parse::<u16>().is_ok_and(|n| n != 0 && n != 443 && n.to_string() == port);
        ensure(canonical, "E_ISSUER")?;
    }
    let label = |l: &str| {
        (1..=63).contains(&l.len())
            && l.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'))
            && !l.starts_with('-')
            && !l.ends_with('-')
    };
    let last = host.rsplit('.').next().unwrap_or("");
    let named = host.contains('.') && last.starts_with(|c: char| c.is_ascii_lowercase());
    ensure(host.len() <= 253 && host.split('.').all(label) && named, "E_ISSUER")
}

// ---- Strict member access ----

fn object<'a>(value: &'a Value, required: &[&str], optional: &[&str]) -> Res<&'a Object> {
    let o = value.as_object().ok_or("E_FORMAT")?;
    let known = |k: &String| required.contains(&k.as_str()) || optional.contains(&k.as_str());
    ensure(required.iter().all(|k| o.contains_key(*k)) && o.keys().all(known), "E_FORMAT")?;
    Ok(o)
}

fn text<'a>(o: &'a Object, name: &str) -> Res<&'a str> {
    o.get(name).and_then(Value::as_str).ok_or("E_FORMAT")
}

fn integer(o: &Object, name: &str) -> Res<u64> {
    o.get(name).and_then(Value::as_u64).ok_or("E_FORMAT")
}

// ---- Keys and signed documents (section 3) ----

struct Key<'a> {
    kid: String,
    alg: &'a str,
    public: &'a str,
    purpose: &'a str,
}

impl<'a> Key<'a> {
    fn listed(value: &'a Value) -> Res<Self> {
        let o = object(value, &["kid", "alg", "pub", "purpose"], &[])?;
        let purpose = text(o, "purpose")?;
        ensure(matches!(purpose, "identity-admin" | "node" | "author"), "E_FORMAT")?;
        let key = Key { kid: key_id(text(o, "alg")?, text(o, "pub")?)?, alg: text(o, "alg")?, public: text(o, "pub")?, purpose };
        ensure(text(o, "kid")? == key.kid, "E_KEY_ID")?;
        Ok(key)
    }

    fn recovery(value: &'a Value) -> Res<Self> {
        let o = object(value, &["alg", "pub"], &[])?;
        let (alg, public) = (text(o, "alg")?, text(o, "pub")?);
        Ok(Key { kid: key_id(alg, public)?, alg, public, purpose: "recovery" })
    }

    /// Raw key material that must be unique (4.2 rule 6). A key of an unknown
    /// suite is opaque, so its text stands for it.
    fn components(&self) -> Res<Vec<Vec<u8>>> {
        let Some((size, _)) = suite_sizes(self.alg) else {
            return Ok(vec![self.public.as_bytes().to_vec()]);
        };
        let raw = base64url(self.public)?;
        ensure(raw.len() == size, "E_ENCODING")?;
        Ok(match self.alg {
            COMPOSITE => vec![raw[..MLDSA_PK].to_vec(), raw[MLDSA_PK..].to_vec()],
            _ => vec![raw],
        })
    }

    fn verify(&self, msg: &[u8], ctx: &str, value: &str) -> Res<()> {
        ensure(allowed(self.alg, self.purpose), "E_ALG_FORBIDDEN")?;
        let (pk_size, sig_size) = suite_sizes(self.alg).ok_or("E_ALG_FORBIDDEN")?;
        let (pk, sig) = (base64url(self.public)?, base64url(value)?);
        ensure(pk.len() == pk_size && sig.len() == sig_size, "E_ENCODING")?;
        let verify = if self.alg == SLH { slhdsa_verify } else { composite_verify };
        ensure(verify(&pk, msg, ctx.as_bytes(), &sig), "E_SIGNATURE_INVALID")
    }
}

/// JCS of the document including `proof` without its `value` member.
pub fn signed_bytes(document: &Value) -> Res<Vec<u8>> {
    let mut document = document.clone();
    document["proof"].as_object_mut().ok_or("E_UNSIGNED")?.remove("value");
    Ok(canonicalize(&document)?.into_bytes())
}

pub fn entry_digest(entry: &Value) -> Res<String> {
    Ok(sha384(&signed_bytes(entry)?))
}

/// Verifies received text as a document of the type and issuer the caller expects.
pub fn verify_document(bytes: &[u8], kind: &str, issuer: &str, keys: &[Value], now: i64) -> Res<Value> {
    let (purpose, context, lifetime, expiry_required) = match kind {
        "node-descriptor" => ("node", "SHP/0.2/node-descriptor", 15 * 60, true),
        "world-manifest" => ("author", "SHP/0.2/world-manifest", 400 * 86_400, false),
        _ => return Err("E_FORMAT"),
    };
    let document = parse_canonical(bytes, 64 * 1024)?;
    let proof = document.as_object().ok_or("E_FORMAT")?.get("proof").ok_or("E_UNSIGNED")?;
    let proof = object(proof, &["kid", "issuer", "created", "value"], &["expires"])?;
    check_identity(issuer)?;
    ensure(text(proof, "issuer")? == issuer, "E_ISSUER")?;

    let keys = keys.iter().map(Key::listed).collect::<Res<Vec<_>>>()?;
    let kid = text(proof, "kid")?;
    let key = keys.iter().find(|k| k.kid == kid).ok_or("E_KEY_UNKNOWN")?;
    ensure(key.purpose == purpose, "E_PURPOSE")?;

    let created = timestamp(text(proof, "created")?)?;
    ensure(created <= now + 120, "E_NOT_YET_VALID")?;
    if proof.contains_key("expires") {
        let expires = timestamp(text(proof, "expires")?)?;
        ensure(expires > created && expires - created <= lifetime, "E_LIFETIME")?;
        ensure(now < expires, "E_EXPIRED")?;
    } else {
        ensure(!expiry_required, "E_FORMAT")?;
    }
    key.verify(&signed_bytes(&document)?, context, text(proof, "value")?)?;
    Ok(document)
}

// ---- Identity log (section 4) ----

struct Entry<'a> {
    kind: &'a str,
    generation: u64,
    digest: String,
    keys: Vec<Key<'a>>,
    recovery: Key<'a>,
    signer: &'a str,
    value: &'a str,
    signed: Vec<u8>,
}

impl<'a> Entry<'a> {
    fn parse(value: &'a Value, id: &str, index: usize, now: i64) -> Res<Self> {
        let members = ["type", "id", "generation", "seq", "prev", "keys", "recovery", "proof"];
        let o = object(value, &members, &[])?;
        ensure(text(o, "id")? == id, "E_ISSUER")?;
        ensure(integer(o, "seq")? == index as u64, "E_LOG")?;
        let proof = object(&o["proof"], &["kid", "issuer", "created", "value"], &[])?;
        ensure(text(proof, "issuer")? == id, "E_ISSUER")?;
        ensure(timestamp(text(proof, "created")?)? <= now + 120, "E_NOT_YET_VALID")?;
        let keys = o["keys"].as_array().ok_or("E_FORMAT")?;
        ensure((1..=16).contains(&keys.len()), "E_FORMAT")?;
        let signed = signed_bytes(value)?;
        Ok(Entry {
            kind: text(o, "type")?,
            generation: integer(o, "generation")?,
            digest: sha384(&signed),
            keys: keys.iter().map(Key::listed).collect::<Res<_>>()?,
            recovery: Key::recovery(&o["recovery"])?,
            signer: text(proof, "kid")?,
            value: text(proof, "value")?,
            signed,
        })
    }

    fn admin(&self, kid: &str) -> Res<&Key<'a>> {
        self.keys.iter().find(|k| k.kid == kid && k.purpose == "identity-admin").ok_or("E_KEY_UNKNOWN")
    }

    /// The key of the previous entry (or of this inception) that authorises this entry.
    fn authority<'b>(&'b self, previous: Option<&'b Entry<'a>>) -> Res<&'b Key<'a>> {
        match (self.kind, previous) {
            ("inception", None) => self.admin(self.signer),
            ("rotation", Some(p)) => p.admin(self.signer),
            ("recovery", Some(p)) if p.recovery.kid == self.signer => Ok(&p.recovery),
            ("recovery", Some(_)) => Err("E_KEY_UNKNOWN"),
            _ => Err("E_LOG"),
        }
    }
}

/// All rules of 4.2 except the signatures themselves.
fn check_structure(raw: &[Value], entries: &[Entry]) -> Res<()> {
    let mut owners: HashMap<Vec<u8>, (String, String)> = HashMap::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut current: HashSet<&str> = HashSet::new();
    for (i, entry) in entries.iter().enumerate() {
        let previous = i.checked_sub(1).map(|p| &entries[p]);
        ensure(raw[i]["prev"] == json!(previous.map(|p| &p.digest)), "E_LOG")?;
        entry.authority(previous)?;
        ensure(entry.keys.iter().any(|k| k.purpose == "identity-admin"), "E_LOG")?;

        let kids: HashSet<&str> = entry.keys.iter().map(|k| k.kid.as_str()).collect();
        ensure(kids.len() == entry.keys.len(), "E_KEY_REUSE")?;
        match previous {
            None => ensure(entry.generation == 0, "E_LOG")?,
            Some(p) if entry.kind == "rotation" => {
                ensure(entry.generation == p.generation, "E_LOG")?;
                ensure(entry.recovery.kid == p.recovery.kid, "E_RECOVERY_CHANGED")?;
            }
            Some(p) => {
                ensure(entry.generation == p.generation + 1, "E_LOG")?;
                ensure(kids.is_disjoint(&seen), "E_KEY_REVOKED")?;
                let fresh = entries[..i].iter().all(|e| e.recovery.kid != entry.recovery.kid);
                ensure(fresh, "E_KEY_REUSE")?;
            }
        }
        // Seen before but not in the previous entry: it left the set and came back.
        ensure(kids.iter().all(|k| !seen.contains(k) || current.contains(k)), "E_KEY_REVOKED")?;
        for key in entry.keys.iter().chain([&entry.recovery]) {
            for component in key.components()? {
                let owner = (key.kid.clone(), key.purpose.to_string());
                ensure(*owners.entry(component).or_insert_with(|| owner.clone()) == owner, "E_KEY_REUSE")?;
            }
        }
        seen.extend(&kids);
        current = kids;
    }
    Ok(())
}

/// Replays a received identity log against a pin and returns the advanced pin.
pub fn verify_identity(bytes: &[u8], pin: &Value, now: i64) -> Res<Value> {
    let pin = object(pin, &["id", "generation", "seq", "head", "recovery"], &[])?;
    let (id, generation, seq) = (text(pin, "id")?, integer(pin, "generation")?, integer(pin, "seq")?);
    let (head, recovery) = (text(pin, "head")?, text(pin, "recovery")?);
    check_identity(id)?;
    ensure(is_sha384(head) && is_sha384(recovery), "E_FORMAT")?;

    let log = parse_canonical(bytes, 1024 * 1024)?;
    let log = object(&log, &["log", "id", "entries"], &[])?;
    ensure(integer(log, "log")? == 1, "E_VERSION_UNSUPPORTED")?;
    ensure(text(log, "id")? == id, "E_ISSUER")?;
    let raw = log["entries"].as_array().ok_or("E_FORMAT")?;
    ensure((1..=64).contains(&raw.len()), "E_LOG")?;
    let entries = raw.iter().enumerate().map(|(i, e)| Entry::parse(e, id, i, now)).collect::<Res<Vec<_>>>()?;
    check_structure(raw, &entries)?;

    let pinned = usize::try_from(seq).ok().and_then(|s| entries.get(s)).filter(|e| e.digest == head);
    let start = if let Some(e) = pinned {
        ensure(e.generation == generation && e.recovery.kid == recovery, "E_PIN_CONFLICT")?;
        seq as usize + 1
    } else {
        entries
            .iter()
            .position(|e| e.kind == "recovery" && Some(e.generation) == generation.checked_add(1) && e.signer == recovery)
            .ok_or("E_PIN_CONFLICT")?
    };
    for i in start..entries.len() {
        let entry = &entries[i];
        entry.authority(Some(&entries[i - 1]))?.verify(&entry.signed, "SHP/identity-entry/1", entry.value)?;
    }
    let last = entries.last().ok_or("E_LOG")?;
    Ok(json!({
        "id": id, "generation": last.generation, "seq": entries.len() - 1,
        "head": last.digest, "recovery": last.recovery.kid,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "did:web:a.example";
    const TIME: &str = "2026-01-01T00:00:00Z";

    #[test]
    fn encodings() {
        let accepts = |s: &str| parse_canonical(s.as_bytes(), 1000).is_ok();
        assert!(accepts("[333333333.3333333,4.5,0.002,1e-27,-1]"));
        assert!(!accepts("[1e+30]"));
        assert!(parse_canonical(b"\"\xff\"", 1000).is_err());
        assert!(base64url("AA").is_ok());
        for bad in ["AB", "AA==", "A", "A+A", "AA\n"] {
            assert!(base64url(bad).is_err(), "{bad:?}");
        }
        assert_eq!(timestamp("1970-01-01T00:00:00Z"), Ok(0));
        assert_eq!(timestamp("2024-02-29T00:00:00Z"), Ok(1_709_164_800));
        for bad in ["2026-02-29T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:00:60Z", "2026-01-01T00:00:00.0Z", "2026-01-01t00:00:00Z"] {
            assert!(timestamp(bad).is_err(), "{bad}");
        }
        for good in ["did:web:a.example", "did:web:xn--4ca.example%3A8443"] {
            assert!(check_identity(good).is_ok(), "{good}");
        }
        for bad in ["did:web:A.example", "did:web:a.example.", "did:web:a.example:x", "did:web:a.example%3a8443", "did:web:a.example%3A443",
            "did:web:a.example%3A08443", "did:web:127.0.0.1", "did:web:1.0x7f", "did:web:", "did:key:a"] {
            assert!(check_identity(bad).is_err(), "{bad}");
        }
    }

    fn key(alg: &str, pq: u8, classical: u8, purpose: &str) -> Value {
        let mut raw = vec![pq; if alg == SLH { 16 } else { MLDSA_PK }];
        raw.extend([classical; 32]);
        let public = URL_SAFE_NO_PAD.encode(raw);
        if purpose == "recovery" {
            return json!({"alg": alg, "pub": public});
        }
        json!({"kid": key_id(alg, &public).unwrap(), "alg": alg, "pub": public, "purpose": purpose})
    }

    /// Replays with the pin on the last entry: only structure counts, so the
    /// signatures can be dummies. Shows rules of 4.2 that the vectors do not reach.
    fn replay(specs: &[(&str, u64, Vec<Value>, Value, String)]) -> Res<Value> {
        let mut entries: Vec<Value> = vec![];
        for (kind, generation, keys, recovery, signer) in specs {
            let prev = entries.last().map(|e| entry_digest(e).unwrap());
            entries.push(json!({
                "type": kind, "id": ID, "generation": generation, "seq": entries.len(), "prev": prev, "keys": keys,
                "recovery": recovery, "proof": {"kid": signer, "issuer": ID, "created": TIME, "value": ""},
            }));
        }
        let last = entries.last().unwrap();
        let pin = json!({"id": ID, "generation": last["generation"], "seq": entries.len() - 1,
            "head": entry_digest(last).unwrap(), "recovery": Key::recovery(&last["recovery"]).unwrap().kid});
        let log = canonicalize(&json!({"log": 1, "id": ID, "entries": entries})).unwrap();
        verify_identity(log.as_bytes(), &pin, timestamp(TIME).unwrap())
    }

    #[test]
    fn structure() {
        let kid = |k: &Value| k["kid"].as_str().unwrap().to_string();
        let a = key(COMPOSITE, 1, 2, "identity-admin");
        let b = key(COMPOSITE, 3, 4, "identity-admin");
        let (r, r2) = (key(SLH, 9, 9, "recovery"), key(SLH, 8, 8, "recovery"));
        let first = ("inception", 0, vec![a.clone()], r.clone(), kid(&a));
        let then = |kind, generation, keys: &[&Value], recovery: &Value, signer: String| {
            replay(&[first.clone(), (kind, generation, keys.iter().map(|k| (*k).clone()).collect(), recovery.clone(), signer)])
        };
        let r_kid = Key::recovery(&r).unwrap().kid;

        assert!(then("rotation", 0, &[&a, &b], &r, kid(&a)).is_ok());
        assert!(then("recovery", 1, &[&b], &r2, r_kid.clone()).is_ok());
        // Rule 10: an unknown suite is ignored.
        assert!(then("rotation", 0, &[&a, &key("FUTURE", 5, 6, "node")], &r, kid(&a)).is_ok());

        assert_eq!(then("rotation", 0, &[&b], &r2, kid(&a)), Err("E_RECOVERY_CHANGED"));
        assert_eq!(then("rotation", 0, &[&key(COMPOSITE, 5, 6, "node")], &r, kid(&a)), Err("E_LOG"));
        assert_eq!(then("rotation", 0, &[&b], &r, kid(&b)), Err("E_KEY_UNKNOWN"));
        assert_eq!(then("recovery", 1, &[&a], &r2, r_kid.clone()), Err("E_KEY_REVOKED"));
        assert_eq!(then("recovery", 1, &[&b], &r, r_kid.clone()), Err("E_KEY_REUSE"));
        assert_eq!(then("recovery", 0, &[&b], &r2, r_kid), Err("E_LOG"));
        // Rule 6: a component or a purpose shared between keys.
        for reused in [key(COMPOSITE, 7, 2, "node"), key(COMPOSITE, 1, 7, "node"), key(COMPOSITE, 1, 2, "node")] {
            assert_eq!(then("rotation", 0, &[&b, &reused], &r, kid(&a)), Err("E_KEY_REUSE"));
        }
    }
}

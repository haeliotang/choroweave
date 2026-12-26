// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0

//! Runs the verifier in `shp.rs` over every case of a fixtures/shp-0.2 directory.

mod shp;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use shp::*;
use std::{collections::BTreeSet, fs, path::Path, process::ExitCode};

type Error = Box<dyn std::error::Error>;

#[derive(Default)]
struct Report {
    total: usize,
    failed: usize,
}

impl Report {
    fn check(&mut self, group: &str, name: &str, ok: bool, detail: impl std::fmt::Debug) {
        self.total += 1;
        if !ok {
            self.failed += 1;
            println!("FAIL {group}: {name}: {detail:?}");
        }
    }

    /// Accept or reject must agree. A different error name is only noted.
    fn verdict(&mut self, group: &str, name: &str, got: Res<Value>, expect: Result<Option<&Value>, &str>) {
        let ok = match (&got, expect) {
            (Ok(got), Ok(want)) => want.is_none_or(|want| want == got),
            (Err(got), Err(want)) => {
                if *got != want {
                    println!("NOTE {group}: {name}: rejected with {got}, vectors say {want}");
                }
                true
            }
            _ => false,
        };
        self.check(group, name, ok, (got.map(|_| "accepted"), expect));
    }
}

fn string<'a>(v: &'a Value, name: &str) -> Result<&'a str, Error> {
    v[name].as_str().ok_or_else(|| format!("missing string {name}").into())
}

/// A missing or empty group is an error, so that nothing passes by being absent.
fn list<'a>(v: &'a Value, name: &str) -> Result<&'a [Value], Error> {
    match v[name].as_array() {
        Some(items) if !items.is_empty() => Ok(items),
        _ => Err(format!("missing or empty list {name}").into()),
    }
}

fn vectors(v: &Value, report: &mut Report) -> Result<(), Error> {
    let groups: BTreeSet<_> = v.as_object().ok_or("not an object")?.keys().map(String::as_str).collect();
    let known = ["base64url32", "canonical", "description", "did", "documents", "entryDigest", "identity", "keyId", "timestamp"];
    if groups != BTreeSet::from(known) {
        return Err(format!("unexpected groups {groups:?}").into());
    }
    for c in list(v, "canonical")? {
        let got = parse_canonical(&STANDARD.decode(string(c, "utf8")?)?, 1 << 20);
        let want = c["ok"].as_bool().ok_or("missing ok")?;
        report.check("canonical", string(c, "name")?, got.is_ok() == want, (got, want));
    }
    let checks: [(&str, fn(&str) -> bool); 3] = [
        ("did", |s| check_identity(s).is_ok()),
        ("timestamp", |s| timestamp(s).is_ok()),
        ("base64url32", |s| base64url(s).is_ok_and(|b| b.len() == 32)),
    ];
    for (group, accepts) in checks {
        for c in list(v, group)? {
            let (input, want) = (string(c, "text")?, c["ok"].as_bool().ok_or("missing ok")?);
            report.check(group, input, accepts(input) == want, want);
        }
    }
    for c in list(v, "keyId")? {
        let got = key_id(string(c, "alg")?, string(c, "pub")?)?;
        report.check("keyId", &got, got == string(c, "kid")?, string(c, "kid")?);
    }
    let got = entry_digest(&v["entryDigest"]["entry"])?;
    let want = string(&v["entryDigest"], "digest")?;
    report.check("entryDigest", want, got == want, &got);

    for c in list(v, "identity")? {
        let got = verify_identity(string(c, "log")?.as_bytes(), &c["pin"], timestamp(string(c, "now")?)?);
        let expect = &c["expect"];
        let expect = match expect.get("pin") {
            Some(pin) => Ok(Some(pin)),
            None => Err(string(expect, "error")?),
        };
        report.verdict("identity", string(c, "name")?, got, expect);
    }
    for c in list(v, "documents")? {
        let (kind, issuer, now) = (string(c, "type")?, string(c, "issuer")?, timestamp(string(c, "now")?)?);
        let got = verify_document(string(c, "document")?.as_bytes(), kind, issuer, list(c, "keys")?, now);
        let expect = match string(c, "expect")? {
            "ok" => Ok(None),
            error if error.starts_with("E_") => Err(error),
            other => return Err(format!("unknown expectation {other}").into()),
        };
        report.verdict("documents", string(c, "name")?, got, expect);
    }
    Ok(())
}

fn acvp(name: &str, v: &Value, report: &mut Report) -> Result<(), Error> {
    let verify = match string(v, "parameterSet")? {
        "ML-DSA-65" => mldsa65_verify,
        "SLH-DSA-SHA2-192s" => slhdsa_verify,
        other => return Err(format!("unknown parameter set {other}").into()),
    };
    for c in list(v, "tests")? {
        let field = |f| -> Result<Vec<u8>, Error> { Ok(hex::decode(string(c, f)?)?) };
        let got = verify(&field("pk")?, &field("message")?, &field("context")?, &field("signature")?);
        let want = c["testPassed"].as_bool().ok_or("missing testPassed")?;
        report.check(name, &format!("tcId {}: {}", c["tcId"], string(c, "reason")?), got == want, (got, want));
    }
    Ok(())
}

fn rfc10073(name: &str, v: &Value, report: &mut Report) -> Result<(), Error> {
    let field = |f| -> Result<Vec<u8>, Error> { Ok(STANDARD.decode(string(v, f)?)?) };
    let (pk, m, ctx) = (field("pk")?, field("m")?, field("ctx")?);
    let (plain, with_context) = (field("s")?, field("sWithContext")?);
    for (case, context, sig, want) in [
        ("s", &b""[..], &plain, true),
        ("sWithContext", &ctx, &with_context, true),
        ("s under ctx", &ctx, &plain, false),
        ("sWithContext without ctx", b"", &with_context, false),
    ] {
        let got = composite_verify(&pk, &m, context, sig);
        report.check(name, case, got == want, (got, want));
    }
    Ok(())
}

fn run(dir: &Path) -> Result<Report, Error> {
    let load = |path: &Path| -> Result<Value, Error> { Ok(serde_json::from_slice(&fs::read(path)?)?) };
    let mut report = Report::default();
    vectors(&load(&dir.join("vectors.json"))?, &mut report)?;
    let mut files = fs::read_dir(dir.join("kat"))?.map(|f| Ok(f?.path())).collect::<Result<Vec<_>, Error>>()?;
    files.retain(|f| f.extension().is_some_and(|e| e == "json"));
    files.sort();
    if files.is_empty() {
        return Err("no kat/*.json".into());
    }
    for file in files {
        let name = file.file_stem().unwrap_or_default().to_string_lossy();
        let v = load(&file)?;
        if v.get("decapsulation").is_some() {
            println!("SKIP {name}: key encapsulation is part of TLS, not of this verifier");
            continue;
        }
        let suite = if v.get("tests").is_some() { acvp } else { rfc10073 };
        suite(&name, &v, &mut report).map_err(|e| format!("{name}: {e}"))?;
    }
    Ok(report)
}

fn main() -> ExitCode {
    let Some(dir) = std::env::args_os().nth(1) else {
        eprintln!("usage: shp-rust-verifier <fixtures/shp-0.2>");
        return ExitCode::from(2);
    };
    match run(Path::new(&dir)) {
        Ok(Report { total, failed }) => {
            let word = if failed == 0 { "PASS" } else { "FAIL" };
            println!("RUST RESULT: {word} ({}/{total})", total - failed);
            ExitCode::from(u8::from(failed != 0))
        }
        Err(error) => {
            println!("RUST RESULT: FAIL ({error})");
            ExitCode::FAILURE
        }
    }
}

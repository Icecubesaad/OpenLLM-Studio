//! Standalone verifier for an exported Compliance Passport.
//!
//! This binary is deliberately independent of the desktop app's database and
//! signing key: the trust anchor is supplied out of band with `--anchor`. It
//! re-verifies the passport signature, the pinned trust claim and — crucially —
//! recomputes the receipt chain from the rows embedded in the passport instead
//! of trusting the generator's `audit_chain.valid` field.
//!
//! Usage:
//!   verify --passport <file|-> [--anchor <hex-ed25519-public-key>]
//!          [--ledger <file|->] [--json]
//!
//! `-` reads from stdin. `--ledger` accepts a JSON array of receipt rows and
//! verifies them independently with the anchor (or the passport's signer when
//! no anchor is supplied). Exit codes: 0 valid, 1 verification failed, 2 usage
//! or I/O error.

use openllm_studio_lib::audit_logger::ChainVerification;
use openllm_studio_lib::evidence::{verify_ledger_rows, verify_passport_with_anchor};
use serde_json::{json, Value};
use std::io::{self, Read};
use std::path::Path;
use std::{env, fs, process};

const HELP: &str = "\
Standalone Compliance Passport verifier

Usage:
  verify --passport <file|-> [--anchor <hex-ed25519-public-key>]
         [--ledger <file|->] [--json]

  --passport  Passport JSON exported by the app. '-' reads stdin. (required)
  --anchor    64-hex-character Ed25519 public key supplied out of band.
              Without it the verifier falls back to the process environment
              and honestly reports self-attested trust if none is configured.
  --ledger    Optional JSON array of receipt rows to verify independently.
  --json      Emit a machine-readable JSON verdict instead of text.
  -h, --help  Show this help.

Exit codes: 0 valid, 1 verification failed, 2 usage or I/O error.
";

#[derive(Default)]
struct Options {
    passport: Option<String>,
    anchor: Option<String>,
    ledger: Option<String>,
    as_json: bool,
}

fn usage_error(message: &str) -> ! {
    eprintln!("verify: {message}\n");
    eprint!("{HELP}");
    process::exit(2);
}

fn next_value(args: &[String], index: &mut usize, flag: &str) -> String {
    *index += 1;
    match args.get(*index) {
        // `-` is the documented stdin source, not an unknown flag.
        Some(value) if value == "-" || !value.starts_with('-') => value.clone(),
        _ => usage_error(&format!("{flag} requires a value")),
    }
}

fn parse_args(args: &[String]) -> Options {
    let mut options = Options::default();
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--passport" => options.passport = Some(next_value(args, &mut index, "--passport")),
            "--anchor" => options.anchor = Some(next_value(args, &mut index, "--anchor")),
            "--ledger" => options.ledger = Some(next_value(args, &mut index, "--ledger")),
            "--json" => options.as_json = true,
            "-h" | "--help" => {
                print!("{HELP}");
                process::exit(0);
            }
            other => usage_error(&format!("unknown argument '{other}'")),
        }
        index += 1;
    }
    if options.passport.is_none() {
        usage_error("--passport is required");
    }
    if let Some(anchor) = options.anchor.as_deref() {
        let trimmed = anchor.trim();
        if trimmed.len() != 64 || !trimmed.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            usage_error("--anchor must be a 64-character hex Ed25519 public key");
        }
        options.anchor = Some(trimmed.to_string());
    }
    options
}

/// Read a passport/ledger source. When both flags are `-`, stdin is consumed
/// once and reused so the second read does not silently get an empty string.
fn read_source(source: &str, stdin_cache: &mut Option<String>) -> Result<String, String> {
    if source == "-" {
        if stdin_cache.is_none() {
            let mut text = String::new();
            io::stdin()
                .read_to_string(&mut text)
                .map_err(|error| format!("cannot read stdin: {error}"))?;
            *stdin_cache = Some(text);
        }
        Ok(stdin_cache.clone().unwrap_or_default())
    } else {
        fs::read_to_string(Path::new(source))
            .map_err(|error| format!("cannot read '{source}': {error}"))
    }
}

fn parse_rows(json: &str) -> Result<Vec<openllm_studio_lib::audit_logger::AuditEvent>, String> {
    let value: Value = serde_json::from_str(json).map_err(|error| format!("invalid ledger JSON: {error}"))?;
    let array = value
        .as_array()
        .ok_or_else(|| "ledger must be a JSON array of receipt rows".to_string())?;
    array
        .iter()
        .cloned()
        .map(|row| {
            serde_json::from_value::<openllm_studio_lib::audit_logger::AuditEvent>(row)
                .map_err(|error| format!("invalid receipt row: {error}"))
        })
        .collect()
}

fn verify_ledger(ledger_json: &str, passport: &str, anchor: Option<&str>) -> Result<ChainVerification, String> {
    let rows = parse_rows(ledger_json)?;
    // A supplied anchor always wins. Otherwise use the passport's own signer,
    // which is only self-attested — the verdict says nothing about who signed.
    let key = match anchor {
        Some(anchor) => anchor.to_string(),
        None => {
            let value: Value = serde_json::from_str(passport)
                .map_err(|error| format!("invalid passport JSON: {error}"))?;
            value
                .get("signing_public_key")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_default()
        }
    };
    if key.is_empty() {
        return Err("no verifying key available: pass --anchor or supply a passport with signing_public_key".to_string());
    }
    verify_ledger_rows(&rows, &key).map_err(|error| error.to_string())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let options = parse_args(&args);

    let mut stdin_cache: Option<String> = None;
    let passport_json = match read_source(options.passport.as_deref().unwrap(), &mut stdin_cache) {
        Ok(text) => text,
        Err(error) => {
            eprintln!("verify: {error}");
            process::exit(2);
        }
    };

    let verification = match verify_passport_with_anchor(&passport_json, options.anchor.as_deref()) {
        Ok(verification) => verification,
        Err(error) => {
            eprintln!("verify: passport could not be parsed or verified: {error}");
            process::exit(2);
        }
    };

    let ledger = match options.ledger.as_deref() {
        Some(source) => match read_source(source, &mut stdin_cache).and_then(|json| verify_ledger(&json, &passport_json, options.anchor.as_deref())) {
            Ok(result) => Some(result),
            Err(error) => {
                eprintln!("verify: {error}");
                process::exit(2);
            }
        },
        None => None,
    };

    let valid = verification.valid && ledger.as_ref().map(|chain| chain.valid && chain.signature_valid).unwrap_or(true);

    if options.as_json {
        let anchor_status = verification.anchor_status.clone();
        let report = json!({
            "valid": valid,
            "anchor_source": anchor_status,
            "passport": verification,
            "ledger": ledger,
        });
        println!("{}", serde_json::to_string_pretty(&report).expect("JSON report"));
    } else {
        println!("Passport: {}", if verification.valid { "VALID" } else { "INVALID" });
        println!("  trust anchor: {} ({})", verification.trust, verification.anchor_status);
        println!("  signature: {}", if verification.signature_valid { "valid" } else { "INVALID" });
        println!(
            "  chain: {} (independently recomputed: {})",
            if verification.chain_valid { "valid" } else { "INVALID" },
            if verification.chain_independently_verified { "yes" } else { "no" }
        );
        println!("  SBOM: {}", if verification.sbom_generated { "generated" } else { "placeholder / not evidence" });
        if !verification.reasons.is_empty() {
            println!("  observations:");
            for reason in &verification.reasons {
                println!("    - {reason}");
            }
        }
        if let Some(chain) = &ledger {
            println!(
                "Ledger: {} ({} rows, signatures {})",
                if chain.valid { "VALID" } else { "INVALID" },
                chain.checked,
                if chain.signature_valid { "valid" } else { "INVALID" }
            );
        }
    }

    if !valid {
        process::exit(1);
    }
}

//! FINAL ROUND 7 — SAML claim-scope validation.
//!
//! Hermetic tests: a self-signed RSA X.509 certificate is generated in memory,
//! a SAML response carrying configurable audience/recipient/InResponseTo/
//! time/issuer claims is signed with the matching key using the verifier's
//! documented canonicalizer, and the result is fed through the public
//! `SsoManager::process_saml_assertion` API. No network, no files beyond a
//! temporary SQLite DB.
//!
//! Every test must fail closed on the single claim it tampers with. The
//! signature is always valid, so a rejection can only come from the claim
//! checks added in this round (issuer, audience, recipient, time window,
//! InResponseTo single-use, replay cache).

use base64::Engine as _;
use openllm_studio_lib::sso::{canonicalize_saml_xml_for_test, SsoConfig, SsoManager};
use rsa::pkcs1v15::SigningKey;
use rsa::pkcs8::{EncodePrivateKey, LineEnding};
use rsa::sha2::{Digest, Sha256};
use rsa::signature::{SignatureEncoding, Signer};
use rsa::PrivateKey as RsaPrivateKey;
use std::collections::HashMap;

const RSA_SHA256: &str = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const EXC_C14N: &str = "http://www.w3.org/2001/10/xml-exc-c14n#";
const ENVELOPED: &str = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";
const SHA256_DIGEST: &str = "http://www.w3.org/2001/04/xmlenc#sha256";

/// Adapt the repo's rand 0.8 OS RNG to the rand_core interface used by rsa 0.10.
struct TestOsRng(rand::rngs::OsRng);

impl rsa::rand_core::TryRng for TestOsRng {
    type Error = std::convert::Infallible;

    fn try_next_u32(&mut self) -> Result<u32, Self::Error> {
        Ok(rand::RngCore::next_u32(&mut self.0))
    }

    fn try_next_u64(&mut self) -> Result<u64, Self::Error> {
        Ok(rand::RngCore::next_u64(&mut self.0))
    }

    fn try_fill_bytes(&mut self, dst: &mut [u8]) -> Result<(), Self::Error> {
        rand::RngCore::fill_bytes(&mut self.0, dst);
        Ok(())
    }
}

impl rsa::rand_core::TryCryptoRng for TestOsRng {}

fn self_signed_idp() -> (String, RsaPrivateKey) {
    let private = RsaPrivateKey::new(&mut TestOsRng(rand::rngs::OsRng), 2048).expect("RSA key");
    let key_pem = private
        .to_pkcs8_pem(LineEnding::LF)
        .expect("PKCS#8 PEM")
        .to_string();
    let key_pair =
        rcgen::KeyPair::from_pem_and_sign_algo(&key_pem, &rcgen::PKCS_RSA_SHA256).expect("rcgen key pair");
    let params = rcgen::CertificateParams::new(vec!["idp.example.com".to_string()]).expect("params");
    let certificate = params.self_signed(&key_pair).expect("self-signed cert");
    (certificate.pem(), private)
}

fn saml_config(cert_pem: &str) -> SsoConfig {
    SsoConfig {
        provider_type: "saml".to_string(),
        provider_name: "Test IdP".to_string(),
        issuer_url: "https://idp.example.com".to_string(),
        client_id: "openllm".to_string(),
        client_secret: None,
        redirect_uri: "https://app.example.com/auth/callback".to_string(),
        scopes: vec![],
        group_tier_mapping: HashMap::from([("admins".to_string(), "team".to_string())]),
        enforce_sso: true,
        saml_idp_cert_pem: Some(cert_pem.to_string()),
    }
}

/// Claims embedded in the signed assertion. `None` means "omit this claim",
/// which exercises the fail-open checks for fields SAML marks optional.
struct SamlClaims {
    assertion_id: String,
    issuer: String,
    audience: Option<String>,
    recipient: Option<String>,
    in_response_to: Option<String>,
    not_before: Option<String>,
    not_on_or_after: Option<String>,
}

fn rfc3339(offset_secs: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(offset_secs)).to_rfc3339()
}

fn valid_claims(assertion_id: &str) -> SamlClaims {
    SamlClaims {
        assertion_id: assertion_id.to_string(),
        issuer: "https://idp.example.com".to_string(),
        audience: Some("openllm".to_string()),
        recipient: Some("https://app.example.com/auth/callback".to_string()),
        in_response_to: None,
        not_before: Some(rfc3339(-300)),
        not_on_or_after: Some(rfc3339(900)),
    }
}

/// Build a fully signed SAML POST response with the supplied claims.
fn signed_response(private: &RsaPrivateKey, claims: &SamlClaims) -> String {
    let assertion_id = &claims.assertion_id;
    let issuer = &claims.issuer;

    let subject_confirmation = if claims.recipient.is_some() || claims.in_response_to.is_some() {
        let mut attrs = String::new();
        if let Some(recipient) = &claims.recipient {
            attrs.push_str(&format!(" Recipient=\"{recipient}\""));
        }
        if let Some(in_response_to) = &claims.in_response_to {
            attrs.push_str(&format!(" InResponseTo=\"{in_response_to}\""));
        }
        format!(
            "<saml:SubjectConfirmation><saml:SubjectConfirmationData{attrs} /></saml:SubjectConfirmation>"
        )
    } else {
        String::new()
    };

    let needs_conditions = claims.not_before.is_some()
        || claims.not_on_or_after.is_some()
        || claims.audience.is_some();
    let conditions = if needs_conditions {
        let mut attrs = String::new();
        if let Some(not_before) = &claims.not_before {
            attrs.push_str(&format!(" NotBefore=\"{not_before}\""));
        }
        if let Some(not_on_or_after) = &claims.not_on_or_after {
            attrs.push_str(&format!(" NotOnOrAfter=\"{not_on_or_after}\""));
        }
        let audience = match &claims.audience {
            Some(value) => format!(
                "<saml:AudienceRestriction><saml:Audience>{value}</saml:Audience></saml:AudienceRestriction>"
            ),
            None => String::new(),
        };
        format!("<saml:Conditions{attrs}>{audience}</saml:Conditions>")
    } else {
        String::new()
    };

    let xml = format!(
        r##"<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
  <saml:Assertion ID="{assertion_id}" Version="2.0">
    <saml:Issuer>{issuer}</saml:Issuer>
    <ds:Signature>
      <ds:SignedInfo>
        <ds:CanonicalizationMethod Algorithm="{EXC_C14N}"/>
        <ds:SignatureMethod Algorithm="{RSA_SHA256}"/>
        <ds:Reference URI="#{assertion_id}">
          <ds:Transforms>
            <ds:Transform Algorithm="{ENVELOPED}"/>
            <ds:Transform Algorithm="{EXC_C14N}"/>
          </ds:Transforms>
          <ds:DigestMethod Algorithm="{SHA256_DIGEST}"/>
          <ds:DigestValue>DIGEST_PLACEHOLDER</ds:DigestValue>
        </ds:Reference>
      </ds:SignedInfo>
      <ds:SignatureValue>SIGNATURE_PLACEHOLDER</ds:SignatureValue>
    </ds:Signature>
    <saml:Subject>
      <saml:NameID>admin@example.com</saml:NameID>
      {subject_confirmation}
    </saml:Subject>
    {conditions}
    <saml:AttributeStatement>
      <saml:Attribute Name="email"><saml:AttributeValue>admin@example.com</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="groups"><saml:AttributeValue>admins</saml:AttributeValue></saml:Attribute>
    </saml:AttributeStatement>
  </saml:Assertion>
</samlp:Response>"##
    );

    let assertion_c14n = canonicalize_saml_xml_for_test(xml.as_bytes(), "Assertion", true).unwrap();
    let digest = Sha256::digest(assertion_c14n.as_bytes());
    let digest_b64 = base64::engine::general_purpose::STANDARD.encode(digest);
    let xml = xml.replace("DIGEST_PLACEHOLDER", &digest_b64);

    let signed_info_c14n = canonicalize_saml_xml_for_test(xml.as_bytes(), "SignedInfo", false).unwrap();
    let signature = SigningKey::<Sha256>::new(private.clone())
        .sign(signed_info_c14n.as_bytes())
        .to_bytes();
    let signature_b64 = base64::engine::general_purpose::STANDARD.encode(signature);
    xml.replace("SIGNATURE_PLACEHOLDER", &signature_b64)
}

fn manager_with_cert(cert_pem: &str) -> (tempfile::TempDir, SsoManager) {
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = SsoManager::new(dir.path().join("sso.db"));
    manager.set_config(saml_config(cert_pem)).unwrap();
    (dir, manager)
}

fn submit(manager: &SsoManager, private: &RsaPrivateKey, claims: &SamlClaims) -> Result<openllm_studio_lib::sso::SsoSession, String> {
    let b64 = base64::engine::general_purpose::STANDARD.encode(signed_response(private, claims));
    manager.process_saml_assertion(&b64)
}

#[test]
fn final7_valid_assertion_with_all_claims_is_accepted() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);
    let request_id = manager.issue_saml_request_id().expect("request id");

    let mut claims = valid_claims("_valid1");
    claims.in_response_to = Some(request_id);
    let session = submit(&manager, &private, &claims).expect("a fully valid assertion must be accepted");
    assert_eq!(session.user_id, "admin@example.com");
    assert_eq!(session.email.as_deref(), Some("admin@example.com"));
    assert!(session.groups.iter().any(|group| group == "admins"));
    assert_eq!(session.resolved_tier, "team");
    assert_eq!(session.provider_name, "Test IdP");
}

#[test]
fn final7_wrong_audience_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);

    let mut claims = valid_claims("_aud1");
    claims.audience = Some("some-other-sp".to_string());
    let error = submit(&manager, &private, &claims).unwrap_err();
    assert!(error.contains("audience"), "expected audience rejection, got: {error}");
    assert!(manager.current_session().is_none(), "no session for wrong audience");
}

#[test]
fn final7_wrong_recipient_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);

    let mut claims = valid_claims("_rcpt1");
    claims.recipient = Some("https://attacker.example.com/callback".to_string());
    let error = submit(&manager, &private, &claims).unwrap_err();
    assert!(error.contains("Recipient"), "expected recipient rejection, got: {error}");
    assert!(manager.current_session().is_none(), "no session for wrong recipient");
}

#[test]
fn final7_expired_assertion_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);

    let mut claims = valid_claims("_expired1");
    claims.not_on_or_after = Some(rfc3339(-300)); // beyond the 60s skew
    let error = submit(&manager, &private, &claims).unwrap_err();
    assert!(error.contains("expired"), "expected expiry rejection, got: {error}");
    assert!(manager.current_session().is_none(), "no session for expired assertion");
}

#[test]
fn final7_not_yet_valid_assertion_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);

    let mut claims = valid_claims("_future1");
    claims.not_before = Some(rfc3339(300)); // beyond the 60s skew
    let error = submit(&manager, &private, &claims).unwrap_err();
    assert!(error.contains("not yet valid"), "expected NotBefore rejection, got: {error}");
    assert!(manager.current_session().is_none(), "no session for future assertion");
}

#[test]
fn final7_replayed_assertion_id_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);
    let claims = valid_claims("_replay1");

    submit(&manager, &private, &claims).expect("first use of the assertion must succeed");
    let error = submit(&manager, &private, &claims).unwrap_err();
    assert!(error.contains("replay"), "expected replay rejection, got: {error}");
    // The cached session from the first, legitimate use is left intact.
    assert!(manager.current_session().is_some());
}

#[test]
fn final7_wrong_issuer_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);

    let mut claims = valid_claims("_issuer1");
    claims.issuer = "https://evil.example.com".to_string();
    let error = submit(&manager, &private, &claims).unwrap_err();
    assert!(error.contains("issuer"), "expected issuer rejection, got: {error}");
    assert!(manager.current_session().is_none(), "no session for wrong issuer");
}

#[test]
fn final7_in_response_to_is_single_use() {
    let (cert_pem, private) = self_signed_idp();
    let (_dir, manager) = manager_with_cert(&cert_pem);
    let request_id = manager.issue_saml_request_id().expect("request id");

    let mut claims = valid_claims("_irt1");
    claims.in_response_to = Some(request_id.clone());
    submit(&manager, &private, &claims).expect("first InResponseTo use must succeed");

    // A second assertion echoing the same request ID must be refused, even
    // though its assertion ID is different (so this is not a replay rejection).
    let mut replayed = valid_claims("_irt2");
    replayed.in_response_to = Some(request_id);
    let error = submit(&manager, &private, &replayed).unwrap_err();
    assert!(error.contains("InResponseTo"), "expected single-use rejection, got: {error}");
}

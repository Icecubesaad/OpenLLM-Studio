//! FINAL ROUND 6 — signed SAML assertion verification.
//!
//! Hermetic tests: a self-signed RSA X.509 certificate is generated in-memory
//! with rcgen, a SAML response is signed with the matching private key using
//! the verifier's documented canonicalization, and the result is fed through
//! the public `SsoManager::process_saml_assertion` API. No network, no files
//! beyond a temp SQLite DB.
//!
//! NOTE: the verifier implements a conservative XML-DSig subset (documented in
//! sso.rs). These tests prove that subset works end to end; they are NOT proof
//! of interoperability with arbitrary IdPs' full C14N output.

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

/// Adapt the repo's rand 0.8 OS RNG to the rand_core 0.10 `TryCryptoRng`
/// interface used by rsa 0.10 (both have separate rand_core versions).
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

/// Generate a self-signed RSA cert (PEM) plus its private key for signing.
fn self_signed_idp() -> (String, RsaPrivateKey) {
    // rcgen's ring backend cannot *generate* RSA keys, so generate the key with
    // the rsa crate and import it into rcgen to mint the self-signed cert.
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

/// A SAML POST response with the two placeholders the test signs in place.
fn saml_response_template() -> String {
    format!(
        r##"<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
  <saml:Assertion ID="_a1" Version="2.0">
    <saml:Issuer>https://idp.example.com</saml:Issuer>
    <ds:Signature>
      <ds:SignedInfo>
        <ds:CanonicalizationMethod Algorithm="{EXC_C14N}"/>
        <ds:SignatureMethod Algorithm="{RSA_SHA256}"/>
        <ds:Reference URI="#_a1">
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
    </saml:Subject>
    <saml:AttributeStatement>
      <saml:Attribute Name="email"><saml:AttributeValue>admin@example.com</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="groups"><saml:AttributeValue>admins</saml:AttributeValue></saml:Attribute>
    </saml:AttributeStatement>
  </saml:Assertion>
</samlp:Response>"##
    )
}

/// Sign the template with the same conservative canonicalizer the verifier uses.
fn signed_saml_response(private: &RsaPrivateKey) -> String {
    let mut xml = saml_response_template();

    let assertion_c14n = canonicalize_saml_xml_for_test(xml.as_bytes(), "Assertion", true).unwrap();
    let digest = Sha256::digest(assertion_c14n.as_bytes());
    let digest_b64 = base64::engine::general_purpose::STANDARD.encode(digest);
    xml = xml.replace("DIGEST_PLACEHOLDER", &digest_b64);

    let signed_info_c14n = canonicalize_saml_xml_for_test(xml.as_bytes(), "SignedInfo", false).unwrap();
    let signature = SigningKey::<Sha256>::new(private.clone())
        .sign(signed_info_c14n.as_bytes())
        .to_bytes();
    let signature_b64 = base64::engine::general_purpose::STANDARD.encode(signature);
    xml.replace("SIGNATURE_PLACEHOLDER", &signature_b64)
}

fn manager_with_cert(dir: &tempfile::TempDir, cert_pem: &str) -> SsoManager {
    let manager = SsoManager::new(dir.path().join("sso.db"));
    manager.set_config(saml_config(cert_pem)).unwrap();
    manager
}

#[test]
fn final6_valid_self_signed_saml_assertion_is_accepted() {
    let (cert_pem, private) = self_signed_idp();
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = manager_with_cert(&dir, &cert_pem);

    let b64 = base64::engine::general_purpose::STANDARD.encode(signed_saml_response(&private));
    let session = manager
        .process_saml_assertion(&b64)
        .expect("a correctly signed assertion must be accepted");
    assert_eq!(session.user_id, "admin@example.com");
    assert_eq!(session.email.as_deref(), Some("admin@example.com"));
    assert!(session.groups.iter().any(|group| group == "admins"));
    assert_eq!(session.resolved_tier, "team");
    assert_eq!(session.provider_name, "Test IdP");
}

#[test]
fn final6_tampered_saml_assertion_is_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = manager_with_cert(&dir, &cert_pem);

    let mut xml = signed_saml_response(&private);
    // Change the NameID after signing: the Reference digest no longer matches.
    xml = xml.replacen("admin@example.com", "attacker@example.com", 1);
    let b64 = base64::engine::general_purpose::STANDARD.encode(xml);
    let error = manager.process_saml_assertion(&b64).unwrap_err();
    assert!(
        error.contains("digest mismatch") || error.contains("does not verify"),
        "expected a signature/digest rejection, got: {error}"
    );
    assert!(manager.current_session().is_none(), "no session on a forged assertion");
}

#[test]
fn final6_saml_signature_from_another_certificate_is_rejected() {
    let (configured_cert, _configured_key) = self_signed_idp();
    let (_other_cert, other_key) = self_signed_idp();
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = manager_with_cert(&dir, &configured_cert);

    let b64 = base64::engine::general_purpose::STANDARD.encode(signed_saml_response(&other_key));
    let error = manager.process_saml_assertion(&b64).unwrap_err();
    assert!(
        error.contains("does not verify"),
        "a different IdP key must not verify: {error}"
    );
}

#[test]
fn final6_unsigned_and_wrapped_saml_assertions_are_rejected() {
    let (cert_pem, private) = self_signed_idp();
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = manager_with_cert(&dir, &cert_pem);

    // No ds:Signature at all.
    let signed = signed_saml_response(&private);
    let start = signed.find("<ds:Signature>").expect("signature start");
    let end = signed.find("</ds:Signature>").expect("signature end") + "</ds:Signature>".len();
    let unsigned = format!("{}{}", &signed[..start], &signed[end..]);
    let b64 = base64::engine::general_purpose::STANDARD.encode(unsigned);
    let error = manager.process_saml_assertion(&b64).unwrap_err();
    assert!(
        error.contains("exactly one ds:Signature"),
        "unsigned assertion must be rejected: {error}"
    );

    // Valid signature, but the Reference points at a different element.
    let wrapped = signed.replace("URI=\"#_a1\"", "URI=\"#_evil\"");
    let b64 = base64::engine::general_purpose::STANDARD.encode(wrapped);
    let error = manager.process_saml_assertion(&b64).unwrap_err();
    assert!(
        error.contains("wrapping"),
        "reference/assertion ID mismatch must be rejected: {error}"
    );
}

#[test]
fn final6_saml_config_without_certificate_is_rejected_in_release_shape() {
    // In debug builds validation intentionally tolerates a missing cert for the
    // local unsigned escape hatch; the processing path still refuses it.
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = SsoManager::new(dir.path().join("sso.db"));
    let mut config = saml_config("");
    config.saml_idp_cert_pem = None;
    manager.set_config(config).unwrap();

    let b64 = base64::engine::general_purpose::STANDARD.encode(saml_response_template());
    let error = manager.process_saml_assertion(&b64).unwrap_err();
    if !(cfg!(debug_assertions)
        && std::env::var("OPENLLM_ALLOW_UNSIGNED_SAML").ok().as_deref() == Some("1"))
    {
        assert!(
            error.contains("saml_idp_cert_pem"),
            "expected a missing-certificate rejection, got: {error}"
        );
    }
}

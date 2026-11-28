import { useRef, useState, type FormEvent } from "react";
import { Lead, Section, SectionTitle } from "../components/ui";

const PARTNER_EMAIL = "partners@openllm.studio";

const FIRM_SIZES = ["1–200", "201–1,000", "1,001–5,000", "5,000+"] as const;
const VERTICALS = [
  "Healthcare",
  "Financial services",
  "Government / public sector",
  "Legal",
  "Other regulated industry",
] as const;

interface Prepared {
  text: string;
  mailto: string;
}

/** Static application: nothing leaves the browser until the visitor sends the prepared email. */
export function Enterprise() {
  const formRef = useRef<HTMLFormElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [copied, setCopied] = useState(false);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const text = [
      "Design-partner application",
      "",
      `Name: ${value("name")}`,
      `Role: ${value("role")}`,
      `Firm size: ${value("firmSize")}`,
      `Vertical: ${value("vertical")}`,
      `Existing inference stack: ${value("stack")}`,
      "",
      "One use case:",
      value("useCase"),
      "",
      "Consent: I agree these answers may be used to evaluate this application. No patient or customer data is included.",
    ].join("\n");

    setPrepared({
      text,
      mailto: `mailto:${PARTNER_EMAIL}?subject=${encodeURIComponent("Design-partner application")}&body=${encodeURIComponent(text)}`,
    });
    setCopied(false);
  }

  async function copyApplication() {
    if (!prepared) return;
    try {
      await navigator.clipboard.writeText(prepared.text);
      setCopied(true);
    } catch {
      textRef.current?.select();
    }
  }

  function startOver() {
    setPrepared(null);
    setCopied(false);
    formRef.current?.reset();
  }

  return (
    <>
      <Section>
        <div className="section__head">
          <h1 className="display section__title">Run one use case with us.</h1>
          <Lead>
            We are looking for five design partners to put one regulated private-AI use case through the same pass/fail
            scenario the verifier checks: signed evidence, from action to replay. Tell us the stack you already run and
            the one decision you need to prove.
          </Lead>
        </div>
        <p className="notice">
          This form is static. Nothing is transmitted when you submit — it prepares a short application you can send by
          email, or copy into your own message. No pricing page, checkout or payment is involved.
        </p>
      </Section>

      <Section id="apply">
        <div className="split">
          <div>
            <SectionTitle>Application</SectionTitle>
            <Lead>Six fields. Do not include patient, client or other confidential data — synthetic scenarios are fine.</Lead>
            <p className="section__intro">
              We will reply with the acceptance gates in <code>docs/WEDGE_ACCEPTANCE.md</code> and a demo slot using the
              pilot runbook.
            </p>
          </div>
          <div>
            <form ref={formRef} className="apply-form" onSubmit={onSubmit}>
              <div className="apply-field">
                <label htmlFor="ap-name">Name</label>
                <input id="ap-name" name="name" type="text" autoComplete="name" required />
              </div>
              <div className="apply-field">
                <label htmlFor="ap-role">Role</label>
                <input id="ap-role" name="role" type="text" autoComplete="organization-title" placeholder="Head of AI Governance" required />
              </div>
              <div className="apply-field">
                <label htmlFor="ap-size">Firm size</label>
                <select id="ap-size" name="firmSize" defaultValue="" required>
                  <option value="" disabled>Select a range</option>
                  {FIRM_SIZES.map((size) => <option key={size} value={size}>{size} people</option>)}
                </select>
              </div>
              <div className="apply-field">
                <label htmlFor="ap-vertical">Vertical</label>
                <select id="ap-vertical" name="vertical" defaultValue="" required>
                  <option value="" disabled>Select an industry</option>
                  {VERTICALS.map((vertical) => <option key={vertical} value={vertical}>{vertical}</option>)}
                </select>
              </div>
              <div className="apply-field apply-field--wide">
                <label htmlFor="ap-stack">Existing inference stack</label>
                <textarea
                  id="ap-stack"
                  name="stack"
                  rows={3}
                  placeholder="e.g. Ollama and vLLM on one GPU, plus Bedrock for overflow"
                  required
                />
              </div>
              <div className="apply-field apply-field--wide">
                <label htmlFor="ap-use-case">One use case</label>
                <textarea
                  id="ap-use-case"
                  name="useCase"
                  rows={4}
                  placeholder="e.g. summarise patient intake notes locally; the cloud route must be refused with a signed denial"
                  required
                />
              </div>
              <label className="apply-consent" htmlFor="ap-consent">
                <input id="ap-consent" name="consent" type="checkbox" required />
                <span>
                  I agree that OpenLLM Studio may use these answers to evaluate my design-partner application. I confirm
                  this form contains no PHI, client data or other confidential material.
                </span>
              </label>
              <div className="apply-actions">
                <button type="submit" className="btn btn--primary">Prepare my application</button>
              </div>
            </form>

            {prepared && (
              <div className="apply-ready" role="status">
                <h2 className="section__title">Application ready — nothing sent yet.</h2>
                <p className="section__intro">
                  Send it by email, or copy the text below. We will reply with the acceptance gates and the next demo slot.
                </p>
                <textarea ref={textRef} readOnly value={prepared.text} aria-label="Prepared application text" />
                <div className="apply-actions">
                  <a className="btn btn--primary" href={prepared.mailto}>Open in email app</a>
                  <button type="button" className="btn btn--secondary" onClick={() => void copyApplication()}>
                    {copied ? "Copied" : "Copy application"}
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={startOver}>Start over</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </Section>
    </>
  );
}

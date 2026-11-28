import { useEffect } from "react";
import { PassportApp, ReceiptsApp, TamperApp } from "../components/EvidenceUI";
import { ButtonLink, Lead, Section, SectionTitle } from "../components/ui";
import { useOS } from "../lib/hooks";
import { LINKS, downloadLabel } from "../lib/site";

const STEPS: Array<[string, string]> = [
  ["Record", "A model call, a tool use or an approval decision gets an event with an actor and a timestamp."],
  ["Link", "Each new receipt carries a chain index and an integrity hash. The chain is checked on your device."],
  ["Export", "Save the signed ledger as JSON or CSV. Generate a passport with the inventory and control state."],
];

const ENDPOINTS: Array<[string, string]> = [
  ["llama.cpp", "Local runtime on 127.0.0.1. Prompts and replies stay on the machine."],
  ["vLLM", "Register an OpenAI-compatible endpoint already running on your own host."],
  ["Bedrock and SageMaker", "Register a cloud provider with your own credentials. Real invoke support is still in progress."],
  ["OpenAI-compatible APIs", "Point the app at an endpoint you control, then keep the serving stack you have."],
];

const ROLES: Array<[string, string]> = [
  ["Security leads", "Show what actually ran on a device, not just what a policy document claims."],
  ["Platform engineers", "Route by sensitivity and keep one evidence format across the hosts you run."],
  ["Developers", "Keep the agent you use. Its recorded actions become receipts once enabled."],
];

const CHECKED: Array<[string, string]> = [
  ["Receipt chain", "Verify the hash chain and signature in the app, on the device that recorded them. Confidential → cloud is enforced with a signed deny; non-confidential desktop-chat cloud calls are observed-only (not_enforced), not blocked."],
  ["Clean-machine verifier", "The verifier CLI ships. A pinned public key and independent ledger replay check the pack on a machine that never held the device key."],
  ["Passport JSON", "Generate, verify and download the pack. Exports include a signed PDF, SBOM and TRACE bundle; SBOM status is reported and a placeholder digest is labelled as such, never presented as a real inventory."],
  ["Network list", "Every destination the app can contact is listed on the security page with the control you have."],
];

const OPEN: Array<[string, string]> = [
  ["One chain across environments", "Laptop, on-prem and cloud under one chain is what our design partners will measure, not a shipped claim."],
  ["All actions recorded", "A signature shows integrity, not completeness. An unattributed receipt lists its missing fields; legacy rows are unsigned."],
  ["Certification", "We make no third-party certification claim. Passport fields are self-reported and device-signed."],
];

function Hero() {
  const os = useOS();
  return (
    <section className="hero section--flush" id="top" data-enter>
      <div className="wrap hero__grid">
        <div className="hero__text hero-text">
          <h1 className="display hero__title">Private AI. Proof you can replay.</h1>
          <p className="hero__lead">
            One regulated use case: a confidential document to a local model. The model call, the tool action and the
            refusal of a cloud route become signed receipts you can replay on a clean machine — without replacing the
            inference stack you already run.
          </p>
          <div className="hero__actions">
            <ButtonLink href="#receipts" size="lg">
              See the receipts
            </ButtonLink>
            <ButtonLink href="/download" variant="secondary" size="lg">
              {downloadLabel(os)}
            </ButtonLink>
          </div>
        </div>
        <ReceiptsApp />
      </div>
    </section>
  );
}

export function Home() {
  useEffect(() => {
    const host = document.querySelector("[data-moment]");
    if (!host) return;
    const src = "/assets/moments/moments.js";
    let cancelled = false;
    const load = new Function("src", "return import(src)") as (path: string) => Promise<{ mount?: (root: Element) => Promise<unknown> }>;
    load(src)
      .then((mod) => {
        if (!cancelled && typeof mod.mount === "function") void mod.mount(host);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <Hero />

      <Section id="how">
        <div className="split">
          <div>
            <SectionTitle>How receipts are made</SectionTitle>
            <Lead>Three steps happen where the model runs. No migration of the serving stack.</Lead>
          </div>
          <ol className="ruled" data-ui aria-label="Three steps from action to receipt">
            {STEPS.map(([title, text], index) => (
              <li className="ruled__row" key={title}>
                <span className="num">{index + 1}. {title}</span>
                <span>{text}</span>
              </li>
            ))}
          </ol>
        </div>
      </Section>

      <Section id="receipts">
        <div className="split">
          <div>
            <SectionTitle>Receipt tamper test</SectionTitle>
            <Lead>Change one byte in a copy of a receipt. The signature check fails while the original stays intact.</Lead>
            <p className="section__intro">
              Illustrative animation, not the check an assessor runs. The real check is the signed chain plus the
              standalone verifier CLI with a pinned key.{" "}
              <ButtonLink href="/security" variant="quiet" className="link">Read the scope</ButtonLink>
            </p>
          </div>
          <TamperApp />
        </div>
        <p className="section__intro">
          The animation demonstrates the property; an assessor replays the exported ledger with the shipped verifier.
        </p>
      </Section>

      <Section id="passport">
        <div className="split">
          <div>
            <SectionTitle>Compliance Passport contents</SectionTitle>
            <Lead>The Compliance Passport gathers device inventory, controls and chain state into one signed file.</Lead>
            <p className="section__intro">
              Fields are self-reported and signed by this device. The passport says so on its own screen and in the PDF.
            </p>
          </div>
          <PassportApp />
        </div>
      </Section>

      <Section id="integrate">
        <div className="section__head">
          <SectionTitle>Model endpoints</SectionTitle>
          <Lead>Register an endpoint instead of replacing serving. Registration and health checks work today.</Lead>
        </div>
        <div className="section__body">
          <table className="table" data-ui aria-label="Endpoints you can register">
            <caption>Endpoints you can register</caption>
            <thead>
              <tr>
                <th scope="col">Endpoint</th>
                <th scope="col">What happens</th>
              </tr>
            </thead>
            <tbody>
              {ENDPOINTS.map(([name, text]) => (
                <tr key={name}>
                  <th scope="row"><strong>{name}</strong></th>
                  <td>{text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="who">
        <div className="split">
          <div>
            <SectionTitle>Teams that need receipts</SectionTitle>
            <Lead>The same evidence answers different questions for the people who approve, run and use private AI.</Lead>
          </div>
          <dl className="ruled" data-ui aria-label="Teams that need receipts">
            {ROLES.map(([role, text]) => (
              <div className="ruled__row" key={role}>
                <dt>{role}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="claims">
        <div className="section__head">
          <SectionTitle>Evidence and limits</SectionTitle>
          <Lead>The line between UI that works and infrastructure that is proven matters here. We keep it visible.</Lead>
        </div>
        <div className="section__body">
          <table className="table" data-ui aria-label="Evidence coverage by area">
            <caption>Where the evidence stops</caption>
            <thead><tr><th scope="col">Area</th><th scope="col">State</th><th scope="col">What it means</th></tr></thead>
            <tbody>
              {CHECKED.map(([name, text]) => (
                <tr key={name}>
                  <th scope="row"><strong>{name}</strong></th>
                  <td>Today</td>
                  <td>{text}</td>
                </tr>
              ))}
              {OPEN.map(([name, text]) => (
                <tr key={name}>
                  <th scope="row"><strong>{name}</strong></th>
                  <td>In progress</td>
                  <td>{text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="partners">
        <div className="section__head">
          <SectionTitle>Design partner measurement</SectionTitle>
          <Lead>We are looking for five design partners to run one real scenario and time the pack from action to check.</Lead>
        </div>
        <p className="type-moment">Action to verified pack, timed by you.</p>
        <div className="stat-row" data-moment="counter-rolls">
          <div className="stat">
            <p className="stat__value t-stat">5</p>
            <p className="stat__label">design partner slots</p>
          </div>
          <div className="stat">
            <p className="stat__value t-stat">1</p>
            <p className="stat__label">real scenario each</p>
          </div>
          <div className="stat">
            <p className="stat__value t-stat">14</p>
            <p className="stat__label">days of offline licence grace</p>
          </div>
        </div>
        <div className="hero__actions">
          <ButtonLink href="/enterprise" size="lg">Apply as a design partner</ButtonLink>
          <ButtonLink href={LINKS.repo} variant="quiet" external>Read the source</ButtonLink>
        </div>
      </Section>
    </>
  );
}

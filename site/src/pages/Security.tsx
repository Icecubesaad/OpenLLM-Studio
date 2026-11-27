import { Lead, Section, SectionTitle, TextLink } from "../components/ui";
import { LINKS } from "../lib/site";

const STAYS: Array<[string, string]> = [
  ["Prompts and replies", "Local models run in a llama.cpp server bound to 127.0.0.1. What you send and what comes back stays on the machine."],
  ["Your project files", "The agent reads and edits inside the folder you open. File tools check every path against that workspace root and reject paths outside it."],
  ["History and memory", "Conversations, agent sessions and saved memory live in a local database on your disk."],
  ["The audit log", "Events are stored in the local database and leave it only when you export them."],
];

const LEAVES: Array<{ to: string; when: string; what: string; control: string }> = [
  { to: "huggingface.co", when: "You search for or download a model.", what: "Search terms and the model files you ask for.", control: "Skip the Hugging Face tab." },
  { to: "Model catalog (Cloudflare D1)", when: "You open recommendations or browse the catalog.", what: "How much RAM and VRAM you have, to filter models that fit, plus any catalog search text. No prompts or files.", control: "Skip recommendations and the catalog." },
  { to: "Runtime download host (Cloudflare R2)", when: "First launch, or when you switch runtime.", what: "A request for the runtime build that matches your OS and GPU.", control: "Only on install or runtime change." },
  { to: "openllm.studio and GitHub Releases", when: "At launch, to check for a newer version.", what: "An ordinary request for the version file. No account or project data.", control: "Admins can control automatic updates." },
  { to: "Whop", when: "You activate a paid license, then every 24 hours while it is active.", what: "Your license key.", control: "Only if you activate a license. A 14-day offline grace period covers outages." },
  { to: "OpenRouter, OpenAI, Anthropic", when: "You add that provider’s key and choose one of its models.", what: "The prompts and context for that request, as with any call to that provider.", control: "Leave the keys empty. Team admins can block named providers." },
  { to: "Web search and fetch providers", when: "The agent uses web search or fetch. Both ask for approval by default.", what: "The query or URL.", control: "Deny the request, or do not configure a search provider." },
  { to: "MCP servers you install", when: "You start a server.", what: "Whatever that server does. Each one runs its own code and may use the network.", control: "Install only servers you trust. Stop or remove them at any time." },
];

const CONTROLS: Array<[string, string]> = [
  ["Encrypted secrets", "MCP environment values and app keys are encrypted at rest with AES-256-GCM, using a key kept on the same machine. Cluster and worker tokens go to the operating system keychain, with an owner-only file as fallback."],
  ["Approvals by default", "Shell commands, background processes, deletes, renames, patches, git commits and branches, checkpoints, web access and subagent tasks ask before they run. Allow once, for a command prefix, or deny."],
  ["Plan only mode", "The agent writes a plan and makes no changes, so you can review its approach first."],
  ["Checkpoints", "Snapshot the workspace before a risky change and roll back to it with git or the filesystem."],
  ["Action receipts", "Events such as a session, message, tool call, file access, MCP start or model load are stored with a severity and a SHA-256 hash. Exports carry an overall integrity hash."],
  ["Team policy", "On Team and Enterprise, admins can force local-only models, restrict models, block cloud providers and point everyone at a shared model host."],
  ["Cluster traffic", "When you pool GPUs across machines, workers use TLS with a certificate authority generated for your cluster."],
  ["Signed updates", "Update packages carry a signature the app checks against a public key built into it."],
];

const EVIDENCE: Array<[string, string]> = [
  ["Receipt chain", "Each new receipt has a chain index, an integrity hash and a signature field. The panel checks the chain and shows the root hash."],
  ["Identity at the gate", "Model-call receipts carry actor, model, decision, prompt hash and a shared correlation id. Fields the caller could not supply are listed as omitted. Confidential → cloud is enforced with a signed deny; non-confidential desktop-chat cloud calls are observed-only (not_enforced), not blocked."],
  ["Clean-machine verifier", "The verifier CLI ships. With a pinned public key it re-checks the signature and replays every embedded receipt; it never reads the app database or device key."],
  ["Signed exports", "Export the complete ledger as JSON or CSV. The passport adds a signed PDF, SBOM and TRACE bundle; SBOM status is reported and a placeholder digest is labelled as such, not presented as a real inventory."],
  ["Legacy rows", "Records written before enrolment display as unsigned. We do not describe them as signed."],
  ["Open ports", "The passport reports open ports as unavailable rather than fabricating an empty list. Enforced egress policy and its snapshot are recorded separately."],
  ["Own disclaimer", "The passport states that fields are self-reported and signed by this device, and that it is not a certification."],
];

const LIMITS: Array<[string, string]> = [
  ["Enforced egress", "Egress is enforced in Rust: a persisted allowlist/deny-all policy gates outbound requests before they are made. Air-gap mode persists that enforced policy; the passport records a real egress snapshot, not a promise."],
  ["Browser E2E scope", "The browser suite drives the React app with mocked IPC. It does not launch a Tauri binary or Rust backend. Rust integration tests cover backend logic; acceptance against a live install is a design-partner activity."],
  ["Completeness", "A valid signature proves integrity and key attribution, not that every action was recorded or that the recorded facts are correct. Legacy rows and omitted identity fields stay visible."],
  ["Certification", "No HIPAA, SOC 2 or FedRAMP certification is claimed. Compliance attaches to your deployment, not to this product."],
];

export function Security() {
  return (
    <>
      <Section>
        <div className="section__head">
          <h1 className="display section__title">Evidence you can check.</h1>
          <Lead>
            OpenLLM Studio keeps device-generated receipts and a signed passport for actions recorded after enrolment.
            This page lists what stays, what can leave, and the limits of the evidence. It claims no third-party
            certification.
          </Lead>
        </div>
      </Section>

      <Section id="evidence">
        <div className="section__head">
          <SectionTitle>What the evidence contains</SectionTitle>
          <Lead>Use these controls to decide what the pack proves, and where its limits are. The verifier is shipped; the limits below are stated plainly.</Lead>
        </div>
        <div className="section__body split">
          <table className="table">
            <caption>In the app today</caption>
            <thead><tr><th scope="col">Evidence</th><th scope="col">What it shows</th></tr></thead>
            <tbody>
              {EVIDENCE.map(([name, text]) => (
                <tr key={name}><th scope="row"><strong>{name}</strong></th><td>{text}</td></tr>
              ))}
            </tbody>
          </table>
          <table className="table">
            <caption>Where the evidence stops</caption>
            <thead><tr><th scope="col">Limit</th><th scope="col">What it means</th></tr></thead>
            <tbody>
              {LIMITS.map(([name, text]) => (
                <tr key={name}><th scope="row"><strong>{name}</strong></th><td>{text}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="stays">
        <div className="split">
          <div>
            <SectionTitle>What stays on your device</SectionTitle>
            <Lead>Four kinds of data stay local by default.</Lead>
          </div>
          <dl className="ruled">
            {STAYS.map(([term, text]) => (
              <div className="ruled__row" key={term}>
                <dt>{term}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="leaves">
        <div className="section__head">
          <SectionTitle>What leaves it, and when</SectionTitle>
          <Lead>Every network destination the app can contact. While you use a local model, chat and the agent contact none of them unless you start the action yourself.</Lead>
        </div>
        <div className="section__body">
          <table className="table">
            <caption>Network destinations and the control you have</caption>
            <thead>
              <tr>
                <th scope="col">Destination</th>
                <th scope="col">When</th>
                <th scope="col">What is sent</th>
                <th scope="col">How to avoid it</th>
              </tr>
            </thead>
            <tbody>
              {LEAVES.map((row) => (
                <tr key={row.to}>
                  <th scope="row"><strong>{row.to}</strong></th>
                  <td>{row.when}</td>
                  <td>{row.what}</td>
                  <td>{row.control}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="notice">
            Telemetry is opt-in. When you turn it on, the app tallies MCP server start outcomes per server in a file on
            your computer. It holds no prompts, payloads or secrets, and nothing is sent.
          </p>
        </div>
      </Section>

      <Section id="controls">
        <div className="split">
          <div>
            <SectionTitle>Controls you have</SectionTitle>
            <Lead>Eight settings and defaults you can inspect in the app and its source.</Lead>
          </div>
          <dl className="ruled">
            {CONTROLS.map(([term, text]) => (
              <div className="ruled__row" key={term}>
                <dt>{term}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="report">
        <div className="split">
          <div>
            <SectionTitle>Report a vulnerability</SectionTitle>
          </div>
          <div>
            <p>
              Do not open a public issue for a security problem. <TextLink href={LINKS.reportVulnerability} external>Report it privately on GitHub</TextLink>{" "}
              with the affected version, steps to reproduce and the impact.
            </p>
            <p className="section__intro">
              Reviewing us for a purchase? The <TextLink href="/pricing#faq">procurement FAQ</TextLink> covers seats,
              offline use and licensing, and the source is on <TextLink href={LINKS.repo} external>GitHub</TextLink>.
            </p>
          </div>
        </div>
      </Section>
    </>
  );
}

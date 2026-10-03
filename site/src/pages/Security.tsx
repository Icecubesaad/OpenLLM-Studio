import { Section, SectionTitle, TextLink } from "../components/ui";
import { LINKS } from "../lib/site";

const STAYS: Array<[string, string]> = [
  ["Prompts and replies", "Local models run in a llama.cpp server bound to 127.0.0.1. What you send and what comes back stays on the machine."],
  ["Your project files", "The agent reads and edits inside the folder you open. File tools check every path against that workspace root and reject paths outside it."],
  ["History, memory and sessions", "Conversations, agent sessions and saved memory live in a local database on your disk."],
  ["The audit log", "Events are stored in the local database and leave it only when you export them."],
];

const LEAVES: Array<{ to: string; when: string; what: string; control: string }> = [
  {
    to: "huggingface.co",
    when: "You search for or download a model.",
    what: "Search terms and the model files you ask for.",
    control: "Skip the Hugging Face tab.",
  },
  {
    to: "Model catalog (Cloudflare D1)",
    when: "You open recommendations or browse the catalog.",
    what: "How much RAM and VRAM you have, to filter models that fit, plus any catalog search text. No prompts or files.",
    control: "Skip recommendations and the catalog.",
  },
  {
    to: "Runtime download host (Cloudflare R2)",
    when: "First launch, or when you switch runtime.",
    what: "A request for the runtime build that matches your OS and GPU.",
    control: "Only happens when you install or change a runtime.",
  },
  {
    to: "openllm.studio and GitHub Releases",
    when: "At launch, to check for a newer version.",
    what: "An ordinary request for the version file. No account or project data.",
    control: "Enterprise admins can control automatic updates.",
  },
  {
    to: "Whop",
    when: "You activate a paid license, then every 24 hours while it is active.",
    what: "Your license key.",
    control: "Only if you activate a license. A 14-day offline grace period covers outages.",
  },
  {
    to: "OpenRouter, OpenAI, Anthropic",
    when: "You add that provider’s key and choose one of its models.",
    what: "The prompts and context for that request, as with any call to that provider.",
    control: "Leave the keys empty. Team admins can block named providers.",
  },
  {
    to: "Web search and fetch providers",
    when: "The agent uses web search or fetch. Both ask for approval by default.",
    what: "The query or URL.",
    control: "Deny the request, or don’t configure a search provider.",
  },
  {
    to: "MCP servers you install",
    when: "You start a server.",
    what: "Whatever that server does. Each one runs its own code and may use the network.",
    control: "Install only servers you trust. Stop or remove them at any time.",
  },
];

const CONTROLS: Array<[string, string]> = [
  [
    "Encrypted secrets",
    "MCP environment values and app keys are encrypted at rest with AES-256-GCM, using a key kept on the same machine. Cluster and worker tokens go to the operating system keychain, falling back to a file with owner-only permissions when no keychain is available.",
  ],
  [
    "Approvals by default",
    "Shell commands, background processes, deletes, renames, patches, git commits and branches, checkpoints, web access and subagent tasks ask before they run. Allow once, allow a command prefix for the session, or deny.",
  ],
  [
    "Plan only mode",
    "In plan mode the agent writes a plan and makes no changes, so you can review its approach first.",
  ],
  [
    "Checkpoints",
    "Snapshot the workspace before a risky change and roll back to it with git or the filesystem.",
  ],
  [
    "Audit log",
    "Each event, such as a session, message, tool call, file access, MCP start or model load, is stored with a severity and a SHA-256 hash of its contents. Exports to JSON or CSV carry an overall integrity hash.",
  ],
  [
    "Team policy",
    "On Team and Enterprise, admins can force local-only models, restrict which models are allowed, block cloud providers and point everyone at a shared model host. Single sign-on, air-gapped mode and proxy settings are Enterprise.",
  ],
  [
    "Cluster traffic",
    "When you pool GPUs across machines, workers use TLS with a certificate authority generated for your cluster. TLS is on by default.",
  ],
  [
    "Signed updates",
    "Update packages carry a signature that the app checks against a public key built into it.",
  ],
];

export function Security() {
  return (
    <>
      <section>
        <div className="mx-auto w-full max-w-page px-5 pb-14 pt-14 sm:px-8 lg:pt-20">
          <h1 className="display text-[clamp(40px,5.6vw,68px)] leading-[1] text-ink">Security and privacy</h1>
          <p className="mt-5 max-w-prose text-[18px] text-ink-soft">
            OpenLLM Studio runs models on your machine, so your code and prompts stay there by default. This page lists what stays, what can
            leave and when, and the controls you have. It describes behavior you can check in the app and its source, and it claims no
            third-party certification.
          </p>
        </div>
      </section>

      <Section id="stays">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>What stays on your device</SectionTitle>
          </div>
          <dl className="hairline-y lg:col-span-8">
            {STAYS.map(([term, text]) => (
              <div key={term} className="grid gap-x-8 gap-y-1 py-5 first:pt-0 sm:grid-cols-[210px_1fr]">
                <dt className="font-medium text-ink">{term}</dt>
                <dd className="max-w-prose text-[16px] text-ink-muted">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="leaves">
        <SectionTitle>What leaves it, and when</SectionTitle>
        <p className="mt-5 max-w-prose text-[16px] text-ink-muted">
          Every network destination the app can contact. While you use a local model, chat and the agent contact none of them unless you start
          the action yourself.
        </p>

        <div className="mt-10 hidden border-t border-canvas-hairline lg:block">
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">Network destinations, when they are contacted and what is sent</caption>
            <thead>
              <tr className="text-[13px] text-ink-muted">
                <th scope="col" className="w-[24%] py-3 pr-6 font-medium">Destination</th>
                <th scope="col" className="w-[24%] py-3 pr-6 font-medium">When</th>
                <th scope="col" className="w-[28%] py-3 pr-6 font-medium">What is sent</th>
                <th scope="col" className="py-3 font-medium">How to avoid it</th>
              </tr>
            </thead>
            <tbody>
              {LEAVES.map((row) => (
                <tr key={row.to} className="border-t border-canvas-hairline align-top text-[14px]">
                  <th scope="row" className="py-4 pr-6 font-medium text-ink">{row.to}</th>
                  <td className="py-4 pr-6 text-ink-muted">{row.when}</td>
                  <td className="py-4 pr-6 text-ink-muted">{row.what}</td>
                  <td className="py-4 text-ink-muted">{row.control}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="hairline-y mt-10 border-t border-canvas-hairline lg:hidden">
          {LEAVES.map((row) => (
            <dl key={row.to} className="space-y-2 py-5 text-[15px]">
              <dt className="font-medium text-ink">{row.to}</dt>
              <dd className="text-ink-muted"><span className="text-ink-soft">When: </span>{row.when}</dd>
              <dd className="text-ink-muted"><span className="text-ink-soft">Sent: </span>{row.what}</dd>
              <dd className="text-ink-muted"><span className="text-ink-soft">Avoid it: </span>{row.control}</dd>
            </dl>
          ))}
        </div>

        <p className="mt-8 max-w-prose text-[16px] text-ink-muted">
          Telemetry is opt-in. When you turn it on, the app tallies MCP server start successes and failures per server in a file on your
          computer. It holds no prompts, payloads or secrets, and nothing is sent.
        </p>
      </Section>

      <Section id="controls" tone="inset">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>Controls you have</SectionTitle>
          </div>
          <dl className="hairline-y lg:col-span-8">
            {CONTROLS.map(([term, text]) => (
              <div key={term} className="grid gap-x-8 gap-y-1 py-5 first:pt-0 sm:grid-cols-[210px_1fr]">
                <dt className="font-medium text-ink">{term}</dt>
                <dd className="max-w-prose text-[16px] text-ink-muted">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="report">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>Report a vulnerability</SectionTitle>
          </div>
          <div className="max-w-prose space-y-4 text-[16px] text-ink-muted lg:col-span-8">
            <p>
              Please don’t open a public issue for a security problem. <TextLink href={LINKS.reportVulnerability} external>Report it privately on GitHub</TextLink>{" "}
              with the affected version, steps to reproduce and the impact.
            </p>
            <p>
              Reviewing us for a purchase? The <TextLink href="/pricing#faq">procurement FAQ</TextLink> covers seats, offline use and licensing, and the source is
              on <TextLink href={LINKS.repo} external>GitHub</TextLink>.
            </p>
          </div>
        </div>
      </Section>
    </>
  );
}

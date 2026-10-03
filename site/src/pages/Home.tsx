import { AgentDemo } from "../components/AgentDemo";
import { BrandMark } from "../components/Brand";
import { ButtonLink, MetalCta, Section, SectionTitle, TextLink } from "../components/ui";
import { MCP_SERVER_NAMES } from "../content/mcp";
import { RUNTIMES } from "../content/runtimes";
import { useOS } from "../lib/hooks";
import { LINKS, downloadLabel } from "../lib/site";

const HARNESS: Array<[string, string]> = [
  [
    "Three modes",
    "Plan only writes a plan and changes nothing. Full access edits files and runs commands under your approval rules. Autonomous works through the task on its own.",
  ],
  [
    "Approvals you control",
    "Shell commands, deletes, renames, patches, git commits and web access ask first. Allow once, allow a command prefix for the session, or deny.",
  ],
  [
    "Code-aware tools",
    "Read, edit, patch, glob and grep, plus symbol search, callers, callees, blast radius and language-server lookups, so it finds the right place before it edits.",
  ],
  [
    "Verify and fix",
    "After edits it runs your checks and feeds failures back to the model. It stops when they pass, or when it notices it is repeating itself.",
  ],
  [
    "Checkpoints",
    "Snapshot the workspace with git or the filesystem before a risky change and roll back to it.",
  ],
  [
    "Subagents",
    "Hand parallel work to subagents, each with its own capability mode, and able to work in its own git worktree.",
  ],
  [
    "Memory and context",
    "Facts saved across sessions, a live context gauge, and automatic compaction when the window fills up.",
  ],
];

const TEAM: Array<[string, string]> = [
  [
    "Enforce local-only",
    "Admins can force local models, restrict the model list, block named cloud providers, and point everyone at a shared model host.",
  ],
  [
    "Share what the team uses",
    "Publish models, share sessions and keep prompt templates on a team host you run. A dashboard and a usage reporting API show model usage across the team.",
  ],
  [
    "Audit log",
    "Sessions, messages, tool calls, file access, MCP starts and model loads are recorded with a SHA-256 hash on every event. Export as JSON or CSV.",
  ],
  [
    "Compliance exports",
    "Generate GDPR data exports, HIPAA audit reports, data residency reports and a SOC 2 evidence package for your own review.",
  ],
  [
    "Single sign-on",
    "OIDC sign-in with groups mapped to license tiers, and an option to require it. Enterprise.",
  ],
  [
    "Air-gap and proxy",
    "Air-gapped mode, proxy settings and control over automatic updates for locked-down networks. Enterprise.",
  ],
  [
    "Pool GPUs",
    "Cluster mode pools GPUs across machines on your network, with TLS between workers. Team and Enterprise.",
  ],
];

function DefinitionList({ items }: { items: Array<[string, string]> }) {
  return (
    <dl className="hairline-y">
      {items.map(([term, text]) => (
        <div key={term} className="grid gap-x-8 gap-y-1 py-5 first:pt-0 sm:grid-cols-[210px_1fr]">
          <dt className="font-medium text-ink">{term}</dt>
          <dd className="max-w-prose text-[16px] text-ink-muted">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Hero() {
  const os = useOS();
  return (
    <section className="relative overflow-hidden">
      <svg
        aria-hidden="true"
        viewBox="0 0 32 32"
        fill="none"
        className="pointer-events-none absolute -right-[18%] top-[-12%] hidden h-[1100px] w-[1100px] max-w-none lg:block text-canvas-hairline-strong opacity-70"
      >
        <circle
          cx="16"
          cy="16"
          r="9.5"
          stroke="currentColor"
          strokeWidth="0.12"
          strokeDasharray="48 11.7"
          transform="rotate(-62 16 16)"
        />
        <circle cx="16" cy="16" r="3.4" stroke="currentColor" strokeWidth="0.12" />
      </svg>
      <div className="relative mx-auto grid w-full max-w-page grid-cols-1 items-center gap-12 px-5 pb-16 pt-12 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-14 lg:pb-24 lg:pt-20">
        <div>
          <h1 className="display text-[clamp(40px,6.4vw,76px)] leading-[0.98] text-ink">Put an open model to work in your repo</h1>
          <p className="mt-6 max-w-[34rem] text-[18px] leading-[1.6] text-ink-soft">
            OpenLLM Studio runs open-source models on your own GPU or CPU and gives them a coding agent you can supervise: a visible plan,
            tool calls you approve, diffs you can review, and tests that have to pass.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <ButtonLink href="/download" size="lg">
              {downloadLabel(os)}
            </ButtonLink>
            <ButtonLink href="/pricing" variant="secondary" size="lg">
              See pricing
            </ButtonLink>
          </div>
          <p className="mt-5 max-w-[34rem] text-[14px] text-ink-muted">
            For Windows, macOS and Linux. Once a model and runtime are downloaded it runs offline, and your code stays on your machine unless you connect a
            cloud provider.
          </p>
        </div>
        <AgentDemo />
      </div>
    </section>
  );
}

export function Home() {
  return (
    <>
      <Hero />

      <Section id="models">
        <div className="max-w-3xl">
          <SectionTitle>Run open models on the hardware you already own</SectionTitle>
          <p className="mt-5 max-w-prose text-[17px] text-ink-muted">
            OpenLLM Studio detects your GPU, RAM and CPU, downloads the matching llama.cpp runtime, and recommends GGUF models that fit. Search
            Hugging Face from inside the app, download with automatic retry and resume, and switch models mid-conversation.
          </p>
        </div>
        <dl className="mt-12 border-t border-canvas-hairline">
          {RUNTIMES.map((runtime) => (
            <div
              key={runtime.gpu}
              className="grid items-baseline gap-x-8 gap-y-1 border-b border-canvas-hairline py-4 sm:grid-cols-[200px_240px_minmax(0,1fr)]"
            >
              <dt className="font-medium text-ink">{runtime.gpu}</dt>
              <dd className="font-mono text-[14px] text-coral-soft">{runtime.build}</dd>
              <dd className="text-[15px] text-ink-muted">{runtime.platforms}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-5 text-[14px] text-ink-muted">
          The installer stays small. The runtime for your hardware downloads on first launch.{" "}
          <TextLink href="/download#runtimes">Runtime details</TextLink>
        </p>
      </Section>

      <Section id="agent">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <div className="lg:sticky lg:top-28">
              <SectionTitle>An agent you supervise, not just watch</SectionTitle>
              <p className="mt-5 max-w-prose text-[17px] text-ink-muted">
                There is one agent tab and no editor to babysit. Give it a task and review what it plans, runs and changes.
              </p>
            </div>
          </div>
          <div className="lg:col-span-8">
            <DefinitionList items={HARNESS} />
          </div>
        </div>
      </Section>

      <Section id="privacy" tone="inset">
        <p className="display max-w-4xl text-[clamp(28px,4.4vw,52px)] leading-[1.06] text-ink">
          Your code stays on your machine unless you decide otherwise.
        </p>
        <div className="mt-14 grid gap-px overflow-hidden rounded-control border border-canvas-hairline bg-canvas-hairline md:grid-cols-3">
          {[
            ["Local by default", "Models run in a llama.cpp server on 127.0.0.1. Prompts and replies stay on your computer."],
            ["Cloud is opt-in", "OpenRouter, OpenAI and Claude stay off until you add your own key. Web search and fetch ask first by default."],
            ["Telemetry is opt-in", "The one counter the app can keep, MCP server start outcomes, is off until you opt in and stays in a file on your disk."],
          ].map(([title, text]) => (
            <div key={title} className="bg-canvas-inset p-6">
              <h3 className="font-medium text-ink">{title}</h3>
              <p className="mt-2 text-[15px] text-ink-muted">{text}</p>
            </div>
          ))}
        </div>
        <p className="mt-6 text-[15px]">
          <TextLink href="/security">Read exactly what leaves your device, and when</TextLink>
        </p>
      </Section>

      <Section id="teams">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <div className="lg:sticky lg:top-28">
              <SectionTitle>Controls for teams that can’t hand code to a cloud</SectionTitle>
              <p className="mt-5 max-w-prose text-[17px] text-ink-muted">
                Team and Enterprise licenses add shared policy, audit trails and the deployment controls security reviews ask for.
              </p>
              <div className="mt-7">
                <ButtonLink href="/pricing" variant="secondary">
                  Compare plans
                </ButtonLink>
              </div>
            </div>
          </div>
          <div className="lg:col-span-8">
            <DefinitionList items={TEAM} />
          </div>
        </div>
      </Section>

      <Section id="extend">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>Bring your own tools and playbooks</SectionTitle>
          </div>
          <div className="space-y-10 lg:col-span-8">
            <div>
              <h3 className="font-medium text-ink">MCP servers</h3>
              <p className="mt-2 max-w-prose text-[16px] text-ink-muted">
                Install from a curated list of more than 20 servers with the command and environment pre-filled, or browse Smithery. Each server
                starts and stops on its own, and its tools appear to the agent as <code className="text-[14px] text-ink-soft">mcp_server__tool</code>.
                Environment values are stored encrypted.
              </p>
              <ul className="mt-5 flex flex-wrap gap-2" aria-label="Curated MCP servers">
                {MCP_SERVER_NAMES.map((name) => (
                  <li key={name} className="rounded-chip border border-canvas-hairline-strong px-2.5 py-1 font-mono text-[12px] text-ink-soft">
                    {name}
                  </li>
                ))}
              </ul>
            </div>
            <div className="border-t border-canvas-hairline pt-10">
              <h3 className="font-medium text-ink">Skills</h3>
              <p className="mt-2 max-w-prose text-[16px] text-ink-muted">
                Write a playbook once as a <code className="text-[14px] text-ink-soft">.SKILL.md</code> file in your project or in{" "}
                <code className="text-[14px] text-ink-soft">.openllm/skills</code>, then call it from the composer with <code className="text-[14px] text-ink-soft">/skills</code>. Add project
                rules and personas to shape how the agent works in each repo.
              </p>
            </div>
          </div>
        </div>
      </Section>

      <Section tone="inset">
        <div className="flex flex-col items-start justify-between gap-8 md:flex-row md:items-center">
          <div className="flex items-start gap-4">
            <BrandMark size={40} className="mt-1 flex-none" />
            <div>
              <h2 className="display text-[clamp(28px,3.6vw,40px)] leading-[1.05] text-ink">Try it on a real repo</h2>
              <p className="mt-2 max-w-prose text-[16px] text-ink-muted">
                Install, add a model, open a folder. Free for personal and evaluation use.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <MetalCta href="/download">Download OpenLLM Studio</MetalCta>
            <ButtonLink href={LINKS.repo} variant="quiet" external>
              View on GitHub
            </ButtonLink>
          </div>
        </div>
      </Section>
    </>
  );
}

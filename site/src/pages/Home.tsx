import { AgentDemo } from "../components/AgentDemo";
import { BrandMark } from "../components/Brand";
import { Icon, IconTile, type IconName } from "../components/icons";
import { ButtonLink, FeatureCard, FeatureRow, Lead, MetalCta, Section, SectionTitle, TextLink } from "../components/ui";
import { MCP_SERVER_NAMES } from "../content/mcp";
import { RUNTIMES } from "../content/runtimes";
import { useOS } from "../lib/hooks";
import { LINKS, downloadLabel } from "../lib/site";

interface Feature {
  icon: IconName;
  title: string;
  text: string;
}

const HARNESS: Feature[] = [
  {
    icon: "sliders",
    title: "Three modes",
    text: "Plan only writes a plan and changes nothing. Full access edits files and runs commands under your approval rules. Autonomous works through the task on its own.",
  },
  {
    icon: "shield",
    title: "Approvals you control",
    text: "Shell commands, deletes, renames, patches, git commits and web access ask first. Allow once, allow a command prefix for the session, or deny.",
  },
  {
    icon: "code",
    title: "Code-aware tools",
    text: "Read, edit, patch, glob and grep, plus symbol search, callers, callees, blast radius and language-server lookups, so it finds the right place before it edits.",
  },
  {
    icon: "circleCheck",
    title: "Verify and fix",
    text: "After edits it runs your checks and feeds failures back to the model. It stops when they pass, or when it notices it is repeating itself.",
  },
  {
    icon: "history",
    title: "Checkpoints",
    text: "Snapshot the workspace with git or the filesystem before a risky change and roll back to it.",
  },
  {
    icon: "branch",
    title: "Subagents",
    text: "Hand parallel work to subagents, each with its own capability mode, and able to work in its own git worktree.",
  },
  {
    icon: "database",
    title: "Memory and context",
    text: "Facts saved across sessions, a live context gauge, and automatic compaction when the window fills up.",
  },
];

const TEAM: Feature[] = [
  {
    icon: "lock",
    title: "Enforce local-only",
    text: "Admins can force local models, restrict the model list, block named cloud providers, and point everyone at a shared model host.",
  },
  {
    icon: "users",
    title: "Share what the team uses",
    text: "Publish models, share sessions and keep prompt templates on a team host you run. A dashboard and a usage reporting API show model usage across the team.",
  },
  {
    icon: "list",
    title: "Audit log",
    text: "Sessions, messages, tool calls, file access, MCP starts and model loads are recorded with a SHA-256 hash on every event. Export as JSON or CSV.",
  },
  {
    icon: "file",
    title: "Compliance exports",
    text: "Generate GDPR data exports, HIPAA audit reports, data residency reports and a SOC 2 evidence package for your own review.",
  },
  {
    icon: "key",
    title: "Single sign-on",
    text: "OIDC sign-in with groups mapped to license tiers, and an option to require it. Enterprise.",
  },
  {
    icon: "wifiOff",
    title: "Air-gap and proxy",
    text: "Air-gapped mode, proxy settings and control over automatic updates for locked-down networks. Enterprise.",
  },
  {
    icon: "server",
    title: "Pool GPUs",
    text: "Cluster mode pools GPUs across machines on your network, with TLS between workers. Team and Enterprise.",
  },
];

const PRIVACY: Feature[] = [
  {
    icon: "lock",
    title: "Local by default",
    text: "Models run in a llama.cpp server on 127.0.0.1. Prompts and replies stay on your computer.",
  },
  {
    icon: "cloud",
    title: "Cloud is opt-in",
    text: "OpenRouter, OpenAI and Claude stay off until you add your own key. Web search and fetch ask first by default.",
  },
  {
    icon: "activity",
    title: "Telemetry is opt-in",
    text: "The one counter the app can keep, MCP server start outcomes, is off until you opt in and stays in a file on your disk.",
  },
];

function Hero() {
  const os = useOS();
  return (
    <section className="relative">
      <div className="mx-auto grid w-full max-w-page grid-cols-1 items-center gap-16 px-5 pb-20 pt-10 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-12 lg:pb-28 lg:pt-14">
        <div>
          <span className="chip chip-coral">
            <span className="h-1.5 w-1.5 rounded-full bg-coral-soft" aria-hidden="true" />
            Free for personal and evaluation use
          </span>
          <h1 className="display mt-6 text-[clamp(46px,6.2vw,82px)] leading-[0.98] text-ink">Put an open model to work in your repo</h1>
          <p className="mt-7 max-w-[34rem] text-[19px] leading-[1.65] text-ink-soft">
            OpenLLM Studio runs open-source models on your own GPU or CPU and gives them a coding agent you can supervise: a visible plan,
            tool calls you approve, diffs you can review, and tests that have to pass.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-3.5">
            <ButtonLink href="/download" size="lg">
              <Icon name="download" size={19} strokeWidth={2} />
              {downloadLabel(os)}
            </ButtonLink>
            <ButtonLink href="/pricing" variant="secondary" size="lg">
              See pricing
            </ButtonLink>
          </div>
          <p className="mt-7 max-w-[34rem] text-[15px] leading-[1.65] text-ink-muted">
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

      <Section id="models" glow="right">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-5">
            <SectionTitle>Run open models on the hardware you already own</SectionTitle>
            <Lead>
              OpenLLM Studio detects your GPU, RAM and CPU, downloads the matching llama.cpp runtime, and recommends GGUF models that fit. Search
              Hugging Face from inside the app, download with automatic retry and resume, and switch models mid-conversation.
            </Lead>
            <p className="mt-5 max-w-prose text-[15px] leading-[1.65] text-ink-muted">
              The installer stays small. The runtime for your hardware downloads on first launch.{" "}
              <TextLink href="/download#runtimes">Runtime details</TextLink>
            </p>
          </div>
          <ul className="panel space-y-0.5 p-2.5 sm:p-3 lg:col-span-7">
            {RUNTIMES.map((runtime) => (
              <li key={runtime.gpu} className="row-soft flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-3.5 sm:px-4">
                <IconTile name={runtime.icon} />
                <div className="min-w-0 flex-1">
                  <p className="text-[16.5px] font-semibold text-ink">{runtime.gpu}</p>
                  <p className="text-[14.5px] text-ink-muted">{runtime.platforms}</p>
                </div>
                <span className="chip chip-coral">{runtime.build}</span>
              </li>
            ))}
          </ul>
        </div>
      </Section>

      <Section id="agent" glow="left">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-14">
          <div className="lg:col-span-4">
            <div className="lg:sticky lg:top-32">
              <SectionTitle>An agent you supervise, not just watch</SectionTitle>
              <Lead>There is one agent tab and no editor to babysit. Give it a task and review what it plans, runs and changes.</Lead>
            </div>
          </div>
          <ul className="panel space-y-0.5 p-2.5 sm:p-3 lg:col-span-8">
            {HARNESS.map((item) => (
              <FeatureRow key={item.title} icon={item.icon} title={item.title}>
                {item.text}
              </FeatureRow>
            ))}
          </ul>
        </div>
      </Section>

      <Section id="privacy" tone="inset">
        <p className="display max-w-4xl text-[clamp(32px,4.6vw,56px)] leading-[1.06] text-ink">Your code stays on your machine unless you decide otherwise.</p>
        <ul className="mt-12 grid gap-4 md:grid-cols-3">
          {PRIVACY.map((item) => (
            <li key={item.title} className="panel p-6 sm:p-7">
              <IconTile name={item.icon} size="lg" />
              <h3 className="mt-6 text-[18px] font-semibold text-ink">{item.title}</h3>
              <p className="mt-2 text-[15.5px] leading-[1.65] text-ink-muted">{item.text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-8 text-[16px]">
          <TextLink href="/security">Read exactly what leaves your device, and when</TextLink>
        </p>
      </Section>

      <Section id="teams" glow="right">
        <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <SectionTitle>Controls for teams that can’t hand code to a cloud</SectionTitle>
            <Lead>Team and Enterprise licenses add shared policy, audit trails and the deployment controls security reviews ask for.</Lead>
          </div>
          <ButtonLink href="/pricing" variant="secondary" size="md" className="flex-none">
            Compare plans
          </ButtonLink>
        </div>
        <ul className="mt-12 grid gap-4 md:grid-cols-2">
          {TEAM.map((item) => (
            <FeatureCard key={item.title} icon={item.icon} title={item.title} className="md:last:col-span-2">
              {item.text}
            </FeatureCard>
          ))}
        </ul>
      </Section>

      <Section id="extend" tone="inset">
        <SectionTitle className="max-w-3xl">Bring your own tools and playbooks</SectionTitle>
        <div className="mt-12 grid gap-4 lg:grid-cols-12">
          <div className="panel p-6 sm:p-8 lg:col-span-7">
            <IconTile name="plug" size="lg" />
            <h3 className="mt-6 text-[19px] font-semibold text-ink">MCP servers</h3>
            <p className="mt-2 max-w-prose text-[15.5px] leading-[1.7] text-ink-muted">
              Install from a curated list of more than 20 servers with the command and environment pre-filled, or browse Smithery. Each server
              starts and stops on its own, and its tools appear to the agent as <code className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-[13px] text-ink-soft">mcp_server__tool</code>.
              Environment values are stored encrypted.
            </p>
            <ul className="mt-6 flex flex-wrap gap-2" aria-label="Curated MCP servers">
              {MCP_SERVER_NAMES.map((name) => (
                <li key={name} className="chip">
                  {name}
                </li>
              ))}
            </ul>
          </div>
          <div className="panel p-6 sm:p-8 lg:col-span-5">
            <IconTile name="book" size="lg" />
            <h3 className="mt-6 text-[19px] font-semibold text-ink">Skills</h3>
            <p className="mt-2 text-[15.5px] leading-[1.7] text-ink-muted">
              Write a playbook once as a <code className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-[13px] text-ink-soft">.SKILL.md</code> file in your project or in{" "}
              <code className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-[13px] text-ink-soft">.openllm/skills</code>, then call it from the composer with{" "}
              <code className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-[13px] text-ink-soft">/skills</code>. Add project rules and personas to shape how the agent works in each repo.
            </p>
          </div>
        </div>
      </Section>

      <Section>
        <div className="panel-warm relative overflow-hidden rounded-[36px] px-6 py-14 text-center sm:px-14 sm:py-20">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(50%_70%_at_50%_0%,rgba(193,95,60,0.3),transparent_72%)]"
          />
          <div className="relative">
            <BrandMark size={56} className="mx-auto" />
            <h2 className="display mx-auto mt-6 max-w-2xl text-[clamp(34px,4.8vw,58px)] leading-[1.05] text-ink">Try it on a real repo</h2>
            <p className="mx-auto mt-4 max-w-md text-[17px] leading-[1.65] text-ink-soft">Install, add a model, open a folder. Free for personal and evaluation use.</p>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-4">
              <MetalCta href="/download">Download OpenLLM Studio</MetalCta>
              <ButtonLink href={LINKS.repo} variant="quiet" external>
                View on GitHub
              </ButtonLink>
            </div>
          </div>
        </div>
      </Section>
    </>
  );
}

import { ButtonLink, Section, SectionTitle, TextLink } from "../components/ui";
import { RUNTIMES } from "../content/runtimes";
import { useOS } from "../lib/hooks";
import { LINKS, VERSION, downloadLabel, type OS } from "../lib/site";

/** Suffixes produced by Tauri's bundler for the targets in .github/workflows/release.yml. */
const INSTALLERS: Array<{
  os: Exclude<OS, "other">;
  platform: string;
  files: Array<[string, string]>;
  note: string;
}> = [
  {
    os: "windows",
    platform: "Windows, 64-bit",
    files: [
      ["x64-setup.exe", "Installer"],
      ["x64_en-US.msi", "MSI for managed deployment"],
    ],
    note: "Releases are code-signed only when a signing certificate was available at build time. If SmartScreen warns, choose More info, then Run anyway.",
  },
  {
    os: "macos",
    platform: "macOS 11 or later",
    files: [
      ["aarch64.dmg", "Apple silicon"],
      ["x64.dmg", "Intel"],
    ],
    note: "Builds are ad-hoc signed and not notarized unless the release says otherwise. On first launch, right-click the app and choose Open.",
  },
  {
    os: "linux",
    platform: "Linux, x86-64",
    files: [
      ["amd64.deb", "Debian and Ubuntu"],
      ["amd64.AppImage", "Any distribution"],
    ],
    note: "Needs WebKitGTK 4.1 on the system.",
  },
];

const FIRST_RUN = [
  "Install and open the app. It detects your GPU, RAM and CPU.",
  "Let it download the runtime for your hardware, about 120 to 220 MB.",
  "Add a model: take a recommendation that fits your machine, or search Hugging Face.",
  "Open the agent tab, choose a project folder and give it a task.",
];

export function Download() {
  const os = useOS();
  const hint = INSTALLERS.find((item) => item.os === os);
  return (
    <>
      <section>
        <div className="mx-auto w-full max-w-page px-5 pb-14 pt-14 sm:px-8 lg:pt-20">
          <h1 className="display text-[clamp(40px,5.6vw,68px)] leading-[1] text-ink">Download OpenLLM Studio</h1>
          <p className="mt-5 max-w-prose text-[18px] text-ink-soft">
            A small installer for Windows, macOS and Linux. The GPU runtime for your hardware downloads on first launch.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <ButtonLink href={LINKS.releases} size="lg" external>
              {downloadLabel(os)}
            </ButtonLink>
            <ButtonLink href="#installers" variant="secondary" size="lg">
              All installers
            </ButtonLink>
          </div>
          <p className="mt-4 max-w-prose text-[14px] text-ink-muted">
            <span className="num">Version {VERSION}.</span> The button opens the latest release on GitHub
            {hint ? (
              <>
                ; choose the file ending in <code className="text-[13px] text-ink-soft">{hint.files[0][0]}</code>.
              </>
            ) : (
              <>; choose the file for your system from the list below.</>
            )}
          </p>
        </div>
      </section>

      <Section id="installers">
        <SectionTitle>Choose your installer</SectionTitle>
        <p className="mt-5 max-w-prose text-[16px] text-ink-muted">
          Every release on GitHub carries these files. Filenames start with the app name and version and end with the part shown here.
        </p>
        <div className="mt-10 border-t border-canvas-hairline">
          {INSTALLERS.map((item) => (
            <div
              key={item.os}
              className="grid gap-x-10 gap-y-3 border-b border-canvas-hairline py-6 lg:grid-cols-[220px_minmax(0,1fr)_minmax(0,1.2fr)]"
            >
              <h3 className="font-medium text-ink">
                {item.platform}
                {os === item.os && <span className="ml-2 rounded-chip bg-coral-tint px-1.5 py-0.5 text-[12px] font-medium text-coral-soft">Your system</span>}
              </h3>
              <ul className="space-y-1.5">
                {item.files.map(([suffix, what]) => (
                  <li key={suffix} className="flex flex-wrap items-baseline gap-x-3">
                    <code className="text-[14px] text-coral-soft">{suffix}</code>
                    <span className="text-[14px] text-ink-muted">{what}</span>
                  </li>
                ))}
              </ul>
              <p className="max-w-prose text-[14px] text-ink-muted">{item.note}</p>
            </div>
          ))}
        </div>
        <p className="mt-5 text-[14px] text-ink-muted">
          Looking for an older version? <TextLink href={LINKS.allReleases} external>Browse all releases</TextLink>.
        </p>
      </Section>

      <Section id="runtimes">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>Pick the runtime for your GPU</SectionTitle>
            <p className="mt-5 max-w-prose text-[16px] text-ink-muted">
              On first launch the app detects your hardware and offers the matching llama.cpp build. You can change it later in Settings.
            </p>
            <p className="mt-4 max-w-prose text-[16px] text-ink-muted">
              How much RAM or VRAM you need depends on the model. The model wizard shows which models fit your machine before you download them.
            </p>
          </div>
          <div className="lg:col-span-8">
            <dl className="border-t border-canvas-hairline">
              {RUNTIMES.map((runtime) => (
                <div
                  key={runtime.gpu}
                  className="grid gap-x-8 gap-y-1 border-b border-canvas-hairline py-5 sm:grid-cols-[150px_minmax(0,1fr)_120px]"
                >
                  <dt className="font-medium text-ink">{runtime.gpu}</dt>
                  <dd>
                    <span className="font-mono text-[14px] text-coral-soft">{runtime.build}</span>
                    <span className="block text-[14px] text-ink-muted">
                      {runtime.platforms}
                      {runtime.note ? `. ${runtime.note}` : ""}
                    </span>
                  </dd>
                  <dd className="num text-[14px] text-ink-muted sm:text-right">{runtime.size}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </Section>

      <Section id="first-run">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>Your first run</SectionTitle>
          </div>
          <ol className="hairline-y lg:col-span-8">
            {FIRST_RUN.map((text, index) => (
              <li key={text} className="flex gap-5 py-5 first:pt-0">
                <span className="display-sm num w-6 flex-none text-[22px] text-coral">{index + 1}</span>
                <span className="max-w-prose pt-1 text-[16px] text-ink-soft">{text}</span>
              </li>
            ))}
          </ol>
        </div>
      </Section>

      <Section id="verify" tone="inset">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <SectionTitle>Verify and update</SectionTitle>
          </div>
          <div className="max-w-prose space-y-5 text-[16px] text-ink-muted lg:col-span-8">
            <p>
              Installers are built by the project’s release workflow and published to GitHub Releases, each with a <code className="text-[14px] text-ink-soft">.sig</code> signature file.
              The app uses those signatures to check updates against a public key built into it. No separate checksum file is published; GitHub
              shows a SHA-256 digest next to each release asset, which you can compare with your download.
            </p>
            <p>
              At launch the app reads <code className="text-[14px] text-ink-soft">openllm.studio/version.json</code> and tells you when a newer version exists. Admins can control
              automatic updates on the Enterprise plan.
            </p>
            <p>
              Prefer to build it yourself? The <TextLink href={LINKS.source} external>build instructions</TextLink> cover Node.js, Rust and the system packages for each OS.
            </p>
          </div>
        </div>
      </Section>
    </>
  );
}

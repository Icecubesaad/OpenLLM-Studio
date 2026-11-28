import { ButtonLink, Lead, Section, SectionTitle, TextLink } from "../components/ui";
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
    files: [["x64-setup.exe", "Installer"], ["x64_en-US.msi", "MSI for managed deployment"]],
    note: "Builds are signed only when a signing certificate was available. If SmartScreen warns, choose More info, then Run anyway.",
  },
  {
    os: "macos",
    platform: "macOS 11 or later",
    files: [["aarch64.dmg", "Apple silicon"], ["x64.dmg", "Intel"]],
    note: "Builds are ad-hoc signed and not notarized unless the release says otherwise. On first launch, right-click the app and choose Open.",
  },
  {
    os: "linux",
    platform: "Linux, x86-64",
    files: [["amd64.deb", "Debian and Ubuntu"], ["amd64.AppImage", "Any distribution"]],
    note: "Needs WebKitGTK 4.1 on the system.",
  },
];

const FIRST_RUN = [
  "Install and open the app. It detects your GPU, RAM and CPU.",
  "Let it download the runtime for your hardware, about 120 to 220 MB.",
  "Add a model from a recommendation that fits, or search Hugging Face.",
  "Open the receipts panel after enrolment to see your first signed events.",
];

export function Download() {
  const os = useOS();
  const hint = INSTALLERS.find((item) => item.os === os);
  return (
    <>
      <Section>
        <div className="section__head">
          <h1 className="display section__title">Download OpenLLM Studio</h1>
          <Lead>A small installer for Windows, macOS and Linux. The GPU runtime for your hardware downloads on first launch.</Lead>
          <div className="hero__actions">
            <ButtonLink href={LINKS.releases} size="lg" external>{downloadLabel(os)}</ButtonLink>
            <ButtonLink href="#installers" variant="secondary" size="lg">All installers</ButtonLink>
          </div>
          <p className="section__intro">
            <span className="num">Version {VERSION}.</span> The button opens the latest release on GitHub
            {hint ? <> and the file ending in <code className="mono">{hint.files[0][0]}</code>.</> : <>; choose the file for your system below.</>}
          </p>
        </div>
      </Section>

      <Section id="installers">
        <div className="section__head">
          <SectionTitle>Choose your installer</SectionTitle>
          <Lead>Every release carries these files. Filenames start with the app name and version and end with the suffix shown.</Lead>
        </div>
        <div className="section__body">
          <table className="table">
            <caption>Installers by platform</caption>
            <thead><tr><th scope="col">Platform</th><th scope="col">File</th><th scope="col">Note</th></tr></thead>
            <tbody>
              {INSTALLERS.map((item) => (
                <tr key={item.os}>
                  <th scope="row"><strong>{item.platform}</strong>{os === item.os && <span className="pill">Your system</span>}</th>
                  <td>
                    {item.files.map(([suffix, what]) => (
                      <span key={suffix} className="file-row"><code className="mono">{suffix}</code> {what}</span>
                    ))}
                  </td>
                  <td>{item.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="section__intro">
            Looking for an older version? <TextLink href={LINKS.allReleases} external>Browse all releases</TextLink>.
          </p>
        </div>
      </Section>

      <Section id="runtimes">
        <div className="split">
          <div>
            <SectionTitle>Pick the runtime for your GPU</SectionTitle>
            <Lead>On first launch the app detects your hardware and offers the matching llama.cpp build. You can change it later in Settings.</Lead>
            <p className="section__intro">
              How much RAM or VRAM you need depends on the model. The wizard shows which models fit your machine before you download them.
            </p>
          </div>
          <table className="table">
            <caption>Runtime builds</caption>
            <thead><tr><th scope="col">GPU</th><th scope="col">Build</th><th scope="col">Size</th></tr></thead>
            <tbody>
              {RUNTIMES.map((runtime) => (
                <tr key={runtime.gpu}>
                  <th scope="row"><strong>{runtime.gpu}</strong></th>
                  <td><code className="mono">{runtime.build}</code> {runtime.platforms}{runtime.note ? `. ${runtime.note}` : ""}</td>
                  <td className="num">{runtime.size}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="first-run">
        <div className="split">
          <div><SectionTitle>Your first run</SectionTitle></div>
          <ol className="ruled">
            {FIRST_RUN.map((text, index) => (
              <li className="ruled__row" key={text}>
                <span className="display-sm num">{index + 1}</span>
                <span>{text}</span>
              </li>
            ))}
          </ol>
        </div>
      </Section>

      <Section id="verify">
        <div className="split">
          <div><SectionTitle>Verify and update</SectionTitle></div>
          <div>
            <p>
              Installers are built by the release workflow and published to GitHub Releases, each with a{" "}
              <code className="mono">.sig</code> signature file. The app checks updates against a public key built into it.
              GitHub shows a SHA-256 digest next to each asset, which you can compare with your download.
            </p>
            <p className="section__intro">
              At launch the app reads <code className="mono">openllm.studio/version.json</code> and tells you when a newer version
              exists. Admins can control automatic updates on the Enterprise plan.
            </p>
            <p className="section__intro">
              Prefer to build it yourself? The <TextLink href={LINKS.source} external>build instructions</TextLink> cover
              Node.js, Rust and the system packages for each OS.
            </p>
          </div>
        </div>
      </Section>
    </>
  );
}

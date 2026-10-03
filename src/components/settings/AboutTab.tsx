import { useState } from 'react';
import { APP_VERSION } from '../../lib/release';
import { openExternalUrl } from '../../lib/coding/tauri';
import { downloadFile } from '../../lib/downloadFile';
import { useAppStore } from '../../store/appStore';
import { PLAN_LABEL, parseTier } from '../../lib/licenseState';
import { DiagnosticsSection } from '../DiagnosticsSection';
import { PrioritySupportBadge } from '../PrioritySupportBadge';
import { SUPPORT_EMAIL } from '../LicenseActivation';
import { Button, Field, PageHeader, Section, SettingsGroup, SettingsRow, TextArea } from './SettingsKit';

const REPO_URL = 'https://github.com/Icecubesaad/OpenLLM-Studio';

const LINKS = [
  { label: 'Documentation', hint: 'Guides and reference', url: 'https://openllm.studio/docs' },
  { label: 'GitHub', hint: 'Source, issues and releases', url: REPO_URL },
  { label: 'Discord', hint: 'Ask the community', url: 'https://discord.gg/openllm' },
  { label: 'Email support', hint: SUPPORT_EMAIL, url: `mailto:${SUPPORT_EMAIL}` },
];

export function AboutTab({ onManagePlan }: { onManagePlan: () => void }) {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const tier = parseTier(licenseTier);
  const [bugDescription, setBugDescription] = useState('');
  const [bugSteps, setBugSteps] = useState('');
  const [exported, setExported] = useState(false);

  const openBugReport = () => {
    const desc = bugDescription.trim();
    if (!desc) return;
    const steps = bugSteps.trim();
    const title = encodeURIComponent(`[Bug] ${desc.slice(0, 80)}`);
    const body = encodeURIComponent(
      `## What happened\n${desc}\n\n` +
        (steps ? `## Steps to reproduce\n${steps}\n\n` : '') +
        `## Environment\n- OpenLLM Studio ${APP_VERSION}\n- OS: ${navigator.platform}\n- Date: ${new Date().toISOString()}\n`,
    );
    openExternalUrl(`${REPO_URL}/issues/new?title=${title}&body=${body}`);
  };

  const exportDiagnostics = () => {
    const hw = useAppStore.getState().hardwareInfo;
    const lines: string[] = [
      '=== OpenLLM Studio diagnostic report ===',
      `App version: ${APP_VERSION}`,
      `Plan: ${PLAN_LABEL[tier]}`,
      `Platform: ${navigator.platform}`,
      `User agent: ${navigator.userAgent}`,
      `Date: ${new Date().toISOString()}`,
      '',
      '=== Hardware ===',
      hw
        ? `GPU: ${hw.gpu_name} (${hw.gpu_backend}), VRAM ${hw.vram_gb.toFixed(1)} GB, RAM ${hw.ram_gb.toFixed(1)} GB, ${hw.cpu_cores} cores`
        : '(hardware not detected yet)',
      '',
      '=== Recent agent logs ===',
    ];
    try {
      const raw = localStorage.getItem('openllm:agentLogs');
      const parsed = raw ? JSON.parse(raw) : null;
      const recent: string[] = Array.isArray(parsed) ? parsed.slice(-50) : [];
      lines.push(...(recent.length ? recent.map((l, i) => `${i + 1}. ${l}`) : ['(no agent logs captured)']));
    } catch {
      lines.push('(couldn’t read agent logs)');
    }
    lines.push('', '=== End of report ===');
    downloadFile(`openllm-studio-diagnostic-${Date.now()}.txt`, lines.join('\n'), 'text/plain');
    setExported(true);
  };

  return (
    <div>
      <PageHeader title="About" description="Version, updates, and how to get help." />

      <div id="about-app">
        <div className="flex flex-wrap items-center gap-4 border-y border-[rgba(214,228,243,0.07)] py-5">
          <img src="/logo.png" alt="" className="h-14 w-14 rounded-[10px] object-contain" />
          <div className="min-w-0 flex-1 basis-[240px]">
            <p className="font-display text-[20px] leading-tight tracking-display text-[#eef3f8]">OpenLLM Studio</p>
            <p className="mt-1 text-[12px] text-[#8d9cac]">
              Version <span className="font-mono tabular-nums text-[#d6dfe9]">{APP_VERSION}</span>. Models and your work stay on this computer unless you connect a cloud provider.
            </p>
          </div>
        </div>
        <SettingsGroup className="border-t-0">
          <SettingsRow title="Your plan" description={`You’re on the ${PLAN_LABEL[tier]} plan.`}>
            <PrioritySupportBadge />
            <Button onClick={onManagePlan}>Manage plan and license</Button>
          </SettingsRow>
        </SettingsGroup>
      </div>

      <div className="mt-10">
        <DiagnosticsSection />
      </div>

      <Section id="report" title="Report a problem" description="Opens a pre-filled GitHub issue with your version and OS. Don’t include secrets or private code.">
        <div className="space-y-4">
          <Field label="What happened?" htmlFor="bug-description">
            <TextArea
              id="bug-description"
              value={bugDescription}
              onChange={(e) => setBugDescription(e.target.value)}
              placeholder="What were you doing, what did you expect, and what happened instead?"
              className="min-h-[96px]"
            />
          </Field>
          <Field label="Steps to reproduce (optional)" htmlFor="bug-steps">
            <TextArea
              id="bug-steps"
              value={bugSteps}
              onChange={(e) => setBugSteps(e.target.value)}
              placeholder={'1. Open a project\n2. Start a session\n3. …'}
              className="min-h-[72px]"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={openBugReport} disabled={!bugDescription.trim()}>
              Open GitHub issue
            </Button>
            <Button onClick={exportDiagnostics}>Export diagnostics file</Button>
            {exported && <span role="status" className="text-[12px] text-[#5fd3b3]">Saved to your downloads. Attach it to the issue.</span>}
          </div>
          <p className="text-[12px] text-[#8d9cac]">
            The diagnostics file lists your app version, OS, hardware and recent agent log lines. It never includes API keys or file contents.
          </p>
        </div>
      </Section>

      <Section id="help" title="Get help">
        <SettingsGroup>
          {LINKS.map((link) => (
            <SettingsRow key={link.label} title={link.label} description={link.hint}>
              <Button variant="ghost" size="sm" onClick={() => openExternalUrl(link.url)} aria-label={`Open ${link.label}`}>
                Open
              </Button>
            </SettingsRow>
          ))}
        </SettingsGroup>
      </Section>
    </div>
  );
}

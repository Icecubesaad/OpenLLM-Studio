import type { OptimizationSettings } from '../lib/types';
import { Section, SecretInput, SettingsGroup, SettingsRow, Select, StatusPill } from './settings/SettingsKit';

interface WebSearchSettingsSectionProps {
  settings: OptimizationSettings;
  /** Edits go to the page-level draft; the unsaved-changes bar saves them. */
  onChange: (settings: OptimizationSettings) => void;
  disabled?: boolean;
}

type KeyField = 'brave_api_key' | 'tavily_api_key' | 'tinyfish_api_key' | 'firecrawl_api_key';

const PROVIDERS: Array<{ value: string; label: string; field: KeyField; placeholder: string }> = [
  { value: 'brave', label: 'Brave Search', field: 'brave_api_key', placeholder: 'BSA…' },
  { value: 'tavily', label: 'Tavily', field: 'tavily_api_key', placeholder: 'tvly-…' },
  { value: 'tinyfish', label: 'TinyFish', field: 'tinyfish_api_key', placeholder: 'tf-…' },
  { value: 'firecrawl', label: 'Firecrawl', field: 'firecrawl_api_key', placeholder: 'fc-…' },
];

export function WebSearchSettingsSection({ settings, onChange, disabled }: WebSearchSettingsSectionProps) {
  const update = (patch: Partial<OptimizationSettings>) => onChange({ ...settings, ...patch });
  const active = PROVIDERS.find((p) => p.value === settings.web_search_provider) ?? PROVIDERS[0];
  const activeHasKey = Boolean(settings[active.field]);

  return (
    <Section
      id="web-search"
      icon="search"
      title="Web search"
      description="Lets the agent look things up online. Pick a provider and add its key. Keys are stored on this computer and sent only to that provider."
      action={activeHasKey ? <StatusPill tone="ok">{active.label} ready</StatusPill> : <StatusPill tone="warn">Needs a {active.label} key</StatusPill>}
    >
      <SettingsGroup>
        <SettingsRow title="Search provider" labelFor="search-provider" description="The agent uses this provider whenever it searches the web.">
          <Select
            id="search-provider"
            value={active.value}
            disabled={disabled}
            onChange={(e) => update({ web_search_provider: e.target.value })}
            className="w-[220px]"
          >
            {PROVIDERS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
        </SettingsRow>
        {PROVIDERS.map((p) => (
          <SettingsRow
            key={p.value}
            title={`${p.label} API key`}
            labelFor={`key-${p.value}`}
            badge={p.value === active.value ? <StatusPill tone="accent">In use</StatusPill> : undefined}
          >
            <SecretInput
              id={`key-${p.value}`}
              value={settings[p.field] ?? ''}
              placeholder={p.placeholder}
              disabled={disabled}
              revealLabel={`Show ${p.label} key`}
              onChange={(e) => update({ [p.field]: e.target.value || null } as Partial<OptimizationSettings>)}
              className="w-[300px]"
            />
          </SettingsRow>
        ))}
      </SettingsGroup>
    </Section>
  );
}

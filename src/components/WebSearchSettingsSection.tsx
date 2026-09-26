import type { OptimizationSettings } from '../lib/types';

interface WebSearchSettingsSectionProps {
  settings: OptimizationSettings;
  onChange: (settings: OptimizationSettings) => void;
}

function SectionCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      {children}
    </div>
  );
}

function SectionTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-5">
      <>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">search</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">{children}</h3>
          </>
      {hint && <p className="text-xs text-[#6c6a64] mt-1">{hint}</p>}
    </div>
  );
}

function SettingsInput({
  label,
  type = 'text',
  value,
  onChange,
  placeholder,
  hint,
  disabled,
}: {
  label: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="text-xs font-medium text-[#a09d96] block mb-2">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[rgba(250,249,245,0.25)] transition-colors disabled:opacity-50"
      />
      {hint && <p className="text-[11px] text-[#6c6a64] mt-2">{hint}</p>}
    </div>
  );
}

function SettingsSelect({
  label,
  value,
  onChange,
  options,
  hint,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="text-xs font-medium text-[#a09d96] block mb-2">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[rgba(250,249,245,0.25)] transition-colors appearance-none cursor-pointer disabled:opacity-50"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      {hint && <p className="text-[11px] text-[#6c6a64] mt-2">{hint}</p>}
    </div>
  );
}

const PROVIDER_OPTIONS = [
  { value: 'brave', label: 'Brave' },
  { value: 'tavily', label: 'Tavily' },
  { value: 'tinyfish', label: 'TinyFish' },
  { value: 'firecrawl', label: 'Firecrawl' },
];

export function WebSearchSettingsSection({ settings, onChange }: WebSearchSettingsSectionProps) {
  const update = (patch: Partial<OptimizationSettings>) => {
    onChange({ ...settings, ...patch });
  };

  return (
    <SectionCard>
      <SectionTitle hint="Choose your preferred web search provider and enter its API key below">Web Search</SectionTitle>

      <div className="space-y-5">
        <SettingsSelect
          label="Search Provider"
          value={settings.web_search_provider}
          onChange={(value) => update({ web_search_provider: value })}
          options={PROVIDER_OPTIONS}
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <SettingsInput
            label="Brave API Key"
            type="password"
            value={settings.brave_api_key ?? ''}
            onChange={(value) => update({ brave_api_key: value || null })}
            placeholder="BSA..."
            hint={settings.web_search_provider === 'brave' ? 'Active provider' : undefined}
          />
          <SettingsInput
            label="Tavily API Key"
            type="password"
            value={settings.tavily_api_key ?? ''}
            onChange={(value) => update({ tavily_api_key: value || null })}
            placeholder="tvly-..."
            hint={settings.web_search_provider === 'tavily' ? 'Active provider' : undefined}
          />
          <SettingsInput
            label="TinyFish API Key"
            type="password"
            value={settings.tinyfish_api_key ?? ''}
            onChange={(value) => update({ tinyfish_api_key: value || null })}
            placeholder="tf-..."
            hint={settings.web_search_provider === 'tinyfish' ? 'Active provider' : undefined}
          />
          <SettingsInput
            label="Firecrawl API Key"
            type="password"
            value={settings.firecrawl_api_key ?? ''}
            onChange={(value) => update({ firecrawl_api_key: value || null })}
            placeholder="fc-..."
            hint={settings.web_search_provider === 'firecrawl' ? 'Active provider' : undefined}
          />
        </div>
      </div>
    </SectionCard>
  );
}

import { Section, SettingsGroup, SettingsRow } from './settings/SettingsKit';

/** Read-only notes on how the embedded runtime behaves; the editable knobs live in Model tuning. */
export function EnvironmentVariablesSection() {
  return (
    <Section
      id="runtime-notes"
      title="How the runtime behaves"
      description="Studio runs models on its own embedded llama.cpp runtime. These defaults are set automatically, so there’s nothing to configure here."
    >
      <SettingsGroup>
        <SettingsRow
          title={<h3 className="text-[13px] font-medium text-[#d6dfe9]">Parallel Slots</h3>}
          description="Requests run one at a time per model so laptops don’t thrash memory during active chats. This favors smooth interactive use over raw throughput."
        >
          <span className="font-mono text-[13px] text-[#eef3f8]">Auto</span>
        </SettingsRow>
        <SettingsRow
          title={<h3 className="text-[13px] font-medium text-[#d6dfe9]">Loaded Models</h3>}
          description="One model stays loaded at a time, which avoids memory spikes when you switch conversations."
        >
          <span className="font-mono text-[13px] tabular-nums text-[#eef3f8]">1</span>
        </SettingsRow>
        <SettingsRow
          title={<h3 className="text-[13px] font-medium text-[#d6dfe9]">Flash Attention</h3>}
          description="You can turn it on or off under Model tuning. Changes apply the next time a model loads."
        >
          <span className="font-mono text-[13px] text-[#eef3f8]">Configurable</span>
        </SettingsRow>
      </SettingsGroup>
    </Section>
  );
}

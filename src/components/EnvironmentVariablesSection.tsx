import { Section, SettingsGroup, SettingsRow } from './settings/SettingsKit';

/** Read-only notes on how the embedded runtime behaves; the editable knobs live in Model tuning. */
export function EnvironmentVariablesSection() {
  return (
    <Section
      id="runtime-notes"
      icon="sliders"
      title="How the runtime behaves"
      description="Studio runs models on its own embedded llama.cpp runtime. These defaults are set automatically, so there’s nothing to configure here."
    >
      <SettingsGroup>
        <SettingsRow
          title="Parallel slots"
          description="Requests run one at a time per model so laptops don’t thrash memory during active chats. This favors smooth interactive use over raw throughput."
        >
          <span className="chip">Auto</span>
        </SettingsRow>
        <SettingsRow
          title="Loaded models"
          description="One model stays loaded at a time, which avoids memory spikes when you switch conversations."
        >
          <span className="chip tabular-nums">1</span>
        </SettingsRow>
        <SettingsRow
          title="Flash attention"
          description="You can turn it on or off under Model tuning. Changes apply the next time a model loads."
        >
          <span className="chip">Configurable</span>
        </SettingsRow>
      </SettingsGroup>
    </Section>
  );
}

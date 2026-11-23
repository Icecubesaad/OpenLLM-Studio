import { Field, Select, TextInput, cx } from '../../settings/SettingsKit';
import {
  DATA_CLASSES,
  TRAFFIC_LEVELS,
  type IntakeDraft,
} from '../privateAiHelpers';

interface Props {
  value: IntakeDraft;
  errors: Record<string, string>;
  onChange: (next: IntakeDraft) => void;
}

/** Step 2 — the intake record. Each hint says why the field is needed. */
export function UseCaseStep({ value, errors, onChange }: Props) {
  const patch = (part: Partial<IntakeDraft>) => onChange({ ...value, ...part });
  const patchBaseline = (part: Partial<IntakeDraft['baseline']>) =>
    onChange({ ...value, baseline: { ...value.baseline, ...part } });

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Owner"
          htmlFor="pas-owner"
          hint="Names the person or team accountable for the decision."
          error={errors.owner}
        >
          {({ describedBy }) => (
            <TextInput
              id="pas-owner"
              data-testid="pas-intake-owner"
              value={value.owner}
              placeholder="you@company.com"
              autoComplete="organization-title"
              aria-invalid={Boolean(errors.owner)}
              aria-describedby={describedBy}
              onChange={(e) => patch({ owner: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Workflow"
          htmlFor="pas-workflow"
          hint="What this assistant will actually do day to day."
          error={errors.use_case}
        >
          {({ describedBy }) => (
            <TextInput
              id="pas-workflow"
              data-testid="pas-intake-workflow"
              value={value.use_case}
              placeholder="Draft support replies from internal runbooks"
              aria-invalid={Boolean(errors.use_case)}
              aria-describedby={describedBy}
              onChange={(e) => patch({ use_case: e.target.value })}
            />
          )}
        </Field>
      </div>

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-[#e8e4dc]">Data classification</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {DATA_CLASSES.map((item) => (
            <ChoiceButton
              key={item.id}
              testId={`pas-class-${item.id}`}
              label={item.label}
              detail={item.why}
              selected={value.data_class === item.id}
              onSelect={() => patch({ data_class: item.id })}
            />
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-[#e8e4dc]">Expected traffic</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {TRAFFIC_LEVELS.map((item) => (
            <ChoiceButton
              key={item.id}
              testId={`pas-traffic-${item.id}`}
              label={item.label}
              detail={item.why}
              selected={value.traffic === item.id}
              onSelect={() => patch({ traffic: item.id })}
            />
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Model preference" htmlFor="pas-model" hint="A local model keeps prompts on this machine.">
          {({ describedBy }) => (
            <Select
              id="pas-model"
              data-testid="pas-intake-model"
              value={value.model_preference}
              aria-describedby={describedBy}
              onChange={(e) => patch({ model_preference: e.target.value })}
            >
              <option value="local">Local open model</option>
              <option value="private-cloud">Private cloud endpoint</option>
              <option value="no-preference">No preference</option>
            </Select>
          )}
        </Field>
        <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] px-4 py-3">
          <p className="text-[13px] font-medium text-[#faf9f5]">Current baseline</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-[#a09d96]">
            Three numbers give the review lane something to compare against. Use 0 if unknown.
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <NumberField
          id="pas-hours"
          testId="pas-baseline-hours"
          label="Evidence hours / week"
          value={value.baseline.evidenceHours}
          error={errors.evidenceHours}
          onChange={(n) => patchBaseline({ evidenceHours: n })}
        />
        <NumberField
          id="pas-latency"
          testId="pas-baseline-latency"
          label="Current latency (ms)"
          value={value.baseline.latencyMs}
          error={errors.latencyMs}
          onChange={(n) => patchBaseline({ latencyMs: n })}
        />
        <NumberField
          id="pas-rate"
          testId="pas-baseline-rate"
          label="Exception rate (%)"
          value={value.baseline.exceptionRate}
          error={errors.exceptionRate}
          onChange={(n) => patchBaseline({ exceptionRate: n })}
        />
      </div>
    </div>
  );
}

function ChoiceButton({
  label,
  detail,
  selected,
  onSelect,
  testId,
}: {
  label: string;
  detail: string;
  selected: boolean;
  onSelect: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      data-testid={testId}
      className={cx(
        'min-h-[64px] rounded-xl border px-3.5 py-2.5 text-left transition-colors',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]',
        selected
          ? 'border-[rgba(193,95,60,0.5)] bg-[rgba(193,95,60,0.12)]'
          : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.03)] hover:border-[rgba(250,249,245,0.16)]',
      )}
    >
      <span className="block text-[13.5px] font-medium text-[#faf9f5]">{label}</span>
      <span className="mt-0.5 block text-[12px] leading-relaxed text-[#a09d96]">{detail}</span>
    </button>
  );
}

function NumberField({
  id,
  testId,
  label,
  value,
  error,
  onChange,
}: {
  id: string;
  testId: string;
  label: string;
  value: number;
  error?: string;
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label} htmlFor={id} error={error}>
      {({ describedBy }) => (
        <TextInput
          id={id}
          data-testid={testId}
          type="number"
          min={0}
          step="any"
          value={Number.isFinite(value) ? value : 0}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))}
        />
      )}
    </Field>
  );
}

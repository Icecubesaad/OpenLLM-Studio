import { useCallback, useEffect, useState } from 'react';
import {
  classifyText,
  getRoutingPolicy,
  setRoutingPolicy,
  type RoutingPolicy,
  type Sensitivity,
} from '../../lib/tauri';
import {
  Button,
  Field,
  Notice,
  Section,
  StatusPill,
  TextArea,
  TextInput,
  Toggle,
  errorMessage,
} from '../settings/SettingsKit';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';

/** Closed default — identical to `RoutingPolicy::default()` in classification.rs. */
const FALLBACK_POLICY: RoutingPolicy = {
  allow_cloud_for_confidential: false,
  allowed_providers: ['local', 'on-prem', 'onprem'],
};

/**
 * Display-only explanation of why a label was produced. The Rust classifier
 * returns only the sensitivity label; these heuristics are never used for
 * routing or enforcement — they just help a human understand the result.
 */
function explain(text: string, sensitivity: Sensitivity): string {
  if (!text.trim()) return 'Empty text defaults to Internal (conservative product default).';
  if (sensitivity === 'confidential') {
    const matches: string[] = [];
    if (/\b\d{3}-\d{2}-\d{4}\b/.test(text)) matches.push('SSN pattern');
    if (/\b(?:mrn|medical\s+record\s*(?:number|no\.?|#))\s*[:#]?\s*[A-Z0-9-]{4,}\b/i.test(text)) matches.push('medical record number');
    if (/\b[A-TV-Z]\d{2}\.\d{1,4}\b|icd[-\s]?/i.test(text)) matches.push('ICD diagnosis code');
    if (/@[\w.-]+\.[A-Za-z]{2,}/.test(text)) matches.push('email address');
    if (/\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/.test(text)) matches.push('phone number');
    if (/\b(?:phi|protected\s+health\s+information|confidential|hipaa|diagnos\w*|patient\s+(?:name|id|record))\b/i.test(text)) matches.push('sensitive keyword');
    return matches.length > 0
      ? `Matched PHI/PII patterns: ${matches.join(', ')}.`
      : 'Matched a sensitive pattern detected by the Rust classifier.';
  }
  if (sensitivity === 'public') return 'Explicit public label detected (e.g. “[public]” or “classification: public”).';
  return 'No explicit public label or sensitive PHI/PII pattern matched.';
}

/** Classify text and inspect/edit the Data-Never-Crosses routing policy. */
export function ClassificationPanel() {
  const [policy, setPolicy] = useState<RoutingPolicy>(FALLBACK_POLICY);
  const [savedPolicy, setSavedPolicy] = useState<RoutingPolicy>(FALLBACK_POLICY);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [text, setText] = useState('');
  const [sensitivity, setSensitivity] = useState<Sensitivity | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [classifying, setClassifying] = useState(false);
  const [classifyError, setClassifyError] = useState<string | null>(null);

  const [allowedInput, setAllowedInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string; raw?: string | null } | null>(null);

  const load = useCallback(async () => {
    setPolicyLoading(true);
    setLoadError(null);
    try {
      const loaded = await getRoutingPolicy();
      const normalized: RoutingPolicy = {
        allow_cloud_for_confidential: Boolean(loaded?.allow_cloud_for_confidential),
        allowed_providers: Array.isArray(loaded?.allowed_providers) ? loaded.allowed_providers : [],
      };
      setPolicy(normalized);
      setSavedPolicy(normalized);
      setAllowedInput(normalized.allowed_providers.join(', '));
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setPolicyLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runClassifier = async () => {
    setClassifying(true);
    setClassifyError(null);
    setSensitivity(null);
    setReason(null);
    try {
      const label = await classifyText(text);
      setSensitivity(label);
      setReason(explain(text, label));
    } catch (error) {
      setClassifyError(errorMessage(error));
    } finally {
      setClassifying(false);
    }
  };

  const save = async () => {
    const providers = allowedInput
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const next: RoutingPolicy = {
      allow_cloud_for_confidential: policy.allow_cloud_for_confidential,
      allowed_providers: providers,
    };
    setSaving(true);
    setNotice(null);
    try {
      await setRoutingPolicy(next);
      setPolicy(next);
      setSavedPolicy(next);
      setNotice({
        tone: 'ok',
        text: `Routing policy saved: cloud for confidential ${next.allow_cloud_for_confidential ? 'allowed' : 'blocked'}, ${providers.length} allowed provider class(es).`,
      });
    } catch (error) {
      const detail = errorMessage(error);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Couldn’t save policy: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setSaving(false);
    }
  };

  const loadErrorView = loadError ? presentBackendError(loadError) : null;
  const classifyErrorView = classifyError ? presentBackendError(classifyError) : null;
  const dirty =
    policy.allow_cloud_for_confidential !== savedPolicy.allow_cloud_for_confidential ||
    allowedInput !== savedPolicy.allowed_providers.join(', ');

  return (
    <Section
      id="adopt-classification"
      icon="shield"
      title="Data classification"
      description="Classify prompt text locally and control which provider classes may receive it. The sensitivity label and the routing decision are computed by Rust, not in the browser."
      action={<Button size="sm" onClick={() => void load()} loading={policyLoading}>Refresh policy</Button>}
    >
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
          {notice.raw && <RawErrorDetail raw={notice.raw} />}
        </div>
      )}
      {loadError && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load the routing policy">
            {loadErrorView?.headline} Falling back to the closed default (local providers only).
            {loadErrorView?.gated && <RawErrorDetail raw={loadError} />}
          </Notice>
        </div>
      )}

      <div className="rounded-xl border border-[rgba(250,249,245,0.08)] p-4">
        <h3 className="text-[14px] font-semibold text-[#faf9f5]">Text classifier</h3>
        <p className="mt-1 text-[12.5px] text-[#a09d96]">
          Paste a prompt or document excerpt. Anything containing PHI, PII, ICD codes or an explicit
          sensitivity keyword is escalated to Confidential.
        </p>
        <div className="mt-3">
          <Field label="Text to classify" htmlFor="classification-text">
            <TextArea
              id="classification-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Patient Jane Doe, MRN: 884219, ICD-10 E11.9 …"
            />
          </Field>
        </div>
        <div className="mt-3">
          <Button variant="primary" onClick={() => void runClassifier()} loading={classifying}>Classify</Button>
        </div>
        {classifyError && (
          <div className="mt-3">
            <Notice tone="danger" title="Classification failed">
              {classifyErrorView?.headline}
              {classifyErrorView?.gated && <RawErrorDetail raw={classifyError} />}
            </Notice>
          </div>
        )}
        {sensitivity && (
          <div className="mt-4 space-y-1.5 rounded-lg bg-[rgba(14,14,13,0.55)] p-3" role="status" aria-label="Classification result">
            <p className="text-[13px] text-[#e8e4dc]">
              Sensitivity:{' '}
              <StatusPill
                tone={sensitivity === 'confidential' ? 'danger' : sensitivity === 'public' ? 'ok' : 'neutral'}
                dot={false}
              >
                <span data-testid="classification-result-sensitivity">{sensitivity}</span>
              </StatusPill>
            </p>
            <p className="text-[12.5px] text-[#a09d96]" data-testid="classification-result-reason">{reason}</p>
            <p className="text-[11.5px] text-[#8a877f]">
              The label comes from the Rust classifier. The explanation above is informational only and
              does not drive routing.
            </p>
          </div>
        )}
      </div>

      <div className="mt-6 rounded-xl border border-[rgba(250,249,245,0.08)] p-4">
        <h3 className="text-[14px] font-semibold text-[#faf9f5]">Routing policy</h3>
        <p className="mt-1 text-[12.5px] text-[#a09d96]">
          By default confidential content may only reach local / on-prem providers. A provider class must
          also appear in the allow-list before any request is routed to it.
        </p>

        <div className="mt-4 flex items-start gap-3 rounded-lg border border-[rgba(193,95,60,0.35)] bg-[rgba(193,95,60,0.08)] p-3">
          <Toggle
            id="classification-allow-cloud"
            checked={policy.allow_cloud_for_confidential}
            onChange={(next) => setPolicy((current) => ({ ...current, allow_cloud_for_confidential: next }))}
            label="Allow cloud providers for confidential data"
          />
          <div>
            <p className="text-[13px] font-medium text-[#f0c1b0]">Allow cloud for confidential data</p>
            <p className="mt-1 text-[12px] leading-relaxed text-[#c9a89c]">
              <strong>PHI warning:</strong> enabling this permits protected health information and other
              confidential data to leave this device to third-party cloud providers. You may be responsible
              for HIPAA / GDPR obligations, business-associate agreements and breach notification. Prefer
              local or on-prem inference; save only with an explicit organisational decision.
            </p>
          </div>
        </div>

        <div className="mt-4">
          <Field
            label="Allowed provider classes"
            htmlFor="classification-allowed-providers"
            hint="Comma-separated tokens, e.g. local, on-prem, cloud. Unexpected or empty tokens fail closed."
          >
            <TextInput
              id="classification-allowed-providers"
              value={allowedInput}
              onChange={(e) => setAllowedInput(e.target.value)}
              placeholder="local, on-prem, onprem"
              spellCheck={false}
            />
          </Field>
          <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Allowed providers">
            {policy.allowed_providers.length > 0 ? (
              policy.allowed_providers.map((provider) => (
                <StatusPill key={provider} tone="neutral" dot={false}>{provider}</StatusPill>
              ))
            ) : (
              <span className="text-[12px] text-[#8a877f]">No classes allowed — all routing will be denied.</span>
            )}
          </div>
        </div>

        <div className="mt-4 flex items-center gap-2 border-t border-[rgba(250,249,245,0.06)] pt-4">
          <Button variant="primary" onClick={() => void save()} loading={saving} disabled={!dirty}>Save policy</Button>
          <Button variant="ghost" onClick={() => void load()} disabled={!dirty}>Discard changes</Button>
          {!dirty && <span className="text-[12px] text-[#8a877f]">No unsaved changes</span>}
        </div>
      </div>
    </Section>
  );
}

import { useCallback, useEffect, useState } from 'react';
import {
  listEvidenceTemplates,
  renderEvidenceTemplate,
  saveEvidenceTemplate,
  selectEvidenceTemplate,
  selectedEvidenceTemplate,
  type EvidenceTemplateView,
  type RenderedEvidenceTemplateView,
} from '../../lib/enterpriseIpc';
import {
  Button,
  Field,
  LoadingRows,
  Notice,
  Section,
  StatusPill,
  TextArea,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';

/** Mirrors `EVIDENCE_TEMPLATE_SOURCES` in it_admin.rs. */
const EVIDENCE_SOURCES = [
  'access_control',
  'data_residency',
  'governance',
  'policy',
  'model_inventory',
  'audit_log',
];

const EXAMPLE_SECTIONS = JSON.stringify(
  [
    { key: 'access', title: 'Access control', source: 'access_control', control: 'AC-2' },
    { key: 'residency', title: 'Data residency', source: 'data_residency', control: null },
    { key: 'models', title: 'Approved models', source: 'model_inventory', control: 'CM-8' },
  ],
  null,
  2,
);

/** Client-side mirror of the Rust `parse_template_sections` checks. */
function validateSectionsJson(text: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return `Sections must be valid JSON: ${errorMessage(e)}`;
  }
  if (!Array.isArray(value) || value.length === 0) {
    return 'A template needs at least one section (a JSON array of objects).';
  }
  const keys = new Set<string>();
  for (const [index, item] of value.entries()) {
    const label = `Section ${index + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return `${label} must be an object.`;
    }
    const section = item as Record<string, unknown>;
    if (typeof section.key !== 'string' || !section.key.trim()) {
      return `${label} needs a non-empty "key".`;
    }
    if (typeof section.title !== 'string' || !section.title.trim()) {
      return `${label} needs a non-empty "title".`;
    }
    if (typeof section.source !== 'string' || !EVIDENCE_SOURCES.includes(section.source)) {
      return `${label} has an unknown "source". Use one of: ${EVIDENCE_SOURCES.join(', ')}.`;
    }
    if (section.control != null && typeof section.control !== 'string') {
      return `${label} has a "control" that is not a string.`;
    }
    if (keys.has(section.key)) {
      return `Duplicate section key "${section.key}".`;
    }
    keys.add(section.key);
  }
  return null;
}

/** Author, save, render and activate custom SOC 2 evidence templates. */
export function EvidenceTemplatesPanel() {
  const [templates, setTemplates] = useState<EvidenceTemplateView[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [sectionsJson, setSectionsJson] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [rendered, setRendered] = useState<RenderedEvidenceTemplateView | null>(null);
  const [renderLoading, setRenderLoading] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const [listResult, selectedResult] = await Promise.allSettled([
      listEvidenceTemplates(),
      selectedEvidenceTemplate(),
    ]);
    if (listResult.status === 'fulfilled') {
      setTemplates(listResult.value);
      setViewId((current) => current ?? listResult.value[0]?.id ?? null);
    } else {
      setLoadError(errorMessage(listResult.reason));
    }
    if (selectedResult.status === 'fulfilled') {
      setActiveId(selectedResult.value?.id ?? null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const selectedTemplate = templates?.find((template) => template.id === viewId) ?? null;
  const activeTemplate = templates?.find((template) => template.id === activeId) ?? null;

  const handleSave = async () => {
    setNotice(null);
    setSaveError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError('Give the template a name.');
      return;
    }
    const problem = validateSectionsJson(sectionsJson);
    if (problem) {
      setValidationError(problem);
      return;
    }
    setValidationError(null);
    setSaving(true);
    try {
      const saved = await saveEvidenceTemplate({
        id: editingId,
        name: trimmedName,
        sectionsJson,
      });
      setTemplates((current) => {
        const list = current ?? [];
        const index = list.findIndex((template) => template.id === saved.id);
        if (index === -1) return [...list, saved];
        const next = list.slice();
        next[index] = saved;
        return next;
      });
      setViewId(saved.id);
      setRendered(null);
      setRenderError(null);
      setEditingId(null);
      setName('');
      setSectionsJson('');
      setNotice(`Saved “${saved.name}”. Select it to include it in the SOC 2 pack.`);
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setSaveError(view.gated ? detail : view.headline);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (template: EvidenceTemplateView) => {
    setViewId(template.id);
    setEditingId(template.id);
    setName(template.name);
    setSectionsJson(template.sectionsJson);
    setValidationError(null);
    setSaveError(null);
    setNotice(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setName('');
    setSectionsJson('');
    setValidationError(null);
    setSaveError(null);
  };

  const handleRender = async () => {
    if (!viewId) return;
    setRenderLoading(true);
    setRenderError(null);
    setRendered(null);
    try {
      setRendered(await renderEvidenceTemplate(viewId));
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setRenderError(view.gated ? detail : view.headline);
    } finally {
      setRenderLoading(false);
    }
  };

  const handleSelect = async (id: string | null) => {
    setSelecting(true);
    setNotice(null);
    try {
      await selectEvidenceTemplate(id);
      setActiveId(id);
      setNotice(
        id
          ? 'Active template updated. SOC 2 pack generation will include it.'
          : 'No template is included in the SOC 2 pack now.',
      );
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setSaveError(view.gated ? detail : view.headline);
    } finally {
      setSelecting(false);
    }
  };

  const errorView = loadError ? presentBackendError(loadError) : null;

  return (
    <Section
      id="adopt-evidence-templates"
      icon="clipboard"
      title="Evidence templates"
      description="Define which device evidence sections an assessor sees. Templates are saved locally; rendering fills each section with a live snapshot from this device."
      action={
        <span data-testid="evidence-template-active-pill">
          {activeTemplate ? (
            <StatusPill tone="ok">Active: {activeTemplate.name}</StatusPill>
          ) : (
            <StatusPill>No active template</StatusPill>
          )}
        </span>
      }
    >
      <Notice tone="info" title="How SOC 2 packs use this">
        The active template — if any — is woven into SOC 2 pack generation on this device. Saving a template does not
        activate it; use <strong>Use for SOC 2 pack</strong> to choose the one an assessor receives.
      </Notice>

      {notice && (
        <div className="mt-4">
          <Notice tone="ok">{notice}</Notice>
        </div>
      )}
      {saveError && (
        <div className="mt-4">
          <Notice tone="danger" title="Template command failed">
            {saveError}
            <RawErrorDetail raw={saveError} />
          </Notice>
        </div>
      )}
      {loadError && (
        <div className="mt-4">
          <Notice tone="danger" title="Couldn’t load evidence templates">
            {errorView?.headline}
            {errorView?.gated && <RawErrorDetail raw={loadError} />}
          </Notice>
        </div>
      )}

      {loading && templates === null ? (
        <div className="mt-4">
          <LoadingRows rows={3} label="Loading evidence templates" />
        </div>
      ) : (
        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(220px,280px)_1fr]">
          <div>
            <h3 className="mb-3 text-[14px] font-semibold text-[#faf9f5]">Saved templates</h3>
            {!loadError && templates && templates.length === 0 ? (
              <p data-testid="evidence-template-empty" className="text-[13px] leading-relaxed text-[#a09d96]">
                No custom evidence templates yet. Save one using the form on the right.
              </p>
            ) : (
              <div role="group" aria-label="Evidence templates" className="space-y-2">
                {(templates ?? []).map((template) => {
                  const active = template.id === activeId;
                  const viewing = template.id === viewId;
                  return (
                    <div
                      key={template.id}
                      className={`rounded-xl border px-3.5 py-3 ${
                        viewing
                          ? 'border-[rgba(193,95,60,0.55)] bg-[rgba(193,95,60,0.14)]'
                          : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.03)]'
                      }`}
                    >
                      <button
                        type="button"
                        aria-pressed={viewing}
                        data-testid={`evidence-template-${template.id}`}
                        onClick={() => {
                          setViewId(template.id);
                          setRendered(null);
                          setRenderError(null);
                        }}
                        className="w-full text-left"
                      >
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[13.5px] font-medium text-[#faf9f5]">{template.name}</span>
                          {active && <StatusPill tone="ok">Active</StatusPill>}
                        </span>
                        <span className="mt-1 block text-[12px] text-[#a09d96]">
                          {template.createdBy || 'local'} · {template.createdAt || 'unknown date'}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mt-2 text-[12px] text-[#f0c1b0] underline underline-offset-2"
                        data-testid="evidence-template-edit"
                        onClick={() => startEdit(template)}
                      >
                        Edit sections
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedTemplate && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  data-testid="evidence-template-render"
                  onClick={() => void handleRender()}
                  loading={renderLoading}
                  disabled={renderLoading}
                >
                  Render template
                </Button>
                <Button
                  data-testid="evidence-template-select"
                  size="sm"
                  onClick={() => void handleSelect(selectedTemplate.id)}
                  disabled={selecting || activeId === selectedTemplate.id}
                >
                  Use for SOC 2 pack
                </Button>
                <Button
                  data-testid="evidence-template-deselect"
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleSelect(null)}
                  disabled={selecting || activeId === null}
                >
                  Clear active
                </Button>
              </div>
            )}
          </div>

          <div>
            <h3 className="mb-3 text-[14px] font-semibold text-[#faf9f5]">
              {editingId ? 'Edit template' : 'New template'}
            </h3>
            <div className="space-y-3">
              <Field label="Template name" htmlFor="evidence-template-name">
                <TextInput
                  id="evidence-template-name"
                  data-testid="evidence-template-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. SOC 2 access review"
                />
              </Field>
              <Field
                label="Sections (JSON array)"
                htmlFor="evidence-template-sections"
                hint="Each section needs a key, title and source. Sources: access_control, data_residency, governance, policy, model_inventory, audit_log."
                error={validationError}
              >
                <TextArea
                  id="evidence-template-sections"
                  data-testid="evidence-template-sections"
                  rows={9}
                  className="font-mono text-[12.5px]"
                  value={sectionsJson}
                  onChange={(e) => {
                    setSectionsJson(e.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  placeholder={EXAMPLE_SECTIONS}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  data-testid="evidence-template-save"
                  onClick={() => void handleSave()}
                  loading={saving}
                  disabled={saving}
                >
                  {editingId ? 'Save changes' : 'Save template'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="evidence-template-example"
                  onClick={() => {
                    setSectionsJson(EXAMPLE_SECTIONS);
                    setValidationError(null);
                  }}
                >
                  Insert example
                </Button>
                {editingId && (
                  <Button variant="ghost" size="sm" onClick={cancelEdit}>
                    Cancel edit
                  </Button>
                )}
              </div>
            </div>

            {renderError && (
              <div className="mt-4">
                <Notice tone="danger" title="Couldn’t render the template">
                  {renderError}
                </Notice>
              </div>
            )}
            {rendered && (
              <div data-testid="evidence-template-rendered" className="mt-5 rounded-2xl border border-[rgba(250,249,245,0.06)] bg-[rgba(14,14,13,0.35)] px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-[14px] font-semibold text-[#faf9f5]">{rendered.templateName}</h4>
                  <span className="text-[12px] text-[#8a877f]">Generated {rendered.generatedAt}</span>
                </div>
                {rendered.sections.length === 0 ? (
                  <p className="mt-3 text-[13px] text-[#a09d96]">This template has no sections.</p>
                ) : (
                  <div className="mt-3 space-y-4">
                    {rendered.sections.map((section) => (
                      <div key={section.key} className="border-t border-[rgba(250,249,245,0.06)] pt-3 first:border-0 first:pt-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-medium text-[#e8e4dc]">{section.title}</span>
                          <StatusPill tone="accent">{section.source}</StatusPill>
                          {section.control && <span className="font-mono text-[12px] text-[#a09d96]">{section.control}</span>}
                        </div>
                        <pre
                          data-testid="evidence-template-section-data"
                          className="mt-2 max-h-64 overflow-auto rounded-xl bg-[rgba(0,0,0,0.3)] p-3 font-mono text-[12px] leading-relaxed text-[#e8e4dc]"
                        >
                          {JSON.stringify(section.data, null, 2)}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

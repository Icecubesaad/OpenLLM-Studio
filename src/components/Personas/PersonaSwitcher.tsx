/**
 * Role-gated persona switcher. Each view shows only the job of that persona;
 * the tabpanel is always mounted so assistive technology has a stable target.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { loadMyPermissions, type PermissionView } from '../../lib/enterpriseIpc';
import { errorMessage } from '../settings/SettingsKit';
import { AgentView } from './AgentView';
import { BusinessView } from './BusinessView';
import { CisoView } from './CisoView';
import { DeveloperView } from './DeveloperView';
import { GrcView } from './GrcView';
import { ItAdminView } from './ItAdminView';
import { PlatformView } from './PlatformView';
import { LoadError, LoadingLine } from './PersonaBits';
import { allowedPersonas, type PersonaId } from './personaModel';

const VIEW_BY_ID = {
  ciso: CisoView,
  grc: GrcView,
  'it-admin': ItAdminView,
  platform: PlatformView,
  developer: DeveloperView,
  business: BusinessView,
  agent: AgentView,
} as const;

export function PersonaSwitcher() {
  const [permission, setPermission] = useState<PermissionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<PersonaId>('business');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const loadIdRef = useRef(0);

  const load = useCallback(async () => {
    const id = ++loadIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await loadMyPermissions();
      if (id !== loadIdRef.current) return;
      setPermission(next);
    } catch (e) {
      if (id !== loadIdRef.current) return;
      setPermission(null);
      setError(errorMessage(e));
    } finally {
      if (id === loadIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const personas = allowedPersonas(permission);
  useEffect(() => {
    if (personas.length > 0 && !personas.some((persona) => persona.id === activeId)) {
      setActiveId(personas[0].id);
    }
  }, [personas, activeId]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = personas.length - 1;
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next < 0) return;
    event.preventDefault();
    setActiveId(personas[next].id);
    tabRefs.current[next]?.focus();
  };

  const ActiveView = VIEW_BY_ID[activeId];
  const hasTabs = !loading && !error && personas.length > 0;

  return (
    <div data-testid="persona-switcher">
      {loading && <div data-testid="persona-loading"><LoadingLine label="Checking your role" /></div>}

      {!loading && error && (
        <div data-testid="persona-error">
          <LoadError label="persona permissions" message={error} onRetry={() => void load()} />
        </div>
      )}

      <div
        role="tablist"
        aria-label="Persona views"
        data-testid="persona-tablist"
        className="flex flex-wrap gap-1.5 border-b border-canvas-hairline pb-4"
      >
        {hasTabs && personas.map((persona, index) => {
          const active = persona.id === activeId;
          return (
            <button
              key={persona.id}
              ref={(element) => { tabRefs.current[index] = element; }}
              type="button"
              role="tab"
              id={`persona-tab-${persona.id}`}
              aria-selected={active}
              aria-controls="persona-panel"
              tabIndex={active ? 0 : -1}
              data-testid={`persona-tab-${persona.id}`}
              onClick={() => setActiveId(persona.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              title={persona.description}
              className="min-h-11 rounded-xl border border-canvas-hairline px-3.5 py-2 text-[13px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink motion-reduce:transition-none aria-selected:border-coral/50 aria-selected:bg-coral-tint aria-selected:font-medium aria-selected:text-ink"
            >
              {persona.label}
            </button>
          );
        })}
      </div>

      <div
        id="persona-panel"
        role="tabpanel"
        aria-labelledby={hasTabs ? `persona-tab-${activeId}` : undefined}
        aria-label={hasTabs ? undefined : 'Persona view'}
        data-testid="persona-panel"
        className="pt-7"
      >
        {hasTabs ? (
          <ActiveView />
        ) : !loading && !error ? (
          <div role="status" data-testid="persona-none" className="rounded-xl border border-canvas-hairline bg-canvas-inset px-6 py-8 text-center">
            <p className="font-display text-[20px] leading-tight text-ink-soft">No persona views for this role</p>
            <p className="mx-auto mt-2 max-w-[48ch] text-[12.5px] leading-relaxed text-ink-muted">
              Your current role does not grant access to any persona view. Ask an owner to review your RBAC permissions.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

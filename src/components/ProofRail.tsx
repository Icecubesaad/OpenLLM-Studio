import { useCallback, useEffect, useState } from 'react';
import { verifyAuditChain } from '../lib/tauri';
import { SETTINGS_TAB_HANDOFF_KEY } from '../lib/licenseState';

/** Mirrored from SettingsPage.tsx — the ADOPT sub-section to land on. */
const SETTINGS_ADOPT_HANDOFF_KEY = 'openllm-settings-adopt-section';

type RailState = { checked: number; valid: boolean; signatureValid: boolean; rootHash: string | null; error: string | null };

const SEAL_COUNT = 8;

function shortHash(value: string | null): string {
  if (!value) return '———';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** The Notary's Ledger signature move: the signed chain stamped down the work area. */
export function ProofRail() {
  const [state, setState] = useState<RailState>({ checked: 0, valid: false, signatureValid: false, rootHash: null, error: null });
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await verifyAuditChain();
      setState({
        checked: Number(result.checked ?? 0),
        valid: Boolean(result.valid),
        signatureValid: Boolean(result.signature_valid),
        rootHash: result.root_hash ?? null,
        error: null,
      });
    } catch (error) {
      setState((prev) => ({ ...prev, error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const openReceipts = useCallback(() => {
    try {
      sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
      sessionStorage.setItem(SETTINGS_ADOPT_HANDOFF_KEY, 'receipts');
    } catch {
      // Storage can be unavailable; Settings then opens on its defaults.
    }
    window.dispatchEvent(new CustomEvent('navigate-to-settings'));
  }, []);

  // A checked chain that fails either check is a failure, not an in-progress
  // verification. "pending" is only for a state we have not checked yet.
  const status = state.error
    ? 'unavailable'
    : state.checked > 0 && state.valid && state.signatureValid
      ? 'verified'
      : state.checked > 0
        ? 'failed'
        : 'empty';

  return (
    <aside
      className="proof-rail hidden w-[60px] shrink-0 flex-col items-center gap-3 py-4 lg:flex"
      aria-label="Signed evidence chain"
      data-testid="proof-rail"
      data-status={status}
    >
      <span className="text-[10px] leading-none text-ink-muted" style={{ writingMode: 'vertical-rl' }}>proof</span>
      <button
        type="button"
        onClick={openReceipts}
        className="flex flex-col items-center gap-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
        aria-label="Open signed receipts in Settings"
        title="Open signed receipts in Settings"
      >
        <div className="flex flex-col items-center gap-2" role="list" aria-label={`Chain state: ${status}`}>
        {Array.from({ length: SEAL_COUNT }, (_, index) => {
          const filled = state.checked > index;
          const current = index === Math.min(state.checked, SEAL_COUNT - 1) && state.checked > 0;
          // No CSS hue is attached to "failed": it keeps the neutral 1px
          // hairline border of the base seal, with no accent/green fill.
          const sealState = filled
            ? (status === 'verified' ? 'verified' : status === 'failed' ? 'failed' : 'pending')
            : current
              ? (status === 'verified' ? 'current' : status === 'failed' ? 'failed' : 'pending')
              : 'empty';
          return (
            <span
              role="listitem"
              key={index}
              className="proof-rail-seal"
              data-state={sealState}
              aria-label={`Receipt ${index + 1}: ${sealState}`}
              title={`Receipt ${index + 1}`}
            />
          );
        })}
        </div>
        <span className="font-mono text-[9px] tracking-tight text-ink-muted underline-offset-2 hover:underline" title={state.rootHash ?? undefined}>
          {shortHash(state.rootHash)}
        </span>
      </button>
      <button
        type="button"
        onClick={() => void refresh()}
        disabled={refreshing}
        className="mt-auto min-h-11 rounded-cta border border-hairline-strong px-2 text-[11px] text-ink-soft transition-colors duration-150 hover:bg-canvas-surface disabled:opacity-50"
        aria-label="Verify signed receipt chain"
      >
        {refreshing ? '…' : 'Verify'}
      </button>
      {(status === 'failed' || status === 'unavailable') && (
        <span
          role="alert"
          className="max-w-[60px] break-words text-center text-[9px] leading-tight text-ink"
          title={state.error ?? undefined}
        >
          {status === 'failed' ? 'Chain failed' : 'Unavailable'}
        </span>
      )}
    </aside>
  );
}

export default ProofRail;

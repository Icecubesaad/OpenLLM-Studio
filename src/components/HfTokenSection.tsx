import { useState } from 'react';
import { SettingsGroup, SettingsRow, GroupHeader, rowInputClass } from './settings/SettingsKit';

interface HfTokenSectionProps {
  token: string | null;
  username: string | null;
  onValidate: (token: string) => Promise<void>;
  onClear: () => void;
  isValidating: boolean;
}

export function HfTokenSection({ token, username, onValidate, onClear, isValidating }: HfTokenSectionProps) {
  const [tokenInput, setTokenInput] = useState(token || '');
  const [error, setError] = useState<string | null>(null);

  const handleValidate = async () => {
    if (!tokenInput.trim()) { setError('Please enter a token'); return; }
    setError(null);
    try { await onValidate(tokenInput); } catch (err) { setError(err instanceof Error ? err.message : 'Failed to validate token'); }
  };

  const handleClear = () => { setTokenInput(''); setError(null); onClear(); };

  return (
    <div>
      <GroupHeader
        eyebrow="integrations"
        title="HuggingFace"
        hint="Connect to download models straight from the Hub"
        action={username ? (
          <span className="flex items-center gap-1.5 text-[11px] text-[#7bbf7b]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#5a9a6e]" />
            Connected as {username}
          </span>
        ) : (
          <span className="flex items-center gap-1.5 text-[11px] text-[#6c6a64]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#6c6a64]" />
            Not connected
          </span>
        )}
      />

      <SettingsGroup>
        <SettingsRow title="API token" description="Create one at huggingface.co/settings/tokens" stack>
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && tokenInput.trim() && !isValidating) handleValidate(); }}
              placeholder="hf_..."
              disabled={isValidating}
              className={`${rowInputClass} flex-1`}
            />
            <button
              onClick={handleClear}
              className="h-9 px-4 text-xs font-medium text-[#a09d96] hover:text-[#e8e4dc] rounded-lg transition-colors"
            >
              Clear
            </button>
            <button
              onClick={handleValidate}
              disabled={isValidating || !tokenInput.trim()}
              className="h-9 px-4 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
            >
              {isValidating ? 'Validating…' : 'Validate'}
            </button>
          </div>
          {error && <p className="text-[11px] text-[#E07070] mt-2">{error}</p>}
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}

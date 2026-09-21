import { useState } from 'react';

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
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      <div className="flex items-center gap-4 mb-6">
        <div className="w-10 h-10 rounded-xl bg-[#252320] flex items-center justify-center border border-[rgba(250,249,245,0.07)]">
          <svg className="w-5 h-5 text-[#ffcc00]" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm-.5 4.5h1v7h-1v-7zm0 9h1v2h-1v-2z" /></svg>
        </div>
        <div>
          <>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#C15F3C]">integrations</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">HuggingFace</h3>
          </>
          <p className="text-xs text-[#a09d96] mt-0.5">Connect to download models</p>
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between py-3 px-4 bg-[#252320] rounded-lg border border-[rgba(250,249,245,0.05)]">
          <span className="text-xs text-[#a09d96]">Status</span>
          {username ? (
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-[#5a9a6e]" />
              <span className="text-xs text-[#5a9a6e]">Connected as {username}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-[#6c6a64]" />
              <span className="text-xs text-[#6c6a64]">Not connected</span>
            </div>
          )}
        </div>

        <div>
          <label className="text-xs font-medium text-[#a09d96] block mb-2">API Token</label>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && tokenInput.trim() && !isValidating) handleValidate(); }}
            placeholder="hf_..."
            disabled={isValidating}
            className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors disabled:opacity-50"
          />
          <p className="text-[11px] text-[#6c6a64] mt-2">
            Required for gated models.{' '}
            <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer" className="text-[#C15F3C] hover:underline">Create a token →</a>
          </p>
        </div>

        {error && (
          <div className="px-4 py-3 bg-[#252320] border border-[rgba(193,95,60,0.24)] rounded-xl">
            <p className="text-xs text-red-400">{error}</p>
          </div>
        )}

        <div className="flex gap-3">
          <button
            onClick={handleValidate}
            disabled={isValidating || !tokenInput.trim()}
            className="flex-1 px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {isValidating ? <><svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg> Validating...</> : 'Connect'}
          </button>
          {username && (
            <button onClick={handleClear} disabled={isValidating} className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed">
              Disconnect
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

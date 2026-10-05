import { useEffect, useState } from 'react';
import {
  Button,
  Notice,
  Section,
  SettingsGroup,
  SettingsRow,
  SecretInput,
  StatusPill,
  errorMessage,
} from './settings/SettingsKit';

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

  useEffect(() => {
    setTokenInput(token || '');
  }, [token]);

  const handleValidate = async () => {
    if (!tokenInput.trim()) {
      setError('Paste a token first. Create one at huggingface.co/settings/tokens.');
      return;
    }
    setError(null);
    try {
      await onValidate(tokenInput.trim());
    } catch (err) {
      setError(`${errorMessage(err)}. Check that the token is correct and has read access.`);
    }
  };

  const handleClear = () => {
    setTokenInput('');
    setError(null);
    onClear();
  };

  return (
    <Section
      id="huggingface"
      icon="key"
      title="Hugging Face"
      description="Needed for gated models like Llama and for faster, higher-limit downloads from the Hub."
      action={username ? <StatusPill tone="ok">Connected as {username}</StatusPill> : <StatusPill>Not connected</StatusPill>}
    >
      <SettingsGroup>
        <SettingsRow title="Access token" labelFor="hf-token" description="Create a read token at huggingface.co/settings/tokens. Stored on this computer only." stack>
          <div className="flex flex-wrap items-center gap-2">
            <SecretInput
              id="hf-token"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && tokenInput.trim() && !isValidating) void handleValidate();
              }}
              placeholder="hf_…"
              disabled={isValidating}
              aria-invalid={error ? true : undefined}
              className="min-w-[240px] flex-1"
            />
            <Button variant="primary" onClick={() => void handleValidate()} loading={isValidating} disabled={!tokenInput.trim()}>
              {isValidating ? 'Verifying…' : username ? 'Verify again' : 'Connect'}
            </Button>
            {(token || tokenInput) && (
              <Button variant="ghost" onClick={handleClear} disabled={isValidating}>
                Remove
              </Button>
            )}
          </div>
          {error && (
            <div className="mt-3">
              <Notice tone="danger" title="Couldn’t connect to Hugging Face">
                {error}
              </Notice>
            </div>
          )}
        </SettingsRow>
      </SettingsGroup>
    </Section>
  );
}

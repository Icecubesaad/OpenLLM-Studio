import {
  Button,
  EmptyState,
  LoadingRows,
  Notice,
  cx,
} from '../../settings/SettingsKit';
import { ENVIRONMENTS, type DiscoveredEndpoint, type EnvironmentKind } from '../privateAiHelpers';

export interface ScanState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: DiscoveredEndpoint[] | null;
  error: string | null;
}

interface Props {
  scan: ScanState;
  onScan: () => void;
  environment: EnvironmentKind;
  onEnvironment: (environment: EnvironmentKind) => void;
}

/** Step 1 — detect what is reachable, then choose where Private AI runs. */
export function EnvironmentStep({ scan, onScan, environment, onEnvironment }: Props) {
  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="sr-only">Where Private AI runs</legend>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {ENVIRONMENTS.map((item) => (
            <label
              key={item.id}
              className={cx(
                'flex min-h-[92px] cursor-pointer flex-col rounded-2xl border p-4 transition-colors',
                'focus-within:outline focus-within:outline-2 focus-within:outline-[#C15F3C]',
                environment === item.id
                  ? 'border-[rgba(193,95,60,0.5)] bg-[rgba(193,95,60,0.1)]'
                  : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.03)] hover:border-[rgba(250,249,245,0.16)]',
              )}
            >
              <input
                type="radio"
                name="pas-environment"
                className="sr-only"
                checked={environment === item.id}
                onChange={() => onEnvironment(item.id)}
                data-testid={`pas-env-${item.id}`}
              />
              <span className="text-[14px] font-medium text-[#faf9f5]">{item.label}</span>
              <span className="mt-1 text-[12.5px] leading-relaxed text-[#a09d96]">{item.detail}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[#faf9f5]">Detected endpoints</h2>
            <p className="mt-0.5 text-[12.5px] text-[#a09d96]">
              Read-only scan of this machine and saved connections.
            </p>
          </div>
          <Button size="sm" onClick={onScan} loading={scan.status === 'loading'} data-testid="pas-scan-again">
            {scan.status === 'ready' ? 'Scan again' : 'Scan environment'}
          </Button>
        </div>

        {scan.status === 'loading' && (
          <div className="mt-4"><LoadingRows rows={2} label="Scanning endpoints" /></div>
        )}

        {scan.status === 'error' && (
          <div className="mt-4">
            <Notice
              tone="danger"
              title="The scan did not finish"
              action={<Button size="sm" onClick={onScan}>Try again</Button>}
            >
              {scan.error ?? 'The endpoint probe failed.'} You can continue with a manual endpoint or skip setup.
            </Notice>
          </div>
        )}

        {scan.status === 'ready' && scan.data && scan.data.length === 0 && (
          <div className="mt-2">
            <EmptyState
              compact
              icon="search"
              title="No endpoints detected"
              description="We look for a local runtime and saved provider connections. Nothing was changed. Choose a destination above, or add a connection later in Settings."
            />
          </div>
        )}

        {scan.status === 'ready' && scan.data && scan.data.length > 0 && (
          <ul className="mt-4 space-y-2" data-testid="pas-endpoints">
            {scan.data.map((endpoint) => (
              <li
                key={endpoint.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.03)] px-3.5 py-2.5"
                data-testid={`pas-endpoint-${endpoint.id}`}
              >
                <span className="min-w-0 flex-1 text-[13px] text-[#e8e4dc]">{endpoint.label}</span>
                <span className="font-mono text-[12px] text-[#a09d96]">{endpoint.address}</span>
                <span className={endpoint.reachable ? 'text-[12px] text-[#7ac090]' : 'text-[12px] text-[#d4a843]'}>
                  {endpoint.reachable ? 'Reachable' : 'Unreachable'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

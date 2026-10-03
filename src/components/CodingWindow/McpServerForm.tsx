import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { McpMarketplaceEnvVar } from '../../lib/coding/mcpMarketplace';

export type TransportType = 'stdio' | 'sse';

export interface McpServerFormValues {
  name: string;
  transport: TransportType;
  command: string;
  args: string;
  pathArgs?: string;
  url: string;
  env: Record<string, string>;
}

export interface McpServerFormProps {
  initialValues?: Partial<McpServerFormValues>;
  envSchema?: McpMarketplaceEnvVar[];
  existingNames?: string[];
  editingName?: string | null;
  onSubmit: (values: McpServerFormValues) => Promise<string | null>;
  onCancel: () => void;
  onDelete?: () => Promise<string | null>;
}

function valuesToForm(values: Partial<McpServerFormValues>): McpServerFormValues {
  return {
    name: values.name ?? '',
    transport: (values.transport as TransportType) ?? 'stdio',
    command: values.command ?? '',
    args: Array.isArray(values.args) ? (values.args as string[]).join(' ') : (values.args as string) ?? '',
    pathArgs: Array.isArray(values.pathArgs) ? (values.pathArgs as string[]).join(' ') : (values.pathArgs as string) ?? '',
    url: values.url ?? '',
    env: values.env ?? {},
  };
}

function envToText(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

/**
 * Shell-style tokenizer: splits a string on whitespace but respects
 * double-quoted, single-quoted, and backslash-escaped segments.
 * Examples:
 *   `--header "Authorization: Bearer x"` → ["--header", "Authorization: Bearer x"]
 *   `--path '/tmp/with spaces/dir'`        → ["--path", "/tmp/with spaces/dir"]
 *   `--key=val\ with\ space`               → ["--key=val with space"]
 */
export function tokenizeShell(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (escape) {
      current += c;
      escape = false;
      continue;
    }
    if (inSingle) {
      if (c === "'") inSingle = false;
      else current += c;
      continue;
    }
    if (inDouble) {
      if (c === '\\' && i + 1 < input.length) {
        current += input[++i];
        continue;
      }
      if (c === '"') inDouble = false;
      else current += c;
      continue;
    }
    if (c === '\\') {
      escape = true;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += c;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function mergeEnvWithSchema(
  env: Record<string, string>,
  schema: McpMarketplaceEnvVar[] | undefined,
): Record<string, string> {
  if (!schema) return env;
  const out = { ...env };
  for (const v of schema) {
    if (!(v.key in out)) out[v.key] = '';
  }
  return out;
}

export function McpServerForm({
  initialValues,
  envSchema,
  existingNames = [],
  editingName = null,
  onSubmit,
  onCancel,
  onDelete,
}: McpServerFormProps) {
  const initial = valuesToForm(initialValues ?? {});
  const [name, setName] = useState(initial.name);
  const [transport, setTransport] = useState<TransportType>(initial.transport);
  const [command, setCommand] = useState(initial.command);
  const [argsText, setArgsText] = useState(initial.args);
  const [pathArgsText, setPathArgsText] = useState(initial.pathArgs ?? '');
  const [url, setUrl] = useState(initial.url);
  const [envText, setEnvText] = useState(envToText(mergeEnvWithSchema(initial.env, envSchema)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  // Capture Esc at the window level so the parent (CodingWindow) doesn't
  // close the entire MCP page while the form is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!busy) onCancel();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [busy, onCancel]);

  const requiredEnvKeys = useMemo(
    () => (envSchema ?? []).filter((v) => v.required).map((v) => v.key),
    [envSchema],
  );

  const handleSubmit = useCallback(async () => {
    setError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Server name is required');
      return;
    }
    if (transport === 'stdio' && !command.trim()) {
      setError('stdio transport requires a command');
      return;
    }
    if (transport === 'sse' && !url.trim()) {
      setError('sse transport requires a URL');
      return;
    }
    const existing = existingNames.filter((n) => n !== editingName);
    if (existing.includes(trimmedName)) {
      setError(`A server named "${trimmedName}" already exists`);
      return;
    }
    const env = parseEnvText(envText);
    for (const k of requiredEnvKeys) {
      if (!env[k] || !env[k].trim()) {
        setError(`Required env var "${k}" is missing`);
        return;
      }
    }

    const values: McpServerFormValues = {
      name: trimmedName,
      transport,
      command: command.trim(),
      args: argsText.trim(),
      pathArgs: pathArgsText.trim(),
      url: url.trim(),
      env,
    };
    setBusy(true);
    try {
      const err = await onSubmit(values);
      if (err) setError(err);
    } finally {
      setBusy(false);
    }
  }, [name, transport, command, argsText, pathArgsText, url, envText, requiredEnvKeys, existingNames, editingName, onSubmit]);

  const handleDelete = useCallback(async () => {
    if (!onDelete) return;
    if (!window.confirm(`Delete MCP server "${editingName}"? Its saved configuration and credentials are removed.`)) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const err = await onDelete();
      if (err) setError(err);
    } finally {
      setBusy(false);
    }
  }, [onDelete, editingName]);

  return (
    <div
      className="absolute inset-0 z-50 flex items-start justify-center pt-12 px-4 bg-black/60 backdrop-blur-sm animate-fade-in-soft overflow-y-auto"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-xl p-4 bg-[#151e27] border border-[rgba(214,228,243,0.08)] rounded-lg shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
      <div className="text-[11px] uppercase tracking-[0.15em] text-[#777] mb-2">
        {editingName ? 'Edit server' : 'Add server'}
      </div>
      <div className="flex flex-col gap-2">
        <input
          ref={nameInputRef}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Server name (e.g. github)"
          className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono"
        />
        <div className="flex items-center gap-1 text-[10px]" role="group" aria-label="Transport">
          {(['stdio', 'sse'] as TransportType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTransport(t)}
              aria-pressed={transport === t}
              className={`click-scale px-2 py-0.5 rounded border transition-all ${
                transport === t
                  ? 'border-[#f7a41d] text-[#f7a41d]'
                  : 'border-[rgba(214,228,243,0.08)] text-[#777] hover:text-white'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        {transport === 'stdio' ? (
          <>
            <label className="sr-only" htmlFor="mcp-cmd">Command</label>
            <input
              id="mcp-cmd"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="Command (e.g. npx)"
              className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono"
            />
            <label className="sr-only" htmlFor="mcp-args">Args</label>
            <input
              id="mcp-args"
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              placeholder="Args (shell-style, e.g. -y pkg --flag=val)"
              className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono"
            />
            {pathArgsText !== '' && (
              <>
                <label className="text-[10px] text-[#8d9cac] flex items-center gap-1.5" htmlFor="mcp-pathargs">
                  <span>Path arguments</span>
                  <span className="text-[#777]">(one per line, appended to args)</span>
                </label>
                <textarea
                  id="mcp-pathargs"
                  value={pathArgsText}
                  onChange={(e) => setPathArgsText(e.target.value)}
                  rows={Math.min(5, pathArgsText.split('\n').length + 1)}
                  placeholder="/Users/me/Documents"
                  className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono resize-none"
                />
              </>
            )}
          </>
        ) : (
          <>
            <label className="sr-only" htmlFor="mcp-url">URL</label>
            <input
              id="mcp-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="URL (e.g. http://localhost:3000/sse)"
              className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono"
            />
          </>
        )}

        {envSchema && envSchema.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {envSchema.map((v) => (
              <div key={v.key} className="flex flex-col gap-0.5">
                <label className="text-[10px] text-[#8d9cac] flex items-center gap-1.5">
                  <span className="font-mono">{v.key}</span>
                  {v.required && <span className="text-[#e57373]">required</span>}
                  {v.helpUrl && (
                    <a
                      href={v.helpUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#f7a41d] hover:underline"
                    >
                      get key
                    </a>
                  )}
                </label>
                <input
                  type={v.secret ? 'password' : 'text'}
                  value={parseEnvText(envText)[v.key] ?? ''}
                  onChange={(e) => {
                    const next = parseEnvText(envText);
                    next[v.key] = e.target.value;
                    setEnvText(envToText(next));
                  }}
                  placeholder={v.placeholder ?? v.label}
                  className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono"
                />
              </div>
            ))}
          </div>
        ) : (
          <>
            <label className="sr-only" htmlFor="mcp-env">Environment variables</label>
            <textarea
              id="mcp-env"
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              placeholder="Env (KEY=value per line)"
              rows={3}
              className="bg-[#0b1118] border border-[rgba(214,228,243,0.08)] focus:border-[#f7a41d] text-[12px] text-white rounded px-2 py-1.5 focus:outline-none placeholder-[#555] font-mono resize-none"
            />
          </>
        )}

        {error && (
          <div role="alert" className="text-[11px] text-[#ffb4b4] font-mono">{error}</div>
        )}

        <div className="flex items-center gap-2 mt-1">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={busy}
            className="click-scale px-3 py-1 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded text-[11px] font-medium transition-colors disabled:opacity-50"
          >
            {editingName ? 'Save' : 'Add'}
          </button>
          {editingName && onDelete && (
            <button
              type="button"
              onClick={handleDelete}
              disabled={busy}
              className="click-scale px-3 py-1 bg-transparent border border-[#7a3030] text-[#ff9999] hover:bg-[#3a1f1f] rounded text-[11px] font-medium transition-colors disabled:opacity-50"
            >
              Delete
            </button>
          )}
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="click-scale px-3 py-1 bg-transparent text-[#8d9cac] hover:text-white rounded text-[11px] transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
    </div>
  );
}

export function buildMcpConfigEntry(
  values: McpServerFormValues,
  marketplaceId?: string,
) {
  const baseArgs = values.args.trim() ? tokenizeShell(values.args.trim()) : [];
  const extraArgs = values.pathArgs?.trim() ? tokenizeShell(values.pathArgs.trim()) : [];
  const entry = {
    name: values.name,
    transport: values.transport,
    command: values.command,
    args: [...baseArgs, ...extraArgs] as string[],
    url: values.url,
    env: values.env,
    ...(marketplaceId ? { marketplace_id: marketplaceId } : {}),
  };
  return entry;
}

export function configEntryToFormValues(entry: {
  name: string;
  transport: string;
  command: string;
  args: string[];
  url: string;
  env: Record<string, string>;
  marketplace_id?: string | null;
}): McpServerFormValues {
  return {
    name: entry.name,
    transport: (entry.transport as TransportType) || 'stdio',
    command: entry.command || '',
    args: (entry.args || []).join(' '),
    url: entry.url || '',
    env: entry.env || {},
  };
}

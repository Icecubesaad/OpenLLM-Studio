import { useEffect, useState, useCallback } from 'react';
import { useAppStore } from '../../store/appStore';
import { readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';

interface ConfigPanelProps {
  workspaceRoot: string;
}

interface TsconfigData {
  compilerOptions: Record<string, unknown>;
  [key: string]: unknown;
}

export function ConfigPanel({ workspaceRoot }: ConfigPanelProps) {
  const editorPreferences = useAppStore((s) => s.editorPreferences);
  const setEditorPreferences = useAppStore((s) => s.setEditorPreferences);
  const [tsconfig, setTsconfig] = useState<TsconfigData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadTsconfig();
    async function loadTsconfig() {
      try {
        const raw = await readWorkspaceFile('tsconfig.json', workspaceRoot);
        const parsed = JSON.parse(raw);
        setTsconfig(parsed);
        setError(null);
      } catch {
        setError('No tsconfig.json in this project. Open a TypeScript project to configure compiler flags, or use the tsconfig.json at the root.');
        setTsconfig(null);
      }
    }
  }, [workspaceRoot]);

  const updateOption = useCallback(async (key: string, value: unknown) => {
    if (!tsconfig) return;
    const updated = {
      ...tsconfig,
      compilerOptions: { ...tsconfig.compilerOptions, [key]: value },
    };
    setTsconfig(updated);
    setSaving(true);
    try {
      await writeWorkspaceFile('tsconfig.json', JSON.stringify(updated, null, 2), workspaceRoot);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }, [tsconfig, workspaceRoot]);

  if (!workspaceRoot) return null;

  const co = tsconfig?.compilerOptions ?? {};

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <div className="px-4 py-4 border-b border-[rgba(250,249,245,0.07)]">
        <h2 className="text-sm font-semibold text-white">Config</h2>
        <p className="text-[11px] text-[#6B6B6B] mt-0.5">Editor & compiler settings</p>
      </div>

      <div className="flex-1 px-4 py-4 space-y-5">

        {/* ─── Editor: Font Size ─── */}
        <div>
          <label className="text-xs text-white block mb-1.5">Font Size</label>
          <div className="flex items-center gap-2">
            <button onClick={() => setEditorPreferences({ fontSize: Math.max(10, editorPreferences.fontSize - 1) })} className="w-7 h-7 rounded-lg bg-[#1F1F1F] hover:bg-[#2A2A2A] text-white text-xs flex items-center justify-center border border-[#333333]">−</button>
            <span className="w-8 text-center text-xs text-white font-mono">{editorPreferences.fontSize}</span>
            <button onClick={() => setEditorPreferences({ fontSize: Math.min(32, editorPreferences.fontSize + 1) })} className="w-7 h-7 rounded-lg bg-[#1F1F1F] hover:bg-[#2A2A2A] text-white text-xs flex items-center justify-center border border-[#333333]">+</button>
          </div>
        </div>

        {/* ─── Editor: Font Family ─── */}
        <div>
          <label className="text-xs text-white block mb-1.5">Font Family</label>
          <input type="text" value={editorPreferences.fontFamily} onChange={(e) => setEditorPreferences({ fontFamily: e.target.value })} className="w-full px-3 py-2 bg-[#1F1F1F] border border-[#333333] rounded-lg text-white text-xs focus:outline-none focus:border-[#C15F3C] transition-all font-mono" />
        </div>

        {/* ─── Editor: Tab Size ─── */}
        <div>
          <label className="text-xs text-white block mb-1.5">Tab Size</label>
          <div className="flex gap-1.5">
            {[2, 4, 8].map((size) => (
              <button key={size} onClick={() => setEditorPreferences({ tabSize: size })}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all ${editorPreferences.tabSize === size ? 'bg-[#C15F3C] text-white' : 'bg-[#1F1F1F] text-[#8A8A8A] hover:text-white hover:bg-[#2A2A2A] border border-[#333333]'}`}
              >{size}</button>
            ))}
          </div>
        </div>

        {/* ─── Editor: Toggles ─── */}
        <div className="space-y-3 pt-2 border-t border-[rgba(250,249,245,0.07)]">
          {([
            ['Word Wrap', 'wordWrap', editorPreferences.wordWrap],
            ['Minimap', 'minimapEnabled', editorPreferences.minimapEnabled],
            ['Line Numbers', 'lineNumbersEnabled', editorPreferences.lineNumbersEnabled],
          ] as const).map(([label, key, val]) => (
            <div key={key} className="flex items-center justify-between">
              <span className="text-xs text-white">{label}</span>
              <button role="switch" aria-checked={val}
                onClick={() => setEditorPreferences({ [key]: !val } as any)}
                className={`relative w-9 h-5 rounded-full transition-all ${val ? 'bg-[#C15F3C]' : 'bg-[#333333]'}`}
              >
                <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${val ? 'translate-x-4' : 'translate-x-0'}`} />
              </button>
            </div>
          ))}
        </div>

        {/* ─── TypeScript / JSX Flags ─── */}
        <div className="pt-2 border-t border-[rgba(250,249,245,0.07)]">
          <h3 className="text-xs font-semibold text-white mb-3">TypeScript Compiler</h3>
          {error && !tsconfig ? (
            <p className="text-[10px] text-[#888]">{error}</p>
          ) : (
            <div className="space-y-3">
              {/* JSX */}
              <div>
                <label className="text-xs text-white block mb-1">JSX</label>
                <select value={String(co.jsx ?? 'react-jsx')} onChange={(e) => updateOption('jsx', e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#1F1F1F] border border-[#333333] rounded-lg text-white text-xs focus:outline-none focus:border-[#C15F3C] appearance-none cursor-pointer"
                >
                  <option value="react-jsx">react-jsx (default)</option>
                  <option value="react-jsxdev">react-jsxdev</option>
                  <option value="preserve">preserve</option>
                  <option value="react">react</option>
                </select>
              </div>

              {/* Strict */}
              <div className="flex items-center justify-between">
                <span className="text-xs text-white">Strict</span>
                <button role="switch" aria-checked={!!co.strict}
                  onClick={() => updateOption('strict', !co.strict)}
                  className={`relative w-9 h-5 rounded-full transition-all ${co.strict ? 'bg-[#C15F3C]' : 'bg-[#333333]'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${co.strict ? 'translate-x-4' : 'translate-x-0'}`} />
                </button>
              </div>

              {/* allowJs */}
              <div className="flex items-center justify-between">
                <span className="text-xs text-white">allowJs</span>
                <span className="text-[10px] text-[#6B6B6B] font-mono bg-[#1F1F1F] px-2 py-0.5 rounded">{String(co.allowJs ?? true)}</span>
              </div>

              {/* Target */}
              <div>
                <label className="text-xs text-white block mb-1">Target</label>
                <select value={String(co.target ?? 'ES2020')} onChange={(e) => updateOption('target', e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#1F1F1F] border border-[#333333] rounded-lg text-white text-xs focus:outline-none focus:border-[#C15F3C] appearance-none cursor-pointer"
                >
                  {['ES2015', 'ES2016', 'ES2017', 'ES2018', 'ES2019', 'ES2020', 'ES2021', 'ES2022', 'ESNext'].map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>

              {/* Module */}
              <div>
                <label className="text-xs text-white block mb-1">Module</label>
                <select value={String(co.module ?? 'ESNext')} onChange={(e) => updateOption('module', e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#1F1F1F] border border-[#333333] rounded-lg text-white text-xs focus:outline-none focus:border-[#C15F3C] appearance-none cursor-pointer"
                >
                  {['ESNext', 'ES2022', 'ES2020', 'ES2015', 'commonjs', 'node16', 'nodenext'].map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>

              {/* moduleResolution */}
              <div>
                <label className="text-xs text-white block mb-1">Module Resolution</label>
                <select value={String(co.moduleResolution ?? 'bundler')} onChange={(e) => updateOption('moduleResolution', e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#1F1F1F] border border-[#333333] rounded-lg text-white text-xs focus:outline-none focus:border-[#C15F3C] appearance-none cursor-pointer"
                >
                  {['bundler', 'node', 'node16', 'nodenext', 'classic'].map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>

              {saving && <p className="text-[10px] text-[#6B6B6B] animate-pulse">Saving...</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

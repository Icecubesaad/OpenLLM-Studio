import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface PublishedModel {
  id: string;
  name: string;
  path: string;
  published_at: string;
}

export function TeamModels() {
  const [models, setModels] = useState<PublishedModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [showPublish, setShowPublish] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPath, setNewPath] = useState('');

  const load = async () => {
    setLoading(true);
    try { setModels(await invoke<PublishedModel[]>('list_published_models')); }
    catch { /* empty */ } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const handlePublish = async () => {
    if (!newName.trim() || !newPath.trim()) return;
    try {
      await invoke('publish_model_to_registry', { name: newName.trim(), path: newPath.trim() });
      setNewName(''); setNewPath(''); setShowPublish(false);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleUnpublish = async (id: string) => {
    try { await invoke('unpublish_model', { modelId: id }); await load(); }
    catch (e) { console.error(e); }
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Shared Model Registry</h2>
          <p className="text-sm text-[#8d9cac] mt-1">Publish models from this machine so the team can use them over LAN.</p>
        </div>
        <button onClick={() => setShowPublish(true)} className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
          Publish Model
        </button>
      </div>

      {showPublish && (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Model Name</label>
              <input type="text" value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Llama 3.1 8B Q4"
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Model File Path</label>
              <input type="text" value={newPath} onChange={e => setNewPath(e.target.value)} placeholder="models/llama-8b-q4.gguf"
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors" />
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={handlePublish} disabled={!newName.trim() || !newPath.trim()}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Publish</button>
            <button onClick={() => setShowPublish(false)} className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">Loading...</p></div>
        ) : models.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">No models published yet.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Model</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">File Path</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Published</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.05)]">
              {models.map(m => (
                <tr key={m.id} className="hover:bg-[rgba(214,228,243,0.03)] transition-colors">
                  <td className="px-5 py-3"><p className="text-sm text-[#d6dfe9]">{m.name}</p></td>
                  <td className="px-5 py-3"><code className="text-[11px] text-[#8d9cac] font-mono">{m.path}</code></td>
                  <td className="px-5 py-3"><span className="text-xs text-[#627181]">{m.published_at.slice(0, 10)}</span></td>
                  <td className="px-5 py-3 text-right">
                    <button onClick={() => handleUnpublish(m.id)} className="text-[11px] text-red-400/60 hover:text-red-400 transition-colors">Unpublish</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

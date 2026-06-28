import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface PromptEntry {
  id: number;
  name: string;
  content: string;
  category: string;
  version: number;
  updated_at: string;
}

export function TeamPrompts() {
  const [prompts, setPrompts] = useState<PromptEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newContent, setNewContent] = useState('');

  const load = async () => {
    setLoading(true);
    try { setPrompts(await invoke<PromptEntry[]>('list_prompts')); }
    catch { /* empty */ } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const handleCreate = async () => {
    if (!newName.trim() || !newContent.trim()) return;
    try {
      await invoke('create_prompt', { name: newName.trim(), content: newContent.trim(), category: null });
      setNewName(''); setNewContent(''); setShowCreate(false);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleDelete = async (id: number) => {
    try { await invoke('delete_prompt', { promptId: id }); await load(); }
    catch (e) { console.error(e); }
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Shared Prompt Library</h2>
          <p className="text-sm text-[#a09d96] mt-1">System prompts and agent configs shared across the team.</p>
        </div>
        <button onClick={() => setShowCreate(true)} className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
          New Prompt
        </button>
      </div>

      {showCreate && (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
          <input type="text" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Prompt name"
            className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors" />
          <textarea value={newContent} onChange={e => setNewContent(e.target.value)} placeholder="Paste or write the system prompt content..." rows={5}
            className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors resize-none font-mono" />
          <div className="flex gap-2">
            <button onClick={handleCreate} disabled={!newName.trim() || !newContent.trim()}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Create</button>
            <button onClick={() => setShowCreate(false)} className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-8 text-center">
          <p className="text-sm text-[#6c6a64]">Loading...</p>
        </div>
      ) : prompts.length === 0 && !showCreate ? (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-8 text-center">
          <p className="text-sm text-[#6c6a64]">No prompts yet. Create one to share with the team.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {prompts.map(p => (
            <div key={p.id} className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] overflow-hidden">
              <div className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="text-sm font-medium text-[#e8e4dc]">{p.name}</h3>
                      <span className="text-[10px] text-[#6c6a64] font-mono">v{p.version}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-800/30 text-gray-400 border border-gray-700/30">{p.category}</span>
                    </div>
                    <pre className="text-[11px] text-[#a09d96] font-mono whitespace-pre-wrap line-clamp-3 mt-2">{p.content}</pre>
                    <p className="text-[10px] text-[#6c6a64] mt-2">Updated {p.updated_at.slice(0, 10)}</p>
                  </div>
                  <button onClick={() => handleDelete(p.id)} className="text-[11px] text-red-400/60 hover:text-red-400 transition-colors flex-shrink-0">Delete</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

import { useState, useEffect } from 'react';
import {
  listPrompts,
  createPrompt,
  deletePrompt,
  updatePrompt,
  getPromptVersions,
  rollbackPrompt,
  type PromptEntry,
  type PromptVersionEntry,
} from '../../lib/tauri';

export function TeamPrompts() {
  const [prompts, setPrompts] = useState<PromptEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [editing, setEditing] = useState<PromptEntry | null>(null);
  const [editName, setEditName] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [historyPrompt, setHistoryPrompt] = useState<PromptEntry | null>(null);
  const [versions, setVersions] = useState<PromptVersionEntry[]>([]);

  const load = async () => {
    setLoading(true);
    try { setPrompts(await listPrompts()); }
    catch { /* empty */ } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const handleCreate = async () => {
    if (!newName.trim() || !newContent.trim()) return;
    try {
      await createPrompt(newName.trim(), newContent.trim(), newCategory.trim() || null);
      setNewName(''); setNewContent(''); setNewCategory(''); setShowCreate(false);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('Delete this prompt?')) return;
    try { await deletePrompt(id); await load(); }
    catch (e) { console.error(e); }
  };

  const startEdit = (p: PromptEntry) => {
    setEditing(p);
    setEditName(p.name);
    setEditContent(p.content);
    setEditCategory(p.category);
  };

  const handleUpdate = async () => {
    if (!editing) return;
    try {
      await updatePrompt(
        editing.id,
        editName.trim() || undefined,
        editContent.trim() || undefined,
        editCategory.trim() || undefined
      );
      setEditing(null);
      await load();
    } catch (e) { console.error(e); }
  };

  const loadHistory = async (p: PromptEntry) => {
    setHistoryPrompt(p);
    try {
      setVersions(await getPromptVersions(p.id));
    } catch (e) { console.error(e); setVersions([]); }
  };

  const handleRollback = async (version: number) => {
    if (!historyPrompt) return;
    try {
      await rollbackPrompt(historyPrompt.id, version);
      setHistoryPrompt(null);
      setVersions([]);
      await load();
    } catch (e) { console.error(e); }
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Shared Prompt Library</h2>
          <p className="text-sm text-[#8d9cac] mt-1">System prompts and agent configs shared across the team.</p>
        </div>
        <button onClick={() => setShowCreate(true)} className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
          New Prompt
        </button>
      </div>

      {showCreate && (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
          <input type="text" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Prompt name"
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors" />
          <input type="text" value={newCategory} onChange={e => setNewCategory(e.target.value)} placeholder="Category (default: system_prompt)"
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors" />
          <textarea value={newContent} onChange={e => setNewContent(e.target.value)} placeholder="Paste or write the system prompt content..." rows={5}
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors resize-none font-mono" />
          <div className="flex gap-2">
            <button onClick={handleCreate} disabled={!newName.trim() || !newContent.trim()}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Create</button>
            <button onClick={() => { setShowCreate(false); setNewName(''); setNewContent(''); setNewCategory(''); }}
              className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      {editing && (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
          <h3 className="text-base font-medium text-[#eef3f8]">Edit Prompt</h3>
          <input type="text" value={editName} onChange={e => setEditName(e.target.value)} placeholder="Prompt name"
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors" />
          <input type="text" value={editCategory} onChange={e => setEditCategory(e.target.value)} placeholder="Category"
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors" />
          <textarea value={editContent} onChange={e => setEditContent(e.target.value)} placeholder="Prompt content..." rows={5}
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors resize-none font-mono" />
          <div className="flex gap-2">
            <button onClick={handleUpdate} disabled={!editName.trim() || !editContent.trim()}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Save</button>
            <button onClick={() => setEditing(null)}
              className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      {historyPrompt && (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-medium text-[#eef3f8]">Version History — {historyPrompt.name}</h3>
            <button onClick={() => setHistoryPrompt(null)} className="text-[11px] text-[#627181] hover:text-[#8d9cac]">Close</button>
          </div>
          {versions.length === 0 ? (
            <p className="text-sm text-[#627181]">No previous versions.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {versions.map(v => (
                <div key={v.id} className="flex items-center justify-between gap-3 bg-[#1c2733] rounded-lg border border-[rgba(214,228,243,0.07)] p-3">
                  <div>
                    <p className="text-xs text-[#d6dfe9]">v{v.version} · {v.name}</p>
                    <p className="text-[10px] text-[#627181]">{v.savedAt.slice(0, 10)}</p>
                  </div>
                  <button onClick={() => handleRollback(v.version)}
                    className="px-3 py-1.5 text-[11px] font-medium text-amber-400/80 hover:text-amber-400 bg-amber-900/10 border border-amber-800/30 rounded-lg transition-colors">Rollback</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-8 text-center">
          <p className="text-sm text-[#627181]">Loading...</p>
        </div>
      ) : prompts.length === 0 && !showCreate ? (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-8 text-center">
          <p className="text-sm text-[#627181]">No prompts yet. Create one to share with the team.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {prompts.map(p => (
            <div key={p.id} className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] overflow-hidden">
              <div className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="text-sm font-medium text-[#d6dfe9]">{p.name}</h3>
                      <span className="text-[10px] text-[#627181] font-mono">v{p.version}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-800/30 text-gray-400 border border-gray-700/30">{p.category}</span>
                    </div>
                    <pre className="text-[11px] text-[#8d9cac] font-mono whitespace-pre-wrap line-clamp-3 mt-2">{p.content}</pre>
                    <p className="text-[10px] text-[#627181] mt-2">Updated {p.updatedAt.slice(0, 10)}</p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button onClick={() => startEdit(p)} className="text-[11px] text-amber-400/60 hover:text-amber-400 transition-colors">Edit</button>
                    <button onClick={() => loadHistory(p)} className="text-[11px] text-blue-400/60 hover:text-blue-400 transition-colors">History</button>
                    <button onClick={() => handleDelete(p.id)} className="text-[11px] text-red-400/60 hover:text-red-400 transition-colors">Delete</button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

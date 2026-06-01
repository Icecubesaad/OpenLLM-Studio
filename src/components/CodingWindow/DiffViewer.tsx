import { useRef, useCallback } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { getLanguageFromPath } from '../../lib/coding/types';
import type { PendingEdit } from '../../lib/coding/types';
import { normalizeLineEndings } from '../../lib/coding/diffStats';

interface DiffViewerProps {
  edit: PendingEdit;
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
}

export function DiffViewer({ edit, onAccept, onReject }: DiffViewerProps) {
  const editorRef = useRef<editor.IStandaloneDiffEditor | null>(null);

  const handleMount = useCallback((diffEditorInstance: editor.IStandaloneDiffEditor, monacoInstance: any) => {
    editorRef.current = diffEditorInstance;

    monacoInstance.editor.defineTheme('openllm-diff-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [],
      colors: {
        'editor.background': '#0A0A0A',
        'editor.foreground': '#D4D4D4',
        'editor.lineHighlightBackground': '#1C1C1C',
        'editorLineNumber.foreground': '#858585',
      },
    });

    monacoInstance.editor.setTheme('openllm-diff-dark');

    diffEditorInstance.updateOptions({
      readOnly: true,
      fontSize: 13,
      fontFamily: "'Cascadia Code', 'Fira Code', monospace",
      scrollBeyondLastLine: false,
      renderSideBySide: true,
      automaticLayout: true,
    });
  }, []);

  const language = getLanguageFromPath(edit.path);
  const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
  const original = normalizeLineEndings(edit.original);
  const proposed = normalizeLineEndings(edit.proposed);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 bg-[#111111] border-b border-[#2A2A2A]">
        <div className="flex items-center gap-2">
          <span className="text-[#C15F3C] text-xs font-medium">PENDING EDIT</span>
          <span className="text-white text-sm truncate" title={edit.path}>
            {fileName}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => onReject(edit.id)}
            className="click-scale px-3 py-1.5 text-xs font-medium bg-[#2A2A2A] hover:bg-[#3A3A3A] text-[#B1ADA1] hover:text-white rounded-lg transition-all flex items-center gap-1"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
            Reject
          </button>
          <button
            onClick={() => onAccept(edit.id)}
            className="click-scale px-3 py-1.5 text-xs font-medium bg-[#5a9a6e] hover:bg-[#4a8a5e] text-white rounded-lg transition-all flex items-center gap-1"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            Accept
          </button>
        </div>
      </div>

      {/* Description */}
      {edit.description && (
        <div className="px-4 py-2 bg-[#0F0F0F] border-b border-[#2A2A2A]">
          <p className="text-[#B1ADA1] text-xs">{edit.description}</p>
        </div>
      )}

      {/* Diff Editor */}
      <div className="flex-1">
        <DiffEditor
          height="100%"
          language={language}
          original={original}
          modified={proposed}
          onMount={handleMount}
          loading={
            <div className="flex items-center justify-center h-full bg-[#0A0A0A]">
              <p className="text-[#B1ADA1] text-sm">Loading diff...</p>
            </div>
          }
        />
      </div>
    </div>
  );
}

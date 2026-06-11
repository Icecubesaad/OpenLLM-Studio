import { useRef, useCallback, useEffect } from 'react';
import Editor from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { getLanguageFromPath } from '../../lib/coding/types';
import { OPENLLM_DARK_THEME } from '../../lib/monaco-setup';
import { useAppStore } from '../../store/appStore';

interface CodeEditorProps {
  content: string;
  path: string;
  readOnly?: boolean;
  wordWrap?: boolean;
  onChange?: (value: string) => void;
  /** A4: emitted when the user changes selection — empty string when nothing selected. */
  onSelectionChange?: (text: string) => void;
}

// Inject once: Monaco italic style
(function injectMonacoItalic() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('monaco-italic-style')) return;
  const style = document.createElement('style');
  style.id = 'monaco-italic-style';
  style.textContent = '.monaco-editor .view-lines { font-style: italic !important; }';
  document.head.appendChild(style);
})();

export function CodeEditor({ content, path, readOnly = false, wordWrap = false, onChange, onSelectionChange }: CodeEditorProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const editorPreferences = useAppStore((s) => s.editorPreferences);
  const shouldWrap = wordWrap || editorPreferences.wordWrap;

  const handleMount = useCallback((editorInstance: editor.IStandaloneCodeEditor, monacoInstance: any) => {
    editorRef.current = editorInstance;

    // A4: stream the current selection text to the parent so the agent
    // can auto-attach it as context.
    if (onSelectionChange) {
      editorInstance.onDidChangeCursorSelection(() => {
        const sel = editorInstance.getSelection();
        if (!sel || sel.isEmpty()) {
          onSelectionChange('');
          return;
        }
        const text = editorInstance.getModel()?.getValueInRange(sel) || '';
        onSelectionChange(text);
      });
    }

    // Theme is registered once in src/lib/monaco-setup.ts; just activate it.
    monacoInstance.editor.setTheme(OPENLLM_DARK_THEME);

    // Set editor options — from user preferences or defaults
    editorInstance.updateOptions({
      fontSize: editorPreferences.fontSize,
      fontFamily: editorPreferences.fontFamily,
      minimap: { enabled: editorPreferences.minimapEnabled, scale: 0.5, renderCharacters: false },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'expand',
      cursorWidth: 2,
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'all',
      padding: { top: 8 },
      lineNumbers: editorPreferences.lineNumbersEnabled ? 'on' : 'off',
      glyphMargin: false,
      folding: true,
      tabSize: editorPreferences.tabSize,
      bracketPairColorization: { enabled: true },
      automaticLayout: true,
      readOnly,
      wordWrap: shouldWrap ? 'on' : 'off',
    });
  }, [readOnly, onSelectionChange, editorPreferences, shouldWrap]);

  // Dynamically toggle word wrap when the prop or preference changes
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({ wordWrap: shouldWrap ? 'on' : 'off' });
    }
  }, [shouldWrap]);

  // Sync other preference changes that happen after mount
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({
        fontSize: editorPreferences.fontSize,
        fontFamily: editorPreferences.fontFamily,
        minimap: { enabled: editorPreferences.minimapEnabled, scale: 0.5, renderCharacters: false },
        lineNumbers: editorPreferences.lineNumbersEnabled ? 'on' : 'off',
        tabSize: editorPreferences.tabSize,
      });
    }
  }, [editorPreferences.fontSize, editorPreferences.fontFamily, editorPreferences.minimapEnabled, editorPreferences.lineNumbersEnabled, editorPreferences.tabSize]);

  const handleChange = useCallback(
    (value: string | undefined) => {
      if (onChange && value !== undefined) {
        onChange(value);
      }
    },
    [onChange]
  );

  const language = getLanguageFromPath(path);

  if (!path) {
    return (
      <div className="flex items-center justify-center h-full bg-[#1a1a18] bg-[linear-gradient(90deg,rgba(255,255,255,0.025)_1px,transparent_1px),linear-gradient(rgba(255,255,255,0.025)_1px,transparent_1px)] bg-[size:28px_28px]">
        <div className="text-center max-w-sm px-6">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#C15F3C] flex items-center justify-center shadow-[0_16px_40px_rgba(193,95,60,0.24)]">
            <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
            </svg>
          </div>
          <h3 className="text-lg font-semibold text-white mb-1">Ready for files</h3>
          <p className="text-[#B1ADA1] text-sm leading-relaxed">Ask the agent to build something, or select a file from the explorer to edit it here.</p>
        </div>
      </div>
    );
  }

  return (
    <Editor
      height="100%"
      language={language}
      value={content}
      onChange={handleChange}
      onMount={handleMount}
      loading={
        <div className="flex flex-col h-full bg-[#0A0A0A] p-4 gap-3">
          <div className="flex gap-2">
            <div className="w-8 h-4 rounded shimmer" />
            <div className="w-12 h-4 rounded shimmer" />
            <div className="w-10 h-4 rounded shimmer" />
          </div>
          <div className="flex-1 flex flex-col gap-2">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="flex gap-4 items-center">
                <div className="w-8 h-3 rounded shimmer shrink-0" />
                <div className={`h-3 rounded shimmer ${i % 3 === 0 ? 'w-3/4' : i % 3 === 1 ? 'w-1/2' : 'w-2/3'}`} />
              </div>
            ))}
          </div>
        </div>
      }
      options={{
        readOnly,
      }}
      path={path}
    />
  );
}

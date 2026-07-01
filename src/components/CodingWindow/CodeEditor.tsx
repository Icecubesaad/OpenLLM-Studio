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
  zoom?: number;
  onChange?: (value: string) => void;
  /** A4: emitted when the user changes selection — empty string when nothing selected. */
  onSelectionChange?: (text: string) => void;
}

export function CodeEditor({ content, path, readOnly = false, wordWrap = false, zoom = 0, onChange, onSelectionChange }: CodeEditorProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const viewStatesRef = useRef<Record<string, editor.ICodeEditorViewState | null>>({});
  const editorPreferences = useAppStore((s) => s.editorPreferences);
  const shouldWrap = wordWrap || editorPreferences.wordWrap;

  const handleMount = useCallback((editorInstance: editor.IStandaloneCodeEditor, monacoInstance: any) => {
    editorRef.current = editorInstance;

    // Restore cursor/scroll position for this file if we have one saved.
    const saved = viewStatesRef.current[path];
    if (saved) {
      editorInstance.restoreViewState(saved);
    }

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

    // Cursor / editor options tuned for a smooth, Cursor-like feel.
    const zoomFactor = Math.pow(1.1, zoom);
    editorInstance.updateOptions({
      fontSize: Math.round(editorPreferences.fontSize * zoomFactor * 10) / 10,
      fontFamily: editorPreferences.fontFamily,
      fontLigatures: true,
      lineHeight: 1.6,
      letterSpacing: 0.3,
      minimap: { enabled: editorPreferences.minimapEnabled, scale: 0.5, renderCharacters: false, showSlider: 'always' },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorStyle: 'line',
      cursorWidth: 2,
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'line',
      renderWhitespace: 'selection',
      padding: { top: 12, bottom: 12 },
      lineNumbers: editorPreferences.lineNumbersEnabled ? 'on' : 'off',
      glyphMargin: false,
      folding: true,
      tabSize: editorPreferences.tabSize,
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: true, indentation: true },
      automaticLayout: true,
      readOnly,
      wordWrap: shouldWrap ? 'on' : 'off',
      quickSuggestions: true,
      suggestOnTriggerCharacters: true,
      acceptSuggestionOnEnter: 'on',
      hover: { enabled: true, delay: 300 },
      formatOnType: true,
      formatOnPaste: true,
      renderValidationDecorations: 'on',
    });
  }, [path, readOnly, onSelectionChange, editorPreferences, shouldWrap]);

  // Save view state when switching files so cursor/scroll position is preserved.
  useEffect(() => {
    return () => {
      if (editorRef.current) {
        viewStatesRef.current[path] = editorRef.current.saveViewState();
      }
    };
  }, [path]);

  // Dynamically toggle word wrap when the prop or preference changes
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({ wordWrap: shouldWrap ? 'on' : 'off' });
    }
  }, [shouldWrap]);

  // Sync zoom changes that happen after mount
  useEffect(() => {
    if (editorRef.current) {
      const zoomFactor = Math.pow(1.1, zoom);
      editorRef.current.updateOptions({
        fontSize: Math.round(editorPreferences.fontSize * zoomFactor * 10) / 10,
      });
    }
  }, [zoom, editorPreferences.fontSize]);

  // Sync other preference changes that happen after mount
  useEffect(() => {
    if (editorRef.current) {
      const zoomFactor = Math.pow(1.1, zoom);
      editorRef.current.updateOptions({
        fontSize: Math.round(editorPreferences.fontSize * zoomFactor * 10) / 10,
        fontFamily: editorPreferences.fontFamily,
        minimap: { enabled: editorPreferences.minimapEnabled, scale: 0.5, renderCharacters: false, showSlider: 'always' },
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
      <div className="flex items-center justify-center h-full bg-[#0A0A0A] bg-[linear-gradient(90deg,rgba(255,255,255,0.02)_1px,transparent_1px),linear-gradient(rgba(255,255,255,0.02)_1px,transparent_1px)] bg-[size:28px_28px]">
        <div className="text-center max-w-sm px-6">
          <img src="/animation-logo.gif" alt="" className="w-20 h-20 mx-auto mb-4 object-contain" />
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

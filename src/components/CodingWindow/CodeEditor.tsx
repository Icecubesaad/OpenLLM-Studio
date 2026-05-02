import { useRef, useCallback, useEffect } from 'react';
import Editor, { OnMount } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { getLanguageFromPath } from '../../lib/coding/types';

interface CodeEditorProps {
  content: string;
  path: string;
  readOnly?: boolean;
  wordWrap?: boolean;
  onChange?: (value: string) => void;
}

export function CodeEditor({ content, path, readOnly = false, wordWrap = false, onChange }: CodeEditorProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);

  const handleMount: OnMount = useCallback((editor, monaco) => {
    editorRef.current = editor;

    // Configure dark theme to match app
    monaco.editor.defineTheme('openllm-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '6A9955' },
        { token: 'keyword', foreground: 'C586C0' },
        { token: 'string', foreground: 'CE9178' },
        { token: 'number', foreground: 'B5CEA8' },
        { token: 'type', foreground: '4EC9B0' },
        { token: 'function', foreground: 'DCDCAA' },
        { token: 'variable', foreground: '9CDCFE' },
      ],
      colors: {
        'editor.background': '#0A0A0A',
        'editor.foreground': '#D4D4D4',
        'editor.lineHighlightBackground': '#1C1C1C',
        'editor.selectionBackground': '#264F78',
        'editorLineNumber.foreground': '#858585',
        'editorLineNumber.activeForeground': '#C6C6C6',
        'editor.inactiveSelectionBackground': '#3A3D41',
        'editorIndentGuide.background': '#404040',
        'editorIndentGuide.activeBackground': '#707070',
        'editorBracketMatch.background': '#0064001A',
        'editorBracketMatch.border': '#888888',
        'scrollbar.shadow': '#000000',
        'scrollbarSlider.background': '#79797966',
        'scrollbarSlider.hoverBackground': '#646464B3',
        'scrollbarSlider.activeBackground': '#BFBFBF66',
      },
    });

    monaco.editor.setTheme('openllm-dark');

    // Set editor options
    editor.updateOptions({
      fontSize: 13,
      fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Consolas', monospace",
      fontLigatures: true,
      minimap: { enabled: true, scale: 1 },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'all',
      padding: { top: 8 },
      lineNumbers: 'on',
      glyphMargin: false,
      folding: true,
      bracketPairColorization: { enabled: true },
      automaticLayout: true,
      readOnly,
      wordWrap: wordWrap ? 'on' : 'off',
    });
  }, [readOnly, wordWrap]);

  // Dynamically toggle word wrap when the prop changes
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({ wordWrap: wordWrap ? 'on' : 'off' });
    }
  }, [wordWrap]);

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
      <div className="flex items-center justify-center h-full bg-[#070707] bg-[linear-gradient(90deg,rgba(255,255,255,0.025)_1px,transparent_1px),linear-gradient(rgba(255,255,255,0.025)_1px,transparent_1px)] bg-[size:28px_28px]">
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
        <div className="flex items-center justify-center h-full bg-[#0A0A0A]">
          <p className="text-[#B1ADA1] text-sm">Loading editor...</p>
        </div>
      }
      options={{
        readOnly,
      }}
      path={path}
    />
  );
}

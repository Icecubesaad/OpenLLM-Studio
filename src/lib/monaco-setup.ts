import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';

import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

(window as unknown as Record<string, unknown>).MonacoEnvironment = {
  getWorker(_moduleId: string, label: string) {
    switch (label) {
      case 'json':
        return new JsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new CssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new HtmlWorker();
      case 'typescript':
      case 'javascript':
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  }
};

loader.config({ monaco });

export const OPENLLM_DARK_THEME = 'openllm-dark';
export const OPENLLM_DIFF_DARK_THEME = 'openllm-diff-dark';

export function registerOpenLlmThemes(target: typeof monaco) {
  // Shared vibrant syntax rules — VS Code Dark+ inspired, tuned for the
  // OpenLLM dark background (#0A0A0A) and orange accent (#C15F3C).
  const rules: monaco.editor.ITokenThemeRule[] = [
    { token: '', foreground: 'D4D4D4' },
    { token: 'comment', foreground: '6A9955', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'C586C0' },
    { token: 'keyword.control', foreground: 'C586C0' },
    { token: 'keyword.json', foreground: 'C586C0' },
    { token: 'string', foreground: 'CE9178' },
    { token: 'string.quoted', foreground: 'CE9178' },
    { token: 'string.template', foreground: 'CE9178' },
    { token: 'string.json', foreground: 'CE9178' },
    { token: 'number', foreground: 'B5CEA8' },
    { token: 'regexp', foreground: 'D16969' },
    { token: 'type', foreground: '4EC9B0' },
    { token: 'type.identifier', foreground: '4EC9B0' },
    { token: 'constant', foreground: '4FC1FF' },
    { token: 'constant.numeric', foreground: 'B5CEA8' },
    { token: 'constant.language', foreground: '569CD6' },
    { token: 'variable', foreground: '9CDCFE' },
    { token: 'variable.parameter', foreground: '9CDCFE' },
    { token: 'variable.readonly', foreground: '4FC1FF' },
    { token: 'variable.predefined', foreground: '4FC1FF' },
    { token: 'function', foreground: 'DCDCAA' },
    { token: 'identifier', foreground: '9CDCFE' },
    { token: 'tag', foreground: '569CD6' },
    { token: 'delimiter', foreground: '808080' },
    { token: 'delimiter.bracket', foreground: 'FFD700' },
    { token: 'delimiter.parenthesis', foreground: 'FFD700' },
    { token: 'attribute.name', foreground: '9CDCFE' },
    { token: 'attribute.value', foreground: 'CE9178' },
    { token: 'metatag', foreground: '569CD6' },
    { token: 'metatag.content', foreground: 'CE9178' },
    { token: 'json.key', foreground: '9CDCFE' },
    { token: 'json.string', foreground: 'CE9178' },
    { token: 'json.number', foreground: 'B5CEA8' },
    { token: 'css.property', foreground: '9CDCFE' },
    { token: 'css.propertyName', foreground: '9CDCFE' },
    { token: 'css.value', foreground: 'CE9178' },
    { token: 'css.selector', foreground: 'D7BA7D' },
    { token: 'css.comment', foreground: '6A9955', fontStyle: 'italic' },
    { token: 'css.punctuation', foreground: '808080' },
    { token: 'html.tag', foreground: '569CD6' },
    { token: 'html.attribute.name', foreground: '9CDCFE' },
    { token: 'html.attribute.value', foreground: 'CE9178' },
  ];

  const baseColors: monaco.editor.IColors = {
    'editor.background': '#0A0A0A',
    'editor.foreground': '#D4D4D4',
    'editor.lineHighlightBackground': '#1A1A1A',
    'editor.lineHighlightBorder': '#1A1A1A',
    'editorLineNumber.foreground': '#555555',
    'editorLineNumber.activeForeground': '#AAAAAA',
    'editorIndentGuide.background': '#2A2A2A',
    'editorIndentGuide.activeBackground': '#555555',
    'editorCursor.foreground': '#C15F3C',
    'editor.selectionBackground': '#264F78',
    'editor.inactiveSelectionBackground': '#3A3D41',
    'editor.wordHighlightBackground': '#575757',
    'editor.wordHighlightStrongBackground': '#004972',
    'editor.findMatchBackground': '#515C6A',
    'editor.findMatchHighlightBackground': '#EA5C0055',
    'editorBracketMatch.background': '#2A2D2E',
    'editorBracketMatch.border': '#C15F3C',
  };

  target.editor.defineTheme(OPENLLM_DARK_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules,
    colors: baseColors,
  });

  target.editor.defineTheme(OPENLLM_DIFF_DARK_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules,
    colors: {
      ...baseColors,
      'editor.lineHighlightBackground': '#1C1C1C',
      'editorLineNumber.foreground': '#858585',
    },
  });
}

registerOpenLlmThemes(monaco);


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
  // Warm orange/amber theme — matches the file-exporer background (#1a1a18).
  // No white or blue tokens — everything in the orange/amber/gray spectrum.
  const rules: monaco.editor.ITokenThemeRule[] = [
    { token: '', foreground: 'd4c8b0' },
    { token: 'comment', foreground: '6B6B6B', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'E07850' },
    { token: 'keyword.control', foreground: 'E07850' },
    { token: 'keyword.json', foreground: 'E07850' },
    { token: 'string', foreground: 'F0C060' },
    { token: 'string.quoted', foreground: 'F0C060' },
    { token: 'string.template', foreground: 'F0C060' },
    { token: 'string.json', foreground: 'F0C060' },
    { token: 'number', foreground: 'D4A574' },
    { token: 'regexp', foreground: 'E07850' },
    { token: 'type', foreground: 'FF9A5C' },
    { token: 'type.identifier', foreground: 'FF9A5C' },
    { token: 'constant', foreground: 'FFB366' },
    { token: 'constant.numeric', foreground: 'D4A574' },
    { token: 'constant.language', foreground: 'FF9A5C' },
    { token: 'variable', foreground: 'd4c8b0' },
    { token: 'variable.parameter', foreground: 'd4c8b0' },
    { token: 'variable.readonly', foreground: 'FFB366' },
    { token: 'variable.predefined', foreground: 'FFB366' },
    { token: 'function', foreground: 'FF8C42' },
    { token: 'identifier', foreground: 'd4c8b0' },
    { token: 'tag', foreground: 'E07850' },
    { token: 'delimiter', foreground: '888888' },
    { token: 'delimiter.bracket', foreground: 'FFA64D' },
    { token: 'delimiter.parenthesis', foreground: 'FFA64D' },
    { token: 'attribute.name', foreground: 'd4c8b0' },
    { token: 'attribute.value', foreground: 'F0C060' },
    { token: 'metatag', foreground: 'E07850' },
    { token: 'metatag.content', foreground: 'F0C060' },
    { token: 'json.key', foreground: 'd4c8b0' },
    { token: 'json.string', foreground: 'F0C060' },
    { token: 'json.number', foreground: 'D4A574' },
    { token: 'css.property', foreground: 'd4c8b0' },
    { token: 'css.propertyName', foreground: 'd4c8b0' },
    { token: 'css.value', foreground: 'F0C060' },
    { token: 'css.selector', foreground: 'E07850' },
    { token: 'css.comment', foreground: '6B6B6B', fontStyle: 'italic' },
    { token: 'css.punctuation', foreground: '888888' },
    { token: 'html.tag', foreground: 'E07850' },
    { token: 'html.attribute.name', foreground: 'd4c8b0' },
    { token: 'html.attribute.value', foreground: 'F0C060' },
  ];

  const baseColors: monaco.editor.IColors = {
    'editor.background': '#1a1a18',
    'editor.foreground': '#d4c8b0',
    'editor.lineHighlightBackground': '#222220',
    'editor.lineHighlightBorder': '#222220',
    'editorLineNumber.foreground': '#555555',
    'editorLineNumber.activeForeground': '#AAAAAA',
    'editorIndentGuide.background': '#2A2A28',
    'editorIndentGuide.activeBackground': '#555555',
    'editorCursor.foreground': '#C15F3C',
    'editor.selectionBackground': '#C15F3C40',
    'editor.inactiveSelectionBackground': '#3A3A38',
    'editor.wordHighlightBackground': '#4A4A48',
    'editor.wordHighlightStrongBackground': '#C15F3C30',
    'editor.findMatchBackground': '#C15F3C50',
    'editor.findMatchHighlightBackground': '#C15F3C25',
    'editorBracketMatch.background': '#2A2A28',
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

// ─── TypeScript/JSX compiler options ───
// Monaco's TS worker defaults to jsx: "preserve" which flags JSX as errors in
// .tsx files. Match the project's tsconfig.json so Monaco understands JSX.
monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
  target: monaco.languages.typescript.ScriptTarget.ES2020,
  module: monaco.languages.typescript.ModuleKind.ESNext,
  moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
  jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
  jsxImportSource: 'react',
  strict: true,
  allowJs: true,
  esModuleInterop: true,
  resolveJsonModule: true,
  isolatedModules: true,
  noEmit: true,
  allowSyntheticDefaultImports: true,
  skipLibCheck: true,
});

monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
  target: monaco.languages.typescript.ScriptTarget.ES2020,
  module: monaco.languages.typescript.ModuleKind.ESNext,
  moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
  jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
  jsxImportSource: 'react',
  strict: true,
  esModuleInterop: true,
  resolveJsonModule: true,
  isolatedModules: true,
  noEmit: true,
  allowSyntheticDefaultImports: true,
  skipLibCheck: true,
});

// Add React type declarations so JSX is recognized across all TSX/JSX files
monaco.languages.typescript.typescriptDefaults.setExtraLibs([
  {
    content: [
      'declare module "react" {',
      '  export = React;',
      '  export as namespace React;',
      '  namespace JSX {',
      '    interface IntrinsicElements {',
      '      [elemName: string]: any;',
      '    }',
      '  }',
      '}',
      'declare namespace JSX {',
      '  interface Element {}',
      '  interface IntrinsicElements {',
      '    [elemName: string]: any;',
      '  }',
      '}',
    ].join('\n'),
    filePath: 'file:///node_modules/@types/react/index.d.ts',
  },
]);


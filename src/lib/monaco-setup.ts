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
    'editor.background': '#0A0A0A',
    'editor.foreground': '#d4c8b0',
    'editor.lineHighlightBackground': '#141414',
    'editor.lineHighlightBorder': '#141414',
    'editorLineNumber.foreground': '#4a4a4a',
    'editorLineNumber.activeForeground': '#a0a0a0',
    'editorIndentGuide.background': '#1c1c1c',
    'editorIndentGuide.activeBackground': '#4a4a4a',
    'editorCursor.foreground': '#ff8c42',
    'editor.selectionBackground': '#C15F3C35',
    'editor.inactiveSelectionBackground': '#2a2a2a',
    'editor.wordHighlightBackground': '#3a3a3a',
    'editor.wordHighlightStrongBackground': '#C15F3C25',
    'editor.findMatchBackground': '#C15F3C50',
    'editor.findMatchHighlightBackground': '#C15F3C20',
    'editorBracketMatch.background': '#1c1c1c',
    'editorBracketMatch.border': '#C15F3C',
    'editorSuggestWidget.background': '#111111',
    'editorSuggestWidget.border': '#2a2a2a',
    'editorSuggestWidget.highlightForeground': '#ff8c42',
    'editorHoverWidget.background': '#111111',
    'editorHoverWidget.border': '#2a2a2a',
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
// .tsx files. We match the project's tsconfig.json for JSX, but we loosen
// strictness because the editor does not have access to the full node_modules
// type graph. This avoids spurious red squiggles while still catching syntax
// errors and obvious type mistakes.
const SHARED_TS_OPTIONS: monaco.languages.typescript.CompilerOptions = {
  target: monaco.languages.typescript.ScriptTarget.ES2020,
  module: monaco.languages.typescript.ModuleKind.ESNext,
  moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
  jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
  jsxImportSource: 'react',
  strict: false,
  noImplicitAny: false,
  allowJs: true,
  checkJs: false,
  esModuleInterop: true,
  resolveJsonModule: true,
  isolatedModules: true,
  noEmit: true,
  allowSyntheticDefaultImports: true,
  skipLibCheck: true,
};

monaco.languages.typescript.typescriptDefaults.setCompilerOptions(SHARED_TS_OPTIONS);
monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: false,
  noSyntaxValidation: false,
});

monaco.languages.typescript.javascriptDefaults.setCompilerOptions(SHARED_TS_OPTIONS);
// JavaScript files are edited by the agent for behavior, not type-safety.
// Disable semantic validation so missing types don't drown the editor in red.
monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: false,
});

// Minimal DOM type declarations so browser APIs are recognized without
// requiring the full @types/node/@types/dom graph.
const DOM_STUB = [
  'interface Document {',
  '  getElementById(id: string): HTMLElement | null;',
  '  querySelector(selectors: string): Element | null;',
  '  querySelectorAll(selectors: string): NodeListOf<Element>;',
  '  createElement(tagName: string): HTMLElement;',
  '  body: HTMLElement;',
  '}',
  'interface HTMLElement {',
  '  innerHTML: string;',
  '  textContent: string | null;',
  '  className: string;',
  '  style: CSSStyleDeclaration;',
  '  addEventListener(type: string, listener: any): void;',
  '  removeEventListener(type: string, listener: any): void;',
  '  appendChild(child: Node): Node;',
  '  removeChild(child: Node): Node;',
  '}',
  'interface Element {',
  '  getAttribute(name: string): string | null;',
  '  setAttribute(name: string, value: string): void;',
  '}',
  'interface Node {',
  '  childNodes: NodeListOf<Node>;',
  '  parentNode: Node | null;',
  '}',
  'interface NodeListOf<TNode> extends Array<TNode> {}',
  'interface Window {',
  '  document: Document;',
  '  addEventListener(type: string, listener: any): void;',
  '  removeEventListener(type: string, listener: any): void;',
  '}',
  'declare const document: Document;',
  'declare const window: Window;',
  'declare const console: { log(...args: any[]): void; error(...args: any[]): void; warn(...args: any[]): void; info(...args: any[]): void; };',
].join('\n');

// Add React + JSX declarations so TSX/JSX files don't error on JSX syntax.
const REACT_STUB = [
  'declare namespace React {',
  '  type ReactNode = any;',
  '  type ReactElement = any;',
  '  type FC<P = {}> = (props: P) => ReactElement | null;',
  '  function createElement(type: any, props?: any, ...children: any[]): ReactElement;',
  '  function useState<T>(initial: T): [T, (v: T | ((prev: T) => T)) => void];',
  '  function useEffect(effect: () => void | (() => void), deps?: any[]): void;',
  '  function useCallback<T extends (...args: any[]) => any>(fn: T, deps?: any[]): T;',
  '  function useMemo<T>(factory: () => T, deps?: any[]): T;',
  '  function useRef<T>(initial?: T): { current: T | undefined };',
  '  function useContext<T>(ctx: any): T;',
  '  function createContext<T>(defaultValue?: T): any;',
  '}',
  'declare module "react" {',
  '  export = React;',
  '  export as namespace React;',
  '}',
  'declare namespace JSX {',
  '  interface Element {}',
  '  interface IntrinsicElements {',
  '    [elemName: string]: any;',
  '  }',
  '}',
].join('\n');

monaco.languages.typescript.typescriptDefaults.setExtraLibs([
  { content: DOM_STUB, filePath: 'file:///node_modules/@types/dom/index.d.ts' },
  { content: REACT_STUB, filePath: 'file:///node_modules/@types/react/index.d.ts' },
]);

monaco.languages.typescript.javascriptDefaults.setExtraLibs([
  { content: DOM_STUB, filePath: 'file:///node_modules/@types/dom/index.d.ts' },
  { content: REACT_STUB, filePath: 'file:///node_modules/@types/react/index.d.ts' },
]);

// ─── JSON ───
// Allow JSON-with-comments and JSON-with-trailing-commas so the editor isn't
// hostile to tsconfig.json, package.json, and other real-world JSON files.
monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
  allowComments: true,
  trailingCommas: 'ignore',
  validate: true,
  schemas: [],
  enableSchemaRequest: false,
});

// ─── HTML ───
// Configure the HTML language service so template tags and embedded scripts
// are validated without false positives on custom elements.
monaco.languages.html.htmlDefaults.setOptions({
  format: {
    tabSize: 2,
    insertSpaces: true,
    wrapLineLength: 120,
    unformatted: 'default,wbr',
    contentUnformatted: 'pre,code,textarea',
    indentInnerHtml: false,
    preserveNewLines: true,
    maxPreserveNewLines: 32768,
    indentHandlebars: false,
    endWithNewline: false,
    extraLiners: 'head, body, /html',
    wrapAttributes: 'auto',
  },
  suggest: { html5: true, angular1: false, ionic: false },
  validate: true,
} as any);

// ─── CSS ───
// Enable vendor-prefix hints and modern CSS validation. Data URIs and
// unknown properties still warn rather than error.
monaco.languages.css.cssDefaults.setOptions({
  validate: true,
  lint: {
    compatibleVendorPrefixes: 'warning',
    vendorPrefix: 'warning',
    duplicateProperties: 'warning',
    emptyRules: 'ignore',
    importStatement: 'ignore',
    boxModel: 'warning',
    universalSelector: 'ignore',
    zeroUnits: 'ignore',
    fontFaceProperties: 'warning',
    hexColorLength: 'warning',
    argumentsInColorFunction: 'warning',
    unknownProperties: 'warning',
    validProperties: ['color', 'background-color', 'width', 'height'],
    ieHack: 'ignore',
    unknownVendorSpecificProperties: 'ignore',
    propertyIgnoredDueToDisplay: 'warning',
    important: 'ignore',
    float: 'ignore',
    idSelector: 'ignore',
  },
} as any);

monaco.languages.css.scssDefaults.setOptions({
  validate: true,
  lint: {
    compatibleVendorPrefixes: 'warning',
    vendorPrefix: 'warning',
    duplicateProperties: 'warning',
    emptyRules: 'ignore',
    importStatement: 'ignore',
    boxModel: 'warning',
    universalSelector: 'ignore',
    zeroUnits: 'ignore',
    fontFaceProperties: 'warning',
    hexColorLength: 'warning',
    argumentsInColorFunction: 'warning',
    unknownProperties: 'warning',
    validProperties: [],
    ieHack: 'ignore',
    unknownVendorSpecificProperties: 'ignore',
    propertyIgnoredDueToDisplay: 'warning',
    important: 'ignore',
    float: 'ignore',
    idSelector: 'ignore',
  },
} as any);

monaco.languages.css.lessDefaults.setOptions({
  validate: true,
  lint: {
    compatibleVendorPrefixes: 'warning',
    vendorPrefix: 'warning',
    duplicateProperties: 'warning',
    emptyRules: 'ignore',
    importStatement: 'ignore',
    boxModel: 'warning',
    universalSelector: 'ignore',
    zeroUnits: 'ignore',
    unknownProperties: 'warning',
  },
});

// ─── General editor behavior ───
// Configure bracket pair colorization and guides for every language so the
// experience matches VS Code's defaults rather than Monaco's.
monaco.languages.register({ id: 'typescript' });
monaco.languages.register({ id: 'javascript' });
monaco.languages.register({ id: 'json' });
monaco.languages.register({ id: 'html' });
monaco.languages.register({ id: 'css' });
monaco.languages.register({ id: 'scss' });
monaco.languages.register({ id: 'less' });


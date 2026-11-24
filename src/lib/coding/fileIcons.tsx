import type { CSSProperties } from 'react';

/**
 * IDE-style file & folder icons (inline SVG). No emojis, no text badges —
 * clean glyphs with a type-colored accent bar, similar to VSCode Material Icons.
 */

type ExtMeta = { color: string; label: string };

const EXT_META: Record<string, ExtMeta> = {
  ts:   { color: '#6f6f6f', label: 'TS' },
  tsx:  { color: '#6f6f6f', label: 'TSX' },
  js:   { color: '#d5d5d5', label: 'JS' },
  jsx:  { color: '#c3c3c3', label: 'JSX' },
  mjs:  { color: '#d5d5d5', label: 'JS' },
  cjs:  { color: '#d5d5d5', label: 'JS' },
  py:   { color: '#6c6c6c', label: 'PY' },
  pyi:  { color: '#6c6c6c', label: 'PY' },
  rs:   { color: '#afafaf', label: 'RS' },
  go:   { color: '#8b8b8b', label: 'GO' },
  java: { color: '#808080', label: 'JV' },
  kt:   { color: '#686868', label: 'KT' },
  cpp:  { color: '#555555', label: 'C+' },
  cc:   { color: '#555555', label: 'C+' },
  cxx:  { color: '#555555', label: 'C+' },
  c:    { color: '#b7b7b7', label: 'C' },
  h:    { color: '#b7b7b7', label: 'H' },
  hpp:  { color: '#555555', label: 'H+' },
  cs:   { color: '#656565', label: 'C#' },
  rb:   { color: '#555555', label: 'RB' },
  php:  { color: '#7e7e7e', label: 'PHP' },
  swift:{ color: '#717171', label: 'SW' },
  dart: { color: '#8d8d8d', label: 'DT' },
  lua:  { color: '#555555', label: 'LUA' },
  html: { color: '#696969', label: 'HTM' },
  htm:  { color: '#696969', label: 'HTM' },
  css:  { color: '#626262', label: 'CSS' },
  scss: { color: '#7f7f7f', label: 'SCS' },
  sass: { color: '#7f7f7f', label: 'SAS' },
  less: { color: '#555555', label: 'LES' },
  vue:  { color: '#9b9b9b', label: 'VUE' },
  svelte:{color: '#636363', label: 'SV' },
  astro:{ color: '#797979', label: 'AST' },
  json: { color: '#c1c1c1', label: '{}' },
  jsonc:{ color: '#c1c1c1', label: '{}' },
  yaml: { color: '#555555', label: 'YML' },
  yml:  { color: '#555555', label: 'YML' },
  toml: { color: '#555555', label: 'TOM' },
  xml:  { color: '#555555', label: 'XML' },
  md:   { color: '#8d8d8d', label: 'MD' },
  mdx:  { color: '#8d8d8d', label: 'MDX' },
  txt:  { color: '#8a8a8a', label: 'TXT' },
  sql:  { color: '#9c9c9c', label: 'SQL' },
  sh:   { color: '#c3c3c3', label: 'SH' },
  bash: { color: '#c3c3c3', label: 'SH' },
  zsh:  { color: '#c3c3c3', label: 'SH' },
  ps1:  { color: '#555555', label: 'PS' },
  env:  { color: '#cbcbcb', label: 'ENV' },
  gitignore: { color: '#707070', label: 'GIT' },
  gitattributes: { color: '#707070', label: 'GIT' },
  dockerignore: { color: '#848484', label: 'DKR' },
  dockerfile:{ color: '#848484', label: 'DKR' },
  lock: { color: '#8a8a8a', label: 'LCK' },
  log:  { color: '#8a8a8a', label: 'LOG' },
  png:  { color: '#838383', label: 'PNG' },
  jpg:  { color: '#838383', label: 'JPG' },
  jpeg: { color: '#838383', label: 'JPG' },
  gif:  { color: '#838383', label: 'GIF' },
  webp: { color: '#838383', label: 'WBP' },
  svg:  { color: '#b9b9b9', label: 'SVG' },
  ico:  { color: '#838383', label: 'ICO' },
  pdf:  { color: '#6c6c6c', label: 'PDF' },
  zip:  { color: '#8a8a8a', label: 'ZIP' },
  tar:  { color: '#8a8a8a', label: 'TAR' },
  gz:   { color: '#8a8a8a', label: 'GZ' },
  woff: { color: '#8a8a8a', label: 'FNT' },
  woff2:{ color: '#8a8a8a', label: 'FNT' },
  ttf:  { color: '#8a8a8a', label: 'FNT' },
  otf:  { color: '#8a8a8a', label: 'FNT' },
  prisma:{ color: '#6c6c6c', label: 'PRI' },
  graphql:{ color: '#555555', label: 'GQL' },
  gql:  { color: '#555555', label: 'GQL' },
};

// Special filenames (no extension or override by whole name)
const FILENAME_META: Record<string, ExtMeta> = {
  'package.json':      { color: '#b2b2b2', label: 'NPM' },
  'package-lock.json': { color: '#b2b2b2', label: 'LCK' },
  'tsconfig.json':     { color: '#6f6f6f', label: 'TS' },
  'vite.config.ts':    { color: '#757575', label: 'VIT' },
  'vite.config.js':    { color: '#757575', label: 'VIT' },
  'cargo.toml':        { color: '#afafaf', label: 'CRG' },
  'cargo.lock':        { color: '#afafaf', label: 'LCK' },
  'readme.md':         { color: '#8d8d8d', label: 'MD' },
  'license':           { color: '#8a8a8a', label: 'LIC' },
  'dockerfile':        { color: '#848484', label: 'DKR' },
  '.env':              { color: '#cbcbcb', label: 'ENV' },
  '.gitignore':        { color: '#707070', label: 'GIT' },
  '.eslintrc':         { color: '#555555', label: 'ESL' },
  '.prettierrc':       { color: '#9f9f9f', label: 'PRT' },
  'tailwind.config.js':{ color: '#a5a5a5', label: 'TW' },
  'tailwind.config.ts':{ color: '#a5a5a5', label: 'TW' },
};

function getMeta(name: string | null | undefined): ExtMeta {
  const lower = (name ?? '').toLowerCase();
  if (FILENAME_META[lower]) return FILENAME_META[lower];
  const ext = lower.includes('.') ? lower.split('.').pop()! : lower;
  return EXT_META[ext] || { color: '#8a8a8a', label: '' };
}

interface FileIconProps {
  name?: string | null;
  path?: string | null;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export function FileIcon({ name, path, size = 16, className = '', style }: FileIconProps) {
  const fileName = name ?? path;
  const { color, label } = getMeta(fileName);
  const lower = (fileName ?? '').toLowerCase();
  let finalLabel = label;
  let finalColor = color;
  let fontSize = size * 0.6;
  
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    finalLabel = '</>';
    finalColor = '#696969';
    fontSize = size * 0.65;
  } else if (lower.endsWith('.css')) {
    finalLabel = '#';
    finalColor = '#b6b6b6';
    fontSize = size * 0.8;
  } else if (lower.endsWith('.js') || lower.endsWith('.jsx')) {
    finalLabel = 'JS';
    finalColor = '#d6d6d6';
    fontSize = size * 0.65;
  } else if (lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    finalLabel = 'TS';
    finalColor = '#6f6f6f';
    fontSize = size * 0.65;
  }

  return (
    <div 
      className={`flex-shrink-0 flex items-center justify-center font-bold ${className}`}
      style={{ 
        width: size, 
        height: size, 
        color: finalColor,
        fontSize: `${fontSize}px`,
        fontFamily: "'JetBrains Mono', monospace",
        lineHeight: 1,
        ...style 
      }}
      aria-hidden="true"
    >
      {finalLabel}
    </div>
  );
}

/** Folder icon — open or closed state. */
export function FolderIcon({ open = false, size = 16, className = '' }: { open?: boolean; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`flex-shrink-0 ${className}`}
      aria-hidden="true"
    >
      <path 
        d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" 
        fill={open ? "#e3e3e3" : "#888888"} 
      />
    </svg>
  );
}

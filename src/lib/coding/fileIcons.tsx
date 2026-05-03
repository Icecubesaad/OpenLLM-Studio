import type { CSSProperties } from 'react';

/**
 * IDE-style file & folder icons (inline SVG). No emojis, no text badges —
 * clean glyphs with a type-colored accent bar, similar to VSCode Material Icons.
 */

type ExtMeta = { color: string; label: string };

const EXT_META: Record<string, ExtMeta> = {
  ts:   { color: '#3178C6', label: 'TS' },
  tsx:  { color: '#3178C6', label: 'TSX' },
  js:   { color: '#F0DB4F', label: 'JS' },
  jsx:  { color: '#61DAFB', label: 'JSX' },
  mjs:  { color: '#F0DB4F', label: 'JS' },
  cjs:  { color: '#F0DB4F', label: 'JS' },
  py:   { color: '#3776AB', label: 'PY' },
  pyi:  { color: '#3776AB', label: 'PY' },
  rs:   { color: '#DEA584', label: 'RS' },
  go:   { color: '#00ADD8', label: 'GO' },
  java: { color: '#E76F00', label: 'JV' },
  kt:   { color: '#7F52FF', label: 'KT' },
  cpp:  { color: '#00599C', label: 'C+' },
  cc:   { color: '#00599C', label: 'C+' },
  cxx:  { color: '#00599C', label: 'C+' },
  c:    { color: '#A8B9CC', label: 'C' },
  h:    { color: '#A8B9CC', label: 'H' },
  hpp:  { color: '#00599C', label: 'H+' },
  cs:   { color: '#178600', label: 'C#' },
  rb:   { color: '#CC342D', label: 'RB' },
  php:  { color: '#777BB4', label: 'PHP' },
  swift:{ color: '#F05138', label: 'SW' },
  dart: { color: '#00B4AB', label: 'DT' },
  lua:  { color: '#000080', label: 'LUA' },
  html: { color: '#E34C26', label: 'HTM' },
  htm:  { color: '#E34C26', label: 'HTM' },
  css:  { color: '#2965F1', label: 'CSS' },
  scss: { color: '#CC6699', label: 'SCS' },
  sass: { color: '#CC6699', label: 'SAS' },
  less: { color: '#1D365D', label: 'LES' },
  vue:  { color: '#41B883', label: 'VUE' },
  svelte:{color: '#FF3E00', label: 'SV' },
  astro:{ color: '#FF5D01', label: 'AST' },
  json: { color: '#CBCB41', label: '{}' },
  jsonc:{ color: '#CBCB41', label: '{}' },
  yaml: { color: '#CB171E', label: 'YML' },
  yml:  { color: '#CB171E', label: 'YML' },
  toml: { color: '#9C4121', label: 'TOM' },
  xml:  { color: '#0050B2', label: 'XML' },
  md:   { color: '#519ABA', label: 'MD' },
  mdx:  { color: '#519ABA', label: 'MDX' },
  txt:  { color: '#8C8C8C', label: 'TXT' },
  sql:  { color: '#F29111', label: 'SQL' },
  sh:   { color: '#89E051', label: 'SH' },
  bash: { color: '#89E051', label: 'SH' },
  zsh:  { color: '#89E051', label: 'SH' },
  ps1:  { color: '#012456', label: 'PS' },
  env:  { color: '#FFCB2D', label: 'ENV' },
  gitignore: { color: '#F05032', label: 'GIT' },
  gitattributes: { color: '#F05032', label: 'GIT' },
  dockerignore: { color: '#2496ED', label: 'DKR' },
  dockerfile:{ color: '#2496ED', label: 'DKR' },
  lock: { color: '#8C8C8C', label: 'LCK' },
  log:  { color: '#8C8C8C', label: 'LOG' },
  png:  { color: '#A074C4', label: 'PNG' },
  jpg:  { color: '#A074C4', label: 'JPG' },
  jpeg: { color: '#A074C4', label: 'JPG' },
  gif:  { color: '#A074C4', label: 'GIF' },
  webp: { color: '#A074C4', label: 'WBP' },
  svg:  { color: '#FFB13B', label: 'SVG' },
  ico:  { color: '#A074C4', label: 'ICO' },
  pdf:  { color: '#E74C3C', label: 'PDF' },
  zip:  { color: '#8C8C8C', label: 'ZIP' },
  tar:  { color: '#8C8C8C', label: 'TAR' },
  gz:   { color: '#8C8C8C', label: 'GZ' },
  woff: { color: '#8C8C8C', label: 'FNT' },
  woff2:{ color: '#8C8C8C', label: 'FNT' },
  ttf:  { color: '#8C8C8C', label: 'FNT' },
  otf:  { color: '#8C8C8C', label: 'FNT' },
  prisma:{ color: '#5A67D8', label: 'PRI' },
  graphql:{ color: '#E10098', label: 'GQL' },
  gql:  { color: '#E10098', label: 'GQL' },
};

// Special filenames (no extension or override by whole name)
const FILENAME_META: Record<string, ExtMeta> = {
  'package.json':      { color: '#8CC84B', label: 'NPM' },
  'package-lock.json': { color: '#8CC84B', label: 'LCK' },
  'tsconfig.json':     { color: '#3178C6', label: 'TS' },
  'vite.config.ts':    { color: '#646CFF', label: 'VIT' },
  'vite.config.js':    { color: '#646CFF', label: 'VIT' },
  'cargo.toml':        { color: '#DEA584', label: 'CRG' },
  'cargo.lock':        { color: '#DEA584', label: 'LCK' },
  'readme.md':         { color: '#519ABA', label: 'MD' },
  'license':           { color: '#8C8C8C', label: 'LIC' },
  'dockerfile':        { color: '#2496ED', label: 'DKR' },
  '.env':              { color: '#FFCB2D', label: 'ENV' },
  '.gitignore':        { color: '#F05032', label: 'GIT' },
  '.eslintrc':         { color: '#4B32C3', label: 'ESL' },
  '.prettierrc':       { color: '#56B3B4', label: 'PRT' },
  'tailwind.config.js':{ color: '#38BDF8', label: 'TW' },
  'tailwind.config.ts':{ color: '#38BDF8', label: 'TW' },
};

function getMeta(name: string): ExtMeta {
  const lower = name.toLowerCase();
  if (FILENAME_META[lower]) return FILENAME_META[lower];
  const ext = lower.includes('.') ? lower.split('.').pop()! : lower;
  return EXT_META[ext] || { color: '#8C8C8C', label: '' };
}

interface FileIconProps {
  name: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export function FileIcon({ name, size = 16, className = '', style }: FileIconProps) {
  const { color, label } = getMeta(name);
  const lower = name.toLowerCase();
  let finalLabel = label;
  let finalColor = color;
  let fontSize = size * 0.6;
  
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    finalLabel = '</>';
    finalColor = '#E34C26';
    fontSize = size * 0.65;
  } else if (lower.endsWith('.css')) {
    finalLabel = '#';
    finalColor = '#00E5FF';
    fontSize = size * 0.8;
  } else if (lower.endsWith('.js') || lower.endsWith('.jsx')) {
    finalLabel = 'JS';
    finalColor = '#F7DF1E';
    fontSize = size * 0.65;
  } else if (lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    finalLabel = 'TS';
    finalColor = '#3178C6';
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
        fill={open ? "#E0E0E0" : "#888888"} 
      />
    </svg>
  );
}

function getContrastColor(hex: string): string {
  // Given a hex color, return black or white based on perceived luminance.
  const h = hex.replace('#', '');
  if (h.length !== 6) return '#fff';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  // Rec. 709 luma
  const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return y > 0.6 ? '#1A1A1A' : '#FFFFFF';
}

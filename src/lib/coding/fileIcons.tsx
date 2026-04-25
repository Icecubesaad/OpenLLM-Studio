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

/** Document-shaped file icon with folded corner + colored accent stripe + tiny label. */
export function FileIcon({ name, size = 16, className = '', style }: FileIconProps) {
  const { color, label } = getMeta(name);
  const w = size;
  const h = Math.round(size * 1.2);
  return (
    <svg
      width={w}
      height={h}
      viewBox="0 0 16 20"
      className={`flex-shrink-0 ${className}`}
      style={style}
      aria-hidden="true"
    >
      {/* Page body */}
      <path
        d="M2 1h8l4 4v13a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1z"
        fill="#1F1F1F"
        stroke="#3A3A3A"
        strokeWidth="0.8"
      />
      {/* Folded corner */}
      <path d="M10 1v4h4" fill="none" stroke="#3A3A3A" strokeWidth="0.8" />
      <path d="M10 1l4 4h-4z" fill="#2A2A2A" />
      {/* Colored accent band */}
      <rect x="1.5" y="13" width="13" height="5" rx="0.5" fill={color} />
      {/* Type label */}
      {label && (
        <text
          x="8"
          y="17.2"
          textAnchor="middle"
          fontFamily="'JetBrains Mono', 'Cascadia Code', monospace"
          fontSize={label.length > 3 ? 3.5 : 4.2}
          fontWeight="700"
          fill={getContrastColor(color)}
          letterSpacing="0.02em"
        >
          {label}
        </text>
      )}
    </svg>
  );
}

/** Folder icon — open or closed state. */
export function FolderIcon({ open = false, size = 16, className = '' }: { open?: boolean; size?: number; className?: string }) {
  const w = size;
  const h = size;
  return (
    <svg
      width={w}
      height={h}
      viewBox="0 0 16 16"
      className={`flex-shrink-0 ${className}`}
      aria-hidden="true"
    >
      {open ? (
        <>
          <path
            d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.4h6a1 1 0 0 1 1 1v.6H1.5V4.5z"
            fill="#C89B5C"
          />
          <path
            d="M1.5 6.5h13l-1.4 6.2a1 1 0 0 1-1 .8H2.5a1 1 0 0 1-1-.8l-1-5.4a1 1 0 0 1 1-1.2z"
            fill="#E5B673"
          />
        </>
      ) : (
        <>
          <path
            d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.4h6a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1v-7z"
            fill="#D9A25B"
          />
          <path
            d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.4h6a1 1 0 0 1 1 1v.6H1.5V4.5z"
            fill="#C89B5C"
          />
        </>
      )}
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

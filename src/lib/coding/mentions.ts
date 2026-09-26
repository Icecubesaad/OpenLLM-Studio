import { listWorkspaceFiles, readWorkspaceFile, searchCode } from './tauri';
import type { SearchResult } from './types';
import type { GlobMatch, LspSymbolItem } from './tauri';

export interface MentionSuggestion {
  type: 'file' | 'folder' | 'symbol';
  value: string;
  detail?: string;
}

export interface MentionResolverOptions {
  workspaceRoot: string;
  readFile: (path: string, workspaceRoot: string) => Promise<string>;
  globSearch: (workspaceRoot: string, pattern: string, limit?: number) => Promise<GlobMatch[]>;
  searchCode: (query: string, workspaceRoot: string) => Promise<SearchResult[]>;
  maxFileSize?: number;
  maxFolderFiles?: number;
}

export interface MentionSuggestionOptions {
  workspaceRoot: string;
  globSearch: (workspaceRoot: string, pattern: string, limit?: number) => Promise<GlobMatch[]>;
  searchCode: (query: string, workspaceRoot: string) => Promise<SearchResult[]>;
  lspWorkspaceSymbols?: (
    workspaceRoot: string,
    query: string,
    filePath: string,
  ) => Promise<LspSymbolItem[]>;
  activeFilePath?: string | null;
  limit?: number;
}

const DEFAULT_MAX_FILE_SIZE = 6000;
const DEFAULT_MAX_FOLDER_FILES = 20;
const DEFAULT_SUGGESTION_LIMIT = 8;
/** Hard cap on total injected mention bytes. Without it a message with many
 *  @-mentions could inject unbounded file content into the prompt. */
export const MAX_MENTION_TOTAL_CHARS = 24_000;

/** Detect a trailing "@token" in the text before the caret. */
export function detectMentionTrigger(text: string, caret: number): string | null {
  const before = text.slice(0, caret);
  const m = before.match(/@([\w.\-/]*)$/);
  return m ? m[1] : null;
}

/** Replace the trailing "@token" before caret with "@value ". */
export function insertMention(text: string, caret: number, value: string): string {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const replaced = before.replace(/@[\w.\-/]*$/, `@${value} `);
  return replaced + after;
}

function isFileMention(value: string): boolean {
  if (value.endsWith('/')) return false;
  const lastSegment = value.split(/[\\/]/).pop() || value;
  return /\.[A-Za-z0-9]+$/.test(lastSegment);
}

function isFolderMention(value: string): boolean {
  return value.includes('/') && !isFileMention(value);
}

function isSymbolMention(value: string): boolean {
  return !value.includes('/');
}

async function readFileBlock(
  path: string,
  options: MentionResolverOptions,
): Promise<string | null> {
  try {
    const content = await options.readFile(path, options.workspaceRoot);
    const maxSize = options.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
    const trimmed = content.length > maxSize ? content.slice(0, maxSize) + '\n... (truncated)' : content;
    return `<file path="${path}">\n${trimmed}\n</file>`;
  } catch {
    return null;
  }
}

async function expandFolderMention(
  folderPath: string,
  options: MentionResolverOptions,
): Promise<string[]> {
  const normalized = folderPath.replace(/\/$/, '');
  const maxFiles = options.maxFolderFiles ?? DEFAULT_MAX_FOLDER_FILES;
  try {
    const matches = await options.globSearch(
      options.workspaceRoot,
      `${normalized}/**`,
      maxFiles * 2,
    );
    const files = matches.filter((m) => !m.is_dir).slice(0, maxFiles);
    const blocks: string[] = [];
    for (const match of files) {
      const block = await readFileBlock(match.path, options);
      if (block) blocks.push(block);
    }
    return blocks;
  } catch {
    return [];
  }
}

async function expandSymbolMention(
  symbol: string,
  options: MentionResolverOptions,
): Promise<{ blocks: string[]; symbols: string[] }> {
  try {
    const results = await options.searchCode(symbol, options.workspaceRoot);
    const seenPaths = new Set<string>();
    const paths: string[] = [];
    const symbolLines: string[] = [];
    for (const result of results) {
      if (!seenPaths.has(result.path)) {
        seenPaths.add(result.path);
        paths.push(result.path);
      }
      symbolLines.push(
        `<symbol name="${escapeXml(symbol)}" path="${result.path}" line="${result.line_number}"/>`,
      );
    }
    const blocks: string[] = [];
    for (const path of paths.slice(0, DEFAULT_MAX_FOLDER_FILES)) {
      const block = await readFileBlock(path, options);
      if (block) blocks.push(block);
    }
    return { blocks, symbols: symbolLines };
  } catch {
    return { blocks: [], symbols: [] };
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FOLDER_MENTION_LIMIT = 50;
const SYMBOL_MENTION_LIMIT = 10;

async function collectFolderFiles(
  folderPath: string,
  workspaceRoot: string,
  limit = FOLDER_MENTION_LIMIT,
): Promise<string[]> {
  const files: string[] = [];
  try {
    const entries = await listWorkspaceFiles(folderPath, workspaceRoot);
    for (const entry of entries) {
      if (entry.type === 'directory') {
        const remaining = Math.max(0, limit - files.length);
        if (remaining <= 0) break;
        const childFiles = await collectFolderFiles(entry.path, workspaceRoot, remaining);
        files.push(...childFiles);
      } else {
        files.push(entry.path);
      }
      if (files.length >= limit) break;
    }
  } catch {
    // ignore and return whatever we collected
  }
  return files.slice(0, limit);
}

/** Expand @folder/<path> and @symbol/<name> or @symbol <name> mentions in a user message. */
export async function expandMentions(message: string, workspaceRoot: string): Promise<string> {
  if (!workspaceRoot || !message) return message;

  const replacements: Array<{ start: number; end: number; text: string }> = [];

  const folderRe = /@folder\/(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = folderRe.exec(message)) !== null) {
    const path = m[1];
    const files = await collectFolderFiles(path, workspaceRoot);
    const text =
      files.length > 0
        ? `(folder ${path}: ${files.join(', ')})`
        : `(folder ${path}: empty or not found)`;
    replacements.push({ start: m.index, end: m.index + m[0].length, text });
  }

  const symbolRe = /@symbol(?:\/|\s+)(\S+)/g;
  while ((m = symbolRe.exec(message)) !== null) {
    const name = m[1];
    try {
      const results = await searchCode(name, workspaceRoot);
      const limited = results.slice(0, SYMBOL_MENTION_LIMIT);
      const text =
        limited.length > 0
          ? `(symbol ${name}: ${limited.map((r) => `${r.path}:${r.line_number}`).join(', ')})`
          : `(symbol ${name}: not found)`;
      replacements.push({ start: m.index, end: m.index + m[0].length, text });
    } catch {
      replacements.push({
        start: m.index,
        end: m.index + m[0].length,
        text: `(symbol ${name}: not found)`,
      });
    }
  }

  // AgentComposer uses this legacy expansion API. Keep file mentions on that
  // path as well; otherwise selecting a file suggestion leaves only the raw
  // token in the prompt while folder/symbol mentions are expanded.
  const fileRe = /@([A-Za-z0-9_.\-/]+\.[A-Za-z0-9]+)(?=$|[\s,);!?])/g;
  while ((m = fileRe.exec(message)) !== null) {
    const path = m[1];
    if (path.startsWith('folder/') || path.startsWith('symbol/')) continue;
    try {
      const content = await readWorkspaceFile(path, workspaceRoot);
      const maxSize = DEFAULT_MAX_FILE_SIZE;
      const trimmed = content.length > maxSize
        ? `${content.slice(0, maxSize)}\n... (truncated)`
        : content;
      replacements.push({
        start: m.index,
        end: m.index + m[0].length,
        text: `<file path="${escapeXml(path)}">\n${trimmed}\n</file>`,
      });
    } catch {
      // Preserve the original @file token when it cannot be read.
    }
  }

  replacements.sort((a, b) => a.start - b.start);
  const kept: typeof replacements = [];
  let usedChars = 0;
  let omitted = 0;
  for (const replacement of replacements) {
    if (usedChars + replacement.text.length <= MAX_MENTION_TOTAL_CHARS) {
      kept.push(replacement);
      usedChars += replacement.text.length;
    } else {
      omitted += 1;
    }
  }

  let result = message;
  for (let i = kept.length - 1; i >= 0; i--) {
    const { start, end, text } = kept[i];
    result = result.slice(0, start) + text + result.slice(end);
  }
  if (omitted > 0) {
    const note = `\n(${omitted} mention expansion(s) omitted after the ${MAX_MENTION_TOTAL_CHARS}-character budget)`;
    if (usedChars + note.length <= MAX_MENTION_TOTAL_CHARS) result += note;
  }
  return result;
}

/** Resolve @file, @folder/ and @symbol mentions to attached file blocks. */
export async function resolveMentions(
  text: string,
  options: MentionResolverOptions,
): Promise<string> {
  const re = /@([A-Za-z0-9_.\-/]+)/g;
  const seen = new Set<string>();
  const mentions: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      mentions.push(m[1]);
    }
  }
  if (mentions.length === 0) return text;

  const fileBlocks: string[] = [];
  const symbolLines: string[] = [];
  const folderMentions: string[] = [];
  const symbolMentions: string[] = [];
  const fileMentions: string[] = [];

  for (const mention of mentions) {
    if (isFolderMention(mention)) {
      folderMentions.push(mention);
    } else if (isSymbolMention(mention)) {
      symbolMentions.push(mention);
    } else {
      fileMentions.push(mention);
    }
  }

  for (const path of fileMentions) {
    const block = await readFileBlock(path, options);
    if (block) fileBlocks.push(block);
  }

  for (const folder of folderMentions) {
    const blocks = await expandFolderMention(folder, options);
    fileBlocks.push(...blocks);
  }

  for (const symbol of symbolMentions) {
    const { blocks, symbols } = await expandSymbolMention(symbol, options);
    fileBlocks.push(...blocks);
    symbolLines.push(...symbols);
  }

  if (fileBlocks.length === 0 && symbolLines.length === 0) return text;

  // Budget every injected item together. Symbol locations used to bypass the
  // file-block cap, allowing many @symbol results to grow the prompt without
  // bound. Keep complete sections where possible and count XML wrappers and
  // separators as injected characters too.
  const sections: string[] = [];
  let omitted = 0;
  let symbolSection = '';
  if (symbolLines.length > 0) {
    const selectedSymbols: string[] = [];
    for (const line of symbolLines) {
      const candidate = `<symbols>\n${[...selectedSymbols, line].join('\n')}\n</symbols>`;
      const withSeparator = sections.length > 0 ? `\n\n${candidate}` : candidate;
      if (withSeparator.length <= MAX_MENTION_TOTAL_CHARS) {
        selectedSymbols.push(line);
      } else {
        omitted += 1;
      }
    }
    if (selectedSymbols.length > 0) {
      symbolSection = `<symbols>\n${selectedSymbols.join('\n')}\n</symbols>`;
      sections.push(symbolSection);
    }
  }

  for (const block of fileBlocks) {
    const current = sections.join('\n\n');
    const withSeparator = current ? `${current}\n\n${block}` : block;
    if (withSeparator.length <= MAX_MENTION_TOTAL_CHARS) {
      sections.push(block);
    } else {
      omitted += 1;
    }
  }

  if (omitted > 0) {
    let note = `... (${omitted} mention(s) truncated to the ${MAX_MENTION_TOTAL_CHARS}-char budget)`;
    // The note is part of the injection budget. Drop whole trailing sections
    // if necessary rather than silently exceeding the cap.
    while (sections.length > 0 && `${sections.join('\n\n')}\n\n${note}`.length > MAX_MENTION_TOTAL_CHARS) {
      sections.pop();
    }
    const content = sections.join('\n\n');
    const separator = content ? '\n\n' : '';
    const remaining = MAX_MENTION_TOTAL_CHARS - content.length - separator.length;
    if (note.length > remaining) note = note.slice(0, Math.max(0, remaining));
    sections.push(note);
  }

  const parts: string[] = [text, '', '<attached_files>'];
  if (sections.length > 0) parts.push(sections.join('\n\n'));
  parts.push('</attached_files>');
  return parts.join('\n');
}

async function fetchFileSuggestions(
  query: string,
  options: MentionSuggestionOptions,
): Promise<MentionSuggestion[]> {
  try {
    const pattern = query.length === 0 ? '**/*' : `**/*${query}*`;
    const matches = await options.globSearch(options.workspaceRoot, pattern, 24);
    return matches
      .filter((m) => !m.is_dir)
      .slice(0, DEFAULT_SUGGESTION_LIMIT)
      .map((m) => ({ type: 'file' as const, value: m.path }));
  } catch {
    return [];
  }
}

async function fetchFolderSuggestions(
  query: string,
  options: MentionSuggestionOptions,
): Promise<MentionSuggestion[]> {
  try {
    const pattern = query.length === 0 ? '**/*' : `**/*${query}*`;
    const matches = await options.globSearch(options.workspaceRoot, pattern, 24);
    return matches
      .filter((m) => m.is_dir)
      .slice(0, DEFAULT_SUGGESTION_LIMIT)
      .map((m) => ({ type: 'folder' as const, value: `${m.path}/` }));
  } catch {
    return [];
  }
}

async function fetchSymbolSuggestions(
  query: string,
  options: MentionSuggestionOptions,
): Promise<MentionSuggestion[]> {
  if (!options.activeFilePath || !options.lspWorkspaceSymbols) return [];
  try {
    const symbols = await options.lspWorkspaceSymbols(
      options.workspaceRoot,
      query,
      options.activeFilePath,
    );
    const seen = new Set<string>();
    const results: MentionSuggestion[] = [];
    for (const symbol of symbols.slice(0, DEFAULT_SUGGESTION_LIMIT * 2)) {
      if (seen.has(symbol.name)) continue;
      seen.add(symbol.name);
      const fileName = symbol.uri.split(/[\\/]/).pop() || '';
      results.push({
        type: 'symbol' as const,
        value: symbol.name,
        detail: `${fileName}${symbol.container_name ? ` · ${symbol.container_name}` : ''}`,
      });
      if (results.length >= DEFAULT_SUGGESTION_LIMIT) break;
    }
    return results;
  } catch {
    return [];
  }
}

/** Short-lived suggestion cache (invalidated on workspace file changes). */
const suggestionCache = new Map<string, { at: number; results: MentionSuggestion[] }>();
const SUGGESTION_CACHE_TTL_MS = 5_000;

/** Drop cached @-mention results so new files show up immediately. */
export function invalidateMentionCache(): void {
  suggestionCache.clear();
}

/** Fetch file, folder and symbol suggestions for the current @-mention query. */
export async function fetchMentionSuggestions(
  query: string,
  options: MentionSuggestionOptions,
): Promise<MentionSuggestion[]> {
  const cacheKey = `${options.workspaceRoot}\0${query}\0${options.activeFilePath ?? ''}`;
  const cached = suggestionCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SUGGESTION_CACHE_TTL_MS) {
    return cached.results;
  }
  const [files, folders, symbols] = await Promise.all([
    fetchFileSuggestions(query, options),
    fetchFolderSuggestions(query, options),
    fetchSymbolSuggestions(query, options),
  ]);
  const results = [...files, ...folders, ...symbols];
  suggestionCache.set(cacheKey, { at: Date.now(), results });
  return results;
}

export function suggestionLabel(suggestion: MentionSuggestion): string {
  if (suggestion.type === 'folder') return `${suggestion.value}`;
  if (suggestion.type === 'symbol') {
    return suggestion.detail ? `${suggestion.value} — ${suggestion.detail}` : suggestion.value;
  }
  return suggestion.value;
}

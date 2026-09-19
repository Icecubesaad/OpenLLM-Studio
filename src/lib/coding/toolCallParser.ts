/**
 * Universal tool-call parser — extracts tool calls from any LLM output format.
 *
 * Runs multiple extractors in priority order and returns the first match.
 * Covers: structured API tool_calls, XML tags, Mistral/Mixtral brackets,
 * Llama-3 python_tag, DeepSeek markers, fenced JSON, generic code blocks
 * (recovered as write_file calls), and bare JSON.
 */

export interface ParsedToolCall {
  tool: string;
  args: Record<string, unknown>;
  /** True when the call was guessed from prose (generic code fence), not an
   *  explicit tool-call syntax. Recovered write_file calls must go through
   *  the approval gate even when writes are otherwise allowed. */
  recovered?: boolean;
}

/** Try to parse JSON, with fallback for unescaped newlines in string values */
export function tryParseJSON(raw: string): Record<string, unknown> | null {
  // Try direct parse first
  try {
    return JSON.parse(raw);
  } catch {
    // noop
  }

  // Fix common issue: unescaped newlines inside JSON string values
  try {
    let fixed = raw;
    fixed = fixed.replace(/(['"])([\\s\\S]*?)\\1/g, (match) => {
      return match
        .replace(/(?<!\\)\n/g, '\\n')
        .replace(/(?<!\\)\r/g, '\\r')
        .replace(/(?<!\\)\t/g, '\\t');
    });
    return JSON.parse(fixed);
  } catch {
    // noop
  }

  // Last resort: try to extract key-value pairs manually
  try {
    const nameMatch = raw.match(/["']name["']\s*:\s*["']([^"']+)["']/);
    if (!nameMatch) return null;

    const argsMatch = raw.match(/["']arguments["']\s*:\s*\{([\s\S]*)\}\s*\}?\s*$/);
    if (!argsMatch) return null;

    let argsStr = '{' + argsMatch[1] + '}';
    argsStr = argsStr.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
    const args = JSON.parse(argsStr);
    return { name: nameMatch[1], arguments: args };
  } catch {
    return null;
  }
}

/** Unescape JSON string escape sequences (\\n → \n, \\" → ", etc.) */
function unescapeJsonString(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

/** Normalize a parsed object into our standard {tool, args} shape */
function normalizeParsed(parsed: Record<string, unknown>): ParsedToolCall | null {
  const tool = (parsed.name || parsed.tool || parsed.function) as string | undefined;
  if (!tool || typeof tool !== 'string') return null;

  let args = (parsed.arguments || parsed.args || parsed.parameters || {}) as Record<string, unknown>;
  // Some models wrap arguments as a JSON string inside the object
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return null; }
  }

  return { tool, args };
}

/** Balance-find the closing brace of a JSON object starting at `start` */
export function findBalancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\' && inString) { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return i + 1; }
  }
  return -1; // unbalanced
}

// ─── Extractors (each returns ParsedToolCall[] or empty array) ───

/** 1. Hermes / ChatML function-call format:
 *  <function=tool_name> <parameter=key> value </parameter> ... </function>
 *  Common in Qwen3-Coder and other fine-tuned models using the ChatML template.
 */
function extractHermesFunctionCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  // Match <function=TOOL_NAME> ... </function> blocks
  const funcRegex = /<function=(\w+)>([\s\S]*?)<\/function>/g;
  let funcMatch;
  while ((funcMatch = funcRegex.exec(content)) !== null) {
    const toolName = funcMatch[1];
    const body = funcMatch[2];
    const args: Record<string, unknown> = {};

    // Extract <parameter=KEY> VALUE </parameter> pairs
    const paramRegex = /<parameter=(\w+)>([\s\S]*?)<\/parameter>/g;
    let paramMatch;
    while ((paramMatch = paramRegex.exec(body)) !== null) {
      const key = paramMatch[1];
      let value = paramMatch[2].trim();
      // Unescape common escape sequences in values
      value = value
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"');
      args[key] = value;
    }

    if (Object.keys(args).length > 0) {
      calls.push({ tool: toolName, args });
    }
  }
  return calls;
}

/** 2. XML-wrapped: <tool_call>{...}</tool_call> (Qwen3, Qwen3-Coder, many fine-tunes) */
function extractXmlToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const parsed = tryParseJSON(match[1].trim());
    if (parsed) {
      const call = normalizeParsed(parsed);
      if (call) calls.push(call);
    }
  }
  return calls;
}

/** 2. Bracketed list: [TOOL_CALLS][{"name":"...","arguments":{...}}] (Mistral/Mixtral, Nemotron) */
function extractBracketedToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  // Match [TOOL_CALLS] followed by a JSON array
  const regex = /\[TOOL_CALLS\]\s*\[/gi;
  let match;
  while ((match = regex.exec(content)) !== null) {
    // Find the array starting at the [ after [TOOL_CALLS]
    const arrayStart = content.indexOf('[', match.index + match[0].length - 1);
    if (arrayStart === -1) continue;
    // Find balanced closing ]
    let depth = 0;
    let end = -1;
    for (let i = arrayStart; i < content.length; i++) {
      if (content[i] === '[') depth++;
      else if (content[i] === ']') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end === -1) end = content.length;
    const arrayStr = content.slice(arrayStart, end);
    try {
      const arr = JSON.parse(arrayStr);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const call = normalizeParsed(item);
          if (call) calls.push(call);
        }
      }
    } catch {
      // Try parsing individual objects from the array text
      const objRegex = /\{/g;
      let objMatch;
      while ((objMatch = objRegex.exec(arrayStr)) !== null) {
        const objEnd = findBalancedEnd(arrayStr, objMatch.index);
        if (objEnd === -1) continue;
        const parsed = tryParseJSON(arrayStr.slice(objMatch.index, objEnd));
        if (parsed) {
          const call = normalizeParsed(parsed);
          if (call) calls.push(call);
        }
      }
    }
  }
  return calls;
}

/** 3. Python-tag: <|python_tag|>{...}<|eom_id|> (Llama-3.1/3.2/3.3) */
function extractPythonTagToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /<\|python_tag\|>([\s\S]*?)(?:<\|eom_id\|>|<\|eot_id\|>|$)/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const inner = match[1].trim();
    // May contain function call like: {"name": "...", "parameters": {...}}
    // or a Python-style function call — try JSON first
    const parsed = tryParseJSON(inner);
    if (parsed) {
      const call = normalizeParsed(parsed);
      if (call) calls.push(call);
    }
  }
  return calls;
}

/** 4. DeepSeek markers: <｜tool▁calls▁begin｜>...<｜tool▁calls▁end｜> */
function extractDeepSeekToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  // DeepSeek uses fullwidth ｜ (U+FF5C) and ▁ (U+2581)
  const regex = /<(?:\uff5c|\|)tool\u2581calls\u2581begin(?:\uff5c|\|)>([\s\S]*?)<(?:\uff5c|\|)tool\u2581calls\u2581end(?:\uff5c|\|)>/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const inner = match[1].trim();
    // DeepSeek format: <｜tool▁call▁begin｜>function<｜tool▁sep｜>name\n{"arg": "val"}<｜tool▁call▁end｜>
    const callRegex = /<(?:\uff5c|\|)tool\u2581call\u2581begin(?:\uff5c|\|)>[\s\S]*?<(?:\uff5c|\|)tool\u2581sep(?:\uff5c|\|)>(\w+)\n([\s\S]*?)<(?:\uff5c|\|)tool\u2581call\u2581end(?:\uff5c|\|)>/g;
    let callMatch;
    while ((callMatch = callRegex.exec(inner)) !== null) {
      const toolName = callMatch[1];
      const argsStr = callMatch[2].trim();
      try {
        const args = JSON.parse(argsStr);
        calls.push({ tool: toolName, args });
      } catch { /* skip malformed */ }
    }
    // Fallback: just try to find JSON objects
    if (calls.length === 0) {
      const objRegex = /\{/g;
      let objMatch;
      while ((objMatch = objRegex.exec(inner)) !== null) {
        const objEnd = findBalancedEnd(inner, objMatch.index);
        if (objEnd === -1) continue;
        const parsed = tryParseJSON(inner.slice(objMatch.index, objEnd));
        if (parsed) {
          const call = normalizeParsed(parsed);
          if (call) calls.push(call);
        }
      }
    }
  }
  return calls;
}

/** 5. Fenced code block: ```json\n{"name":"...","arguments":{...}}\n``` or ```tool_call\n...\n``` */
function extractFencedToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /```(?:json|tool_call)\n([\s\S]*?)\n```/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const raw = match[1].trim();
    if (!raw.includes('"name"') && !raw.includes('"tool"')) continue;
    const parsed = tryParseJSON(raw);
    if (parsed) {
      const call = normalizeParsed(parsed);
      if (call) calls.push(call);
    }
  }
  return calls;
}

/** Default filename to write to when an LLM emits a code block with a known
 *  language tag but no explicit filename in the info string. */
const LANGUAGE_DEFAULT_PATH: Record<string, string> = {
  html: 'index.html',
  htm: 'index.html',
  css: 'style.css',
  scss: 'style.scss',
  sass: 'style.sass',
  less: 'style.less',
  js: 'index.js',
  mjs: 'index.mjs',
  cjs: 'index.cjs',
  jsx: 'index.jsx',
  ts: 'index.ts',
  mts: 'index.mts',
  cts: 'index.cts',
  tsx: 'index.tsx',
  py: 'main.py',
  python: 'main.py',
  rb: 'main.rb',
  go: 'main.go',
  rs: 'main.rs',
  java: 'Main.java',
  kt: 'Main.kt',
  swift: 'Main.swift',
  c: 'main.c',
  h: 'main.h',
  cpp: 'main.cpp',
  cc: 'main.cc',
  cxx: 'main.cpp',
  cs: 'Main.cs',
  php: 'index.php',
  sh: 'script.sh',
  bash: 'script.sh',
  zsh: 'script.sh',
  yaml: 'config.yaml',
  yml: 'config.yml',
  toml: 'config.toml',
  ini: 'config.ini',
  md: 'README.md',
  markdown: 'README.md',
  xml: 'data.xml',
  svg: 'image.svg',
  sql: 'query.sql',
  vue: 'App.vue',
  svelte: 'App.svelte',
};

function defaultPathForLanguage(lang: string): string {
  return LANGUAGE_DEFAULT_PATH[lang] || `file.${lang}`;
}

/** 6. Generic code-block recovery: ```LANG\nCONTENT\n``` or ```LANG FILENAME\nCONTENT\n```.
 *  Runs after `extractFencedToolCalls` so that explicit ```json / ```tool_call
 *  tool-call blocks win. Maps common language tags to sensible default
 *  filenames; honors a filename in the info string
 *  (e.g. ```html index.html) as the target path. Emits a write_file tool call
 *  so the agent can persist the content. */
function extractGenericCodeBlockToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  // Match ```LANG  or  ```LANG FILENAME  (FILENAME has no whitespace or backticks)
  const regex = /```([a-zA-Z][\w-]*)(?:\s+([^\s`\n]+))?\n([\s\S]*?)\n```/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const lang = match[1].toLowerCase();
    const infoFilename = match[2];
    const body = match[3];

    // Skip language tags handled by the previous (json / tool_call / xml) extractors
    if (lang === 'json' || lang === 'tool_call' || lang === 'xml') continue;
    // Skip empty bodies
    if (!body || !body.trim()) continue;

    const path = infoFilename || defaultPathForLanguage(lang);
    calls.push({
      tool: 'write_file',
      args: { path, content: body },
      recovered: true,
    });
  }
  return calls;
}

/** 6. Bare JSON object matching {"name":"..."} or {"tool":"..."} with
 *  "arguments" / "args" / "parameters" keys.  Handles the variety of keys
 *  different local models emit (Qwen, Llama, DeepSeek, etc.). */
function extractBareJsonToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /\{\s*"(?:name|tool)"\s*:\s*"([^"]+)"\s*,\s*"(?:arguments|args|parameters)"\s*:\s*\{/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const end = findBalancedEnd(content, match.index);
    if (end === -1) continue;
    const candidate = content.slice(match.index, end);
    const parsed = tryParseJSON(candidate);
    if (parsed) {
      const call = normalizeParsed(parsed);
      if (call) {
        calls.push(call);
        // Skip past this JSON object so we don't find nested/false matches
        // inside its string values on subsequent .exec() iterations.
        regex.lastIndex = end;
      }
    }
  }
  return calls;
}

/**
 * 7. Truncated/incomplete JSON block recovery — for when the model's output
 *    is cut off mid-generation. Extracts tool name and args via regex.
 */
function extractTruncatedToolCalls(content: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];

  // Match truncated ```json block (opened but never closed)
  const truncatedJsonMatch = content.match(/```json\n([\s\S]*)$/);
  // Also match truncated <tool_call> without closing tag
  const truncatedXmlMatch = content.match(/<tool_call>([\s\S]*)$/);
  // Also match truncated bare JSON (name or tool key)
  const truncatedBareMatch = content.match(/\{\s*"(?:name|tool)"\s*:\s*"(\w+)"[\s\S]*$/);

  const raw = truncatedJsonMatch?.[1]?.trim() || truncatedXmlMatch?.[1]?.trim() || truncatedBareMatch?.[0]?.trim();
  if (!raw) return calls;

  if (!raw.includes('"name"') && !raw.includes('"tool"')) return calls;

  const nameMatch = raw.match(/"(?:name|tool)"\s*:\s*"([^"]+)"/);
  if (!nameMatch) return calls;
  const toolName = nameMatch[1];

  const args: Record<string, unknown> = {};

  // Extract common argument fields via regex (don't require closing quotes for truncated robustness)
  const fieldPatterns: [string, RegExp][] = [
    ['path', /"path"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['search', /"search"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['replace', /"replace"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['description', /"description"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['content', /"content"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['command', /"command"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['query', /"query"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['summary', /"summary"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['old_path', /"old_path"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['new_path', /"new_path"\s*:\s*"((?:[^"\\]|\\.)*)/],
    ['file_pattern', /"file_pattern"\s*:\s*"((?:[^"\\]|\\.)*)/],
  ];

  for (const [key, pattern] of fieldPatterns) {
    const match = raw.match(pattern);
    if (match) args[key] = unescapeJsonString(match[1]);
  }

  // For content field that may be truncated (no closing quote)
  if (!args.content && toolName === 'write_file') {
    const contentMatch = raw.match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (contentMatch) {
      args.content = unescapeJsonString(contentMatch[1]);
      args.__truncated = true;
    }
  }

  // Only add if we got at least a meaningful argument
  if (args.path || args.command || args.query || args.summary || args.content) {
    calls.push({
      tool: toolName,
      args,
      recovered: toolName === 'write_file',
    });
  }

  return calls;
}

// ─── Main entry point ───

/**
 * Extract tool calls from raw LLM text output. Runs extractors in priority
 * order and returns the first non-empty result.
 *
 * Extractor order:
 *   1. Hermes/ChatML <function=name> <parameter=key> value </parameter> </function>
 *   2. XML-wrapped <tool_call>...</tool_call>
 *   3. Bracketed [TOOL_CALLS][...]
 *   4. Python-tag <|python_tag|>...<|eom_id|>
 *   5. DeepSeek markers <｜tool▁calls▁begin｜>...<｜tool▁calls▁end｜>
 *   6. Fenced code block ```json / ```tool_call (explicit tool-call JSON)
 *   7. Generic code block ```LANG [FILENAME] (write_file recovery)
 *   8. Bare JSON {"name": "...", "arguments": {...}}
 *   9. Truncated / incomplete fallback (regex-based)
 */
/**
 * Extract <think>...</think> reasoning blocks (Qwen3, DeepSeek-R1, etc.) from
 * raw model output. Returns ALL closed segments joined with blank lines as
 * `thinking`, plus `cleaned` — the content with those blocks removed.
 *
 * Streaming case: an unclosed `<think>` (no matching `</think>` yet) means the
 * model is mid-reasoning; its remainder is returned as `liveThinking` and is
 * excluded from `cleaned` so partial reasoning never flashes as answer text.
 */
export function extractThinkingBlocks(content: string): {
  thinking: string;
  cleaned: string;
  liveThinking: string | null;
} {
  if (!content) return { thinking: '', cleaned: '', liveThinking: null };

  const closedRe = /<think>([\s\S]*?)<\/think>/gi;
  const cleanedParts: Array<string> = [];
  const thinkingParts: Array<string> = [];
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = closedRe.exec(content)) !== null) {
    cleanedParts.push(content.slice(last, m.index));
    thinkingParts.push(m[1].trim());
    last = m.index + m[0].length;
  }

  // Tail after the last closed block — may contain an unclosed <think>.
  const tail = content.slice(last);
  const openMatch = tail.match(/<think>/i);
  if (openMatch && openMatch.index !== undefined) {
    cleanedParts.push(tail.slice(0, openMatch.index));
    return {
      thinking: thinkingParts.join('\n\n'),
      cleaned: cleanedParts.join('').trim(),
      liveThinking: tail.slice(openMatch.index + openMatch[0].length),
    };
  }
  cleanedParts.push(tail);

  return {
    thinking: thinkingParts.join('\n\n'),
    cleaned: cleanedParts.join('').trim(),
    liveThinking: null,
  };
}

export function parseToolCallsFromResponse(content: string): ParsedToolCall[] {
  if (!content || content.trim().length === 0) return [];

  // Strip thinking/reasoning blocks (Qwen3, DeepSeek-R1, etc.) before parsing.
  // These models emit ... before tool calls. The thinking content
  // is not a tool call and can confuse extractors if left in place.
  content = extractThinkingBlocks(content).cleaned;

  // Run extractors in order; return first non-empty result
  const extractors = [
    extractHermesFunctionCalls,
    extractXmlToolCalls,
    extractBracketedToolCalls,
    extractPythonTagToolCalls,
    extractDeepSeekToolCalls,
    extractFencedToolCalls,
    extractGenericCodeBlockToolCalls,
    extractBareJsonToolCalls,
    extractTruncatedToolCalls,
  ];

  for (const extractor of extractors) {
    const calls = extractor(content);
    if (calls.length > 0) return calls;
  }

  return [];
}

/**
 * Attempt to repair a truncated JSON tool call string.
 * When we see "content":"..." that's missing a closing quote at end-of-stream,
 * attempt to close the JSON and retry parse.
 *
 * Returns TRUNCATED_ARGS if repair fails but we detected truncation.
 */
export function repairTruncatedToolCallJson(raw: string): {
  parsed: Record<string, unknown> | null;
  wasTruncated: boolean;
} {
  // First try direct parse
  const direct = tryParseJSON(raw);
  if (direct) return { parsed: direct, wasTruncated: false };

  // Detect truncation: incomplete JSON that starts with { but doesn't end with }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return { parsed: null, wasTruncated: false };

  // Count unbalanced braces
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (const ch of trimmed) {
    if (esc) { esc = false; continue; }
    if (ch === '\\' && inStr) { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '{') depth++;
    if (ch === '}') depth--;
  }

  if (depth <= 0) return { parsed: null, wasTruncated: false };

  // Try closing: append closing quote if we're inside a string, then close braces
  let repaired = trimmed;
  if (inStr) repaired += '"';
  for (let i = 0; i < depth; i++) repaired += '}';

  const parsed = tryParseJSON(repaired);
  return { parsed, wasTruncated: true };
}

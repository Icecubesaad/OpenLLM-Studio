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
    fixed = fixed.replace(/(["'])([\s\S]*?)\1/g, (match) => {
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

/** Unescape JSON string escape sequences (\\n → \n, \\\" → ", etc.) */
function unescapeJsonString(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

export function parseToolCallsFromResponse(content: string): Array<{
  tool: string;
  args: Record<string, unknown>;
}> {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];

  function pushParsed(raw: string) {
    const parsed = tryParseJSON(raw.trim());
    if (parsed) {
      calls.push({
        tool: (parsed.name || parsed.tool) as string,
        args: (parsed.arguments || parsed.args || parsed.parameters || {}) as Record<string, unknown>,
      });
    }
  }

  // Match patterns like: <tool_call>{...}</tool_call>
  const toolCallRegex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  let match;
  while ((match = toolCallRegex.exec(content)) !== null) {
    pushParsed(match[1]);
  }

  // Also match Ollama-style function calls: ```tool_call\n{...}\n```
  const funcCallRegex = /```tool_call\n([\s\S]*?)\n```/g;
  while ((match = funcCallRegex.exec(content)) !== null) {
    pushParsed(match[1]);
  }

  // Also match JSON code blocks that look like tool calls: ```json\n{"name":...}\n```
  const jsonBlockRegex = /```json\n([\s\S]*?)\n```/g;
  while ((match = jsonBlockRegex.exec(content)) !== null) {
    const raw = match[1].trim();
    if (raw.includes('"name"') && (raw.includes('"arguments"') || raw.includes('"args"'))) {
      pushParsed(raw);
    }
  }

  // ─── Raw (unfenced) JSON tool call recovery ───
  // After being told "NEVER write fenced code blocks", small models obey
  // and output bare JSON like: {"name": "write_file", "arguments": {...}}
  // Without this fallback, the parser finds nothing and the corrective
  // re-prompt fires, causing an infinite loop.
  if (calls.length === 0) {
    // Look for a JSON object that has "name" and "arguments" keys
    const rawJsonRegex = /\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"arguments"\s*:\s*\{/g;
    let rawMatch;
    while ((rawMatch = rawJsonRegex.exec(content)) !== null) {
      // Find the matching closing braces for the entire object
      const startIdx = rawMatch.index;
      // Try to parse from the opening { — find the balanced closing }
      let depth = 0;
      let endIdx = startIdx;
      for (let i = startIdx; i < content.length; i++) {
        if (content[i] === '{') depth++;
        else if (content[i] === '}') depth--;
        if (depth === 0) { endIdx = i + 1; break; }
      }
      const candidate = content.slice(startIdx, endIdx);
      const parsed = tryParseJSON(candidate.trim());
      if (parsed && parsed.name && (parsed.arguments || parsed.args)) {
        calls.push({
          tool: parsed.name as string,
          args: (parsed.arguments || parsed.args || parsed.parameters || {}) as Record<string, unknown>,
        });
      }
    }
  }

  // ─── Truncated/incomplete JSON block recovery ───
  // Small models often get cut off mid-generation. If a ```json block was
  // started but never closed (no trailing ```), the regex above won't match.
  // Instead of trying to repair the JSON (which is fragile), extract the tool
  // name and arguments directly using regex from the truncated string.
  if (calls.length === 0) {
    const truncatedJsonMatch = content.match(/```json\n([\s\S]*)$/);
    if (truncatedJsonMatch) {
      const raw = truncatedJsonMatch[1].trim();
      // Must have tool call structure
      if (raw.includes('"name"') && (raw.includes('"arguments"') || raw.includes('"args"'))) {
        // Extract tool name
        const nameMatch = raw.match(/"name"\s*:\s*"([^"]+)"/);
        if (nameMatch) {
          const toolName = nameMatch[1];
          const args: Record<string, unknown> = {};

          // Extract "path" argument (common to write_file, edit_file, read_file)
          const pathMatch = raw.match(/"path"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (pathMatch) args.path = unescapeJsonString(pathMatch[1]);

          // Extract "search" argument (edit_file)
          const searchMatch = raw.match(/"search"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (searchMatch) args.search = unescapeJsonString(searchMatch[1]);

          // Extract "replace" argument (edit_file)
          const replaceMatch = raw.match(/"replace"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (replaceMatch) args.replace = unescapeJsonString(replaceMatch[1]);

          // Extract "description" argument
          const descMatch = raw.match(/"description"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (descMatch) args.description = unescapeJsonString(descMatch[1]);

          // Extract "content" argument (write_file) — this is the one that
          // gets truncated most often. Grab everything we can.
          const contentMatch = raw.match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)/);
          if (contentMatch) {
            args.content = unescapeJsonString(contentMatch[1]);
          }

          // Only add if we got at least a path
          if (args.path) {
            calls.push({ tool: toolName, args });
          }
        }
      }
    }
  }

  return calls;
}

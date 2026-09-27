/**
 * Message compatibility helpers for strict OpenAI-compatible servers.
 */

/**
 * Strict OpenAI-compatible servers (llama-server with Qwen-style chat
 * templates, vLLM) reject system messages after the first history entry
 * ("System message must be at the beginning"). OpenRouter tolerates them,
 * so the runner appends working-memory refreshes and reminders as system
 * messages mid-history. Fold non-head system messages into the leading
 * system message at the send boundary: same content, accepted payload.
 */
export function foldSystemMessages<T extends { role: string; content: string }>(
  messages: T[],
): T[] {
  if (messages.length === 0 || messages[0].role !== 'system') return messages;
  const folded: string[] = [];
  const rest: T[] = [];
  for (const m of messages.slice(1)) {
    if (m.role === 'system') {
      if (m.content) folded.push(m.content);
    } else {
      rest.push(m);
    }
  }
  if (folded.length === 0) return messages;
  const head = messages[0];
  const extra = folded.join('\n\n');
  return [
    { ...head, content: extra ? `${head.content}\n\n${extra}` : head.content },
    ...rest,
  ];
}

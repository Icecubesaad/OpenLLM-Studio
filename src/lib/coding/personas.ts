/**
 * Agent Personas — custom-GPT-style presets that wrap any base model.
 *
 * A Persona bundles an extra system-prompt block, an optional preferred
 * model, and optional skill disables. Picking a persona prepends its
 * `systemPromptExtra` to the agent's system prompt (see
 * `withPersonaExtra`), optionally switches the selected model, and can
 * disable a set of skills for the session.
 *
 * Personas persist via the Rust command pair `get_personas` /
 * `save_personas`, which stores the JSON array under the
 * `agent_personas` key of the app's enterprise_config table.
 */

import { invoke } from '../tauriInvoke';

export interface AgentPersona {
  id: string;
  name: string;
  /** Single emoji shown next to the persona name in the picker. */
  emoji: string;
  description: string;
  /** Extra instructions appended to the assembled system prompt. */
  systemPromptExtra: string;
  /** Model id to switch to when the user hasn't manually overridden it. */
  preferredModel?: string;
  /** Skill ids disabled while this persona is active. */
  disabledSkillIds?: string[];
  createdAt: number;
}

/** Static emoji set offered by the manage dialog's picker. */
export const PERSONA_EMOJI_CHOICES = [
  '🤖', '🧠', '⚡', '🎯', '🐛', '📚', '🎨', '🔧',
  '🚀', '🛡️', '📊', '🧪', '💡', '🗂️', '🦉', '🐙',
] as const;

/**
 * Append a persona's extra instructions to a base system prompt.
 *
 * Pure helper so both AgentChatPanel's direct run path and AgentRunner's
 * cached prompt share one injection point. Empty/whitespace extras are a
 * no-op so a sparse persona never perturbs existing prompts.
 */
export function withPersonaExtra(basePrompt: string, extra: string | null | undefined): string {
  const trimmed = (extra ?? '').trim();
  if (!trimmed) return basePrompt;
  return `${basePrompt.replace(/\s+$/, '')}\n\n${trimmed}`;
}

/**
 * Resolve the model to use when a persona becomes active.
 *
 * The persona's preferredModel wins only when the user has not manually
 * picked a model since the last explicit persona selection — otherwise the
 * user's manual choice is respected.
 */
export function resolvePersonaModel(
  currentModel: string,
  persona: AgentPersona | null,
  userOverrodeModel: boolean,
): string {
  if (!persona?.preferredModel) return currentModel;
  if (userOverrodeModel) return currentModel;
  return persona.preferredModel;
}

/**
 * Load all saved personas. Returns [] outside Tauri or on failure so the
 * UI degrades gracefully instead of blocking the composer.
 */
export async function listPersonas(): Promise<AgentPersona[]> {
  try {
    const raw = await invoke<string | null>('get_personas');
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AgentPersona[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Persist the full persona list (JSON blob in enterprise_config). */
export async function savePersonas(personas: AgentPersona[]): Promise<void> {
  await invoke('save_personas', { personas: JSON.stringify(personas) });
}

/** Generate a fresh persona id. */
export function newPersonaId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `persona-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

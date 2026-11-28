import { describe, it, expect } from 'vitest';
import {
  AgentPhase,
  PHASE_LABELS,
  isToolAllowed,
  getDefaultNextPhase,
  canTransitionTo,
} from './agentState';

describe('agentState', () => {
  it('has human-readable labels for every phase', () => {
    for (const phase of Object.values(AgentPhase)) {
      expect(PHASE_LABELS[phase]).toBeDefined();
      expect(PHASE_LABELS[phase].length).toBeGreaterThan(0);
    }
  });

  it('allows every tool in every phase (no state machine gating)', () => {
    const tools = [
      'read_file',
      'write_file',
      'edit_file',
      'apply_patch',
      'run_command',
      'run_tests',
      'attempt_completion',
      'todowrite',
      'search_code',
      'unknown_tool',
    ];
    for (const phase of Object.values(AgentPhase)) {
      for (const tool of tools) {
        expect(isToolAllowed(phase, tool)).toBe(true);
      }
    }
  });

  it('returns null for default next phase (phases do not auto-advance)', () => {
    for (const phase of Object.values(AgentPhase)) {
      expect(getDefaultNextPhase(phase)).toBeNull();
    }
  });

  it('allows any phase transition (no transition restrictions)', () => {
    const phases = Object.values(AgentPhase);
    for (const from of phases) {
      for (const to of phases) {
        expect(canTransitionTo(from, to)).toBe(true);
      }
    }
  });
});

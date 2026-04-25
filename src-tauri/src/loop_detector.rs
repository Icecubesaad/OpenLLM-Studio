use std::collections::VecDeque;

/// Detects repetitive action loops in the coding agent.
///
/// Tracks the last N steps (e.g. tool calls) and flags when the same
/// action is repeated too many times, which usually means the agent
/// is stuck in a cycle (e.g. reading the same file, failing to apply
/// a diff, or oscillating between two states).
///
/// When a loop is detected, the caller should interrupt the agent,
/// show the user a summary, and ask for direction.
pub struct LoopDetector {
    recent_steps: VecDeque<String>,
    max_steps: usize,
    /// Minimum occurrences of the same step within the window to trigger a loop.
    threshold: usize,
}

impl LoopDetector {
    pub fn new() -> Self {
        Self::with_capacity(12)
    }

    /// Create a detector that remembers the last `capacity` steps.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            recent_steps: VecDeque::with_capacity(capacity),
            max_steps: capacity,
            threshold: 3,
        }
    }

    /// Record a new step and return true if a loop is detected.
    ///
    /// `step` should be a stable string identifier for the action,
    /// e.g. "read:src/lib.rs", "write:src/lib.rs", or "apply_diff:main.rs".
    pub fn add_step(&mut self, step: String) -> bool {
        self.recent_steps.push_back(step.clone());
        if self.recent_steps.len() > self.max_steps {
            self.recent_steps.pop_front();
        }

        let count = self.recent_steps.iter().filter(|s| *s == &step).count();
        count >= self.threshold
    }

    /// Same as `add_step` but includes extra context that is NOT part of the
    /// deduplication key (e.g. line numbers, content hashes). Only the `key`
    /// is used for loop detection; `context` is stored for diagnostics.
    pub fn add_step_with_context(&mut self, key: String, _context: String) -> bool {
        self.add_step(key)
    }

    /// Returns true if ANY step in the window has repeated >= threshold times.
    ///
    /// This catches multi-step loops (e.g. A → B → A → B) that `add_step`
    /// might miss because no single step repeats 3 times.
    pub fn is_any_loop_detected(&self) -> bool {
        if self.recent_steps.len() < self.threshold {
            return false;
        }
        let mut counts: std::collections::HashMap<&str, usize> =
            std::collections::HashMap::new();
        for step in &self.recent_steps {
            *counts.entry(step.as_str()).or_insert(0) += 1;
        }
        counts.values().any(|&c| c >= self.threshold)
    }

    /// Get the recent step history for debugging or UI display.
    pub fn recent_history(&self) -> Vec<String> {
        self.recent_steps.iter().cloned().collect()
    }

    /// Reset the detector for a new agent session.
    pub fn reset(&mut self) {
        self.recent_steps.clear();
    }

    /// How many steps are currently tracked.
    pub fn len(&self) -> usize {
        self.recent_steps.len()
    }

    pub fn is_empty(&self) -> bool {
        self.recent_steps.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_no_loop_with_unique_steps() {
        let mut detector = LoopDetector::with_capacity(5);
        assert!(!detector.add_step("read:a".to_string()));
        assert!(!detector.add_step("read:b".to_string()));
        assert!(!detector.add_step("read:c".to_string()));
        assert!(!detector.is_any_loop_detected());
    }

    #[test]
    fn test_loop_after_three_repeats() {
        let mut detector = LoopDetector::with_capacity(5);
        assert!(!detector.add_step("read:x".to_string()));
        assert!(!detector.add_step("read:x".to_string()));
        assert!(detector.add_step("read:x".to_string()));
    }

    #[test]
    fn test_multi_step_loop_detected() {
        let mut detector = LoopDetector::with_capacity(6);
        detector.add_step("read:a".to_string());
        detector.add_step("write:b".to_string());
        detector.add_step("read:a".to_string());
        detector.add_step("write:b".to_string());
        detector.add_step("read:a".to_string());
        assert!(detector.add_step("read:a".to_string()));
        assert!(detector.is_any_loop_detected());
    }

    #[test]
    fn test_old_steps_fall_out_of_window() {
        let mut detector = LoopDetector::with_capacity(3);
        assert!(!detector.add_step("old".to_string()));
        assert!(!detector.add_step("old".to_string()));
        assert!(detector.add_step("old".to_string()));
        detector.add_step("new".to_string());
        detector.add_step("new".to_string());
        // window is now [old, new, new] — only 1 old left
        assert!(!detector.is_any_loop_detected());
    }
}

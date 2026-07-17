/**
 * Real-LLM eval task definitions.
 *
 * These tasks are designed to be run against a real LLM by a later harness.
 * Each task exports an `EvalTask` descriptor plus a small sanity test suite.
 */

export { addComponentTask } from './add-component.test';
export { fixBugTask } from './fix-bug.test';
export { refactorTask } from './refactor.test';

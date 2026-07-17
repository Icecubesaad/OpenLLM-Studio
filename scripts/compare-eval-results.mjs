#!/usr/bin/env node
/**
 * Compare two eval result JSON files and report improvements/regressions.
 *
 * Usage:
 *   node scripts/compare-eval-results.mjs <baseline-results.json> <current-results.json>
 *
 * Exit code:
 *   0 if no regressions, 1 otherwise.
 */
function usage() {
  console.error('Usage: node scripts/compare-eval-results.mjs <baseline-results.json> <current-results.json>');
}

function loadReport(path) {
  if (!path) {
    usage();
    process.exit(2);
  }
  try {
    const raw = readFileSync(path, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Failed to load ${path}: ${err.message}`);
    process.exit(2);
  }
}

import { readFileSync } from 'fs';

function taskStatus(result) {
  if (typeof result.passed === 'boolean') {
    return result.passed;
  }
  if (Array.isArray(result.expectationResults)) {
    return result.expectationResults.every((e) => e.passed === true);
  }
  if (Array.isArray(result.expectations)) {
    return result.expectations.every((e) => e.passed === true);
  }
  return false;
}

function taskMap(report) {
  const list = Array.isArray(report) ? report : Array.isArray(report.results) ? report.results : [];
  const map = new Map();
  for (const result of list) {
    const id = result.taskId || result.id;
    if (!id) {
      continue;
    }
    map.set(id, { passed: taskStatus(result), result });
  }
  return map;
}

function fmtTask(id, baseline, current) {
  return `  ${id}: baseline=${baseline ? 'PASS' : 'FAIL'}, current=${current ? 'PASS' : 'FAIL'}`;
}

async function main() {
  const [baselinePath, currentPath] = process.argv.slice(2);
  if (!baselinePath || !currentPath) {
    usage();
    process.exit(2);
  }

  const baselineReport = loadReport(baselinePath);
  const currentReport = loadReport(currentPath);

  const baseline = taskMap(baselineReport);
  const current = taskMap(currentReport);

  const regressions = [];
  const improvements = [];
  const unchanged = [];
  const added = [];

  for (const [id, cur] of current) {
    if (!baseline.has(id)) {
      added.push({ id, ...cur });
      continue;
    }
    const base = baseline.get(id);
    if (base.passed && !cur.passed) {
      regressions.push({ id, base: base.passed, cur: cur.passed });
    } else if (!base.passed && cur.passed) {
      improvements.push({ id, base: base.passed, cur: cur.passed });
    } else {
      unchanged.push({ id, base: base.passed, cur: cur.passed });
    }
  }

  const removed = [];
  for (const [id, base] of baseline) {
    if (!current.has(id)) {
      removed.push({ id, base: base.passed });
    }
  }

  const baselinePassed = [...baseline.values()].filter((t) => t.passed).length;
  const baselineTotal = baseline.size;
  const currentPassed = [...current.values()].filter((t) => t.passed).length;
  const currentTotal = current.size;

  console.log(`Baseline: ${baselinePassed}/${baselineTotal} passed`);
  console.log(`Current:  ${currentPassed}/${currentTotal} passed`);
  console.log('');

  console.log(`Regressions: ${regressions.length}`);
  for (const r of regressions) {
    console.log(fmtTask(r.id, r.base, r.cur));
  }
  console.log('');

  console.log(`Improvements: ${improvements.length}`);
  for (const i of improvements) {
    console.log(fmtTask(i.id, i.base, i.cur));
  }
  console.log('');

  console.log(`Unchanged: ${unchanged.length}`);
  console.log(`Added tasks: ${added.length}`);
  for (const a of added) {
    console.log(`  ${a.id}: current=${a.passed ? 'PASS' : 'FAIL'}`);
  }
  console.log(`Removed tasks: ${removed.length}`);
  for (const r of removed) {
    console.log(`  ${r.id}: baseline=${r.base ? 'PASS' : 'FAIL'}`);
  }
  console.log('');

  if (regressions.length > 0) {
    console.error(`${regressions.length} regression(s) detected.`);
    process.exit(1);
  }

  console.log('No regressions detected.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});

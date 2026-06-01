#!/usr/bin/env node
/**
 * Bump the app version across all config files, commit, and tag.
 *
 * Usage:
 *   node scripts/bump-version.js 0.2.0
 *   node scripts/bump-version.js 0.2.0 --no-commit   # only edit files
 */

import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const root = join(__dirname, '..');

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node scripts/bump-version.js <version>');
  console.error('Example: node scripts/bump-version.js 0.2.0');
  process.exit(1);
}

const noCommit = process.argv.includes('--no-commit');

function bump(file, replacer) {
  const path = join(root, file);
  const content = readFileSync(path, 'utf-8');
  const updated = replacer(content, version);
  writeFileSync(path, updated);
  console.log(`  ✓ ${file} → ${version}`);
}

console.log(`\nBumping to v${version}...\n`);

bump('src-tauri/tauri.conf.json', (c, v) => c.replace(/"version": "[^"]+"/, `"version": "${v}"`));
bump('src-tauri/Cargo.toml', (c, v) => c.replace(/^version = "[^"]+"/m, `version = "${v}"`));
bump('package.json', (c, v) => c.replace(/"version": "[^"]+"/, `"version": "${v}"`));
bump('src/lib/release.ts', (c, v) => c.replace(/APP_VERSION = '[^']+'/, `APP_VERSION = '${v}'`));

console.log('\n  All files updated.');

if (noCommit) {
  console.log('  Skipped git commit & tag (--no-commit)\n');
  process.exit(0);
}

try {
  execSync('git diff --quiet', { cwd: root });
} catch {
  console.log('  Staging changes...');
  execSync('git add src-tauri/tauri.conf.json src-tauri/Cargo.toml package.json src/lib/release.ts', { cwd: root });
  execSync(`git commit -m "chore(release): v${version}"`, { cwd: root });

  const tag = `v${version}`;
  console.log(`  Creating tag ${tag}...`);
  execSync(`git tag -a ${tag} -m "Release ${tag}"`, { cwd: root });

  console.log(`\n  Done. Now push with:`);
  console.log(`  git push origin main --tags\n`);
}

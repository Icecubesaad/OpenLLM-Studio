/**
 * E2E wiring test: verifies that every invoke() call in tauri.ts maps to a
 * registered Tauri command. This catches the class of bug where the frontend
 * calls a command that the backend doesn't expose (runtime crash).
 *
 * This test reads the lib.rs handler registration and cross-references it
 * against the invoke() strings in tauri.ts.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const ZCODE_ROOT = path.resolve(__dirname, '../../..');
const LIB_RS = path.join(ZCODE_ROOT, 'src-tauri/src/lib.rs');
const TAURI_TS = path.join(ZCODE_ROOT, 'src/lib/tauri.ts');

function extractRegisteredCommands(): Set<string> {
  const content = fs.readFileSync(LIB_RS, 'utf-8');
  const handlerMatch = content.match(
    /invoke_handler\s*\(\s*tauri::generate_handler!\s*\[(.*?)\]\s*\)/s
  );
  if (!handlerMatch) throw new Error('Could not find generate_handler! block');

  const block = handlerMatch[1];
  const commands = new Set<string>();
  // Match `module::function_name,` or bare `function_name,`
  const regex = /(?:[a-z_][\w]*::)?([a-z_][\w]*)\s*,?/g;
  let m;
  while ((m = regex.exec(block)) !== null) {
    const name = m[1];
    if (name && name !== 'tauri') commands.add(name);
  }

  // Some handlers are registered under an explicit IPC name via
  // #[tauri::command(rename = "...")] (the Rust function has a different
  // identifier). Collect those names from the Rust sources too.
  const rustDir = path.join(ZCODE_ROOT, 'src-tauri/src');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : entry.name.endsWith('.rs') ? [full] : [];
    });
  for (const file of walk(rustDir)) {
    const src = fs.readFileSync(file, 'utf-8');
    const renameRegex = /#\[tauri::command\([^)]*rename\s*=\s*"([^"]+)"[^)]*\)\]/g;
    let renamed;
    while ((renamed = renameRegex.exec(src)) !== null) commands.add(renamed[1]);
  }
  return commands;
}

function extractInvokedCommands(): Set<string> {
  const content = fs.readFileSync(TAURI_TS, 'utf-8');
  const commands = new Set<string>();
  // Match invoke<Type>('name') or invoke('name') or invoke<Type>("name")
  const regex = /invoke(?:<[^>]*>)?\(['"]([a-z_][a-z0-9_]*)['"]/g;
  let m;
  while ((m = regex.exec(content)) !== null) {
    commands.add(m[1]);
  }
  return commands;
}

describe('B2B command wiring', () => {
  const registered = extractRegisteredCommands();
  const invoked = extractInvokedCommands();

  it('should have registered commands in lib.rs', () => {
    expect(registered.size).toBeGreaterThan(100);
  });

  it('should have invoked commands in tauri.ts', () => {
    expect(invoked.size).toBeGreaterThan(20);
  });

  it('every invoke() call should map to a registered backend command', () => {
    const broken: string[] = [];
    for (const cmd of invoked) {
      if (!registered.has(cmd)) {
        broken.push(cmd);
      }
    }
    if (broken.length > 0) {
      // Print which commands are broken for debugging
      console.error(`Broken frontend→backend commands (${broken.length}):`);
      broken.forEach((c) => console.error(`  ${c}`));
    }
    expect(broken).toEqual([]);
  });

  it('cluster commands should be registered', () => {
    const clusterCmds = [
      'list_workers',
      'add_worker_by_ip',
      'discover_workers',
      'remove_worker',
      'regenerate_worker_token',
      'get_cluster_status',
      'get_cluster_metrics',
      'get_cluster_tls_state',
      'rotate_cluster_tls',
      'set_cluster_mode_enabled',
      'get_cluster_audit_log',
    ];
    for (const cmd of clusterCmds) {
      expect(registered.has(cmd)).toBe(true);
    }
  });

  it('SSO commands should be registered', () => {
    const ssoCmds = [
      'configure_sso',
      'get_sso_config',
      'is_sso_enabled',
      'begin_oidc_auth',
      'complete_oidc_auth',
      'process_saml_response',
      'get_sso_session',
      'has_valid_sso_session',
      'sso_sign_out',
    ];
    for (const cmd of ssoCmds) {
      expect(registered.has(cmd)).toBe(true);
    }
  });

  it('GDPR commands should be registered', () => {
    expect(registered.has('export_user_data')).toBe(true);
    expect(registered.has('erase_user_data')).toBe(true);
  });

  it('enforcement commands should be registered', () => {
    expect(registered.has('sync_team_enforcement')).toBe(true);
    expect(registered.has('get_enforced_restrictions')).toBe(true);
    expect(registered.has('check_feature_allowed')).toBe(true);
  });

  it('IT admin commands should be registered', () => {
    const itCmds = [
      'apply_deployment_config_command',
      'load_deployment_config_command',
      'get_auto_update_config_command',
      'set_auto_update_config_command',
      'get_proxy_config_command',
      'export_gpo_template_command',
      'generate_it_usage_report_command',
    ];
    for (const cmd of itCmds) {
      expect(registered.has(cmd)).toBe(true);
    }
  });
});

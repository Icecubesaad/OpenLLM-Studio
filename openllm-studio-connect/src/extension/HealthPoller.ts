import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { HealthStatus } from '../shared/types';

const execAsync = promisify(exec);

// Possible exe names for the Tauri app on Windows
const WINDOWS_PROCESS_NAMES = [
  'OpenLLM Studio',
  'openllm-studio',
  'openllm_studio',
  'OpenLLM_Studio',
];

export class HealthPoller {
  private intervalHandle: NodeJS.Timeout | null = null;
  private currentStatus: HealthStatus = 'disconnected';

  constructor(
    private readonly onStatusChange: (status: HealthStatus) => void,
    private readonly intervalMs: number = 10_000
  ) {}

  start(): void {
    this.checkNow().catch(() => {});
    this.intervalHandle = setInterval(() => {
      this.checkNow().catch(() => {});
    }, this.intervalMs);
  }

  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  async checkNow(): Promise<HealthStatus> {
    const status = await this.detectAppRunning();
    this.updateStatus(status);
    return status;
  }

  private updateStatus(newStatus: HealthStatus): void {
    if (newStatus !== this.currentStatus) {
      this.currentStatus = newStatus;
      this.onStatusChange(newStatus);
    }
  }

  private async detectAppRunning(): Promise<HealthStatus> {
    try {
      if (process.platform === 'win32') {
        return await this.detectWindows();
      } else if (process.platform === 'darwin') {
        return await this.detectMac();
      } else {
        return await this.detectLinux();
      }
    } catch {
      return 'disconnected';
    }
  }

  private async detectWindows(): Promise<HealthStatus> {
    try {
      // Use WMIC to list all running processes and search for openllm
      const { stdout } = await execAsync(
        'wmic process get Name,ExecutablePath /format:csv',
        { timeout: 5000 }
      );
      const lower = stdout.toLowerCase();
      if (
        lower.includes('openllm') ||
        lower.includes('openllm-studio') ||
        lower.includes('openllm_studio')
      ) {
        return 'connected';
      }
    } catch {
      // WMIC failed, try tasklist
    }

    try {
      const { stdout } = await execAsync('tasklist /FO CSV /NH', { timeout: 5000 });
      const lower = stdout.toLowerCase();
      if (lower.includes('openllm')) {
        return 'connected';
      }
    } catch {
      // tasklist failed too
    }

    // Final fallback: check if the app data dir was modified in the last 5 minutes
    // (indicates the app was recently running)
    return await this.checkAppDataRecent() ? 'connected' : 'disconnected';
  }

  private async detectMac(): Promise<HealthStatus> {
    try {
      const { stdout } = await execAsync('ps aux', { timeout: 5000 });
      const lower = stdout.toLowerCase();
      if (lower.includes('openllm') || lower.includes('openllm-studio')) {
        return 'connected';
      }
    } catch {}
    return 'disconnected';
  }

  private async detectLinux(): Promise<HealthStatus> {
    try {
      const { stdout } = await execAsync('ps aux', { timeout: 5000 });
      const lower = stdout.toLowerCase();
      if (lower.includes('openllm') || lower.includes('openllm-studio')) {
        return 'connected';
      }
    } catch {}
    return 'disconnected';
  }

  /**
   * Fallback: check if the app data directory was modified recently.
   * The Tauri app writes to its data dir while running (DB updates, logs, etc.)
   */
  private async checkAppDataRecent(): Promise<boolean> {
    try {
      const home = os.homedir();
      let appDataDir: string;

      if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
        appDataDir = path.join(appData, 'com.openllm.studio');
      } else if (process.platform === 'darwin') {
        appDataDir = path.join(home, 'Library', 'Application Support', 'com.openllm.studio');
      } else {
        appDataDir = path.join(home, '.local', 'share', 'com.openllm.studio');
      }

      const dbPath = path.join(appDataDir, 'openllm_studio.db');
      const stat = await fs.stat(dbPath);
      const ageMs = Date.now() - stat.mtimeMs;
      // If DB was modified in the last 2 minutes, app is likely running
      return ageMs < 2 * 60 * 1000;
    } catch {
      return false;
    }
  }
}

export const APP_VERSION = '2.0.0';
export const RELEASE_MANIFEST_URL = 'https://openllm.studio/version.json';

export interface ReleaseManifest {
  latestVersion: string;
  downloadUrl: string;
  notes?: string;
}

function normalizeVersion(version: string): number[] {
  return version
    .replace(/^v/i, '')
    .split('.')
    .map((segment) => Number.parseInt(segment, 10) || 0);
}

export function isRemoteVersionNewer(currentVersion: string, remoteVersion: string): boolean {
  const current = normalizeVersion(currentVersion);
  const remote = normalizeVersion(remoteVersion);
  const maxLength = Math.max(current.length, remote.length);

  for (let index = 0; index < maxLength; index += 1) {
    const currentPart = current[index] ?? 0;
    const remotePart = remote[index] ?? 0;

    if (remotePart > currentPart) {
      return true;
    }

    if (remotePart < currentPart) {
      return false;
    }
  }

  return false;
}

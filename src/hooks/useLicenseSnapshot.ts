import { useCallback, useEffect, useState } from 'react';
import { getLicenseInfo } from '../lib/tauri';
import { useAppStore } from '../store/appStore';
import { deriveStatus, normalizeLicense, type LicenseSnapshot, type LicenseStatus } from '../lib/licenseState';

export interface LicenseSnapshotState {
  snapshot: LicenseSnapshot | null;
  status: LicenseStatus;
  loading: boolean;
  /** Set when the backend could not be asked (distinct from "no licence"). */
  error: string | null;
  refresh: () => Promise<LicenseSnapshot | null>;
}

/**
 * Full licence record (expiry, offline grace, seats) from the backend. The
 * zustand store only keeps tier + email; anything about renewal needs this.
 */
export function useLicenseSnapshot(): LicenseSnapshotState {
  const checkLicense = useAppStore((s) => s.checkLicense);
  const [snapshot, setSnapshot] = useState<LicenseSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = normalizeLicense(await getLicenseInfo());
      setSnapshot(next);
      await checkLicense();
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setLoading(false);
    }
  }, [checkLicense]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { snapshot, status: deriveStatus(snapshot), loading, error, refresh };
}

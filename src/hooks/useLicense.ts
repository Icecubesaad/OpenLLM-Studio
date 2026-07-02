import { useEffect, useState } from 'react';
import { getLicenseInfo, getFeatureFlags, type LicenseInfo, type LicenseTier } from '../lib/tauri';

export interface UseLicenseResult {
  license: LicenseInfo | null;
  tier: LicenseTier;
  isLoading: boolean;
  error: string | null;
  featureFlags: Record<string, boolean>;
  semanticSearchEnabled: boolean;
  refresh: () => Promise<void>;
}

export function useLicense(): UseLicenseResult {
  const [license, setLicense] = useState<LicenseInfo | null>(null);
  const [featureFlags, setFeatureFlags] = useState<Record<string, boolean>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [licenseInfo, flags] = await Promise.all([
        getLicenseInfo(),
        getFeatureFlags(),
      ]);
      setLicense(licenseInfo);
      setFeatureFlags(flags);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const tier = license?.tier ?? 'Free';
  const semanticSearchEnabled = featureFlags.semantic_search ?? false;

  return {
    license,
    tier,
    isLoading,
    error,
    featureFlags,
    semanticSearchEnabled,
    refresh,
  };
}

import { useEffect, useState } from 'react';
import { useAppStore } from '../store/appStore';
import { getClusterStatus } from '../lib/tauri';
import { estimateModelVramGb } from '../lib/modelSize';

interface ClusterOffloadCheckResult {
  /** Estimated VRAM required for the model, in GB. */
  estimatedVramGb: number;
  /** Local VRAM available, in GB. */
  localVramGb: number;
  /** True when local VRAM is insufficient and cluster mode is enabled. */
  shouldSuggestCluster: boolean;
  /** Whether the cluster status check is still in flight. */
  isChecking: boolean;
}

/**
 * Determines whether cluster offload should be suggested for a model.
 *
 * The check is only positive when:
 *  - we know the local GPU VRAM
 *  - we can estimate the model's VRAM requirement
 *  - the model needs more VRAM than is available locally
 *  - cluster mode is enabled
 */
export function useClusterOffloadCheck(
  modelId: string,
  sizeHint?: string | number
): ClusterOffloadCheckResult {
  const hardwareInfo = useAppStore((state) => state.hardwareInfo);
  const [clusterEnabled, setClusterEnabled] = useState(false);
  const [isChecking, setIsChecking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setIsChecking(true);

    getClusterStatus()
      .then((status) => {
        if (!cancelled) {
          setClusterEnabled(status.enabled);
        }
      })
      .catch((err) => {
        console.error('Failed to get cluster status:', err);
      })
      .finally(() => {
        if (!cancelled) {
          setIsChecking(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const estimatedVramGb = estimateModelVramGb(modelId, sizeHint);
  const localVramGb =
    hardwareInfo?.usable_vram_gb ?? hardwareInfo?.vram_gb ?? 0;

  const shouldSuggestCluster =
    clusterEnabled &&
    localVramGb > 0 &&
    estimatedVramGb > 0 &&
    estimatedVramGb > localVramGb;

  return {
    estimatedVramGb,
    localVramGb,
    shouldSuggestCluster,
    isChecking,
  };
}

import { useEffect, useState } from 'react';
import { getLoadedModel } from '../lib/tauri';
import { useAppStore } from '../store/appStore';

export function useLoadedModel() {
  const [isLoading, setIsLoading] = useState(true);
  const { loadedModel, setLoadedModel, currentConversationId } = useAppStore();

  const refreshLoadedModel = async (silent = false) => {
    if (!silent) {
      setIsLoading(true);
    }

    try {
      const model = await getLoadedModel();
      setLoadedModel(model);
    } catch (err) {
      console.error('Failed to get loaded model:', err);
      setLoadedModel(null);
    } finally {
      if (!silent) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    refreshLoadedModel();
    
    // Poll every 10 seconds
    const interval = setInterval(() => {
      void refreshLoadedModel(true);
    }, 10000);
    
    return () => clearInterval(interval);
  }, []);

  // Refresh when conversation switches
  useEffect(() => {
    if (currentConversationId) {
      void refreshLoadedModel(true);
    }
  }, [currentConversationId]);

  return {
    loadedModel,
    isLoading,
  };
}

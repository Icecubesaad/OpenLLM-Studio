import { useEffect, useRef, useState } from 'react';
import { checkOllamaHealth } from '../lib/tauri';
import { useAppStore } from '../store/appStore';

export function useOllamaHealth() {
  const [isChecking, setIsChecking] = useState(true);
  const { ollamaConnected, ollamaVersion, setOllamaConnected, setOllamaVersion } = useAppStore();
  // The health check runs on mount + every 30s. In browser/dev mode (no
  // embedded runtime) EVERY probe used to console.error, burying real errors
  // under repeated noise. Log only on state TRANSITIONS.
  const lastLoggedState = useRef<string | null>(null);

  const checkHealth = async () => {
    setIsChecking(true);
    try {
      const version = await checkOllamaHealth();
      if (lastLoggedState.current !== 'up') {
        console.info('[ollama-health] runtime reachable');
        lastLoggedState.current = 'up';
      }
      setOllamaConnected(true);
      setOllamaVersion(version.version);
    } catch (error) {
      if (lastLoggedState.current !== 'down') {
        console.warn('Local runtime health check failed:', error instanceof Error ? error.message : error);
        lastLoggedState.current = 'down';
      }
      setOllamaConnected(false);
      setOllamaVersion(null);
      console.error('Local runtime health check failed:', error);
    } finally {
      setIsChecking(false);
    }
  };

  useEffect(() => {
    checkHealth();
    // The local runtime can start/stop at any time — poll periodically and
    // refresh when the user returns to the app so the badge stays truthful.
    const interval = setInterval(checkHealth, 30_000);
    const onFocus = () => checkHealth();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  return {
    ollamaConnected,
    ollamaVersion,
    isChecking,
    retry: checkHealth,
  };
}

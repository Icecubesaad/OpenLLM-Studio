import { useState, useEffect } from 'react';
import { useAppStore } from '../store/appStore';
import { validateLicensePeriodic, getWhopCheckoutUrl } from '../lib/tauri';

export function LicenseActivation() {
  const { licenseTier, licenseEmail, licenseLoading, activateLicense, checkLicense, addToast } = useAppStore();
  const [key, setKey] = useState('');
  const [activating, setActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastValidated, setLastValidated] = useState<string | null>(null);

  useEffect(() => {
    const runValidation = async () => {
      try {
        await validateLicensePeriodic();
        setLastValidated(new Date().toLocaleString());
      } catch (e) {
        console.error('License validation failed:', e);
      }
    };
    runValidation();
    const interval = setInterval(runValidation, 24 * 60 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const isProOrAbove = licenseTier !== 'free';

  const handleActivate = async () => {
    if (!key.trim()) return;
    setActivating(true);
    setError(null);
    try {
      const info = await activateLicense(key.trim());
      addToast(`${info.tier} license activated`, 'success');
      setKey('');
    } catch (e) {
      setError(String(e));
    } finally {
      setActivating(false);
    }
  };

  return (
    <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6">
      <div className="flex items-center justify-between mb-5">
        <h3 className="text-base font-medium text-[#eef3f8]">License</h3>
        <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium border ${
          isProOrAbove ? 'bg-emerald-900/20 text-emerald-400 border-emerald-800/30' : 'bg-gray-800/30 text-gray-400 border-gray-700/30'
        }`}>
          {licenseTier === 'free' ? 'Free' : licenseTier === 'pro' ? 'Pro' : licenseTier === 'team' ? 'Team' : 'Enterprise'}
        </span>
      </div>

      {isProOrAbove && licenseEmail && (
        <p className="text-xs text-[#627181] mb-4">Licensed to {licenseEmail}</p>
      )}

      {lastValidated && (
        <p className="text-[10px] text-[#627181]">Last validated: {lastValidated}</p>
      )}

      {!isProOrAbove ? (
        <div className="space-y-4">
          <p className="text-xs text-[#627181]">
            Unlock unlimited agent sessions, all MCP servers, and cloud provider support.
          </p>
          <div className="flex gap-3">
            <input
              type="text"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="Enter your license key (PRO-xxx, TEAM-xxx, or ENT-xxx)"
              className="flex-1 px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
              onKeyDown={(e) => e.key === 'Enter' && handleActivate()}
            />
            <button
              onClick={handleActivate}
              disabled={activating || !key.trim()}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {activating ? 'Activating...' : 'Activate'}
            </button>
          </div>
          {error && <p className="text-xs text-red-400">{error}</p>}
          <div className="pt-2 border-t border-[rgba(214,228,243,0.07)]">
            <p className="text-[10px] text-[#627181] mb-2">Need a license?</p>
            <div className="flex flex-wrap gap-2">
              {['pro', 'pro_plus', 'team'].map((t) => (
                <button
                  key={t}
                  onClick={async () => {
                    try {
                      const url = await getWhopCheckoutUrl(t);
                      window.open(url, '_blank');
                    } catch (e) {
                      console.error(e);
                    }
                  }}
                  className="px-3 py-1.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-[10px] font-medium transition-colors"
                >
                  Buy {t === 'pro_plus' ? 'Pro+' : t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={() => checkLicense()} className="text-xs text-[#627181] hover:text-[#8d9cac] underline transition-colors">
              {licenseLoading ? 'Checking...' : 'Refresh license'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-emerald-400/80">All {licenseTier} features unlocked.</p>
        </div>
      )}
    </div>
  );
}

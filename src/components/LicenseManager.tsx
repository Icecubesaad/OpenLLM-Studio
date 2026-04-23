import { useState, useEffect } from 'react';
import { activateLicense, deactivateLicense, getSubscriptionStatus, type LicenseInfo } from '../lib/coding/tauri';

export function LicenseManager() {
  const [licenseKey, setLicenseKey] = useState('');
  const [licenseInfo, setLicenseInfo] = useState<LicenseInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    loadLicenseInfo();
  }, []);

  const loadLicenseInfo = async () => {
    try {
      const info = await getSubscriptionStatus();
      setLicenseInfo(info);
    } catch (err) {
      console.error('Failed to load license info:', err);
    }
  };

  const handleActivate = async () => {
    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const info = await activateLicense(licenseKey.trim());
      setLicenseInfo(info);
      setSuccess('License activated successfully!');
      setLicenseKey('');
    } catch (err) {
      setError(`${err}`);
    } finally {
      setLoading(false);
    }
  };

  const handleDeactivate = async () => {
    if (!confirm('Are you sure you want to deactivate your Pro license?')) return;

    setLoading(true);
    setError('');

    try {
      await deactivateLicense();
      setLicenseInfo(null);
      setSuccess('License deactivated successfully');
    } catch (err) {
      setError(`${err}`);
    } finally {
      setLoading(false);
    }
  };

  const isActive = licenseInfo?.status === 'active' || licenseInfo?.status === 'trialing';

  return (
    <div className="space-y-4">
      {licenseInfo && isActive ? (
        <div className="bg-[#1F1F1F] border border-[#333333] p-4 rounded-lg space-y-2">
          <div className="flex justify-between items-center">
            <span className="font-medium text-white">Status:</span>
            <span className="text-[#5a9a6e]">Active</span>
          </div>

          {licenseInfo.plan_name && (
            <div className="flex justify-between items-center">
              <span className="font-medium text-white">Plan:</span>
              <span className="text-[#B1ADA1]">{licenseInfo.plan_name}</span>
            </div>
          )}

          {licenseInfo.customer_email && (
            <div className="flex justify-between items-center">
              <span className="font-medium text-white">Email:</span>
              <span className="text-[#B1ADA1]">{licenseInfo.customer_email}</span>
            </div>
          )}

          <div className="pt-2">
            <h3 className="font-medium mb-2 text-white">Enabled Features:</h3>
            <ul className="list-disc list-inside text-sm space-y-1 text-[#B1ADA1]">
              <li>Hardware-Aware Model Wizard</li>
              <li>Coding Super-Agent</li>
              <li>Performance Dashboard</li>
              <li>Personalization Engine</li>
              <li>Compliance Suite</li>
            </ul>
          </div>

          <button
            onClick={handleDeactivate}
            disabled={loading}
            className="w-full mt-4 px-4 py-2 bg-[#c45c5c] text-white rounded-lg hover:bg-[#b44c4c] disabled:opacity-50 transition-all"
          >
            Deactivate License
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-[#B1ADA1]">
            Enter your Pro license key to unlock premium features.
          </p>

          <div>
            <input
              type="text"
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value)}
              placeholder="Enter Whop license key..."
              className="w-full px-3 py-2 bg-[#1F1F1F] border border-[#333333] rounded-lg text-white placeholder-[#B1ADA1] focus:outline-none focus:border-[#C15F3C]"
              disabled={loading}
            />
          </div>

          <button
            onClick={handleActivate}
            disabled={loading || !licenseKey.trim()}
            className="w-full px-4 py-2 bg-[#C15F3C] text-white rounded-lg hover:bg-[#A84E2F] disabled:opacity-50 transition-all"
          >
            {loading ? 'Activating...' : 'Activate License'}
          </button>

          <a
            href="https://whop.com/openllm"
            target="_blank"
            rel="noopener noreferrer"
            className="block text-center text-sm text-[#C15F3C] hover:underline"
          >
            Upgrade to Pro — $9/mo or $79/yr
          </a>

          <a
            href="https://whop.com/@me/settings/memberships/"
            target="_blank"
            rel="noopener noreferrer"
            className="block text-center text-xs text-[#888] hover:text-[#B1ADA1]"
          >
            Manage your membership
          </a>
        </div>
      )}

      {error && (
        <div className="p-3 bg-[#1F1F1F] border border-[#c45c5c] text-[#c45c5c] rounded-lg">
          {error}
        </div>
      )}

      {success && (
        <div className="p-3 bg-[#1F1F1F] border border-[#5a9a6e] text-[#5a9a6e] rounded-lg">
          {success}
        </div>
      )}
    </div>
  );
}

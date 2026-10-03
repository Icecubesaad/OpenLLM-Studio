import { useAppStore } from '../store/appStore';

const FEATURES: Record<string, { title: string; desc: string }> = {
  agent_sessions: { title: 'Unlimited Agent Sessions', desc: "You've used all your free sessions. Upgrade for unlimited access." },
  mcp_servers: { title: 'More MCP Servers', desc: 'Free tier is limited to 2 active MCP servers. Upgrade for access to all 20+.' },
  cloud_providers: { title: 'Cloud Provider Support', desc: 'Free tier uses local models only. Upgrade to use OpenRouter, OpenAI, and Claude.' },
  compliance_export: { title: 'Compliance Exports', desc: 'GDPR and HIPAA exports require Pro and above.' },
};

export function UpgradeModal() {
  const { showUpgradeBanner, upgradeBannerFeature, dismissUpgradeBanner } = useAppStore();
  if (!showUpgradeBanner) return null;

  const f = upgradeBannerFeature ? FEATURES[upgradeBannerFeature] : null;

  // APP-06: "Enter License Key" should open Settings, not just dismiss.
  // App listens for navigate-to-chat; use a parallel settings event.
  const goToSettings = () => {
    dismissUpgradeBanner();
    window.dispatchEvent(new CustomEvent('navigate-to-settings'));
  };

  return (
    <div className="fixed top-10 left-2 right-2 bottom-2 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm rounded-xl">
      <div className="w-full max-w-md bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 shadow-2xl">
        <h2 className="text-base font-medium text-[#eef3f8] mb-2">{f?.title ?? 'Upgrade Required'}</h2>
        <p className="text-sm text-[#627181] mb-6">{f?.desc ?? 'This feature requires a higher license tier.'}</p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={goToSettings}
            className="flex-1 px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors"
          >
            Open Settings
          </button>
          <button
            type="button"
            onClick={dismissUpgradeBanner}
            className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { ModelLibraryTabs } from '../components/ModelLibraryTabs';
import { ModelWizard } from '../components/ModelWizard';

export function ModelLibraryPage() {
  const [showWizard, setShowWizard] = useState(false);

  // Lets empty states (e.g. My Library "Model Wizard" button) open the wizard
  // without prop-drilling through the tabs.
  useEffect(() => {
    const openWizard = () => setShowWizard(true);
    window.addEventListener('openllm:show-model-wizard', openWizard);
    return () => window.removeEventListener('openllm:show-model-wizard', openWizard);
  }, []);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0b1118]">
      <CustomTitleBar />

      <div className="flex items-center justify-between px-8 py-5 border-b border-[rgba(214,228,243,0.05)] bg-[#101820]">
        <div>
          <h1 className="font-display text-2xl tracking-display text-[#d6dfe9]">Model Library</h1>
          <p className="text-xs text-[#627181] font-mono mt-0.5">Download and manage your AI models</p>
        </div>
        <div className="flex items-center gap-3">
          <img src="/animation-logo.gif" alt="" className="w-8 h-8 object-contain" />
          <button
            onClick={() => setShowWizard(true)}
            className="px-5 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors"
          >
            Get your first model — guided setup
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-hidden">
        <ModelLibraryTabs />
      </div>

      {showWizard && (
        <div className="fixed inset-x-0 top-10 bottom-0 bg-black/70 flex items-center justify-center z-50 p-6">
          <div className="bg-[#101820] rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden border border-[rgba(214,228,243,0.08)] flex flex-col">
            <div className="flex items-center justify-between px-8 py-5 border-b border-[rgba(214,228,243,0.05)]">
              <div>
                <h2 className="font-display text-xl tracking-display text-[#d6dfe9]">Model Setup Wizard</h2>
                <p className="text-xs text-[#627181] font-mono mt-0.5">Answer a few questions — we'll suggest a model that fits your computer</p>
              </div>
              <button
                onClick={() => setShowWizard(false)}
                className="text-[#8d9cac] hover:text-[#d6dfe9] hover:bg-[#1c2733] rounded-lg p-2 transition-colors"
                aria-label="Close wizard"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-8">
              <ModelWizard onClose={() => setShowWizard(false)} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

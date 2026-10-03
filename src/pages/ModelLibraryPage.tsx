import { useEffect, useRef, useState } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { ModelLibraryTabs } from '../components/ModelLibraryTabs';
import { ModelWizard } from '../components/ModelWizard';
import { OPEN_WIZARD_FLAG } from '../components/Onboarding';
import { useAppStore } from '../store/appStore';
import { fitRungs, formatGb, largestFit, memoryBudget } from '../lib/machineFit';

interface ModelLibraryPageProps {
  /** The page stays mounted once opened so downloads keep reporting progress. */
  active?: boolean;
}

export function ModelLibraryPage({ active = true }: ModelLibraryPageProps) {
  const [showWizard, setShowWizard] = useState(false);
  const hardware = useAppStore((s) => s.hardwareInfo);
  const wizardRef = useRef<HTMLDivElement>(null);

  // Lets empty states (e.g. My library "Recommend a model") open the wizard
  // without prop-drilling through the tabs.
  useEffect(() => {
    const openWizard = () => setShowWizard(true);
    window.addEventListener('openllm:show-model-wizard', openWizard);
    return () => window.removeEventListener('openllm:show-model-wizard', openWizard);
  }, []);

  // Onboarding hands off here before this page exists, so it leaves a flag.
  useEffect(() => {
    if (!active) return;
    try {
      if (sessionStorage.getItem(OPEN_WIZARD_FLAG)) {
        sessionStorage.removeItem(OPEN_WIZARD_FLAG);
        setShowWizard(true);
      }
    } catch { /* storage unavailable */ }
  }, [active]);

  useEffect(() => {
    if (!showWizard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowWizard(false);
    };
    window.addEventListener('keydown', onKey);
    wizardRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [showWizard]);

  const budget = hardware ? memoryBudget(hardware) : null;
  const top = budget ? largestFit(fitRungs(budget)) : null;
  const machineLine = hardware && budget
    ? `${hardware.selected_gpu_name || hardware.gpu_name} has ${formatGb(budget.gb)} of ${budget.kind === 'gpu' ? 'GPU memory' : 'system memory'} for models${top ? `, enough for roughly ${top.sizeB}B parameters at Q4.` : '.'}`
    : 'Download open models and run them on this computer.';

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0b1118]">
      <CustomTitleBar />

      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-[rgba(214,228,243,0.07)] bg-[#101820] px-8 py-5">
        <div className="min-w-0">
          <h1 className="font-display text-[28px] leading-none text-[#eef3f8]">Models</h1>
          <p className="mt-2 max-w-[70ch] text-[13px] text-[#8d9cac]">{machineLine}</p>
        </div>
        <button
          type="button"
          onClick={() => setShowWizard(true)}
          className="shrink-0 rounded-[10px] border border-[rgba(214,228,243,0.14)] px-4 py-2.5 text-[13px] font-medium text-[#eef3f8] transition-colors hover:bg-[#1c2733] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          Recommend a model
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <ModelLibraryTabs active={active} />
      </div>

      {showWizard && (
        <div className="fixed inset-x-0 bottom-0 top-10 z-50 flex items-center justify-center bg-black/70 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowWizard(false); }}>
          <div
            ref={wizardRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="model-wizard-title"
            tabIndex={-1}
            className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-[14px] border border-[rgba(214,228,243,0.12)] bg-[#101820] shadow-[0_24px_70px_rgba(0,0,0,0.6)] outline-none"
          >
            <div className="flex items-center justify-between border-b border-[rgba(214,228,243,0.07)] px-8 py-5">
              <div>
                <h2 id="model-wizard-title" className="font-display text-[20px] text-[#eef3f8]">Recommend a model</h2>
                <p className="mt-0.5 text-[13px] text-[#8d9cac]">Answer a few questions and we’ll suggest models that fit this computer.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                className="rounded-lg p-2 text-[#8d9cac] transition-colors hover:bg-[#1c2733] hover:text-[#eef3f8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                aria-label="Close"
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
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

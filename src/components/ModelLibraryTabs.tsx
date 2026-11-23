import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MyLibrary } from './MyLibrary';
import { HuggingFaceTab } from './HuggingFaceTab';
import { useAppStore } from '../store/appStore';

type Tab = 'my-library' | 'search';

export function ModelLibraryTabs({ active = true }: { active?: boolean }) {
  const [activeTab, setActiveTab] = useState<Tab>('my-library');
  const installedCount = useAppStore((s) => s.installedModels.length);
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ 'my-library': null, search: null });

  useEffect(() => {
    const showSearch = () => setActiveTab('search');
    window.addEventListener('openllm:show-model-search', showSearch);
    return () => window.removeEventListener('openllm:show-model-search', showSearch);
  }, []);

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'my-library', label: 'My library', count: installedCount },
    { id: 'search', label: 'Hugging Face' },
  ];

  // Arrow keys move between tabs, as a tablist should.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next: Tab = activeTab === 'my-library' ? 'search' : 'my-library';
    setActiveTab(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="flex h-full flex-col">
      <div role="tablist" aria-label="Model sources" onKeyDown={onKeyDown} className="flex gap-1 border-b border-[rgba(250,249,245,0.07)] bg-[#1a1a18] px-5">
        {tabs.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => { tabRefs.current[tab.id] = el; }}
              type="button"
              role="tab"
              id={`library-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={selected ? `library-panel-${tab.id}` : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              className={`relative px-3 py-3 text-[13px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                selected ? 'text-[#faf9f5]' : 'text-[#a09d96] hover:text-[#e8e4dc]'
              }`}
            >
              {tab.label}
              {tab.count !== undefined && tab.count > 0 && (
                <span className="ml-2 font-mono text-[11px] tabular-nums text-[#6c6a64]">{tab.count}</span>
              )}
              {selected && <span aria-hidden="true" className="absolute inset-x-3 bottom-0 h-0.5 rounded-t-full bg-[#C15F3C]" />}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab === 'my-library' ? (
          <div role="tabpanel" id="library-panel-my-library" aria-labelledby="library-tab-my-library" className="h-full overflow-y-auto">
            <MyLibrary active={active} />
          </div>
        ) : (
          <div role="tabpanel" id="library-panel-search" aria-labelledby="library-tab-search" className="h-full overflow-y-auto px-8 py-6">
            <HuggingFaceTab />
          </div>
        )}
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { MyLibrary } from './MyLibrary';
import { HuggingFaceTab } from './HuggingFaceTab';

type Tab = 'my-library' | 'search';

export function ModelLibraryTabs() {
  const [activeTab, setActiveTab] = useState<Tab>('my-library');

  useEffect(() => {
    const showSearch = () => setActiveTab('search');
    window.addEventListener('openllm:show-model-search', showSearch);
    return () => window.removeEventListener('openllm:show-model-search', showSearch);
  }, []);

  const tabs: { id: Tab; label: string }[] = [
    { id: 'my-library', label: 'My Library' },
    { id: 'search', label: 'Search' },
  ];

  return (
    <div className="flex flex-col h-full">
      <div className="flex border-b border-[rgba(250,249,245,0.05)] bg-[#1a1a18] px-2">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-5 py-3 text-xs font-medium transition-colors relative ${
                active
                  ? 'text-[#C15F3C]'
                  : 'text-[#6c6a64] hover:text-[#a09d96]'
              }`}
            >
              {tab.label}
              {active && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#C15F3C] rounded-t-full" />
              )}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-hidden">
        {activeTab === 'my-library' ? (
          <div className="h-full overflow-y-auto">
            <MyLibrary />
          </div>
        ) : (
          <div className="h-full overflow-y-auto p-6">
            <HuggingFaceTab />
          </div>
        )}
      </div>
    </div>
  );
}

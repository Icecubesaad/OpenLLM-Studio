import { useState } from 'react';
import { MyLibrary } from './MyLibrary';
import { HuggingFaceTab } from './HuggingFaceTab';

type Tab = 'my-library' | 'search';

export function ModelLibraryTabs() {
  const [activeTab, setActiveTab] = useState<Tab>('my-library');

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    {
      id: 'my-library',
      label: 'My Library',
      icon: (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 19a2 2 0 01-2-2V7a2 2 0 012-2h4l2 2h4a2 2 0 012 2v1M5 19h14a2 2 0 002-2v-5a2 2 0 00-2-2H9a2 2 0 00-2 2v5a2 2 0 01-2 2z" />
        </svg>
      ),
    },
    {
      id: 'search',
      label: 'Search',
      icon: (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
      ),
    },
  ];

  return (
    <div className="flex flex-col h-full">
      <div className="flex border-b border-dark-border bg-dark-bg-secondary px-2">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-5 py-3 font-medium transition-all relative text-sm ${
              activeTab === tab.id
                ? 'text-dark-accent'
                : 'text-dark-text-secondary hover:text-dark-text'
            }`}
          >
            <div className="flex items-center gap-2">
              {tab.icon}
              {tab.label}
            </div>
            {activeTab === tab.id && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-dark-accent rounded-t-full" />
            )}
          </button>
        ))}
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

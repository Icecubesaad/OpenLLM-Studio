export interface MainTabSwitchProps {
  active: 'editor' | 'agent';
  onChange: (tab: 'editor' | 'agent') => void;
}

export function MainTabSwitch({ active, onChange }: MainTabSwitchProps) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onChange('editor')}
        className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
          active === 'editor'
            ? 'bg-[#252320] text-[#faf9f5]'
            : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320]/50'
        }`}
      >
        Editor
      </button>
      <button
        type="button"
        onClick={() => onChange('agent')}
        className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
          active === 'agent'
            ? 'bg-[#252320] text-[#faf9f5]'
            : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320]/50'
        }`}
      >
        Agent
      </button>
    </div>
  );
}

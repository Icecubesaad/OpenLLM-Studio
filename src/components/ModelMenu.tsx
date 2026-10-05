import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  getModelDisplayName,
  type ModelOption,
  type ModelProvider,
} from '../lib/modelOptions';

export interface ModelMenuProps {
  /** Full list of available model options across providers. */
  options: ModelOption[];
  /** Currently selected model id. */
  selectedModelId: string;
  /** Called when the user picks a different model. */
  onChange: (id: string) => void;
  /** Width of the trigger button. */
  width?: number | string;
  /** Compact trigger that sits inside the composer toolbar. */
  compact?: boolean;
  /** Disable the menu (e.g. while generating). */
  disabled?: boolean;
  /** Kept for callers that pass the composer position; the menu now flips on its own. */
  position?: 'center' | 'bottom';
}

const PROVIDER_ORDER: ModelProvider[] = ['local', 'openrouter', 'openai', 'claude'];
const PROVIDER_TITLES: Record<ModelProvider, string> = {
  local: 'On this computer',
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  claude: 'Anthropic',
};
const POPOVER_WIDTH = 320;
const POPOVER_MAX_HEIGHT = 380;
/** Catalogs such as OpenRouter list hundreds of models; render a page and filter for the rest. */
const GROUP_PREVIEW = 40;
const FILTERED_LIMIT = 120;

export function ModelMenu({
  options,
  selectedModelId,
  onChange,
  width = 240,
  compact = false,
  disabled = false,
}: ModelMenuProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = selectedModelId ? options.find((m) => m.id === selectedModelId) : undefined;
  const selectedLabel = selected
    ? getModelDisplayName(selected.id)
    : getModelDisplayName(selectedModelId) || 'Select a model';

  // Visible rows, grouped by provider, as one flat list so keyboard
  // navigation can walk across group boundaries.
  const { groups, flat } = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const byProvider: Record<ModelProvider, ModelOption[]> = { local: [], openrouter: [], openai: [], claude: [] };
    for (const opt of options) {
      if (q && !`${opt.id} ${opt.name ?? ''}`.toLowerCase().includes(q)) continue;
      byProvider[opt.provider].push(opt);
    }
    const built = PROVIDER_ORDER.map((provider) => {
      const all = byProvider[provider];
      const limit = q ? FILTERED_LIMIT : GROUP_PREVIEW;
      return { provider, items: all.slice(0, limit), hidden: Math.max(0, all.length - limit) };
    }).filter((g) => g.items.length > 0);
    return { groups: built, flat: built.flatMap((g) => g.items) };
  }, [options, filter]);

  const close = (returnFocus = true) => {
    setOpen(false);
    setFilter('');
    if (returnFocus) triggerRef.current?.focus();
  };

  const openMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor({ left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right });
    const idx = flat.findIndex((o) => o.id === selectedModelId);
    setActiveIndex(idx >= 0 ? idx : 0);
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (open) filterRef.current?.focus();
  }, [open]);

  // Outside click closes; Escape is handled on the popover itself.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!popoverRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        close(false);
      }
    };
    const onResize = () => close(false);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const select = (id: string) => {
    onChange(id);
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(flat.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const opt = flat[activeIndex];
      if (opt) select(opt.id);
    }
  };

  const triggerClass = compact
    ? 'flex max-w-[220px] items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]'
    : 'relative h-10 w-full rounded-[10px] border border-[rgba(250,249,245,0.12)] bg-[#1a1a18] px-3 pr-8 text-left text-[13px] text-[#faf9f5] transition-colors hover:border-[rgba(250,249,245,0.2)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]';

  // Open upward when there is room (the composer sits at the bottom), else down.
  const openUp = anchor ? anchor.top > POPOVER_MAX_HEIGHT + 24 || anchor.top > window.innerHeight - anchor.bottom : true;
  const popoverStyle = anchor
    ? {
        width: POPOVER_WIDTH,
        left: Math.max(8, Math.min(compact ? anchor.right - POPOVER_WIDTH : anchor.left, window.innerWidth - POPOVER_WIDTH - 8)),
        ...(openUp ? { bottom: window.innerHeight - anchor.top + 8 } : { top: anchor.bottom + 8 }),
        maxHeight: Math.min(POPOVER_MAX_HEIGHT, openUp ? anchor.top - 16 : window.innerHeight - anchor.bottom - 16),
      }
    : undefined;

  let rowIndex = -1;

  return (
    <div className="relative" style={compact ? undefined : { width }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? close(false) : openMenu())}
        disabled={disabled}
        className={triggerClass}
        title={selectedLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Model: ${selectedLabel}`}
      >
        <span className="truncate">{selectedLabel}</span>
        <svg
          className={`h-3 w-3 shrink-0 text-[#6c6a64] transition-transform ${open ? 'rotate-180' : ''} ${compact ? '' : 'absolute right-3 top-1/2 -translate-y-1/2'}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            onKeyDown={onKeyDown}
            style={popoverStyle}
            className="fixed z-[150] flex flex-col overflow-hidden rounded-[14px] border border-[rgba(250,249,245,0.12)] bg-[#1a1a18] shadow-[0_16px_44px_rgba(0,0,0,0.55)]"
          >
            <div className="border-b border-[rgba(250,249,245,0.07)] p-2">
              <input
                ref={filterRef}
                type="text"
                value={filter}
                onChange={(e) => { setFilter(e.target.value); setActiveIndex(0); }}
                placeholder="Find a model"
                aria-label="Find a model"
                role="combobox"
                aria-expanded="true"
                aria-controls="model-menu-list"
                className="w-full rounded-md bg-[#0e0e0d] px-3 py-2 text-[13px] text-[#faf9f5] placeholder-[#6c6a64] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#C15F3C]/60"
              />
            </div>
            <div ref={listRef} id="model-menu-list" role="listbox" aria-label="Models" className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {options.length === 0 ? (
                <div className="px-3 py-5 text-center">
                  <p className="text-[13px] text-[#a09d96]">No models yet.</p>
                  <button
                    type="button"
                    onClick={() => {
                      close(false);
                      window.dispatchEvent(new CustomEvent('navigate-to-library'));
                    }}
                    className="mt-3 rounded-[10px] bg-[#C15F3C] px-4 py-2 text-[13px] font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D47A5A]"
                  >
                    Add a model
                  </button>
                </div>
              ) : flat.length === 0 ? (
                <p className="px-3 py-5 text-center text-[13px] text-[#a09d96]">No model matches “{filter.trim()}”.</p>
              ) : (
                groups.map((group) => (
                  <div key={group.provider} role="group" aria-label={PROVIDER_TITLES[group.provider]} className="mb-1 last:mb-0">
                    <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-[12px] font-medium text-[#6c6a64]">
                      {group.provider === 'local' && <span className="h-1.5 w-1.5 rounded-full bg-[#7ac090]" aria-hidden="true" />}
                      {PROVIDER_TITLES[group.provider]}
                    </div>
                    {group.items.map((opt) => {
                      rowIndex += 1;
                      const isActive = rowIndex === activeIndex;
                      const isSelected = opt.id === selectedModelId;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-active={isActive}
                          onClick={() => select(opt.id)}
                          onMouseMove={() => setActiveIndex(flat.indexOf(opt))}
                          title={opt.id}
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors ${isActive ? 'bg-[#252320]' : ''}`}
                        >
                          <span className="min-w-0 flex-1">
                            <span className={`block truncate text-[13px] ${isSelected ? 'text-[#faf9f5]' : 'text-[#e8e4dc]'}`}>{getModelDisplayName(opt.id)}</span>
                            {opt.description && <span className="block truncate text-[11px] text-[#6c6a64]">{opt.description}</span>}
                          </span>
                          {isSelected && (
                            <svg className="h-4 w-4 shrink-0 text-[#C15F3C]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 12l5 5L20 7" />
                            </svg>
                          )}
                        </button>
                      );
                    })}
                    {group.hidden > 0 && (
                      <p className="px-2.5 py-1.5 text-[11px] text-[#6c6a64]">
                        {group.hidden} more. Type to filter.
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

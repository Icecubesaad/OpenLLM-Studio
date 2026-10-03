import { useEffect, useRef, useState } from 'react';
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
  /** Compact mode for the empty-state. */
  compact?: boolean;
  /** Disable the menu (e.g. while generating). */
  disabled?: boolean;
  /** Position of the menu (up or down). */
  position?: 'center' | 'bottom';
}

const PROVIDER_ORDER: ModelProvider[] = ['local', 'openrouter', 'openai', 'claude'];
const PROVIDER_TITLES: Record<ModelProvider, string> = {
  local: 'Local',
  openrouter: 'OpenRouter',
  openai: 'ChatGPT',
  claude: 'Anthropic',
};

/**
 * Anthropic-style model selector:
 *   - Trigger shows the currently selected model
 *   - Dropdown lists the 4 providers (Local, OpenRouter, ChatGPT, Anthropic) as rows
 *   - Hovering a provider opens a side popover to the right with that provider's models
 */
export function ModelMenu({
  options,
  selectedModelId,
  onChange,
  width = 240,
  compact = false,
  disabled = false,
  position = 'bottom',
}: ModelMenuProps) {
  const [open, setOpen] = useState(false);
  const [hoveredProvider, setHoveredProvider] = useState<ModelProvider | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const openPopover = (provider: ModelProvider) => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setHoveredProvider(provider);
  };
  const scheduleClosePopover = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setHoveredProvider(null);
      closeTimerRef.current = null;
    }, 120);
  };

  const selected = selectedModelId ? options.find((m) => m.id === selectedModelId) : undefined;
  const selectedLabel = selected
    ? getModelDisplayName(selected.id)
    : getModelDisplayName(selectedModelId) || 'Select model';

  // Group options by provider.
  const byProvider: Record<ModelProvider, ModelOption[]> = {
    local: [],
    openrouter: [],
    openai: [],
    claude: [],
  };
  for (const opt of options) byProvider[opt.provider].push(opt);

  // Click-outside / Escape close.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setHoveredProvider(null);
      }
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        setHoveredProvider(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  const handleSelect = (id: string) => {
    onChange(id);
    setOpen(false);
    setHoveredProvider(null);
  };

  const triggerClass = compact
    ? 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-[#a5b3c1] hover:text-[#d6dfe9] hover:bg-[rgba(214,228,243,0.07)] transition-all disabled:opacity-50'
    : `relative h-10 px-3 bg-[#1e1e1c] hover:bg-[#252523] border border-[rgba(214,228,243,0.07)] hover:border-[#f7a41d] rounded-lg text-[#d6dfe9] text-sm font-medium text-left focus:outline-none focus:border-[#f7a41d] transition-all disabled:opacity-50 disabled:cursor-not-allowed`;

  const chevron = (
    <svg
      className={`w-3 h-3 text-[#627181] pointer-events-none transition-transform ${open ? 'rotate-180' : ''}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
    </svg>
  );

  return (
    <div ref={menuRef} className="relative" style={compact ? undefined : { width }}>
      <button
        type="button"
        onClick={() => {
          if (!disabled) {
            setOpen((o) => !o);
            setHoveredProvider(null);
          }
        }}
        disabled={disabled}
        className={triggerClass}
        style={compact ? undefined : { width: '100%' }}
        title={selectedLabel}
      >
        <span
          className={compact ? 'truncate max-w-[140px]' : 'block truncate pr-6'}
        >
          {selectedLabel}
        </span>
        {compact ? (
          <span className="ml-auto">{chevron}</span>
        ) : (
          <span className="absolute right-2.5 top-1/2 -translate-y-1/2">{chevron}</span>
        )}
      </button>

      {open && (
        <div
          className={`absolute z-50 ${
            compact
              ? 'right-0 bottom-[calc(100%+0.75rem)] mb-2 w-[260px] origin-bottom'
              : 'left-0 right-0 bottom-[calc(100%+0.75rem)] mb-2 w-[260px] origin-bottom'
          } rounded-xl border border-[rgba(214,228,243,0.1)] bg-[#101820] shadow-[0_14px_40px_rgba(0,0,0,0.5)] animate-fade-in overflow-visible max-h-[60vh] flex flex-col`}
        >
          {/* Pinned: currently selected model */}
          {selected && (
            <div className="relative px-3 pt-3 pb-2">
              <div className="text-sm text-[#d6dfe9] font-medium truncate pr-6">
                {getModelDisplayName(selected.id)}
              </div>
              {selected.description && (
                <div className="text-[11px] text-[#8d9cac] truncate mt-0.5">
                  {selected.description}
                </div>
              )}
              <svg
                className="w-4 h-4 text-[#f7a41d] absolute right-3 top-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 12l5 5L20 7" />
              </svg>
            </div>
          )}

          {/* Provider rows */}
          <div
            className="px-1 pb-1"
            onMouseLeave={scheduleClosePopover}
          >
            {PROVIDER_ORDER.map((provider) => {
              const count = byProvider[provider].length;
              const isOpen = hoveredProvider === provider;
              return (
                <div
                  key={provider}
                  className="relative"
                  onMouseEnter={() => {
                    if (count > 0) openPopover(provider);
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (count === 1) {
                        handleSelect(byProvider[provider][0].id);
                      }
                    }}
                    disabled={count === 0}
                    className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors ${
                      count === 0
                        ? 'text-[#555] cursor-not-allowed'
                        : isOpen
                          ? 'bg-[#f7a41d] text-[#1b1203]'
                          : 'text-[#a5b3c1] hover:bg-[#f7a41d] hover:text-[#1b1203]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {PROVIDER_TITLES[provider]}
                      {count === 0 && (
                        <span className="text-[10px] text-[#555]">no key</span>
                      )}
                    </span>
                    <svg
                      className="w-3 h-3 text-current opacity-70"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </button>

                  {isOpen && count > 0 && (
                    <div
                      className={`absolute left-full ml-1 w-[240px] rounded-xl border border-[rgba(214,228,243,0.1)] bg-[#101820] shadow-[0_14px_40px_rgba(0,0,0,0.5)] p-1 z-10 ${
                        position === 'center' ? 'top-0' : 'bottom-0'
                      }`}
                      onMouseEnter={() => openPopover(provider)}
                      onMouseLeave={scheduleClosePopover}
                    >
                      <div className="px-2 py-1.5 text-[10px] uppercase tracking-wider text-[#627181] font-mono">
                        {PROVIDER_TITLES[provider]}
                      </div>
                      <div className="max-h-[50vh] overflow-y-auto">
                        {byProvider[provider].map((opt) => {
                          const isActive = opt.id === selectedModelId;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleSelect(opt.id)}
                              className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                                isActive
                                  ? 'bg-[#f7a41d] text-[#1b1203]'
                                  : 'text-[#a5b3c1] hover:bg-[#f7a41d] hover:text-[#1b1203]'
                              }`}
                              title={opt.id}
                            >
                              <span className="block truncate">
                                {getModelDisplayName(opt.id)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {options.length === 0 && (
        <div className="px-3 py-4 text-center">
          <p className="text-xs text-[#8d9cac] mb-3">Getting your models ready…</p>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setHoveredProvider(null);
              window.dispatchEvent(new CustomEvent('navigate-to-library'));
            }}
            className="px-4 py-2 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors"
          >
            Browse models
          </button>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  shortcut?: string;
  muted?: boolean;
}

interface SelectMenuProps<T extends string = string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  placeholder?: string;
  variant?: 'pill' | 'ghost' | 'field';
  align?: 'left' | 'right';
  menuWidth?: number;
  searchable?: boolean;
  searchPlaceholder?: string;
  triggerClassName?: string;
  showChevron?: boolean;
}

export function SelectMenu<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = 'Select…',
  variant = 'pill',
  align = 'left',
  menuWidth = 212,
  searchable,
  searchPlaceholder = 'Filter…',
  triggerClassName = '',
  showChevron = true,
}: SelectMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [coords, setCoords] = useState<{ top?: number; bottom?: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const showSearch = searchable ?? options.length > 7;
  const selectedOption = options.find((o) => o.value === value);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.description?.toLowerCase().includes(q) ?? false)
    );
  }, [options, query]);

  const updatePosition = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const estimatedHeight = Math.min(300, options.length * 30 + (showSearch ? 44 : 12));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estimatedHeight + 12 && rect.top > estimatedHeight;

    let left = align === 'right' ? rect.right - menuWidth : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8));

    if (openUp) {
      setCoords({ bottom: window.innerHeight - rect.top + 5, left });
    } else {
      setCoords({ top: rect.bottom + 5, left });
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const currentIndex = Math.max(
      0,
      options.findIndex((o) => o.value === value)
    );
    setHighlightIdx(currentIndex);
    setQuery('');
    if (showSearch) {
      setTimeout(() => searchRef.current?.focus(), 10);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((i) => Math.min(filteredOptions.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const opt = filteredOptions[highlightIdx];
        if (opt) {
          onChange(opt.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    const onScrollOrResize = () => updatePosition();

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, filteredOptions, highlightIdx, onChange]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setHighlightIdx(0);
  }, [query]);

  const variantClasses =
    variant === 'ghost'
      ? `w-full h-[30px] px-2 -mx-2 rounded-[6px] justify-between hover:bg-[var(--bg-hover)] ${
          open ? 'bg-[var(--bg-hover)]' : ''
        }`
      : variant === 'field'
        ? `h-[32px] px-2.5 rounded-[6px] justify-between bg-[var(--bg-input)] border ${
            open ? 'border-[var(--border-strong)]' : 'border-[var(--border-default)] hover:border-[var(--border-strong)]'
          }`
        : `h-[26px] px-2 rounded-[6px] gap-1.5 bg-[var(--bg-surface)] border ${
            open ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)]' : 'border-[var(--border-default)] hover:bg-[var(--bg-elevated)]'
          }`;

  const portalTarget = triggerRef.current?.closest('dialog') ?? document.body;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex items-center text-[12.5px] transition-colors cursor-pointer select-none min-w-0 ${variantClasses} ${triggerClassName}`}
      >
        <span className="flex items-center gap-2 min-w-0 truncate">
          {selectedOption?.icon && <span className="shrink-0 flex items-center">{selectedOption.icon}</span>}
          <span
            className={`truncate ${
              !selectedOption || selectedOption.muted
                ? 'text-[var(--text-muted)] font-normal'
                : 'text-[var(--text-primary)] font-medium'
            }`}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        {showChevron && (
          <ChevronDown
            className={`w-3 h-3 text-[var(--text-muted)] shrink-0 ml-1 transition-transform ${
              open ? 'rotate-180 text-[var(--text-secondary)]' : ''
            }`}
          />
        )}
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: menuWidth,
            }}
            className="cubic-popover z-[70] rounded-[9px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)] overflow-hidden"
          >
            {showSearch && (
              <div className="flex items-center gap-1.5 px-2.5 h-[34px] border-b border-[var(--border-subtle)]">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
              </div>
            )}

            <div className="py-1 max-h-[260px] overflow-y-auto">
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">No matches</div>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === highlightIdx;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 h-[30px] text-[12.5px] text-left transition-colors cursor-pointer ${
                        isHighlighted ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {opt.icon && <span className="shrink-0 flex items-center">{opt.icon}</span>}
                        <span
                          className={`truncate ${
                            opt.muted
                              ? 'text-[var(--text-muted)]'
                              : isSelected || isHighlighted
                                ? 'text-[var(--text-primary)] font-medium'
                                : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {opt.shortcut && <kbd className="kbd-key">{opt.shortcut}</kbd>}
                        {isSelected && <Check className="w-3.5 h-3.5 text-[var(--accent)]" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          portalTarget
        )}
    </>
  );
}

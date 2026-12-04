import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { FiCheck, FiFilter, FiX } from 'react-icons/fi';
import { tagColorHex } from '@widget-master/shared';
import type { TagDto } from '@widget-master/shared';

interface TagFilterChipsProps {
  tags: TagDto[];
  activeIds: string[];
  onToggle: (id: string) => void;
  onClear: () => void;
  dropdownPlacement?: 'top' | 'bottom';
}

export function TagFilterChips({
  tags,
  activeIds,
  onToggle,
  onClear,
  dropdownPlacement = 'bottom',
}: TagFilterChipsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  if (!tags.length) return null;

  const selectedTags = tags.filter((tag) => activeIds.includes(tag.id));

  return (
    <div ref={containerRef} className="relative flex min-w-0 items-center gap-1.5 select-none">
      {selectedTags.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {selectedTags.map((tag) => {
            const hex = tagColorHex(tag.color);
            return (
              <button
                key={tag.id}
                type="button"
                onClick={() => onToggle(tag.id)}
                title={`Quitar filtro ${tag.name}`}
                className="flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-white/[0.16] bg-white/[0.08] px-2.5 text-xs text-[#EDEDED] transition-colors hover:bg-white/[0.12] cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: hex ?? 'var(--color-gray-600)' }}
                />
                <span className="font-medium" style={{ color: hex ?? 'var(--color-gray-300)' }}>
                  {tag.name}
                </span>
                <span className="font-mono text-[11px] font-semibold leading-none tabular-nums text-[#A1A1AA]">
                  {tag.eventCount}
                </span>
                <FiX size={11} className="text-[#71717A]" />
              </button>
            );
          })}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t('calendar.filter', 'Filtrar')}
        aria-label={t('calendar.filter', 'Filtrar')}
        className={`flex h-7 shrink-0 items-center justify-center gap-1 rounded transition-colors cursor-pointer ${
          activeIds.length > 0 ? 'px-1.5' : 'w-7'
        } ${
          open || activeIds.length > 0
            ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
            : 'bg-transparent text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED]'
        }`}
      >
        <FiFilter size={15} />
        {activeIds.length > 0 && (
          <span className="font-mono text-[10px] font-semibold tabular-nums leading-none text-[#FFC20D]">
            {activeIds.length}
          </span>
        )}
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className={`absolute z-[var(--z-menu)] w-56 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-1.5 shadow-2xl ${
            dropdownPlacement === 'top' ? 'bottom-full left-0 mb-1.5' : 'top-full right-0 mt-1.5'
          }`}
        >
          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-[#71717A]">
            <span>Filtrar por tag</span>
            {activeIds.length > 0 && (
              <button
                type="button"
                onClick={onClear}
                className="text-[11px] text-[#A1A1AA] hover:text-[#EDEDED] cursor-pointer"
              >
                Limpiar
              </button>
            )}
          </div>
          <div className="mt-0.5 flex max-h-60 flex-col gap-0.5 overflow-y-auto">
            {tags.map((tag) => {
              const active = activeIds.includes(tag.id);
              const hex = tagColorHex(tag.color);
              return (
                <button
                  key={tag.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onToggle(tag.id)}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                    active
                      ? 'bg-white/[0.08] text-[#EDEDED]'
                      : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                  }`}
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                      active
                        ? 'border-[#FFC20D] bg-[#FFC20D]/15 text-[#FFC20D]'
                        : 'border-[#3B3B42] bg-transparent text-transparent'
                    }`}
                  >
                    <FiCheck size={10} strokeWidth={3} />
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: hex ?? 'var(--color-gray-600)' }}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{tag.name}</span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#71717A]">
                    {tag.eventCount}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

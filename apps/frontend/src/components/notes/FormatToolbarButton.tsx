import {
  useState,
  useRef,
  useLayoutEffect,
  useEffect,
  useCallback,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export interface FormatToolbarButtonProps {
  label: string;
  syntax?: string;
  shortcut?: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}

export function FormatToolbarButton({
  label,
  syntax,
  shortcut,
  active = false,
  onClick,
  children,
  className,
}: FormatToolbarButtonProps) {
  const [anchor, setAnchor] = useState<{ top: number; centerX: number } | null>(null);
  const [clampedX, setClampedX] = useState<number | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  const handleOpen = useCallback(() => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      const btn = buttonRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      setAnchor({ top: rect.bottom + 6, centerX });
      setClampedX(Math.max(64, Math.min(window.innerWidth - 64, centerX)));
      timerRef.current = null;
    }, 500);
  }, [clearTimer]);

  const handleClose = useCallback(() => {
    clearTimer();
    setAnchor(null);
  }, [clearTimer]);

  const handleClick = useCallback(() => {
    clearTimer();
    setAnchor(null);
    onClick();
  }, [clearTimer, onClick]);

  useLayoutEffect(() => {
    if (!anchor || !tooltipRef.current) return;
    const width = tooltipRef.current.getBoundingClientRect().width;
    const margin = 8;
    const minCenter = margin + width / 2;
    const maxCenter = window.innerWidth - margin - width / 2;
    const nextX =
      minCenter <= maxCenter
        ? Math.max(minCenter, Math.min(maxCenter, anchor.centerX))
        : window.innerWidth / 2;
    setClampedX(nextX);
  }, [anchor]);

  const stateClasses = active
    ? 'bg-white/[0.1] text-[#EDEDED]'
    : className?.includes('hover:')
      ? 'text-[#A1A1AA]'
      : 'text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDED]';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-pressed={active}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={handleOpen}
        onMouseLeave={handleClose}
        onFocus={handleOpen}
        onBlur={handleClose}
        onClick={handleClick}
        className={`flex h-6 shrink-0 items-center justify-center rounded px-1.5 transition-colors cursor-pointer ${stateClasses} ${className ?? ''}`}
      >
        {children}
      </button>

      {anchor &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            style={{
              top: anchor.top,
              left: clampedX ?? anchor.centerX,
              transform: 'translateX(-50%)',
            }}
            className="pointer-events-none fixed z-[var(--z-overlay)] flex items-center gap-2 whitespace-nowrap rounded border border-[#2E2E33] bg-[#111112] px-2 py-1 text-[11px] shadow-xl"
          >
            <span className="font-medium text-[#EDEDED]">{label}</span>
            {syntax && <code className="font-mono text-[10px] text-[#A1A1AA]">{syntax}</code>}
            {shortcut && (
              <kbd className="rounded border border-[#2E2E33] bg-[#1A1A1D] px-1 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
                {shortcut}
              </kbd>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

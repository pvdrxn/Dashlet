import { memo, useEffect, useRef, type CSSProperties } from 'react';
import {
  FiGrid,
  FiCalendar,
  FiTrash2,
  FiSettings,
  FiBarChart2,
  FiFileText,
} from 'react-icons/fi';
import { LuFlame } from 'react-icons/lu';
import { HugeiconsIcon } from '@hugeicons/react';
import { Yoga02Icon } from '@hugeicons/core-free-icons';
import { useTranslation } from 'react-i18next';
import type { ViewId } from '../views';

function ZenIcon({ size = 19 }: { size?: number }) {
  return <HugeiconsIcon icon={Yoga02Icon} size={size} strokeWidth={1.8} />;
}

const GLOW_RING_STYLE: CSSProperties = {
  opacity: 'var(--glow-opacity, 0)',
  padding: '1px',
  backgroundImage:
    'radial-gradient(160px circle at var(--mx, -999px) var(--my, -999px), rgba(255, 194, 13, 0.85), transparent 70%)',
  WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
  WebkitMaskComposite: 'xor',
  maskComposite: 'exclude',
};

export interface FloatingSidebarProps {
  activeViewId: ViewId;
  onSelectView: (id: ViewId) => void;
  onOpenSettings: () => void;
  onOpenTrash: () => void;
  trashOpen?: boolean;
}

export const FloatingSidebar = memo(function FloatingSidebar({
  activeViewId,
  onSelectView,
  onOpenSettings,
  onOpenTrash,
  trashOpen = false,
}: FloatingSidebarProps) {
  const { t } = useTranslation();
  const asideRef = useRef<HTMLElement>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const updateGlow = (x: number, y: number) => {
      const aside = asideRef.current;
      if (!aside) return;
      const asideRect = aside.getBoundingClientRect();
      if (x > asideRect.right + 180) {
        aside.style.setProperty('--glow-opacity', '0');
        return;
      }
      aside.style.setProperty('--glow-opacity', '1');
      const rings = aside.querySelectorAll<HTMLElement>('[data-glow-ring]');
      for (const el of rings) {
        const rect = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${x - rect.left}px`);
        el.style.setProperty('--my', `${y - rect.top}px`);
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      const x = e.clientX;
      const y = e.clientY;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        updateGlow(x, y);
      });
    };

    const onMouseLeave = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      asideRef.current?.style.setProperty('--glow-opacity', '0');
    };

    window.addEventListener('mousemove', onMouseMove, { passive: true });
    document.addEventListener('mouseleave', onMouseLeave);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseleave', onMouseLeave);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const isDashboardActive =
    (activeViewId === 'dashboard' || activeViewId === 'widgets') && !trashOpen;
  const isZenActive = activeViewId === 'zen' && !trashOpen;
  const isHabitsActive = activeViewId === 'habits' && !trashOpen;
  const isNotesActive = activeViewId === 'notes' && !trashOpen;
  const isCalendarActive = activeViewId === 'calendar' && !trashOpen;
  const isStatsActive = activeViewId === 'stats' && !trashOpen;

  const views = [
    {
      id: 'dashboard' as const,
      label: t('sidebar.dashboard.label', 'Dashboard'),
      icon: FiGrid,
      isActive: isDashboardActive,
    },
    {
      id: 'zen' as const,
      label: t('sidebar.zen.label', 'Modo Zen'),
      icon: ZenIcon,
      isActive: isZenActive,
    },
    {
      id: 'habits' as const,
      label: t('sidebar.habits.label', 'Hábitos'),
      icon: LuFlame,
      isActive: isHabitsActive,
    },
    {
      id: 'notes' as const,
      label: t('sidebar.notes.label', 'Notas'),
      icon: FiFileText,
      isActive: isNotesActive,
    },
    {
      id: 'calendar' as const,
      label: t('sidebar.calendar.label', 'Calendario'),
      icon: FiCalendar,
      isActive: isCalendarActive,
    },
    {
      id: 'stats' as const,
      label: t('sidebar.stats.label', 'Estadísticas'),
      icon: FiBarChart2,
      isActive: isStatsActive,
    },
  ];

  return (
    <aside
      ref={asideRef}
      style={{ '--glow-opacity': '0' } as CSSProperties}
      aria-label={t('sidebar.title', 'Navegación principal')}
      className="fixed left-6 top-6 bottom-6 z-40 flex w-16 h-[calc(100vh-48px)] flex-col items-center justify-between rounded-full border border-[#2E2E33] border-t-white/10 bg-[#1A1A1D]/80 backdrop-blur-md py-4 px-2.5 shadow-[0_16px_36px_rgba(0,0,0,0.6)] select-none app-region-no-drag"
    >
      <span
        aria-hidden="true"
        data-glow-ring=""
        className="pointer-events-none absolute -inset-px rounded-full transition-opacity duration-300"
        style={GLOW_RING_STYLE}
      />
      {/* Superior: Logo circular D + divisor inferior */}
      <div className="flex shrink-0 flex-col items-center gap-3 w-full">
        <button
          type="button"
          onClick={() => onSelectView('dashboard')}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#FFC20D] text-[#111112] font-bold text-lg leading-none shadow-[0_0_16px_rgba(255,194,13,0.35)] hover:bg-[#E6AD05] active:scale-95 transition-all duration-150 cursor-pointer"
          title="Dashlet"
          aria-label="Dashlet"
        >
          D
        </button>
        <div className="w-6 h-px bg-white/[0.08] shrink-0" aria-hidden="true" />
      </div>

      {/* Centro: Iconos de vistas perfectamente centrados verticalmente */}
      <nav className="flex flex-1 flex-col items-center justify-center gap-3 w-full">
        {views.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={`relative flex h-11 w-11 items-center justify-center rounded-full active:scale-95 transition-all duration-150 cursor-pointer ${
                item.isActive
                  ? 'bg-[#FFC20D] text-[#111112] shadow-[0_0_16px_rgba(255,194,13,0.35)]'
                  : 'text-[#A1A1AA] hover:text-[#EDEDED] hover:bg-white/[0.06]'
              }`}
              title={item.label}
              aria-label={item.label}
            >
              {!item.isActive && (
                <span
                  aria-hidden="true"
                  data-glow-ring=""
                  className="pointer-events-none absolute inset-0 rounded-full transition-opacity duration-300"
                  style={GLOW_RING_STYLE}
                />
              )}
              <Icon size={19} />
            </button>
          );
        })}
      </nav>

      {/* Inferior: Divisor tenue + Papelera y Ajustes */}
      <div className="flex shrink-0 flex-col items-center gap-2 w-full mb-1">
        <div className="w-6 h-px bg-white/[0.08] mb-1 shrink-0" aria-hidden="true" />
        {/* Trash */}
        <button
          type="button"
          onClick={onOpenTrash}
          className={`relative flex h-11 w-11 items-center justify-center rounded-full active:scale-95 transition-all duration-150 cursor-pointer ${
            trashOpen
              ? 'bg-[#FFC20D] text-[#111112] shadow-[0_0_16px_rgba(255,194,13,0.35)]'
              : 'text-[#A1A1AA] hover:text-[#EDEDED] hover:bg-white/[0.06]'
          }`}
          title={t('trash.title', 'Papelera')}
          aria-label={t('trash.title', 'Papelera')}
        >
          {!trashOpen && (
            <span
              aria-hidden="true"
              data-glow-ring=""
              className="pointer-events-none absolute inset-0 rounded-full transition-opacity duration-300"
              style={GLOW_RING_STYLE}
            />
          )}
          <FiTrash2 size={18} />
        </button>

        {/* Settings */}
        <button
          type="button"
          onClick={onOpenSettings}
          className="relative flex h-11 w-11 items-center justify-center rounded-full text-[#A1A1AA] hover:text-[#EDEDED] hover:bg-white/[0.06] active:scale-95 transition-all duration-150 cursor-pointer"
          title={t('settings.title', 'Ajustes')}
          aria-label={t('settings.title', 'Ajustes')}
        >
          <span
            aria-hidden="true"
            data-glow-ring=""
            className="pointer-events-none absolute inset-0 rounded-full transition-opacity duration-300"
            style={GLOW_RING_STYLE}
          />
          <FiSettings size={18} />
        </button>
      </div>
    </aside>
  );
});

export default FloatingSidebar;

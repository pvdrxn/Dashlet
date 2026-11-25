import { createElement, lazy } from 'react';
import { FiGrid, FiBarChart2, FiFileText } from 'react-icons/fi';
import { LuCalendar, LuFlame } from 'react-icons/lu';
import { HugeiconsIcon } from '@hugeicons/react';
import { Yoga02Icon } from '@hugeicons/core-free-icons';

function ZenIcon({ size = 19 }: { size?: number }) {
  return createElement(HugeiconsIcon, { icon: Yoga02Icon, size, strokeWidth: 1.8 });
}
import { registerView } from './registry';
import { DashboardView } from './dashboard/DashboardView';
import { CalendarView } from './calendar/CalendarView';
import { SettingsView } from './SettingsView';

export const InsightsView = lazy(() =>
  import('./stats/InsightsView').then((m) => ({ default: m.InsightsView })),
);

export const ZenView = lazy(() =>
  import('./zen/ZenView').then((m) => ({ default: m.ZenView })),
);

export const HabitsView = lazy(() =>
  import('./habits/HabitsView').then((m) => ({ default: m.HabitsView })),
);

export const NotesView = lazy(() =>
  import('./notes/NotesView').then((m) => ({ default: m.NotesView })),
);

export { DashboardView, CalendarView, SettingsView };
export type { ViewId, ViewDefinition } from './registry';
export { getView, getAllViews } from './registry';

registerView({
  id: 'dashboard',
  label: 'Dashboard',
  icon: FiGrid,
  description: 'Panel unificado de herramientas y analíticas',
});

registerView({
  id: 'zen',
  label: 'Modo Zen',
  icon: ZenIcon,
  description: 'Enfoque y temporizador sin distracciones',
});

registerView({
  id: 'habits',
  label: 'Hábitos',
  icon: LuFlame,
  description: 'Constancia, rachas y planificación de hábitos',
});

registerView({
  id: 'notes',
  label: 'Notas',
  icon: FiFileText,
  description: 'Notas locales y diario en Markdown',
});

registerView({
  id: 'calendar',
  label: 'Calendario',
  icon: LuCalendar,
  description: 'Vista de agenda y bloques horarios',
});

registerView({
  id: 'stats',
  label: 'Estadísticas',
  icon: FiBarChart2,
  description: 'Métricas de productividad y hábitos',
});

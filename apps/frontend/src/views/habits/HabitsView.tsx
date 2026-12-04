import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  FiAlertTriangle,
  FiCalendar,
  FiCheck,
  FiClock,
  FiEdit2,
  FiMinus,
  FiPlay,
  FiPlus,
  FiTrash2,
  FiX,
} from 'react-icons/fi';
import { LuFlame } from 'react-icons/lu';
import * as calendarApi from '../../api/calendar';
import * as trashApi from '../../api/trash';
import * as widgetsApi from '../../api/widgets';
import { RollingNumber } from '../../components/RollingNumber';
import { widgetBus } from '../../widgets/widget-bus';
import { getLiveConfig, subscribeLiveConfig } from '../../widgets/live-config';
import { normalizeConfig } from '../../widgets/pomodoro/shared';
import { getPrimaryPomodoroId, startFocusSession } from '../../widgets/pomodoro/timer';
import {
  type HabitFrequencyType,
  type HabitItem,
  computeHabitStreak,
  computeHabitsSummary,
  formatFrequencyLabel,
  formatHabitDate,
  isHabitCompletedOnDate,
  syncCompletedDatesForDate,
} from '../../widgets/habit-tracker/habit-streak-utils';

const DEFAULT_DAYS = [1, 2, 3, 4, 5];

const DAY_CHIPS: { day: number; label: string; title: string }[] = [
  { day: 1, label: 'L', title: 'Lunes' },
  { day: 2, label: 'M', title: 'Martes' },
  { day: 3, label: 'X', title: 'Miércoles' },
  { day: 4, label: 'J', title: 'Jueves' },
  { day: 5, label: 'V', title: 'Viernes' },
  { day: 6, label: 'S', title: 'Sábado' },
  { day: 0, label: 'D', title: 'Domingo' },
];

const WEEKDAY_ROW_LABELS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

const MONTH_NAMES_SHORT = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

function getHabitLevel(count: number, target: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count >= target) return 4;
  if (target <= 1) return 4;
  if (target === 2) return 2;
  if (target === 3) return count === 1 ? 2 : 3;
  if (target === 4) {
    if (count === 1) return 1;
    if (count === 2) return 2;
    return 3;
  }
  const s = Math.max(1, Math.floor(target / 4));
  if (count <= s) return 1;
  if (count <= s * 2) return 2;
  return 3;
}

interface HeatmapCellDay {
  date: string;
  level: 0 | 1 | 2 | 3 | 4;
  count: number;
  inRange: boolean;
  isToday: boolean;
  month: number;
}

function genHabitId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `habit-${crypto.randomUUID()}`;
  }
  return `habit-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

function defaultScheduleTime(): string {
  const now = new Date();
  const mins = now.getMinutes();
  let nextHour = now.getHours();
  let nextMin = mins < 30 ? 30 : 0;
  if (mins >= 30) {
    nextHour = Math.min(23, nextHour + 1);
  }
  return `${String(nextHour).padStart(2, '0')}:${String(nextMin).padStart(2, '0')}`;
}

function parseTimeToMinutes(timeStr: string): number {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(timeStr.trim());
  if (!match) return 9 * 60;
  return Number(match[1]) * 60 + Number(match[2]);
}

interface HabitFormState {
  id: string | null;
  name: string;
  mode: 'binary' | 'quantitative';
  targetValue: number;
  unit: string;
  frequencyType: HabitFrequencyType;
  targetDays: number[];
  weeklyTargetCount: number;
  defaultDurationMin: number;
  reminderTime: string;
}

function createInitialFormState(habit?: HabitItem): HabitFormState {
  if (!habit) {
    return {
      id: null,
      name: '',
      mode: 'binary',
      targetValue: 1,
      unit: '',
      frequencyType: 'daily',
      targetDays: [...DEFAULT_DAYS],
      weeklyTargetCount: 3,
      defaultDurationMin: 30,
      reminderTime: '',
    };
  }
  return {
    id: habit.id,
    name: habit.name,
    mode: habit.mode ?? 'binary',
    targetValue: Math.max(1, habit.targetValue ?? 1),
    unit: habit.unit ?? '',
    frequencyType: habit.frequencyType ?? 'daily',
    targetDays:
      Array.isArray(habit.targetDays) && habit.targetDays.length > 0
        ? [...habit.targetDays]
        : [...DEFAULT_DAYS],
    weeklyTargetCount: Math.min(6, Math.max(1, habit.weeklyTargetCount ?? 3)),
    defaultDurationMin: Math.max(5, Math.min(240, habit.defaultDurationMin ?? 30)),
    reminderTime: habit.reminderTime ?? '',
  };
}

const GLOW_DIVIDER_STYLE: CSSProperties = {
  opacity: 'var(--glow-opacity, 0)',
  backgroundImage:
    'radial-gradient(180px circle at var(--mx, -999px) var(--my, -999px), rgba(255, 194, 13, 0.85), transparent 70%)',
  filter: 'drop-shadow(0 0 3px rgba(255, 194, 13, 0.45))',
};

export function HabitsView() {
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const handlePointerMove = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const x = e.clientX;
    const y = e.clientY;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const root = containerRef.current;
      if (!root) return;
      root.style.setProperty('--glow-opacity', '1');
      const targets = root.querySelectorAll<HTMLElement>('[data-glow-divider], .hover-glow-border');
      for (const el of targets) {
        const rect = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${x - rect.left}px`);
        el.style.setProperty('--my', `${y - rect.top}px`);
      }
    });
  }, []);

  const handlePointerLeave = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const el = containerRef.current;
    if (el) el.style.setProperty('--glow-opacity', '0');
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const [habits, setHabits] = useState<HabitItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [pomoWidgetId, setPomoWidgetId] = useState<string | null>(() => getPrimaryPomodoroId());
  const [busFocusHabitId, setBusFocusHabitId] = useState<string | undefined>(undefined);

  const livePomoRaw = useSyncExternalStore(
    subscribeLiveConfig,
    useCallback(() => (pomoWidgetId ? getLiveConfig(pomoWidgetId) : null), [pomoWidgetId]),
  );

  const liveTimerCfg = useMemo(() => normalizeConfig(livePomoRaw ?? {}), [livePomoRaw]);
  const activeFocusHabitId = livePomoRaw
    ? liveTimerCfg.state === 'running' &&
      (liveTimerCfg.technique === 'countup' || liveTimerCfg.phase !== 'break')
      ? liveTimerCfg.linkedTaskId
      : undefined
    : busFocusHabitId;

  const [modalOpen, setModalOpen] = useState(false);
  const [formState, setFormState] = useState<HabitFormState>(() => createInitialFormState());
  const [formError, setFormError] = useState<string | null>(null);

  const [scheduleHabitId, setScheduleHabitId] = useState<string | null>(null);
  const [scheduleTime, setScheduleTime] = useState<string>(() => defaultScheduleTime());
  const [scheduling, setScheduling] = useState(false);

  const widgetIdRef = useRef<string | null>(null);
  const widgetConfigRef = useRef<Record<string, unknown>>({
    title: 'Hábitos diarios',
    habits: [],
  });
  const nameInputRef = useRef<HTMLInputElement>(null);
  const schedulePopoverRef = useRef<HTMLDivElement>(null);

  const todayStr = formatHabitDate(new Date());
  const summary = useMemo(() => computeHabitsSummary(habits), [habits]);
  const weeklyScale =
    summary.weeklyRatePercent <= 0
      ? { text: 'text-[#71717A]', bar: 'bg-white/[0.05]' }
      : summary.weeklyRatePercent <= 25
        ? { text: 'text-[#FFC20D]/20', bar: 'bg-[#FFC20D]/20' }
        : summary.weeklyRatePercent <= 50
          ? { text: 'text-[#FFC20D]/40', bar: 'bg-[#FFC20D]/40' }
          : summary.weeklyRatePercent < 100
            ? { text: 'text-[#FFC20D]/70', bar: 'bg-[#FFC20D]/70' }
            : { text: 'text-[#FFC20D]/95', bar: 'bg-[#FFC20D]/95' };

  // Construye la matriz de semanas para todo el año actual (1 de enero a 31 de diciembre)
  const getHabitGrid = useCallback(
    (habit: HabitItem) => {
      const today = new Date();
      const currentYear = today.getFullYear();
      const yearStartStr = `${currentYear}-01-01`;
      const yearEndStr = `${currentYear}-12-31`;
      const target = habit.targetValue || 1;

      const startDate = new Date(`${yearStartStr}T00:00:00`);
      const endDate = new Date(`${yearEndStr}T00:00:00`);

      // Alinear al lunes anterior (0=Lunes, 6=Domingo)
      const startDayOfWeek = (startDate.getDay() + 6) % 7;
      const gridStart = new Date(startDate);
      gridStart.setDate(gridStart.getDate() - startDayOfWeek);

      // Alinear al domingo posterior
      const endDayOfWeek = (endDate.getDay() + 6) % 7;
      const gridEnd = new Date(endDate);
      if (endDayOfWeek < 6) {
        gridEnd.setDate(gridEnd.getDate() + (6 - endDayOfWeek));
      }

      const allDays: HeatmapCellDay[] = [];
      const cursor = new Date(gridStart);

      while (cursor <= gridEnd) {
        const dateStr = formatHabitDate(cursor);
        const inRange = dateStr >= yearStartStr && dateStr <= yearEndStr;
        const isToday = dateStr === todayStr;

        let count = 0;
        if (habit.mode === 'quantitative') {
          count = habit.completions?.[dateStr] ?? 0;
        } else {
          count = isHabitCompletedOnDate(habit, dateStr) ? 1 : 0;
        }

        const level = getHabitLevel(count, target);

        allDays.push({
          date: dateStr,
          level,
          count,
          inRange,
          isToday,
          month: cursor.getMonth(),
        });
        cursor.setDate(cursor.getDate() + 1);
      }

      const weekCols: HeatmapCellDay[][] = [];
      for (let i = 0; i < allDays.length; i += 7) {
        weekCols.push(allDays.slice(i, i + 7));
      }

      const monthLabels: { colIndex: number; name: string }[] = [];
      let lastMonth = -1;
      weekCols.forEach((week, colIdx) => {
        const firstValidDay = week.find((d) => d.inRange);
        if (firstValidDay && firstValidDay.month !== lastMonth) {
          monthLabels.push({
            colIndex: colIdx,
            name: MONTH_NAMES_SHORT[firstValidDay.month] || '',
          });
          lastMonth = firstValidDay.month;
        }
      });

      return { weeks: weekCols, monthLabels };
    },
    [todayStr],
  );

  // Cargar widget 'habit-tracker' al montar y crearlo si no existe
  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    async function loadHabitsWidget() {
      try {
        const list = await widgetsApi.fetchWidgets();
        if (cancelled) return;

        let widget = list.find((w) => w.type === 'habit-tracker' && !w.deletedAt);
        if (!widget) {
          widget = await widgetsApi.createWidget(
            'habit-tracker',
            { title: 'Hábitos diarios', habits: [] },
            { x: 0, y: 0, w: 1, h: 1 },
          );
          if (cancelled) return;
        }

        const primaryPomo = getPrimaryPomodoroId();
        if (primaryPomo) {
          setPomoWidgetId(primaryPomo);
        } else {
          const pomoWidget = list.find((w) => w.type === 'pomodoro' && !w.deletedAt);
          if (pomoWidget) setPomoWidgetId(pomoWidget.id);
        }

        widgetIdRef.current = widget.id;
        widgetConfigRef.current = { ...(widget.config ?? {}) };
        const rawHabits = Array.isArray(widget.config?.habits)
          ? (widget.config.habits as HabitItem[])
          : [];
        setHabits(rawHabits);
      } catch {
        // Silencioso si no hay sesión o red
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadHabitsWidget();
    return () => {
      cancelled = true;
    };
  }, []);

  // Escuchar cambios provenientes del HabitTrackerWidget en el Dashboard o restauraciones de Papelera
  useEffect(() => {
    const offChanged = widgetBus.on('habits:changed', (data) => {
      if (data.source !== 'dashboard') return;
      widgetConfigRef.current = {
        ...widgetConfigRef.current,
        habits: data.habits,
      };
      setHabits(data.habits);
    });
    const offRestored = widgetBus.on('trash:restored', (data) => {
      if (data.type !== 'habit') return;
      void widgetsApi
        .fetchWidgets()
        .then((list) => {
          const widget =
            (data.widgetId
              ? list.find((w) => w.id === data.widgetId && !w.deletedAt)
              : undefined) ?? list.find((w) => w.type === 'habit-tracker' && !w.deletedAt);
          if (!widget) return;
          widgetIdRef.current = widget.id;
          widgetConfigRef.current = { ...(widget.config ?? {}) };
          const rawHabits = Array.isArray(widget.config?.habits)
            ? (widget.config.habits as HabitItem[])
            : [];
          setHabits(rawHabits);
        })
        .catch(() => {});
    });
    return () => {
      offChanged();
      offRestored();
    };
  }, []);

  // Sincronizar estado de foco en vivo si no hay store vivo aún o cambia la sesión
  useEffect(() => {
    const offStart = widgetBus.on('timer:start', (data) => {
      setBusFocusHabitId(data.taskId);
      const primary = getPrimaryPomodoroId();
      if (primary) setPomoWidgetId((prev) => prev ?? primary);
    });
    const offPause = widgetBus.on('timer:pause', () => {
      setBusFocusHabitId(undefined);
    });
    const offComplete = widgetBus.on('timer:complete', () => {
      setBusFocusHabitId(undefined);
    });
    const offReset = widgetBus.on('timer:reset', () => {
      setBusFocusHabitId(undefined);
    });
    const offDeselect = widgetBus.on('task:deselect', () => {
      setBusFocusHabitId(undefined);
    });
    return () => {
      offStart();
      offPause();
      offComplete();
      offReset();
      offDeselect();
    };
  }, []);

  const persistHabits = useCallback(async (nextHabits: HabitItem[]) => {
    setHabits(nextHabits);
    const nextConfig: Record<string, unknown> = {
      ...widgetConfigRef.current,
      habits: nextHabits,
    };
    widgetConfigRef.current = nextConfig;

    widgetBus.emit('habits:changed', {
      widgetId: widgetIdRef.current ?? undefined,
      habits: nextHabits,
      source: 'habits-view',
    });

    if (widgetIdRef.current) {
      try {
        await widgetsApi.updateWidget(widgetIdRef.current, { config: nextConfig });
      } catch {
        // Silencioso; el usuario mantiene el estado en memoria
      }
    }
  }, []);

  // Interceptar Escape en fase de captura para cerrar modal o popover antes que App.tsx
  useEffect(() => {
    if (!modalOpen && !scheduleHabitId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (modalOpen) {
          setModalOpen(false);
        } else {
          setScheduleHabitId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [modalOpen, scheduleHabitId]);

  // Cerrar popover de agenda al hacer clic fuera
  useEffect(() => {
    if (!scheduleHabitId) return;
    const onMouseDown = (e: MouseEvent) => {
      if (schedulePopoverRef.current && !schedulePopoverRef.current.contains(e.target as Node)) {
        setScheduleHabitId(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [scheduleHabitId]);

  useEffect(() => {
    if (!modalOpen) return;
    const frameId = requestAnimationFrame(() => {
      nameInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frameId);
  }, [modalOpen]);

  const openCreateModal = () => {
    setFormState(createInitialFormState());
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (habit: HabitItem) => {
    setFormState(createInitialFormState(habit));
    setFormError(null);
    setModalOpen(true);
  };

  const toggleDateForHabit = (habitId: string, dateStr: string) => {
    const nextHabits = habits.map((h) => {
      if (h.id !== habitId) return h;
      if (h.mode === 'quantitative') {
        const target = h.targetValue ?? 1;
        const current = h.completions?.[dateStr] ?? 0;
        const newVal = current >= target ? 0 : target;
        const newCompletions = { ...h.completions, [dateStr]: newVal };
        if (newVal === 0) delete newCompletions[dateStr];
        const newCompletedDates = syncCompletedDatesForDate(h, dateStr, newCompletions);
        return { ...h, completions: newCompletions, completedDates: newCompletedDates };
      }
      return {
        ...h,
        completedDates: h.completedDates.includes(dateStr)
          ? h.completedDates.filter((d) => d !== dateStr)
          : [...h.completedDates, dateStr],
      };
    });
    void persistHabits(nextHabits);
  };

  const logTodayValue = (habitId: string, rawVal: number) => {
    const nextHabits = habits.map((h) => {
      if (h.id !== habitId) return h;
      const target = Math.max(1, h.targetValue ?? 1);
      const safeVal =
        Number.isFinite(rawVal) && rawVal > 0 ? Math.min(target, Math.floor(rawVal)) : 0;
      const newCompletions = { ...h.completions, [todayStr]: safeVal };
      if (safeVal === 0) delete newCompletions[todayStr];
      const newCompletedDates = syncCompletedDatesForDate(h, todayStr, newCompletions);
      return { ...h, completions: newCompletions, completedDates: newCompletedDates };
    });
    void persistHabits(nextHabits);
  };

  const incrementTodayValue = (habit: HabitItem) => {
    const target = Math.max(1, habit.targetValue ?? 1);
    const current = habit.completions?.[todayStr] ?? 0;
    const nextVal = current >= target ? 0 : Math.min(target, current + 1);
    logTodayValue(habit.id, nextVal);
  };

  const decrementTodayValue = (habit: HabitItem) => {
    const current = habit.completions?.[todayStr] ?? 0;
    if (current <= 0) return;
    logTodayValue(habit.id, current - 1);
  };

  const deleteHabit = (habit: HabitItem) => {
    const nextHabits = habits.filter((h) => h.id !== habit.id);
    void persistHabits(nextHabits);
    void trashApi
      .createTrashItem({
        type: 'habit',
        title: habit.name,
        subtitle: formatFrequencyLabel(habit),
        payload: {
          widgetId: widgetIdRef.current ?? undefined,
          habit,
        },
      })
      .catch(() => {});
    widgetBus.emit('toast:show', {
      title: 'Hábito eliminado',
      body: habit.name,
      variant: 'info',
    });
  };

  const openSchedulePopover = (habit: HabitItem) => {
    if (scheduleHabitId === habit.id) {
      setScheduleHabitId(null);
      return;
    }
    setScheduleHabitId(habit.id);
    setScheduleTime(habit.reminderTime || defaultScheduleTime());
  };

  const handleScheduleEvent = async (habit: HabitItem) => {
    if (scheduling) return;
    setScheduling(true);
    try {
      const startMin = parseTimeToMinutes(scheduleTime);
      const durationMin = Math.max(5, Math.min(240, habit.defaultDurationMin ?? 30));
      await calendarApi.createEvent({
        date: todayStr,
        startMin,
        durationMin,
        title: habit.name,
      });
      widgetBus.emit('calendar:changed', { source: 'habits', date: todayStr });
      widgetBus.emit('toast:show', {
        title: 'Agendado en calendario',
        body: `${habit.name} · Hoy ${scheduleTime} (${durationMin} min)`,
        variant: 'success',
      });
      setScheduleHabitId(null);
    } catch {
      widgetBus.emit('toast:show', {
        title: 'No se pudo agendar',
        body: 'Intenta de nuevo en unos segundos.',
        variant: 'info',
      });
    } finally {
      setScheduling(false);
    }
  };

  const handleStartFocus = (habit: HabitItem) => {
    const primaryPomoId = getPrimaryPomodoroId();
    if (primaryPomoId) {
      setPomoWidgetId((prev) => prev ?? primaryPomoId);
      startFocusSession(primaryPomoId, {
        taskId: habit.id,
        taskName: habit.name,
        workMinutes: habit.defaultDurationMin ?? 25,
      });
    }
    widgetBus.emit('timer:start', {
      taskId: habit.id,
      taskName: habit.name,
      technique: 'pomodoro',
    });
    widgetBus.emit('toast:show', {
      title: 'Sesión iniciada',
      body: 'Enfocado en: ' + habit.name,
      variant: 'info',
    });
  };

  const toggleDayChip = (day: number) => {
    setFormState((prev) => {
      const exists = prev.targetDays.includes(day);
      const nextDays = exists
        ? prev.targetDays.filter((d) => d !== day)
        : [...prev.targetDays, day];
      return { ...prev, targetDays: nextDays };
    });
  };

  const handleSubmitForm = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = formState.name.trim();
    if (!trimmedName) {
      setFormError('Escribe un nombre para el hábito.');
      return;
    }
    if (formState.frequencyType === 'specific_days' && formState.targetDays.length === 0) {
      setFormError('Selecciona al menos un día de la semana.');
      return;
    }

    const durationMin = Math.max(5, Math.min(240, Number(formState.defaultDurationMin) || 30));
    const weeklyCount = Math.min(6, Math.max(1, Number(formState.weeklyTargetCount) || 3));
    const targetVal = Math.max(1, Number(formState.targetValue) || 1);
    const unitTrimmed = formState.unit.trim();
    const reminderTrimmed = formState.reminderTime.trim();

    if (formState.id) {
      const nextHabits = habits.map((h) => {
        if (h.id !== formState.id) return h;
        const updated: HabitItem = {
          ...h,
          name: trimmedName,
          mode: formState.mode,
          frequencyType: formState.frequencyType,
          defaultDurationMin: durationMin,
          reminderTime: reminderTrimmed || undefined,
          targetDays:
            formState.frequencyType === 'specific_days' ? [...formState.targetDays] : undefined,
          weeklyTargetCount:
            formState.frequencyType === 'times_per_week' ? weeklyCount : undefined,
        };
        if (formState.mode === 'quantitative') {
          updated.targetValue = targetVal;
          updated.unit = unitTrimmed || undefined;
          updated.completions = h.completions ?? {};
          updated.completedDates = Object.keys(updated.completions).filter(
            (dateKey) => (updated.completions?.[dateKey] ?? 0) >= targetVal,
          );
        } else {
          updated.targetValue = undefined;
          updated.unit = undefined;
        }
        return updated;
      });
      void persistHabits(nextHabits);
      widgetBus.emit('toast:show', {
        title: 'Hábito actualizado',
        body: trimmedName,
        variant: 'success',
      });
    } else {
      const newHabit: HabitItem = {
        id: genHabitId(),
        name: trimmedName,
        mode: formState.mode,
        completedDates: [],
        frequencyType: formState.frequencyType,
        defaultDurationMin: durationMin,
        reminderTime: reminderTrimmed || undefined,
        targetDays:
          formState.frequencyType === 'specific_days' ? [...formState.targetDays] : undefined,
        weeklyTargetCount:
          formState.frequencyType === 'times_per_week' ? weeklyCount : undefined,
      };
      if (formState.mode === 'quantitative') {
        newHabit.targetValue = targetVal;
        newHabit.unit = unitTrimmed || undefined;
        newHabit.completions = {};
      }
      void persistHabits([...habits, newHabit]);
      widgetBus.emit('toast:show', {
        title: 'Hábito creado',
        body: trimmedName,
        variant: 'success',
      });
    }

    setModalOpen(false);
  };

  return (
    <div
      ref={containerRef}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      style={{ '--mx': '-999px', '--my': '-999px', '--glow-opacity': '0' } as CSSProperties}
      className="flex h-full w-full overflow-y-auto bg-[#111112] text-[#EDEDED] font-sans pl-6 pr-6 sm:pl-10 sm:pr-10 select-none"
    >
      <div className="mx-auto flex w-full max-w-[1560px] flex-col gap-6 py-8">
        {/* A. Cabecera (Flush sobre #111112) */}
        <header className="flex flex-col gap-4 pb-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <LuFlame size={20} className="shrink-0 text-[#A1A1AA]" />
              <h1 className="text-xl font-semibold tracking-tight text-[#F4F4F5]">
                Hábitos y Constancia
              </h1>
            </div>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#A1A1AA]">
              Never miss Twice.
            </p>
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded border border-white/[0.08] bg-white/[0.07] px-4 py-2 text-xs font-semibold text-[#EDEDED] hover:bg-white/[0.12] transition-colors cursor-pointer"
          >
            <FiPlus size={15} />
            <span>Nuevo Hábito</span>
          </button>
        </header>

        {/* Divider horizontal del header con glow radial */}
        <div
          aria-hidden="true"
          className="relative h-px w-full bg-white/[0.05] overflow-hidden shrink-0"
        >
          <span
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            data-glow-divider=""
            style={GLOW_DIVIDER_STYLE}
          />
        </div>

        {/* Métricas resumen (Flush sobre #111112) */}
        <section
          aria-label="Resumen de hábitos"
          className="grid grid-cols-1 gap-y-4 sm:grid-cols-3 sm:gap-y-0"
        >
          <div className="py-1 sm:pr-6">
            <p className="text-[11px] font-medium text-[#71717A]">Completados hoy</p>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono text-2xl font-bold tracking-tighter tabular-nums text-[#EDEDED] leading-none">
                <RollingNumber value={summary.completedToday} />{' '}
                <span className="text-base font-medium text-[#71717A]">
                  / <RollingNumber value={summary.scheduledToday} />
                </span>
              </span>
              <span className="text-xs text-[#A1A1AA]">programados</span>
            </div>
          </div>

          <div className="relative py-1 sm:px-6">
            <div
              aria-hidden="true"
              className="hidden sm:block pointer-events-none absolute left-0 top-0 bottom-0 w-px bg-white/[0.06]"
            >
              <span
                className="absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                style={GLOW_DIVIDER_STYLE}
              />
            </div>
            <p className="text-[11px] font-medium text-[#71717A]">Racha récord / promedio</p>
            <div className="mt-1.5 flex items-center gap-2">
              <LuFlame
                size={18}
                className={
                  summary.bestStreak > 0
                    ? 'shrink-0 text-[#FFC20D]'
                    : 'shrink-0 text-[#71717A]'
                }
              />
              <span
                className={`font-mono text-2xl font-bold tracking-tighter tabular-nums leading-none ${
                  summary.bestStreak > 0 ? 'text-[#FFC20D]' : 'text-[#71717A]'
                }`}
              >
                <RollingNumber value={summary.bestStreak} />
              </span>
              <span className="truncate text-xs text-[#A1A1AA]">
                {summary.bestHabitName
                  ? `${summary.bestHabitName} · Prom. ${summary.averageStreak}`
                  : `Promedio ${summary.averageStreak} días`}
              </span>
            </div>
          </div>

          <div className="relative py-1 sm:pl-6">
            <div
              aria-hidden="true"
              className="hidden sm:block pointer-events-none absolute left-0 top-0 bottom-0 w-px bg-white/[0.06]"
            >
              <span
                className="absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                style={GLOW_DIVIDER_STYLE}
              />
            </div>
            <p className="text-[11px] font-medium text-[#71717A]">Cumplimiento esta semana</p>
            <div className="mt-1.5 flex items-center gap-3">
              <span
                className={`shrink-0 font-mono text-2xl font-bold tracking-tighter tabular-nums leading-none transition-colors duration-300 ${weeklyScale.text}`}
              >
                <RollingNumber value={summary.weeklyRatePercent} />%
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${weeklyScale.bar}`}
                  style={{ width: `${summary.weeklyRatePercent}%` }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Divider horizontal debajo del resumen */}
        <div
          aria-hidden="true"
          className="relative h-px w-full bg-white/[0.05] overflow-hidden shrink-0"
        >
          <span
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            data-glow-divider=""
            style={GLOW_DIVIDER_STYLE}
          />
        </div>

        {/* B. Bloques frameless de hábito */}
        {loading ? (
          <div className="flex h-56 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/[0.1] border-t-[#EDEDED]" />
          </div>
        ) : habits.length === 0 ? (
          <div className="relative flex flex-col items-center justify-center rounded-lg px-6 py-14 text-center hover:bg-white/[0.025] transition-colors">
            <span aria-hidden="true" className="hover-glow-border" />
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-white/[0.08] bg-white/[0.04] text-[#A1A1AA]">
              <LuFlame size={22} />
            </div>
            <h2 className="text-sm font-semibold text-[#EDEDED]">Aún no tienes hábitos configurados</h2>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#A1A1AA]">
              Crea tu primer hábito binario o cuantitativo con días personalizados y empieza a construir rachas sin presión en tus días de descanso.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-5 inline-flex items-center gap-2 rounded border border-white/[0.08] bg-white/[0.07] px-4 py-2 text-xs font-semibold text-[#EDEDED] hover:bg-white/[0.12] transition-colors cursor-pointer"
            >
              <FiPlus size={14} />
              <span>Crear primer hábito</span>
            </button>
          </div>
        ) : (
          <section
            aria-label="Lista de hábitos"
            className="grid grid-cols-1 xl:grid-cols-2 gap-6"
          >
            {habits.map((habit) => {
              const { streak, status } = computeHabitStreak(habit);
              const isCompletedToday = isHabitCompletedOnDate(habit, todayStr);
              const freqLabel = formatFrequencyLabel(habit);
              const currentTodayVal = habit.completions?.[todayStr] ?? 0;
              const targetVal = habit.targetValue ?? 1;
              const progressPct =
                habit.mode === 'quantitative'
                  ? Math.min(100, Math.round((currentTodayVal / targetVal) * 100))
                  : isCompletedToday
                    ? 100
                    : 0;
              const isScheduleOpen = scheduleHabitId === habit.id;
              const isLiveFocus = activeFocusHabitId === habit.id;

              return (
                <article
                  key={habit.id}
                  className="group relative flex flex-col justify-between gap-4 rounded-lg bg-transparent p-5 hover:bg-white/[0.025] transition-colors"
                >
                  <span aria-hidden="true" className="hover-glow-border" />

                  {/* Cabecera del bloque */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {habit.mode !== 'quantitative' && (
                          <button
                            type="button"
                            onClick={() => toggleDateForHabit(habit.id, todayStr)}
                            aria-label={
                              isCompletedToday ? `Desmarcar ${habit.name}` : `Completar ${habit.name}`
                            }
                            aria-pressed={isCompletedToday}
                            title={isCompletedToday ? 'Completado hoy' : 'Marcar completado hoy'}
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-150 cursor-pointer ${
                              isCompletedToday
                                ? 'border-[#FFC20D] bg-[#FFC20D]/15 text-[#FFC20D]'
                                : 'border-[#3B3B42] bg-transparent text-transparent hover:border-[#A1A1AA]'
                            }`}
                          >
                            <FiCheck size={13} strokeWidth={3} />
                          </button>
                        )}
                        {isLiveFocus && (
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full bg-[#FFC20D] shadow-[0_0_8px_#FFC20D]"
                          />
                        )}
                        <div className="flex items-baseline gap-2 min-w-0">
                          <h2
                            className={`truncate text-lg font-semibold tracking-tight transition-colors ${
                              habit.mode !== 'quantitative' && isCompletedToday
                                ? 'text-[#A1A1AA]'
                                : 'text-[#EDEDED]'
                            }`}
                          >
                            {habit.name}
                          </h2>
                          <span className="shrink-0 font-mono text-[11px] leading-none text-[#71717A]">
                            {habit.defaultDurationMin ?? 30}m
                          </span>
                        </div>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#71717A]">
                        <span>{freqLabel}</span>
                        {habit.reminderTime && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <FiClock size={11} />
                              {habit.reminderTime}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={() => openEditModal(habit)}
                        className="flex h-8 w-8 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDED] transition-colors cursor-pointer"
                        title="Editar hábito"
                        aria-label={`Editar ${habit.name}`}
                      >
                        <FiEdit2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteHabit(habit)}
                        className="flex h-8 w-8 items-center justify-center rounded text-[#A1A1AA] hover:bg-red-500/15 hover:text-danger transition-colors cursor-pointer"
                        title="Eliminar hábito"
                        aria-label={`Eliminar ${habit.name}`}
                      >
                        <FiTrash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Divider superior de racha con glow radial */}
                  <div className="relative py-3">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 left-0 right-0 h-px bg-white/[0.05] overflow-hidden"
                    >
                      <span
                        className="absolute inset-0 transition-opacity duration-300"
                        data-glow-divider=""
                        style={GLOW_DIVIDER_STYLE}
                      />
                    </div>

                    {/* Racha + Badge Never Miss Twice */}
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <LuFlame
                          size={20}
                          className={
                            isLiveFocus || streak > 0 ? 'text-[#FFC20D]' : 'text-[#71717A]/60'
                          }
                        />
                        <div className="flex items-baseline gap-2">
                          <span
                            className={`font-mono text-2xl font-bold tracking-tighter tabular-nums leading-none ${
                              streak > 0 ? 'text-[#FFC20D]' : 'text-[#71717A]'
                            }`}
                          >
                            <RollingNumber value={streak} />
                          </span>
                          <span className="text-xs text-[#A1A1AA]">
                            {streak === 1 ? 'día de racha' : 'días de racha'}
                          </span>
                        </div>
                      </div>

                      <div className="flex h-6 items-center shrink-0">
                        {status === 'at_risk' ? (
                          <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded border border-p3/30 bg-p3/10 px-2.5 text-[11px] font-semibold leading-none text-p3">
                            <FiAlertTriangle size={11} className="text-p3" />
                            ¡En riesgo hoy!
                          </span>
                        ) : isCompletedToday ? (
                          <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded bg-white/[0.07] px-2.5 text-[11px] font-medium leading-none text-[#EDEDED]">
                            <FiCheck size={11} />
                            Al día
                          </span>
                        ) : status === 'healthy' && streak > 0 ? (
                          <span className="inline-flex h-6 shrink-0 items-center rounded bg-white/[0.04] px-2.5 text-[11px] leading-none text-[#A1A1AA]">
                            Racha sana
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-0 left-0 right-0 h-px bg-white/[0.05] overflow-hidden"
                    >
                      <span
                        className="absolute inset-0 transition-opacity duration-300"
                        data-glow-divider=""
                        style={GLOW_DIVIDER_STYLE}
                      />
                    </div>
                  </div>

                  {/* Control cuantitativo compacto (- / input / +) */}
                  {habit.mode === 'quantitative' && (
                    <div className="flex flex-col gap-2.5">
                      <div className="flex h-9 items-center justify-between gap-3">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => decrementTodayValue(habit)}
                            disabled={currentTodayVal <= 0}
                            title="Restar 1"
                            aria-label={`Restar 1 a ${habit.name}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
                          >
                            <FiMinus size={13} />
                          </button>

                          <div className="group/num relative inline-flex h-8 min-w-[2.5ch] max-w-[10ch] items-center">
                            <span
                              aria-hidden="true"
                              className="invisible whitespace-pre px-1 text-sm font-medium tabular-nums"
                            >
                              {currentTodayVal === 0 ? '0' : String(currentTodayVal)}
                            </span>
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm font-medium tabular-nums text-[#EDEDED] transition-opacity group-focus-within/num:opacity-0"
                            >
                              <RollingNumber value={currentTodayVal} />
                            </span>
                            <input
                              type="number"
                              min={0}
                              max={targetVal}
                              step={1}
                              value={currentTodayVal === 0 ? '' : currentTodayVal}
                              placeholder="0"
                              onChange={(e) => {
                                const val = e.target.value === '' ? 0 : Number(e.target.value);
                                logTodayValue(habit.id, val);
                              }}
                              aria-label={`Progreso de hoy para ${habit.name}`}
                              className="absolute inset-0 h-8 w-full min-w-0 border-b border-white/[0.14] bg-transparent px-1 text-center text-sm font-medium tabular-nums text-transparent caret-[#EDEDED] placeholder-transparent outline-none focus:text-[#EDEDED] focus:placeholder-[#71717A] focus:border-white/[0.28] transition-colors select-text [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() => incrementTodayValue(habit)}
                            title={
                              isCompletedToday
                                ? 'Reiniciar a 0'
                                : `Sumar 1 (${currentTodayVal}/${targetVal})`
                            }
                            aria-label={
                              isCompletedToday
                                ? `Reiniciar progreso de ${habit.name}`
                                : `Sumar 1 a ${habit.name}`
                            }
                            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#FFC20D] hover:bg-[#FFC20D]/10 transition-colors cursor-pointer"
                          >
                            <FiPlus size={13} />
                          </button>

                          <span className="ml-1 inline-flex items-center gap-1 text-xs text-[#71717A] tabular-nums">
                            <span>/</span>
                            <RollingNumber value={targetVal} />
                            {habit.unit ? <span>{habit.unit}</span> : null}
                          </span>
                        </div>

                        {isCompletedToday && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[#FFC20D]">
                            <FiCheck size={13} strokeWidth={2.5} />
                            <span>Completado</span>
                          </span>
                        )}
                      </div>

                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            isCompletedToday ? 'bg-[#FFC20D]' : 'bg-[#EDEDED]/60'
                          }`}
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Matriz de hábitos monocroma (flota directo sobre #111112) */}
                  <div className="pt-1">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium text-[#71717A]">
                        Matriz de consistencia
                      </span>

                      {/* Escala ámbar de #FFC20D sobre #111112 (Niveles 0 a 4) */}
                      <div className="flex items-center gap-1 text-[9px] text-[#71717A] font-mono">
                        <span>Menos</span>
                        <div className="flex items-center gap-0.5">
                          <div
                            title="0 completado"
                            className="h-2 w-2 rounded-[1.5px] bg-white/[0.05] border border-white/[0.04]"
                          />
                          <div
                            title={habit.mode === 'quantitative' ? 'Progreso inicial' : '—'}
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/20 border border-[#FFC20D]/10"
                          />
                          <div
                            title={habit.mode === 'quantitative' ? 'Progreso medio' : '—'}
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/40 border border-[#FFC20D]/20"
                          />
                          <div
                            title={habit.mode === 'quantitative' ? 'Progreso avanzado' : '—'}
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/70 border border-[#FFC20D]/35"
                          />
                          <div
                            title="Meta alcanzada"
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/95 border border-[#FFC20D]/60"
                          />
                        </div>
                        <span>Más</span>
                      </div>
                    </div>

                    {(() => {
                      const { weeks, monthLabels } = getHabitGrid(habit);
                      const totalWeeks = weeks.length;
                      return (
                        <div className="w-full">
                          {/* Fila de meses */}
                          <div className="relative mb-1 ml-3.5 h-3 text-[8px] font-mono text-[#71717A] select-none">
                            {monthLabels.map((lbl, idx) => (
                              <span
                                key={`${lbl.name}-${idx}`}
                                style={{ left: `${(lbl.colIndex / totalWeeks) * 100}%` }}
                                className="absolute -translate-x-1/2 first:translate-x-0"
                              >
                                {lbl.name}
                              </span>
                            ))}
                          </div>

                          {/* Matriz: Eje Y (Días) + Columnas de Semanas (flex-1 sin scroll) */}
                          <div className="flex items-center gap-1.5 w-full">
                            {/* Eje Y: Días de la semana */}
                            <div className="grid grid-rows-7 gap-[2px] shrink-0 text-[8px] font-mono text-[#71717A] select-none">
                              {WEEKDAY_ROW_LABELS.map((dayLabel, idx) => (
                                <div
                                  key={`row-lbl-${idx}`}
                                  className="w-2.5 aspect-square flex items-center justify-center leading-none"
                                >
                                  {idx % 2 === 0 ? dayLabel : ''}
                                </div>
                              ))}
                            </div>

                            {/* Columnas de Semanas: distribuidas proporcionalmente con gap idéntico vertical y horizontal */}
                            <div
                              className="grid flex-1 w-full min-w-0 gap-[2px]"
                              style={{
                                gridTemplateColumns: `repeat(${totalWeeks}, minmax(0, 1fr))`,
                              }}
                            >
                              {weeks.map((week, wIdx) => (
                                <div key={`week-${wIdx}`} className="grid grid-rows-7 gap-[2px] min-w-0">
                                  {week.map((day, dIdx) => {
                                    let levelClass =
                                      'bg-white/[0.05] border border-white/[0.04]';
                                    if (day.inRange) {
                                      if (day.level === 1) {
                                        levelClass =
                                          'bg-[#FFC20D]/20 border border-[#FFC20D]/10';
                                      } else if (day.level === 2) {
                                        levelClass =
                                          'bg-[#FFC20D]/40 border border-[#FFC20D]/20';
                                      } else if (day.level === 3) {
                                        levelClass =
                                          'bg-[#FFC20D]/70 border border-[#FFC20D]/35';
                                      } else if (day.level === 4) {
                                        levelClass =
                                          'bg-[#FFC20D]/95 border border-[#FFC20D]/60';
                                      }
                                    } else {
                                      levelClass =
                                        'bg-white/[0.02] border border-white/[0.02] opacity-30 cursor-default';
                                    }

                                    const todayOutline =
                                      day.isToday && day.inRange
                                        ? 'outline outline-1 outline-[#EDEDED]/70 outline-offset-1 z-10'
                                        : '';

                                    const tooltipText = `${day.date}${day.isToday ? ' (Hoy)' : ''}: ${day.count}/${
                                      habit.targetValue || 1
                                    }${habit.unit ? ` ${habit.unit}` : ''}${
                                      day.count >= (habit.targetValue || 1)
                                        ? ' (Completado)'
                                        : day.count > 0
                                          ? ' (En progreso)'
                                          : !day.inRange
                                            ? ' (Futuro)'
                                            : ' (Sin actividad)'
                                    }`;

                                    return (
                                      <button
                                        key={day.date || `pad-${dIdx}`}
                                        type="button"
                                        disabled={!day.inRange}
                                        onClick={() => {
                                          if (!day.inRange) return;
                                          toggleDateForHabit(habit.id, day.date);
                                        }}
                                        title={tooltipText}
                                        aria-label={tooltipText}
                                        className={`w-full aspect-square rounded-[1.5px] transition-transform duration-100 ${
                                          day.inRange ? 'hover:scale-125 cursor-pointer' : ''
                                        } ${levelClass} ${todayOutline}`}
                                      />
                                    );
                                  })}
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Barra inferior de acciones: Puente a Calendario y Pomodoro */}
                  <div className="relative flex items-center gap-3 pt-4">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 left-0 right-0 h-px bg-white/[0.05] overflow-hidden"
                    >
                      <span
                        className="absolute inset-0 transition-opacity duration-300"
                        data-glow-divider=""
                        style={GLOW_DIVIDER_STYLE}
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => openSchedulePopover(habit)}
                      className={`inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded px-2.5 text-xs font-medium transition-all cursor-pointer ${
                        isScheduleOpen
                          ? 'opacity-100 bg-white/[0.08] text-[#EDEDED]'
                          : 'opacity-55 group-hover:opacity-100 bg-transparent text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDED]'
                      }`}
                    >
                      <FiCalendar size={13} />
                      <span className="truncate">Programar</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleStartFocus(habit)}
                      className={`inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded px-2.5 text-xs font-medium transition-all cursor-pointer ${
                        isLiveFocus
                          ? 'opacity-100 bg-[#FFC20D] font-semibold text-[#111112] [filter:drop-shadow(0_0_4px_rgba(255,194,13,0.45))]'
                          : 'opacity-55 group-hover:opacity-100 bg-transparent text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDED]'
                      }`}
                    >
                      <FiPlay size={13} />
                      <span className="truncate">{isLiveFocus ? 'En foco' : 'Enfocar'}</span>
                    </button>

                    {isScheduleOpen && (
                      <div
                        ref={schedulePopoverRef}
                        className="absolute bottom-full left-0 z-[var(--z-menu)] mb-3 w-64 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-4 shadow-2xl"
                      >
                        <div className="mb-2.5 flex items-center justify-between">
                          <span className="text-xs font-semibold text-[#EDEDED]">
                            Agendar bloque hoy
                          </span>
                          <button
                            type="button"
                            onClick={() => setScheduleHabitId(null)}
                            className="rounded p-0.5 text-[#A1A1AA] hover:text-[#EDEDED] cursor-pointer"
                            aria-label="Cerrar selector"
                          >
                            <FiX size={13} />
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="time"
                            value={scheduleTime}
                            onChange={(e) => setScheduleTime(e.target.value)}
                            className="flex-1 rounded border border-[#2E2E33] bg-[#111112] px-2.5 py-1.5 text-xs text-[#EDEDED] [color-scheme:dark] outline-none focus:border-white/[0.28]"
                          />
                          <span className="shrink-0 font-mono text-[11px] text-[#A1A1AA]">
                            {habit.defaultDurationMin ?? 30}m
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={scheduling}
                          onClick={() => void handleScheduleEvent(habit)}
                          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded bg-[#EDEDED] px-3 py-1.5 text-xs font-semibold text-[#111112] hover:bg-white disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <FiCalendar size={12} />
                          <span>{scheduling ? 'Agendando...' : 'Agendar hoy'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>

      {/* C. Modal de Creación / Edición de Hábito */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/65 px-4 backdrop-blur-sm"
          onClick={() => setModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="habit-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-[#2E2E33] bg-[#1A1A1D] shadow-[0_20px_60px_rgba(0,0,0,0.75)]"
          >
            <div className="flex items-center justify-between border-b border-[#2E2E33] px-6 py-4">
              <div className="flex items-center gap-2.5">
                <LuFlame size={17} className="text-[#A1A1AA]" />
                <h2 id="habit-modal-title" className="text-sm font-semibold text-[#EDEDED]">
                  {formState.id ? 'Editar Hábito' : 'Nuevo Hábito'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED] transition-colors cursor-pointer"
                aria-label="Cerrar modal"
              >
                <FiX size={15} />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="flex flex-col gap-5 p-6">
              {formError && (
                <div className="rounded border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                  {formError}
                </div>
              )}

              {/* Nombre */}
              <div>
                <label
                  htmlFor="habit-name-input"
                  className="mb-2 block text-xs font-medium text-[#A1A1AA]"
                >
                  Nombre del hábito
                </label>
                <input
                  id="habit-name-input"
                  ref={nameInputRef}
                  type="text"
                  value={formState.name}
                  onChange={(e) => {
                    setFormError(null);
                    setFormState((prev) => ({ ...prev, name: e.target.value }));
                  }}
                  placeholder="Ej. Leer 20 páginas, Meditar, Entrenar..."
                  className="w-full rounded border border-[#2E2E33] bg-[#111112] px-3.5 py-2.5 text-sm text-[#EDEDED] placeholder-[#71717A] outline-none focus:border-white/[0.28] transition-colors select-text"
                />
              </div>

              {/* Modo: Binario vs Cuantitativo */}
              <div>
                <span className="mb-2 block text-xs font-medium text-[#A1A1AA]">Modo</span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setFormState((prev) => ({ ...prev, mode: 'binary' }))}
                    className={`rounded border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      formState.mode === 'binary'
                        ? 'border-white/[0.2] bg-white/[0.12] text-[#EDEDED]'
                        : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                    }`}
                  >
                    Binario (Sí / No)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormState((prev) => ({ ...prev, mode: 'quantitative' }))}
                    className={`rounded border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      formState.mode === 'quantitative'
                        ? 'border-white/[0.2] bg-white/[0.12] text-[#EDEDED]'
                        : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                    }`}
                  >
                    Cuantitativo (Meta)
                  </button>
                </div>

                {formState.mode === 'quantitative' && (
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="habit-target-input"
                        className="mb-1.5 block text-[11px] text-[#A1A1AA]"
                      >
                        Meta numérica
                      </label>
                      <input
                        id="habit-target-input"
                        type="number"
                        min={1}
                        step={1}
                        value={formState.targetValue}
                        onChange={(e) =>
                          setFormState((prev) => ({
                            ...prev,
                            targetValue: Math.max(1, Number(e.target.value) || 1),
                          }))
                        }
                        className="w-full rounded border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] outline-none focus:border-white/[0.28] select-text"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="habit-unit-input"
                        className="mb-1.5 block text-[11px] text-[#A1A1AA]"
                      >
                        Unidad de medida
                      </label>
                      <input
                        id="habit-unit-input"
                        type="text"
                        value={formState.unit}
                        onChange={(e) =>
                          setFormState((prev) => ({ ...prev, unit: e.target.value }))
                        }
                        placeholder="páginas, vasos, min..."
                        className="w-full rounded border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] placeholder-[#71717A] outline-none focus:border-white/[0.28] select-text"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Frecuencia */}
              <div>
                <span className="mb-2 block text-xs font-medium text-[#A1A1AA]">Frecuencia</span>
                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      { id: 'daily', label: 'Todos los días' },
                      { id: 'specific_days', label: 'Días específicos' },
                      { id: 'times_per_week', label: 'Veces / semana' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        setFormState((prev) => ({ ...prev, frequencyType: opt.id }));
                      }}
                      className={`rounded border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                        formState.frequencyType === opt.id
                          ? 'border-white/[0.2] bg-white/[0.12] text-[#EDEDED] font-semibold'
                          : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {formState.frequencyType === 'specific_days' && (
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-[#2E2E33] bg-[#111112]/60 p-2.5">
                    {DAY_CHIPS.map((chip) => {
                      const active = formState.targetDays.includes(chip.day);
                      return (
                        <button
                          key={chip.day}
                          type="button"
                          title={chip.title}
                          aria-pressed={active}
                          onClick={() => toggleDayChip(chip.day)}
                          className={`flex h-8 flex-1 items-center justify-center rounded border text-xs font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'border-transparent bg-[#EDEDED] text-[#111112]'
                              : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                          }`}
                        >
                          {chip.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {formState.frequencyType === 'times_per_week' && (
                  <div className="mt-3 flex items-center justify-between gap-2.5 rounded-lg border border-[#2E2E33] bg-[#111112]/60 px-3.5 py-2.5">
                    <span className="text-xs text-[#A1A1AA]">Meta semanal:</span>
                    <div className="flex items-center gap-1.5">
                      {[1, 2, 3, 4, 5, 6].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() =>
                            setFormState((prev) => ({ ...prev, weeklyTargetCount: n }))
                          }
                          className={`flex h-7 w-7 items-center justify-center rounded border text-xs font-semibold transition-colors cursor-pointer ${
                            formState.weeklyTargetCount === n
                              ? 'border-transparent bg-[#EDEDED] text-[#111112]'
                              : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Duración sugerida y Hora opcional */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="habit-duration-input"
                    className="mb-2 block text-xs font-medium text-[#A1A1AA]"
                  >
                    Duración sugerida (min)
                  </label>
                  <input
                    id="habit-duration-input"
                    type="number"
                    min={5}
                    max={240}
                    step={5}
                    value={formState.defaultDurationMin}
                    onChange={(e) =>
                      setFormState((prev) => ({
                        ...prev,
                        defaultDurationMin: Number(e.target.value) || 30,
                      }))
                    }
                    className="w-full rounded border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] outline-none focus:border-white/[0.28] select-text"
                  />
                </div>
                <div>
                  <label
                    htmlFor="habit-reminder-input"
                    className="mb-2 block text-xs font-medium text-[#A1A1AA]"
                  >
                    Hora sugerida (opcional)
                  </label>
                  <input
                    id="habit-reminder-input"
                    type="time"
                    value={formState.reminderTime}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, reminderTime: e.target.value }))
                    }
                    className="w-full rounded border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] [color-scheme:dark] outline-none focus:border-white/[0.28]"
                  />
                </div>
              </div>

              {/* Pie del modal */}
              <div className="mt-1 flex items-center justify-end gap-2.5 border-t border-[#2E2E33] pt-4">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded border border-[#2E2E33] bg-[#242429] px-4 py-2 text-xs font-medium text-[#A1A1AA] hover:text-[#EDEDED] transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded bg-[#EDEDED] px-4 py-2 text-xs font-semibold text-[#111112] hover:bg-white transition-colors cursor-pointer"
                >
                  Guardar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default HabitsView;

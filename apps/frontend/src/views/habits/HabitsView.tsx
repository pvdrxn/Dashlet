import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  FiAlertTriangle,
  FiCalendar,
  FiCheck,
  FiClock,
  FiEdit2,
  FiPlay,
  FiPlus,
  FiTrash2,
  FiX,
} from 'react-icons/fi';
import { LuFlame } from 'react-icons/lu';
import * as calendarApi from '../../api/calendar';
import * as widgetsApi from '../../api/widgets';
import { widgetBus } from '../../widgets/widget-bus';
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

export function HabitsView() {
  const [habits, setHabits] = useState<HabitItem[]>([]);
  const [loading, setLoading] = useState(true);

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

  // Escuchar cambios provenientes del HabitTrackerWidget en el Dashboard
  useEffect(() => {
    const off = widgetBus.on('habits:changed', (data) => {
      if (data.source !== 'dashboard') return;
      widgetConfigRef.current = {
        ...widgetConfigRef.current,
        habits: data.habits,
      };
      setHabits(data.habits);
    });
    return () => off();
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
    const safeVal = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 0;
    const nextHabits = habits.map((h) => {
      if (h.id !== habitId) return h;
      const newCompletions = { ...h.completions, [todayStr]: safeVal };
      if (safeVal === 0) delete newCompletions[todayStr];
      const newCompletedDates = syncCompletedDatesForDate(h, todayStr, newCompletions);
      return { ...h, completions: newCompletions, completedDates: newCompletedDates };
    });
    void persistHabits(nextHabits);
  };

  const incrementTodayValue = (habit: HabitItem) => {
    const current = habit.completions?.[todayStr] ?? 0;
    logTodayValue(habit.id, current + 1);
  };

  const deleteHabit = (habit: HabitItem) => {
    const nextHabits = habits.filter((h) => h.id !== habit.id);
    void persistHabits(nextHabits);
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
    <div className="flex h-full w-full overflow-y-auto bg-[#111112] text-[#EDEDED] font-sans pl-6 pr-6 sm:pl-10 sm:pr-10">
      <div className="mx-auto flex w-full max-w-[1560px] flex-col gap-6 py-8">
        {/* A. Cabecera (Flush sobre #111112) */}
        <header className="flex flex-col gap-4 border-b border-white/[0.04] pb-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <LuFlame size={20} className="shrink-0 text-[#FFC20D]" />
              <h1 className="text-lg font-semibold tracking-tight text-[#F4F4F5]">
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
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-[#FFC20D] px-4 py-2.5 text-xs font-semibold text-[#111112] shadow-[0_0_16px_rgba(255,194,13,0.2)] hover:bg-[#E6AD05] transition-colors cursor-pointer"
          >
            <FiPlus size={15} />
            <span>Nuevo Hábito</span>
          </button>
        </header>

        {/* Métricas resumen (Flush sobre #111112) */}
        <section
          aria-label="Resumen de hábitos"
          className="grid grid-cols-1 divide-y divide-white/[0.06] sm:grid-cols-3 sm:divide-x sm:divide-y-0"
        >
          <div className="py-2 sm:pr-6">
            <p className="text-[11px] font-medium text-[#A1A1AA]">Completados hoy</p>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-[#EDEDED]">
                {summary.completedToday} / {summary.scheduledToday}
              </span>
              <span className="text-xs text-[#A1A1AA]">programados</span>
            </div>
          </div>

          <div className="py-2 sm:px-6">
            <p className="text-[11px] font-medium text-[#A1A1AA]">Racha récord / promedio</p>
            <div className="mt-1.5 flex items-center gap-2">
              <LuFlame size={18} className="shrink-0 text-[#FFC20D]" />
              <span className="font-mono text-2xl font-bold tracking-tighter tabular-nums text-[#FFC20D]">
                {summary.bestStreak}
              </span>
              <span className="truncate text-xs text-[#A1A1AA]">
                {summary.bestHabitName
                  ? `${summary.bestHabitName} · Prom. ${summary.averageStreak}`
                  : `Promedio ${summary.averageStreak} días`}
              </span>
            </div>
          </div>

          <div className="py-2 sm:pl-6">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-[#A1A1AA]">Cumplimiento esta semana</p>
              <span className="text-xs font-semibold tabular-nums text-[#FFC20D]">
                {summary.weeklyRatePercent}%
              </span>
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-[#FFC20D] transition-all duration-300"
                style={{ width: `${summary.weeklyRatePercent}%` }}
              />
            </div>
          </div>
        </section>

        {/* B. Grilla de tarjetas de hábito */}
        {loading ? (
          <div className="flex h-56 items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#FFC20D]/20 border-t-[#FFC20D]" />
          </div>
        ) : habits.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#2E2E33] bg-[#1A1A1D]/70 px-6 py-14 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-[#FFC20D]/25 bg-[#FFC20D]/10 text-[#FFC20D]">
              <LuFlame size={22} />
            </div>
            <h2 className="text-sm font-semibold text-[#EDEDED]">Aún no tienes hábitos configurados</h2>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#A1A1AA]">
              Crea tu primer hábito binario o cuantitativo con días personalizados y empieza a construir rachas sin presión en tus días de descanso.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#FFC20D] px-4 py-2 text-xs font-semibold text-[#111112] hover:bg-[#E6AD05] transition-colors cursor-pointer"
            >
              <FiPlus size={14} />
              <span>Crear primer hábito</span>
            </button>
          </div>
        ) : (
          <section
            aria-label="Lista de hábitos"
            className="grid grid-cols-1 xl:grid-cols-2 gap-5"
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

              return (
                <article
                  key={habit.id}
                  className="relative flex flex-col justify-between gap-5 rounded-xl border border-[#2E2E33] border-t-white/[0.09] bg-[#1A1A1D] p-6 shadow-[0_4px_20px_rgba(0,0,0,0.45)] transition-colors"
                >
                  {/* Cabecera de tarjeta */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-sm font-medium tracking-tight text-[#EDEDED]">
                        {habit.name}
                      </h2>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center rounded bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-medium text-[#A1A1AA]">
                          {freqLabel}
                        </span>
                        {habit.reminderTime && (
                          <span className="inline-flex items-center gap-1.5 rounded bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
                            <FiClock size={11} />
                            {habit.reminderTime}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(habit)}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDED] transition-colors cursor-pointer"
                        title="Editar hábito"
                        aria-label={`Editar ${habit.name}`}
                      >
                        <FiEdit2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteHabit(habit)}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[#A1A1AA] hover:bg-red-500/15 hover:text-danger transition-colors cursor-pointer"
                        title="Eliminar hábito"
                        aria-label={`Eliminar ${habit.name}`}
                      >
                        <FiTrash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Racha + Badge Never Miss Twice (flota directo sobre #1A1A1D) */}
                  <div className="flex items-center justify-between gap-3 border-y border-white/[0.04] py-3">
                    <div className="flex items-center gap-2.5">
                      <LuFlame
                        size={20}
                        className={streak > 0 ? 'text-[#FFC20D]' : 'text-[#A1A1AA]/50'}
                      />
                      <div className="flex items-baseline gap-2">
                        <span
                          className={`font-mono text-2xl font-bold tracking-tighter tabular-nums leading-none ${
                            streak > 0 ? 'text-[#FFC20D]' : 'text-[#71717A]'
                          }`}
                        >
                          {streak}
                        </span>
                        <span className="text-xs text-[#A1A1AA]">
                          {streak === 1 ? 'día de racha' : 'días de racha'}
                        </span>
                      </div>
                    </div>

                    <div className="flex h-6 items-center shrink-0">
                      {status === 'at_risk' ? (
                        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 text-[11px] font-semibold leading-none text-amber-300">
                          <FiAlertTriangle size={11} />
                          ¡En riesgo hoy!
                        </span>
                      ) : isCompletedToday ? (
                        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 text-[11px] font-medium leading-none text-emerald-300">
                          <FiCheck size={11} />
                          Al día
                        </span>
                      ) : status === 'healthy' && streak > 0 ? (
                        <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-white/[0.05] px-2.5 text-[11px] leading-none text-[#A1A1AA]">
                          Racha sana
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Control de completado de hoy */}
                  <div>
                    {habit.mode === 'quantitative' ? (
                      <div className="flex flex-col gap-3">
                        <div className="flex h-10 items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="relative inline-flex h-9 min-w-[2.5ch] max-w-[12ch] items-center">
                              <span
                                aria-hidden="true"
                                className="invisible whitespace-pre px-1 text-sm font-medium tabular-nums"
                              >
                                {currentTodayVal === 0 ? '0' : String(currentTodayVal)}
                              </span>
                              <input
                                type="number"
                                min={0}
                                step={1}
                                value={currentTodayVal === 0 ? '' : currentTodayVal}
                                placeholder="0"
                                onChange={(e) => {
                                  const val = e.target.value === '' ? 0 : Number(e.target.value);
                                  logTodayValue(habit.id, val);
                                }}
                                aria-label={`Progreso de hoy para ${habit.name}`}
                                className="absolute inset-0 h-9 w-full min-w-0 border-b border-white/[0.14] bg-transparent px-1 text-center text-sm font-medium tabular-nums text-[#EDEDED] outline-none focus:border-[#FFC20D] transition-colors [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                              />
                            </div>
                            <span className="text-xs text-[#A1A1AA] tabular-nums">
                              / {targetVal} {habit.unit ?? ''}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => incrementTodayValue(habit)}
                            className="inline-flex h-8 items-center gap-1 rounded-md bg-[#FFC20D]/15 px-3 text-xs font-semibold text-[#FFC20D] hover:bg-[#FFC20D]/25 transition-colors cursor-pointer"
                          >
                            <FiPlus size={12} />
                            <span>1</span>
                          </button>
                        </div>

                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              isCompletedToday ? 'bg-[#FFC20D]' : 'bg-[#FFC20D]/60'
                            }`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggleDateForHabit(habit.id, todayStr)}
                        className={`flex h-11 w-full items-center gap-3 rounded-lg px-3.5 text-left active:scale-[0.98] transition-all duration-75 cursor-pointer ${
                          isCompletedToday
                            ? 'bg-[#FFC20D]/12 text-[#EDEDED]'
                            : 'bg-white/[0.03] text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED]'
                        }`}
                        aria-pressed={isCompletedToday}
                      >
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-all duration-150 ${
                            isCompletedToday
                              ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
                              : 'border-[#3B3B42] bg-transparent text-transparent'
                          }`}
                        >
                          <FiCheck size={13} strokeWidth={3} />
                        </span>
                        <span className="truncate text-xs font-semibold">
                          {isCompletedToday ? 'Completado hoy' : 'Marcar completado hoy'}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Matriz de hábitos (flota directo sobre #1A1A1D) */}
                  <div className="pt-1">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium text-[#A1A1AA]">
                        Matriz de consistencia
                      </span>

                      {/* Escala tonal girasol (Niveles 0 a 4) */}
                      <div className="flex items-center gap-1 text-[9px] text-[#A1A1AA] font-mono">
                        <span>Menos</span>
                        <div className="flex items-center gap-0.5">
                          <div
                            title="0 completado"
                            className="h-2 w-2 rounded-[1.5px] bg-[#242429] border border-[#2E2E33]"
                          />
                          <div
                            title={habit.mode === 'quantitative' ? 'Progreso inicial' : '—'}
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/20 border border-[#FFC20D]/30"
                          />
                          <div
                            title={habit.mode === 'quantitative' ? 'Progreso medio' : '—'}
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/40 border border-[#FFC20D]/50"
                          />
                          <div
                            title={habit.mode === 'quantitative' ? 'Progreso avanzado' : '—'}
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D]/70 border border-[#FFC20D]/70"
                          />
                          <div
                            title="Meta alcanzada"
                            className="h-2 w-2 rounded-[1.5px] bg-[#FFC20D] border border-[#FFC20D] shadow-[0_0_4px_rgba(255,194,13,0.4)]"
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
                          <div className="relative mb-1 ml-3.5 h-3 text-[8px] font-mono text-[#A1A1AA] select-none">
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
                            <div className="grid grid-rows-7 gap-[2px] shrink-0 text-[8px] font-mono text-[#A1A1AA] select-none">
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
                                      'bg-[#242429] border border-[#2E2E33]';
                                    if (day.inRange) {
                                      if (day.level === 1) {
                                        levelClass =
                                          'bg-[#FFC20D]/20 border border-[#FFC20D]/30';
                                      } else if (day.level === 2) {
                                        levelClass =
                                          'bg-[#FFC20D]/40 border border-[#FFC20D]/50';
                                      } else if (day.level === 3) {
                                        levelClass =
                                          'bg-[#FFC20D]/70 border border-[#FFC20D]/70';
                                      } else if (day.level === 4) {
                                        levelClass =
                                          'bg-[#FFC20D] border border-[#FFC20D] shadow-[0_0_4px_rgba(255,194,13,0.4)]';
                                      }
                                    } else {
                                      levelClass =
                                        'bg-[#121620]/30 border border-[#2E2E33]/10 opacity-30 cursor-default';
                                    }

                                    const todayOutline =
                                      day.isToday && day.inRange
                                        ? 'outline outline-1 outline-[#FFC20D] outline-offset-1 z-10 shadow-[0_0_4px_rgba(255,194,13,0.4)]'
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
                  <div className="relative flex items-center gap-3 border-t border-white/[0.05] pt-4">
                    <button
                      type="button"
                      onClick={() => openSchedulePopover(habit)}
                      className={`flex h-9 flex-1 items-center justify-center gap-2 rounded-lg px-3.5 text-xs font-medium transition-colors cursor-pointer ${
                        isScheduleOpen
                          ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
                          : 'bg-white/[0.04] text-[#EDEDED] hover:bg-white/[0.08]'
                      }`}
                    >
                      <FiCalendar size={13} />
                      <span className="truncate">Agendar en Calendario</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleStartFocus(habit)}
                      className="flex h-9 flex-1 items-center justify-center gap-2 rounded-lg bg-[#FFC20D]/12 px-3.5 text-xs font-semibold text-[#FFC20D] hover:bg-[#FFC20D]/20 transition-colors cursor-pointer"
                    >
                      <FiPlay size={13} />
                      <span className="truncate">Iniciar Foco</span>
                    </button>

                    {isScheduleOpen && (
                      <div
                        ref={schedulePopoverRef}
                        className="absolute bottom-full left-0 z-[var(--z-menu)] mb-3 w-64 rounded-xl border border-[#2E2E33] bg-[#1A1A1D] p-4 shadow-2xl"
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
                            className="flex-1 rounded border border-[#2E2E33] bg-[#111112] px-2.5 py-1.5 text-xs text-[#EDEDED] [color-scheme:dark] outline-none focus:border-[#FFC20D]"
                          />
                          <span className="shrink-0 font-mono text-[11px] text-[#A1A1AA]">
                            {habit.defaultDurationMin ?? 30}m
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={scheduling}
                          onClick={() => void handleScheduleEvent(habit)}
                          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#FFC20D] px-3 py-1.5 text-xs font-semibold text-[#111112] hover:bg-[#E6AD05] disabled:opacity-50 transition-colors cursor-pointer"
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
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-[#2E2E33] bg-[#1A1A1D] shadow-[0_20px_60px_rgba(0,0,0,0.75)]"
          >
            <div className="flex items-center justify-between border-b border-[#2E2E33] px-6 py-4">
              <div className="flex items-center gap-2.5">
                <LuFlame size={17} className="text-[#FFC20D]" />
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
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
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
                  className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3.5 py-2.5 text-sm text-[#EDEDED] placeholder-[#A1A1AA]/45 outline-none focus:border-[#FFC20D] transition-colors"
                />
              </div>

              {/* Modo: Binario vs Cuantitativo */}
              <div>
                <span className="mb-2 block text-xs font-medium text-[#A1A1AA]">Modo</span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setFormState((prev) => ({ ...prev, mode: 'binary' }))}
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      formState.mode === 'binary'
                        ? 'border-[#FFC20D]/50 bg-[#FFC20D]/15 text-[#FFC20D]'
                        : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                    }`}
                  >
                    Binario (Sí / No)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormState((prev) => ({ ...prev, mode: 'quantitative' }))}
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      formState.mode === 'quantitative'
                        ? 'border-[#FFC20D]/50 bg-[#FFC20D]/15 text-[#FFC20D]'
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
                        className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] outline-none focus:border-[#FFC20D]"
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
                        className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] placeholder-[#A1A1AA]/45 outline-none focus:border-[#FFC20D]"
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
                      className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                        formState.frequencyType === opt.id
                          ? 'border-[#FFC20D]/50 bg-[#FFC20D]/15 text-[#FFC20D] font-semibold'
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
                          className={`flex h-8 flex-1 items-center justify-center rounded-md border text-xs font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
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
                              ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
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
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] outline-none focus:border-[#FFC20D]"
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
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-2 text-sm text-[#EDEDED] [color-scheme:dark] outline-none focus:border-[#FFC20D]"
                  />
                </div>
              </div>

              {/* Pie del modal */}
              <div className="mt-1 flex items-center justify-end gap-2.5 border-t border-[#2E2E33] pt-4">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-[#2E2E33] bg-[#242429] px-4 py-2 text-xs font-medium text-[#A1A1AA] hover:text-[#EDEDED] transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#FFC20D] px-4 py-2 text-xs font-semibold text-[#111112] hover:bg-[#E6AD05] transition-colors cursor-pointer"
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

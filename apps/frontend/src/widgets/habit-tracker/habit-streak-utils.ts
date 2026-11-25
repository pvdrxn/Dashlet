export type HabitFrequencyType = 'daily' | 'specific_days' | 'times_per_week';
export type HabitStreakStatus = 'healthy' | 'at_risk' | 'broken';

export interface HabitItem {
  id: string;
  name: string;
  mode?: 'binary' | 'quantitative';
  unit?: string;
  targetValue?: number;
  completedDates: string[]; // fechas 'YYYY-MM-DD'
  completions?: Record<string, number>;
  frequencyType?: HabitFrequencyType; // por defecto 'daily'
  targetDays?: number[]; // [1, 2, 3, 4, 5] para Lun-Vie (0 = Dom, 1 = Lun, etc.)
  weeklyTargetCount?: number; // 1..6 veces por semana si frequencyType === 'times_per_week'
  reminderTime?: string; // opcional 'HH:MM'
  defaultDurationMin?: number; // minutos sugeridos al agendar o iniciar Pomodoro (por defecto 30)
}

export interface HabitStreakResult {
  streak: number;
  status: HabitStreakStatus;
}

export interface HeatmapDay {
  date: string;
  dateObj: Date;
  isToday: boolean;
  label: string;
}

export type HeatmapCellState = 'completed' | 'rest' | 'today_pending' | 'missed';

export interface HabitsSummary {
  completedToday: number;
  scheduledToday: number;
  averageStreak: number;
  bestStreak: number;
  bestHabitName: string | null;
  weeklyRatePercent: number;
}

const LOOKBACK_DAYS = 400;
const LOOKBACK_WEEKS = 52;
const DAY_SHORT_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MON_FIRST_DAYS = [1, 2, 3, 4, 5, 6, 0];

/** Formatea una fecha local como `YYYY-MM-DD`. */
export function formatHabitDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addLocalDays(base: Date, delta: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta);
}

/** Indica si el hábito quedó completado en la fecha `YYYY-MM-DD`. */
export function isHabitCompletedOnDate(habit: HabitItem, dateStr: string): boolean {
  if (habit.mode === 'quantitative') {
    const target = habit.targetValue ?? 1;
    const value = habit.completions?.[dateStr] ?? 0;
    return value >= target;
  }
  return habit.completedDates.includes(dateStr);
}

/** Mantiene sincronizado `completedDates` cuando cambia `completions` en hábitos cuantitativos. */
export function syncCompletedDatesForDate(
  habit: HabitItem,
  dateStr: string,
  newCompletions: Record<string, number>,
): string[] {
  const completed = (newCompletions[dateStr] ?? 0) >= (habit.targetValue ?? 1);
  return completed
    ? [...new Set([...habit.completedDates, dateStr])]
    : habit.completedDates.filter((d) => d !== dateStr);
}

/** Indica si una fecha corresponde a un día objetivo según `frequencyType` y `targetDays`. */
export function isHabitTargetDay(habit: HabitItem, date: Date): boolean {
  if (habit.frequencyType === 'specific_days') {
    if (Array.isArray(habit.targetDays) && habit.targetDays.length > 0) {
      return habit.targetDays.includes(date.getDay());
    }
    return true;
  }
  return true;
}

function accumulateDailyOrSpecificStreak(
  habit: HabitItem,
  today: Date,
  startOffset: number,
  initialStreak: number,
): number {
  let streak = initialStreak;
  let consecutiveTargetMisses = 0;

  for (let i = startOffset; i <= LOOKBACK_DAYS; i++) {
    const d = addLocalDays(today, -i);
    const key = formatHabitDate(d);
    if (isHabitCompletedOnDate(habit, key)) {
      streak++;
      consecutiveTargetMisses = 0;
    } else if (isHabitTargetDay(habit, d)) {
      consecutiveTargetMisses++;
      if (consecutiveTargetMisses >= 2) break;
    }
  }

  return streak;
}

function accumulateWeeklyStreak(
  weekCounts: number[],
  weeklyTarget: number,
  startWeekIndex: number,
  initialStreak: number,
): number {
  let streak = initialStreak;
  let consecutiveMissedWeeks = 0;

  for (let k = startWeekIndex; k < weekCounts.length; k++) {
    const count = weekCounts[k];
    if (count >= weeklyTarget) {
      streak += count;
      consecutiveMissedWeeks = 0;
    } else {
      consecutiveMissedWeeks++;
      if (consecutiveMissedWeeks >= 2) break;
    }
  }

  return streak;
}

function computeWeeklyTargetStreak(habit: HabitItem, today: Date): HabitStreakResult {
  const weeklyTarget = Math.min(6, Math.max(1, Math.round(habit.weeklyTargetCount ?? 3)));
  const dayOfWeekMon0 = (today.getDay() + 6) % 7; // 0 = Lun .. 6 = Dom
  const currentMonday = addLocalDays(today, -dayOfWeekMon0);
  const todayStr = formatHabitDate(today);
  const todayCompleted = isHabitCompletedOnDate(habit, todayStr);

  let doneCurrentWeek = 0;
  for (let offset = 0; offset <= dayOfWeekMon0; offset++) {
    const d = addLocalDays(currentMonday, offset);
    if (isHabitCompletedOnDate(habit, formatHabitDate(d))) {
      doneCurrentWeek++;
    }
  }

  const pastWeekCounts: number[] = [];
  for (let k = 1; k <= LOOKBACK_WEEKS; k++) {
    const monday = addLocalDays(currentMonday, -7 * k);
    let count = 0;
    for (let offset = 0; offset < 7; offset++) {
      const d = addLocalDays(monday, offset);
      if (isHabitCompletedOnDate(habit, formatHabitDate(d))) {
        count++;
      }
    }
    pastWeekCounts.push(count);
  }

  const remainingDaysAfterToday = 6 - dayOfWeekMon0;
  const remainingOpportunities = remainingDaysAfterToday + (todayCompleted ? 0 : 1);
  const needed = Math.max(0, weeklyTarget - doneCurrentWeek);

  if (doneCurrentWeek >= weeklyTarget) {
    const streak = accumulateWeeklyStreak(pastWeekCounts, weeklyTarget, 0, doneCurrentWeek);
    return { streak, status: 'healthy' };
  }

  let firstMetIdx = -1;
  for (let i = 0; i < pastWeekCounts.length; i++) {
    if (pastWeekCounts[i] >= weeklyTarget) {
      firstMetIdx = i;
      break;
    }
  }

  const leadingPastMissedWeeks = firstMetIdx === -1 ? pastWeekCounts.length : firstMetIdx;

  if (leadingPastMissedWeeks >= 2) {
    if (doneCurrentWeek > 0) {
      return {
        streak: doneCurrentWeek,
        status: remainingOpportunities <= needed ? 'at_risk' : 'healthy',
      };
    }
    return { streak: 0, status: 'broken' };
  }

  if (leadingPastMissedWeeks === 1) {
    if (remainingOpportunities < needed) {
      return { streak: 0, status: 'broken' };
    }
    const streak = accumulateWeeklyStreak(pastWeekCounts, weeklyTarget, firstMetIdx, doneCurrentWeek);
    return { streak, status: 'at_risk' };
  }

  const streak = accumulateWeeklyStreak(pastWeekCounts, weeklyTarget, 0, doneCurrentWeek);
  if (streak === 0) {
    return { streak: 0, status: 'broken' };
  }
  return {
    streak,
    status: remainingOpportunities <= needed ? 'at_risk' : 'healthy',
  };
}

/**
 * Motor de rachas "Never Miss Twice":
 * - Los días de descanso planificado no penalizan ni rompen la racha.
 * - Un solo día objetivo fallado deja la racha en estado `at_risk` conservando su valor.
 * - Dos días objetivo consecutivos sin completar reinician la racha a 0 (`broken`).
 */
export function computeHabitStreak(habit: HabitItem, refDate = new Date()): HabitStreakResult {
  const today = normalizeLocalDay(refDate);

  if (habit.frequencyType === 'times_per_week') {
    return computeWeeklyTargetStreak(habit, today);
  }

  const todayStr = formatHabitDate(today);
  if (isHabitCompletedOnDate(habit, todayStr)) {
    const streak = accumulateDailyOrSpecificStreak(habit, today, 1, 1);
    return { streak, status: 'healthy' };
  }

  let leadingTargetMisses = 0;
  for (let i = 1; i <= LOOKBACK_DAYS; i++) {
    const d = addLocalDays(today, -i);
    const key = formatHabitDate(d);
    if (isHabitCompletedOnDate(habit, key)) {
      const streak = accumulateDailyOrSpecificStreak(habit, today, i + 1, 1);
      return {
        streak,
        status: leadingTargetMisses === 1 ? 'at_risk' : 'healthy',
      };
    }
    if (isHabitTargetDay(habit, d)) {
      leadingTargetMisses++;
      if (leadingTargetMisses >= 2) {
        return { streak: 0, status: 'broken' };
      }
    }
  }

  return { streak: 0, status: 'broken' };
}

/** Etiqueta legible de la frecuencia configurada en un hábito. */
export function formatFrequencyLabel(habit: HabitItem): string {
  if (habit.frequencyType === 'times_per_week') {
    const count = Math.min(6, Math.max(1, Math.round(habit.weeklyTargetCount ?? 3)));
    return `${count} ${count === 1 ? 'vez/sem' : 'veces/sem'}`;
  }

  if (habit.frequencyType === 'specific_days') {
    const uniqueDays = Array.isArray(habit.targetDays)
      ? [...new Set(habit.targetDays.filter((d) => d >= 0 && d <= 6))]
      : [];
    if (uniqueDays.length === 0 || uniqueDays.length === 7) return 'Diario';
    const sorted = MON_FIRST_DAYS.filter((d) => uniqueDays.includes(d));
    if (
      sorted.length === 5 &&
      sorted[0] === 1 &&
      sorted[1] === 2 &&
      sorted[2] === 3 &&
      sorted[3] === 4 &&
      sorted[4] === 5
    ) {
      return 'Lun – Vie';
    }
    return sorted.map((d) => DAY_SHORT_ES[d]).join(', ');
  }

  return 'Diario';
}

/** Devuelve los últimos `daysCount` días en orden cronológico ascendente terminando en `refDate`. */
export function getHeatmapDays(daysCount = 28, refDate = new Date()): HeatmapDay[] {
  const today = normalizeLocalDay(refDate);
  const todayStr = formatHabitDate(today);
  const days: HeatmapDay[] = [];

  for (let i = daysCount - 1; i >= 0; i--) {
    const d = addLocalDays(today, -i);
    const key = formatHabitDate(d);
    const weekdayLabel = DAY_SHORT_ES[d.getDay()];
    const dayNum = d.getDate();
    days.push({
      date: key,
      dateObj: d,
      isToday: key === todayStr,
      label: `${weekdayLabel} ${dayNum}`,
    });
  }

  return days;
}

/** Determina el estado visual de una celda del mini mapa de calor. */
export function getHeatmapCellState(
  habit: HabitItem,
  dateObj: Date,
  dateStr: string,
  todayStr: string,
): HeatmapCellState {
  if (isHabitCompletedOnDate(habit, dateStr)) {
    return 'completed';
  }

  if (habit.frequencyType === 'specific_days' && !isHabitTargetDay(habit, dateObj)) {
    return 'rest';
  }

  if (habit.frequencyType === 'times_per_week') {
    const weeklyTarget = Math.min(6, Math.max(1, Math.round(habit.weeklyTargetCount ?? 3)));
    const dayOfWeekMon0 = (dateObj.getDay() + 6) % 7;
    const weekMonday = addLocalDays(dateObj, -dayOfWeekMon0);
    let weekDone = 0;
    for (let offset = 0; offset < 7; offset++) {
      const wd = addLocalDays(weekMonday, offset);
      if (isHabitCompletedOnDate(habit, formatHabitDate(wd))) {
        weekDone++;
      }
    }
    if (weekDone >= weeklyTarget) {
      return 'rest';
    }
  }

  if (dateStr === todayStr) {
    return 'today_pending';
  }

  return 'missed';
}

/** Resumen métrico agregado para la cabecera de `HabitsView`. */
export function computeHabitsSummary(habits: HabitItem[], refDate = new Date()): HabitsSummary {
  const today = normalizeLocalDay(refDate);
  const todayStr = formatHabitDate(today);
  const dayOfWeekMon0 = (today.getDay() + 6) % 7;
  const weekMonday = addLocalDays(today, -dayOfWeekMon0);

  let completedToday = 0;
  let scheduledToday = 0;
  let streakSum = 0;
  let bestStreak = 0;
  let bestHabitName: string | null = null;
  let totalDoneWeek = 0;
  let totalExpectedWeek = 0;

  for (const habit of habits) {
    const completed = isHabitCompletedOnDate(habit, todayStr);
    if (completed) {
      completedToday++;
    }

    let isScheduledToday = false;
    if (habit.frequencyType === 'specific_days') {
      isScheduledToday = completed || isHabitTargetDay(habit, today);
    } else if (habit.frequencyType === 'times_per_week') {
      const weeklyTarget = Math.min(6, Math.max(1, Math.round(habit.weeklyTargetCount ?? 3)));
      let weekDoneCount = 0;
      for (let offset = 0; offset <= dayOfWeekMon0; offset++) {
        const d = addLocalDays(weekMonday, offset);
        if (isHabitCompletedOnDate(habit, formatHabitDate(d))) {
          weekDoneCount++;
        }
      }
      isScheduledToday = completed || weekDoneCount < weeklyTarget;
    } else {
      isScheduledToday = true;
    }
    if (isScheduledToday) {
      scheduledToday++;
    }

    const { streak } = computeHabitStreak(habit, today);
    streakSum += streak;
    if (streak > bestStreak) {
      bestStreak = streak;
      bestHabitName = habit.name;
    }

    if (habit.frequencyType === 'times_per_week') {
      const weeklyTarget = Math.min(6, Math.max(1, Math.round(habit.weeklyTargetCount ?? 3)));
      let weekDoneCount = 0;
      for (let offset = 0; offset <= dayOfWeekMon0; offset++) {
        const d = addLocalDays(weekMonday, offset);
        if (isHabitCompletedOnDate(habit, formatHabitDate(d))) {
          weekDoneCount++;
        }
      }
      totalDoneWeek += Math.min(weeklyTarget, weekDoneCount);
      totalExpectedWeek += weeklyTarget;
    } else {
      for (let offset = 0; offset <= dayOfWeekMon0; offset++) {
        const d = addLocalDays(weekMonday, offset);
        const key = formatHabitDate(d);
        const target = isHabitTargetDay(habit, d);
        const done = isHabitCompletedOnDate(habit, key);
        if (target) {
          totalExpectedWeek++;
          if (done) totalDoneWeek++;
        } else if (done) {
          totalExpectedWeek++;
          totalDoneWeek++;
        }
      }
    }
  }

  const averageStreak = habits.length > 0 ? Math.round((streakSum / habits.length) * 10) / 10 : 0;
  const weeklyRatePercent =
    totalExpectedWeek > 0 ? Math.min(100, Math.round((totalDoneWeek / totalExpectedWeek) * 100)) : 0;

  return {
    completedToday,
    scheduledToday,
    averageStreak,
    bestStreak,
    bestHabitName,
    weeklyRatePercent,
  };
}

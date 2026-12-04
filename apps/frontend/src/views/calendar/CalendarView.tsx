import { useTranslation } from 'react-i18next';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  FiCheck,
  FiPlus,
  FiTrash2,
  FiChevronDown,
  FiChevronLeft,
  FiChevronRight,
  FiChevronUp,
  FiX,
  FiCalendar,
  FiBell,
  FiCheckSquare,
} from 'react-icons/fi';
import { TagPicker } from './TagPicker';
import { TagFilterChips } from './TagFilterChips';
import * as api from '../../api/calendar';
import * as tagsApi from '../../api/tags';
import * as widgetsApi from '../../api/widgets';
import { PENDING_CALENDAR_DATE_KEY } from '../../widgets/calendar/open-calendar';
import { widgetBus } from '../../widgets/widget-bus';
import {
  REMINDER_OPTIONS,
  formatReminderTooltip,
  requestReminderPermissionIfNeeded,
} from '../../hooks/useEventReminders';
import { useTodayKey } from '../../hooks/useTodayKey';
import {
  estimatedMinutesOf,
  extractPendingTodos,
  quickAddTodoFallback,
  removeTodoFromWidget,
  type PendingTodoEntry,
} from '../../widgets/todo-list/todo-utils';
import type { CalendarEventDto, TagDto, UpdateTagDto } from '@widget-master/shared';
import {
  DEFAULT_DURATION_MIN,
  MONTH_TABS_AFTER,
  MONTH_TABS_BEFORE,
  tagColorHex,
} from '@widget-master/shared';
import {
  addDays,
  addMonths,
  DATE_KEY_RE,
  dayNumber,
  formatDayLabel,
  formatDurationMinutes as formatHoursMinutes,
  formatHour,
  formatMonthLabel,
  formatWeekdayShort,
  formatWeekRangeLabel,
  hourBlocks,
  isToday,
  minutesToDurationInput,
  MONTH_KEY_RE,
  monthGrid,
  monthKey,
  monthRange,
  parseDurationInput,
  weekDays,
  weekRange,
  weekdayInitials,
} from './date-utils';

/*
 * Vista de calendario.
 *
 * Tres piezas, de arriba hacia abajo:
 *
 *   1. `TabStrip` con los meses EFIMEROS -- un ventana alrededor del mes actual,
 *      derivada de la fecha en cada arranque. No son entidades: no se crean, no
 *      se renombran, no se reordenan. Son un desplazamiento sobre el eje del
 *      tiempo, y por eso el padre (`CalendarView`) los arma y el strip solo los
 *      dibuja.
 *
 *   2. La grilla del mes: 6 filas x 7 columnas, siempre 6 filas para que el alto
 *      no cambie de un mes a otro.
 *
 *   3. El panel del dia seleccionado: 24 bloques de hora, con los eventos
 *      apoyados sobre la columna de la hora que les corresponde.
 *
 * El dia seleccionado se inicializa en HOY, no en el 1 del mes: al abrir la
 * vista lo que el usuario quiere ver es lo que tiene que pasar hoy, no un mes
 * entero por delante.
 */

/**
 * Cuantos puntos de etiqueta caben en una celda del mes antes de resumir en un
 * "+N". Una celda mide ~57px: cuatro puntos de 5px con separacion de 3px son 29,
 * y el "+N" se lleva unos 14 mas.
 */
const MAX_DAY_TAG_DOTS = 4;
const UNSCHEDULED_OPEN_STORAGE_KEY = 'dashlet-calendar-unscheduled-open';
const EARLY_HOURS_END = 7;

/**
 * El dia que el widget de calendario pidio abrir, o `null`.
 *
 * Un dia fuera de la tira de meses se descarta: no hay pestana que lo muestre y
 * la vista quedaria en un mes sin seleccion posible. Los meses son `YYYY-MM`, asi
 * que comparan bien como texto.
 */
function readPendingDate(anchorMonth: string): string | null {
  const stored = localStorage.getItem(PENDING_CALENDAR_DATE_KEY);
  if (!stored || !DATE_KEY_RE.test(stored)) return null;
  const month = stored.slice(0, 7);
  if (month < addMonths(anchorMonth, -MONTH_TABS_BEFORE)) return null;
  if (month > addMonths(anchorMonth, MONTH_TABS_AFTER)) return null;
  return stored;
}

/**
 * El editor de la barra de abajo.
 *
 * Es una union y no un `draft` con un id opcional porque los dos modos hacen
 * cosas distintas de verdad: crear necesita la fecha y la hora donde se hizo
 * click, editar necesita el id para saber a que PATCH mandarle el cambio. Con
 * un solo objeto, guardar tendria que preguntar por el id y el caso "crear sin
 * id" seria indistinguible de "editar con id".
 */
const WEEK_HOUR_HEIGHT = 48;

interface PositionedWeekEvent {
  event: CalendarEventDto;
  top: number;
  height: number;
  colIndex: number;
  totalCols: number;
}

function layoutDayEventsForWeek(dayList: CalendarEventDto[]): PositionedWeekEvent[] {
  const sorted = [...dayList].sort((a, b) => a.startMin - b.startMin);
  if (sorted.length === 0) return [];

  const clusters: CalendarEventDto[][] = [];
  let currentCluster: CalendarEventDto[] = [];
  let clusterEnd = -1;

  for (const ev of sorted) {
    const dur = ev.durationMin > 0 ? ev.durationMin : DEFAULT_DURATION_MIN;
    const endMin = ev.startMin + dur;
    if (currentCluster.length === 0 || ev.startMin < clusterEnd) {
      currentCluster.push(ev);
      clusterEnd = Math.max(clusterEnd, endMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [ev];
      clusterEnd = endMin;
    }
  }
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const positioned: PositionedWeekEvent[] = [];
  for (const cluster of clusters) {
    const colEnds: number[] = [];
    const assigned: { event: CalendarEventDto; colIndex: number }[] = [];
    for (const ev of cluster) {
      const dur = ev.durationMin > 0 ? ev.durationMin : DEFAULT_DURATION_MIN;
      const endMin = ev.startMin + dur;
      let col = colEnds.findIndex((end) => end <= ev.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(endMin);
      } else {
        colEnds[col] = endMin;
      }
      assigned.push({ event: ev, colIndex: col });
    }
    const totalCols = Math.max(1, colEnds.length);
    for (const item of assigned) {
      const dur = item.event.durationMin > 0 ? item.event.durationMin : DEFAULT_DURATION_MIN;
      positioned.push({
        event: item.event,
        top: (item.event.startMin / 60) * WEEK_HOUR_HEIGHT,
        height: Math.max(22, (dur / 60) * WEEK_HOUR_HEIGHT - 2),
        colIndex: item.colIndex,
        totalCols,
      });
    }
  }
  return positioned;
}

interface MultiHourLayout {
  event: CalendarEventDto;
  evStart: number;
  evEnd: number;
  startHour: number;
  spanRows: number;
  leftPct: number;
  widthPct: number;
  localRows: Array<{ left: number; right: number }>;
  clipPath?: string;
  contentRowOffset: number;
  contentLeftPct: number;
  contentWidthPct: number;
}

function fmtPct(value: number): string {
  return `${Number(value.toFixed(4))}%`;
}

/**
 * Genera un SVG path en pixeles con esquinas redondeadas (Q) en todos los vertices
 * del bloque multi-hora escalonado (incluyendo cola parcial y vertice concavo).
 */
function buildRoundedStepPath(
  boxW: number,
  boxH: number,
  layout: MultiHourLayout,
  radius = 4,
): string | null {
  if (boxW <= 2 || boxH <= 2) return null;
  const { localRows, spanRows } = layout;
  const xL = (pct: number) => (pct / 100) * boxW;
  const yRow = (rowIdx: number) => (rowIdx / spanRows) * boxH;

  const rawPts: Array<{ x: number; y: number }> = [];
  rawPts.push({ x: xL(localRows[0].right), y: 0 });
  for (let i = 1; i < spanRows; i++) {
    const y = yRow(i);
    if (Math.abs(localRows[i].right - localRows[i - 1].right) > 0.001) {
      rawPts.push({ x: xL(localRows[i - 1].right), y });
      rawPts.push({ x: xL(localRows[i].right), y });
    }
  }
  rawPts.push({ x: xL(localRows[spanRows - 1].right), y: boxH });
  rawPts.push({ x: xL(localRows[spanRows - 1].left), y: boxH });
  for (let i = spanRows - 1; i >= 1; i--) {
    const y = yRow(i);
    if (Math.abs(localRows[i - 1].left - localRows[i].left) > 0.001) {
      rawPts.push({ x: xL(localRows[i].left), y });
      rawPts.push({ x: xL(localRows[i - 1].left), y });
    }
  }
  rawPts.push({ x: xL(localRows[0].left), y: 0 });

  const deduped: Array<{ x: number; y: number }> = [];
  for (const pt of rawPts) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.1) {
      deduped.push(pt);
    }
  }
  if (
    deduped.length > 1 &&
    Math.hypot(deduped[0].x - deduped[deduped.length - 1].x, deduped[0].y - deduped[deduped.length - 1].y) <=
      0.1
  ) {
    deduped.pop();
  }

  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < deduped.length; i++) {
    const prev = deduped[(i - 1 + deduped.length) % deduped.length];
    const curr = deduped[i];
    const next = deduped[(i + 1) % deduped.length];
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (Math.abs(cross) > 0.1) pts.push(curr);
  }
  if (pts.length < 3) return null;

  const n = (v: number) => Number(v.toFixed(2));
  const cmds: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const sx = curr.x - (dx1 / len1) * r;
    const sy = curr.y - (dy1 / len1) * r;
    const ex = curr.x + (dx2 / len2) * r;
    const ey = curr.y + (dy2 / len2) * r;
    cmds.push(i === 0 ? `M ${n(sx)} ${n(sy)}` : `L ${n(sx)} ${n(sy)}`);
    cmds.push(`Q ${n(curr.x)} ${n(curr.y)} ${n(ex)} ${n(ey)}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

/**
 * Calcula la geometria unificada (bounding box, clipPath poligonal y banda de contenido)
 * para los eventos que cruzan 2 o mas filas horarias en la vista diaria.
 */
function buildMultiHourLayouts(
  dayEvents: CalendarEventDto[],
  baseHour = 0,
): MultiHourLayout[] {
  const layouts: MultiHourLayout[] = [];

  for (const e of dayEvents) {
    const evStart = e.startMin;
    const evEnd = Math.min(24 * 60, e.startMin + Math.max(1, e.durationMin));
    const rawStartHour = Math.max(0, Math.min(23, Math.floor(evStart / 60)));
    const rawEndHour = Math.max(rawStartHour, Math.min(23, Math.floor((evEnd - 1) / 60)));
    if (rawEndHour < baseHour) continue;

    const startHour = Math.max(baseHour, rawStartHour);
    const endHour = rawEndHour;
    if (startHour === endHour) continue;

    const spanRows = endHour - startHour + 1;
    const rows: Array<{ left: number; right: number }> = [];

    for (let hour = startHour; hour <= endHour; hour++) {
      const blockStart = hour * 60;
      const blockEnd = blockStart + 60;
      let offsetPct = 0;
      let selfWidthPct = 0;

      for (const other of dayEvents) {
        const oStart = other.startMin;
        const oEnd = Math.min(24 * 60, other.startMin + Math.max(1, other.durationMin));
        const overlap = Math.min(oEnd, blockEnd) - Math.max(oStart, blockStart);
        if (overlap <= 0) continue;
        const wPct = Math.min(100, (overlap / 60) * 100);
        if (other.id === e.id) {
          selfWidthPct = wPct;
          break;
        }
        offsetPct += wPct;
      }

      const left = Math.min(100, offsetPct);
      const right = Math.min(100, offsetPct + selfWidthPct);
      rows.push({ left, right });
    }

    const minLeft = Math.min(...rows.map((r) => r.left));
    const maxRight = Math.max(...rows.map((r) => r.right));
    const boxWidth = Math.max(0.01, maxRight - minLeft);

    const localRows = rows.map((r) => ({
      left: ((r.left - minLeft) / boxWidth) * 100,
      right: ((r.right - minLeft) / boxWidth) * 100,
    }));

    const isFullRect = localRows.every(
      (r) => Math.abs(r.left) < 0.001 && Math.abs(r.right - 100) < 0.001,
    );

    let clipPath: string | undefined;
    if (!isFullRect) {
      const pts: Array<[number, number]> = [];
      pts.push([localRows[0].right, 0]);
      for (let i = 1; i < spanRows; i++) {
        const y = (i / spanRows) * 100;
        if (Math.abs(localRows[i].right - localRows[i - 1].right) > 0.001) {
          pts.push([localRows[i - 1].right, y]);
          pts.push([localRows[i].right, y]);
        }
      }
      pts.push([localRows[spanRows - 1].right, 100]);
      pts.push([localRows[spanRows - 1].left, 100]);
      for (let i = spanRows - 1; i >= 1; i--) {
        const y = (i / spanRows) * 100;
        if (Math.abs(localRows[i - 1].left - localRows[i].left) > 0.001) {
          pts.push([localRows[i].left, y]);
          pts.push([localRows[i - 1].left, y]);
        }
      }
      pts.push([localRows[0].left, 0]);
      clipPath = `polygon(${pts.map(([x, y]) => `${fmtPct(x)} ${fmtPct(y)}`).join(', ')})`;
    }

    let bestRow = 0;
    let bestWidth = -1;
    for (let i = 0; i < localRows.length; i++) {
      const w = localRows[i].right - localRows[i].left;
      if (w > bestWidth + 0.001) {
        bestWidth = w;
        bestRow = i;
      }
    }

    layouts.push({
      event: e,
      evStart,
      evEnd,
      startHour,
      spanRows,
      leftPct: minLeft,
      widthPct: boxWidth,
      localRows,
      clipPath,
      contentRowOffset: bestRow,
      contentLeftPct: localRows[bestRow].left,
      contentWidthPct: localRows[bestRow].right - localRows[bestRow].left,
    });
  }

  return layouts;
}

function urgencyVisuals(urgency?: 1 | 2 | 3 | null) {
  if (urgency === 1) {
    return {
      label: '!',
      textClass: 'text-[#D4D4D8]',
      bgClass: 'bg-[#D4D4D8]/[0.05] hover:bg-[#D4D4D8]/[0.09]',
      title: 'Importancia baja',
    };
  }
  if (urgency === 2) {
    return {
      label: '!!',
      textClass: 'text-p2/60',
      bgClass: 'bg-p2/[0.06] hover:bg-p2/[0.11]',
      title: 'Importancia media',
    };
  }
  if (urgency === 3) {
    return {
      label: '!!!',
      textClass: 'text-p2',
      bgClass: 'bg-p2/[0.11] hover:bg-p2/[0.18]',
      title: 'Importancia alta',
    };
  }
  return null;
}

function parseDraggedTodo(
  e: ReactDragEvent,
  fallbackRef: { current: PendingTodoEntry | null },
): PendingTodoEntry | null {
  try {
    const raw = e.dataTransfer.getData('application/x-dashlet-todo');
    if (raw) {
      const parsed = JSON.parse(raw) as PendingTodoEntry;
      if (parsed && typeof parsed.id === 'string' && typeof parsed.text === 'string') {
        return parsed;
      }
    }
  } catch {
    // Fallback al ref en memoria
  }
  return fallbackRef.current;
}

function parseDraggedCalendarEvent(
  e: ReactDragEvent,
  fallbackRef: { current: CalendarEventDto | null },
): CalendarEventDto | null {
  try {
    const raw = e.dataTransfer.getData('application/x-dashlet-calendar-event');
    if (raw) {
      const parsed = JSON.parse(raw) as CalendarEventDto;
      if (parsed && typeof parsed.id === 'string' && typeof parsed.title === 'string') {
        return parsed;
      }
    }
  } catch {
    // Fallback al ref en memoria
  }
  return fallbackRef.current;
}

function getBlockUsedMinutes(
  eventsList: CalendarEventDto[],
  date: string,
  hour: number,
  excludeEventId?: string,
): number {
  const blockStart = hour * 60;
  const blockEnd = blockStart + 60;
  let total = 0;
  for (const e of eventsList) {
    if (e.deletedAt || e.date !== date) continue;
    if (excludeEventId && e.id === excludeEventId) continue;
    const evStart = e.startMin;
    const evEnd = e.startMin + Math.max(1, e.durationMin);
    const overlapMin = Math.min(evEnd, blockEnd) - Math.max(evStart, blockStart);
    if (overlapMin > 0) total += overlapMin;
  }
  return total;
}

type BlockCapacityResult =
  | { ok: true }
  | { ok: false; hour: number; usedMin: number; sliceMin: number; availableMin: number };

function validateBlockCapacity(
  eventsList: CalendarEventDto[],
  date: string,
  startMin: number,
  durationMin: number,
  excludeEventId?: string,
): BlockCapacityResult {
  const effectiveDuration = Math.max(1, durationMin);
  const endMin = startMin + effectiveDuration;
  const firstHour = Math.floor(startMin / 60);
  const lastHour = Math.min(23, Math.floor((endMin - 1) / 60));

  for (let hour = firstHour; hour <= lastHour; hour++) {
    const blockStart = hour * 60;
    const blockEnd = blockStart + 60;
    const sliceMin = Math.min(endMin, blockEnd) - Math.max(startMin, blockStart);
    if (sliceMin <= 0) continue;
    const usedMin = getBlockUsedMinutes(eventsList, date, hour, excludeEventId);
    if (usedMin + sliceMin > 60) {
      return {
        ok: false,
        hour,
        usedMin,
        sliceMin,
        availableMin: Math.max(0, 60 - usedMin),
      };
    }
  }

  return { ok: true };
}

function notifyBlockFull(body: string) {
  widgetBus.emit('toast:show', {
    title: 'Bloque horario lleno',
    body,
    variant: 'info',
  });
}

type Editor =
  | {
      mode: 'create';
      date: string;
      startMin: number;
      durationMin: number;
      title: string;
      tagId: string | null;
      pendingTagName: string;
      reminderMinBefore: number | null;
      urgency?: 1 | 2 | 3 | null;
      sourceTodoId?: string;
    }
  | {
      mode: 'edit';
      id: string;
      date: string;
      startMin: number;
      durationMin: number;
      title: string;
      tagId: string | null;
      pendingTagName: string;
      reminderMinBefore: number | null;
      urgency?: 1 | 2 | 3 | null;
      sourceTodoId?: string;
    }
  | null;

const GLOW_DIVIDER_STYLE: CSSProperties = {
  opacity: 'var(--glow-opacity, 0)',
  backgroundImage:
    'radial-gradient(180px circle at var(--mx, -999px) var(--my, -999px), rgba(255, 194, 13, 0.85), transparent 70%)',
  filter: 'drop-shadow(0 0 3px rgba(255, 194, 13, 0.45))',
};

function GlowDivider({
  orientation = 'horizontal',
  className = '',
}: {
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}) {
  const base =
    orientation === 'vertical'
      ? 'relative w-px shrink-0 bg-white/[0.05] overflow-hidden'
      : 'relative h-px w-full shrink-0 bg-white/[0.05] overflow-hidden';
  return (
    <div aria-hidden="true" className={`${base} ${className}`.trim()}>
      <span
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        data-glow-divider=""
        style={GLOW_DIVIDER_STYLE}
      />
    </div>
  );
}

export interface CalendarViewProps {
  leading?: ReactNode;
  onClose?: () => void;
}

export function CalendarView(_props: CalendarViewProps = {}) {
  const { t } = useTranslation();
  const today = useTodayKey();
  const anchorMonth = monthKey(new Date());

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

  /*
   * Se lee en el inicializador y se borra en un efecto, no en el inicializador:
   * en desarrollo React lo ejecuta dos veces, y si la primera lo borrara la
   * segunda ya no encontraria el dia.
   */
  const [pendingDate] = useState(() => readPendingDate(anchorMonth));
  useEffect(() => {
    localStorage.removeItem(PENDING_CALENDAR_DATE_KEY);
  }, []);
  const [viewMode, setViewMode] = useState<'month' | 'week'>('month');
  const tablistRef = useRef<HTMLDivElement>(null);
  const viewModeRefs = useRef<Record<'month' | 'week', HTMLButtonElement | null>>({
    month: null,
    week: null,
  });
  const [viewIndicatorStyle, setViewIndicatorStyle] = useState<{
    left: number;
    width: number;
    opacity: number;
  }>({ left: 0, width: 0, opacity: 0 });

  useLayoutEffect(() => {
    const updateIndicator = () => {
      const btn = viewModeRefs.current[viewMode];
      const list = tablistRef.current;
      if (!btn || !list) return;
      const btnRect = btn.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      setViewIndicatorStyle({
        left: btnRect.left - listRect.left,
        width: btnRect.width,
        opacity: 1,
      });
    };

    updateIndicator();

    const listEl = tablistRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && listEl ? new ResizeObserver(updateIndicator) : null;
    if (ro && listEl) ro.observe(listEl);
    window.addEventListener('resize', updateIndicator);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateIndicator);
    };
  }, [viewMode]);
  const [activeMonth, setActiveMonth] = useState(pendingDate ? pendingDate.slice(0, 7) : anchorMonth);
  const [selectedDate, setSelectedDate] = useState(pendingDate ?? today);
  const [events, setEvents] = useState<CalendarEventDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [editor, setEditor] = useState<Editor>(null);
  const draftTitleRef = useRef<HTMLInputElement>(null);
  const weekScrollRef = useRef<HTMLDivElement>(null);

  /* Etiquetas: el vocabulario completo y el filtro activo. */
  const [tags, setTags] = useState<TagDto[]>([]);
  const [activeTagIds, setActiveTagIds] = useState<string[]>([]);

  /* Panel lateral colapsable "Sin agendar" (puente To-Do -> Calendario) */
  const [unscheduledOpen, setUnscheduledOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(UNSCHEDULED_OPEN_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(UNSCHEDULED_OPEN_STORAGE_KEY, String(unscheduledOpen));
    } catch {
      // Ignorar errores de almacenamiento
    }
  }, [unscheduledOpen]);
  const [earlyHoursExpanded, setEarlyHoursExpanded] = useState(false);
  const [pendingTodos, setPendingTodos] = useState<PendingTodoEntry[]>([]);
  const [sessionScheduledIds, setSessionScheduledIds] = useState<Set<string>>(() => new Set());
  const [dropTarget, setDropTarget] = useState<{ date: string; startMin: number } | null>(null);
  const [dropSwapEventId, setDropSwapEventId] = useState<string | null>(null);
  const [dropToUnscheduled, setDropToUnscheduled] = useState(false);
  const [draggingEventId, setDraggingEventId] = useState<string | null>(null);
  const draggedTodoRef = useRef<PendingTodoEntry | null>(null);
  const draggedEventRef = useRef<CalendarEventDto | null>(null);

  /* ---------------------------------------------------------------------- */
  /* Carga                                                                   */
  /* ---------------------------------------------------------------------- */

  const { from: fetchFrom, to: fetchTo } = useMemo(
    () => (viewMode === 'week' ? weekRange(selectedDate) : monthRange(activeMonth)),
    [viewMode, selectedDate, activeMonth],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .fetchEvents(fetchFrom, fetchTo)
      .then((data) => {
        if (cancelled) return;
        setEvents(data);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setEvents([]);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchFrom, fetchTo, reloadToken]);

  useEffect(() => {
    const offCal = widgetBus.on('calendar:changed', ({ source }) => {
      if (source === 'calendar-view') return;
      setReloadToken((n) => n + 1);
    });
    const offTags = widgetBus.on('tags:changed', ({ source }) => {
      if (source === 'calendar-view') return;
      tagsApi
        .fetchTags()
        .then(setTags)
        .catch(() => {});
    });
    return () => {
      offCal();
      offTags();
    };
  }, []);

  // Cargar tareas pendientes de TodoListWidget y mantenerlas sincronizadas vía widgetBus
  useEffect(() => {
    let cancelled = false;
    widgetsApi
      .fetchWidgets()
      .then((widgets) => {
        if (cancelled) return;
        const aggregated: PendingTodoEntry[] = [];
        const seen = new Set<string>();
        for (const w of widgets) {
          if (w.type !== 'todo-list' || w.deletedAt) continue;
          for (const item of extractPendingTodos(w.config)) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              aggregated.push(item);
            }
          }
        }
        setPendingTodos(aggregated);
      })
      .catch(() => {});

    const offTodoSync = widgetBus.on('todo:sync', ({ items }) => {
      setPendingTodos(items.filter((i) => !i.completed && i.text.trim().length > 0));
    });
    const offTabsSync = widgetBus.on('todo:tabs-sync', ({ tabs }) => {
      setPendingTodos(extractPendingTodos({ tabs }));
    });

    return () => {
      cancelled = true;
      offTodoSync();
      offTabsSync();
    };
  }, []);

  // Auto-scroll a las 07:00 cuando se activa la vista semanal
  useEffect(() => {
    if (viewMode === 'week' && weekScrollRef.current) {
      weekScrollRef.current.scrollTop = 7 * WEEK_HOUR_HEIGHT;
    }
  }, [viewMode]);

  /*
   * El vocabulario se baja una vez y no depende del mes.
   *
   * Va por separado del fetch de eventos a proposito: la fila de filtro tiene
   * que mostrar TODAS las etiquetas siempre, incluidas las que no estan en el
   * mes que se esta mirando. Si se derivara de los eventos cargados, al mirar
   * otro mes desaparecerian toggles que no tienen nada que ver con el filtro.
   */
  useEffect(() => {
    let cancelled = false;
    tagsApi
      .fetchTags()
      .then((data) => {
        if (!cancelled) setTags(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /*
   * Al cambiar de mes, el dia seleccionado tiene que caer DENTRO del mes que se
   * esta viendo. Sin esto, mirar noviembre deja el panel del dia hungueado en
   * octubre, que ya no esta en pantalla y no tiene eventos a la vista.
   *
   * Se lleva al dia 1 y no al "mismo numero de dia": el dia 31 no existe en
   * todos los meses, y el 1 siempre esta.
   */
  useEffect(() => {
    setSelectedDate((prev) => {
      if (MONTH_KEY_RE.test(activeMonth) && prev.slice(0, 7) === activeMonth) return prev;
      return `${activeMonth}-01`;
    });
  }, [activeMonth]);

  /* ---------------------------------------------------------------------- */
  /* Etiquetas: filtro y resolucion                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Los eventos que pasan el filtro.
   *
   * OR: con varias etiquetas elegidas pasa el que tenga CUALQUIERA. Es lo que
   * se quiere en un calendario personal ("mostrame lo del trabajo y lo
   * personal"); el AND sirve para buscar una interseccion, que es una pregunta
   * distinta.
   *
   * Vacio = sin filtro, no "cero resultados": asi el estado inicial es el
   * calendario completo y no hace falta un caso mas.
   */
  const visibleEvents = useMemo(() => {
    if (!activeTagIds.length) return events;
    const wanted = new Set(activeTagIds);
    return events.filter((e) => e.tagId !== null && wanted.has(e.tagId));
  }, [events, activeTagIds]);

  /**
   * Si una etiqueta que se esta filtrando desaparece -- porque se borro, o
   * porque la recarga la traigo sin ella -- sale del filtro sola. Sin esto el
   * toggle ya no se dibujaria pero el filtro seguiria activo y el calendario
   * quedaria filtrado por algo que no se ve.
   */
  useEffect(() => {
    if (!activeTagIds.length) return;
    const known = new Set(tags.map((t) => t.id));
    const next = activeTagIds.filter((id) => known.has(id));
    if (next.length !== activeTagIds.length) setActiveTagIds(next);
  }, [tags, activeTagIds]);

  const handleToggleTag = useCallback((id: string) => {
    setActiveTagIds((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]));
  }, []);

  const handleClearTags = useCallback(() => setActiveTagIds([]), []);

  /* ---------------------------------------------------------------------- */
  /* Derivados                                                               */
  /* ---------------------------------------------------------------------- */

  const grid = useMemo(() => monthGrid(activeMonth), [activeMonth]);

  /**
   * Cuentas por dia para la grilla del mes.
   *
   * Sale de los eventos YA FILTRADOS: si el filtro dice "solo work", la
   * pregunta que responde la celda es "cuantos hay con work ese dia". Mostrar
   * el total sin filtrar haria que el filtro pareciera no funcionar.
   */
  const countsByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of visibleEvents) {
      map.set(e.date, (map.get(e.date) ?? 0) + 1);
    }
    return map;
  }, [visibleEvents]);

  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  /**
   * Etiquetas DISTINTAS de cada dia, para los puntos de color de la celda.
   *
   * Sale de los eventos ya filtrados, igual que `countsByDate`: si el filtro dice
   * "solo work", la celda tiene que mostrar los puntos de work y de nada mas.
   *
   * Sin distinguir, un dia con cinco bloques de `trabajo` pondria cinco puntos
   * del mismo color y no dirian nada. Lo que interesa es que colores hay.
   *
   * El orden es el GLOBAL de las etiquetas y no el de aparicion: asi la misma
   * etiqueta ocupa la misma posicion en todos los dias del mes y el color se lee
   * de memoria en vez de tener que ir a la leyenda otra vez.
   */
  const tagsByDate = useMemo(() => {
    const map = new Map<string, string[]>();
    const rank = new Map(tags.map((t, i) => [t.id, i]));
    for (const e of visibleEvents) {
      if (!e.tagId) continue;
      const list = map.get(e.date);
      if (!list) map.set(e.date, [e.tagId]);
      else if (!list.includes(e.tagId)) list.push(e.tagId);
    }
    for (const list of map.values()) list.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
    return map;
  }, [visibleEvents, tags]);

  const dayEvents = useMemo(
    () =>
      visibleEvents
        .filter((e) => e.date === selectedDate)
        .sort((a, b) => a.startMin - b.startMin),
    [visibleEvents, selectedDate],
  );

  const baseHour = earlyHoursExpanded ? 0 : EARLY_HOURS_END;
  const rowCount = 24 - baseHour;

  const earlyHoursEventCount = useMemo(
    () => dayEvents.filter((e) => e.startMin < EARLY_HOURS_END * 60).length,
    [dayEvents],
  );

  const multiHourLayouts = useMemo(
    () => buildMultiHourLayouts(dayEvents, baseHour),
    [dayEvents, baseHour],
  );

  const dayGridTrackRef = useRef<HTMLDivElement>(null);
  const [dayGridSize, setDayGridSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  useEffect(() => {
    if (viewMode !== 'month') return;
    const el = dayGridTrackRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.round(rect.width * 100) / 100;
      const height = Math.round(rect.height * 100) / 100;
      setDayGridSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewMode, earlyHoursExpanded]);

  const { totalAgendaMinutes, categoryDistribution } = useMemo(() => {
    let total = 0;
    const tagMap = new Map<string, { tagName: string; color: string; totalMinutes: number }>();

    for (const event of dayEvents) {
      const duration = event.durationMin > 0 ? event.durationMin : DEFAULT_DURATION_MIN;
      total += duration;

      const tagId = event.tagId || 'untagged';
      const tagObj = event.tagId ? tagById.get(event.tagId) : null;
      const tagName =
        tagObj?.name || (event.tagId ? 'Etiqueta' : t('calendar.untagged', 'Sin etiqueta'));
      const colorHex = tagObj?.color ? tagColorHex(tagObj.color) || tagObj.color : '#868e9a';

      const existing = tagMap.get(tagId);
      if (existing) {
        existing.totalMinutes += duration;
      } else {
        tagMap.set(tagId, { tagName, color: colorHex, totalMinutes: duration });
      }
    }

    const distribution = Array.from(tagMap.entries())
      .map(([tagId, info]) => ({
        tagId,
        tagName: info.tagName,
        color: info.color,
        totalMinutes: info.totalMinutes,
        percentage: total > 0 ? Math.round((info.totalMinutes / total) * 100) : 0,
      }))
      .sort((a, b) => b.totalMinutes - a.totalMinutes);

    return { totalAgendaMinutes: total, categoryDistribution: distribution };
  }, [dayEvents, tagById, t]);

  const hours = useMemo(() => hourBlocks(), []);
  const visibleHours = useMemo(
    () => (baseHour === 0 ? hours : hours.filter((h) => h.hour >= baseHour)),
    [hours, baseHour],
  );
  const editorStartOptions = useMemo(() => {
    const list = hours.map((h) => h.startMin);
    if (editor && !list.includes(editor.startMin)) {
      list.push(editor.startMin);
      list.sort((a, b) => a - b);
    }
    return list;
  }, [hours, editor]);
  const weekDaysList = useMemo(() => weekDays(selectedDate), [selectedDate]);
  const weekFrom = weekDaysList[0];
  const weekTo = weekDaysList[6];

  const positionedByDay = useMemo(() => {
    const map = new Map<string, PositionedWeekEvent[]>();
    for (const day of weekDaysList) {
      const dayList = visibleEvents.filter((e) => e.date === day);
      map.set(day, layoutDayEventsForWeek(dayList));
    }
    return map;
  }, [visibleEvents, weekDaysList]);

  const weekDayMinutes = useMemo(() => {
    const map = new Map<string, number>();
    for (const day of weekDaysList) {
      let mins = 0;
      for (const e of visibleEvents) {
        if (e.date === day) {
          mins += e.durationMin > 0 ? e.durationMin : DEFAULT_DURATION_MIN;
        }
      }
      map.set(day, mins);
    }
    return map;
  }, [visibleEvents, weekDaysList]);

  const weekTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of events) {
      if (!e.deletedAt && e.tagId && e.date >= weekFrom && e.date <= weekTo) {
        counts.set(e.tagId, (counts.get(e.tagId) ?? 0) + 1);
      }
    }
    return tags.map((tag) => ({ ...tag, eventCount: counts.get(tag.id) ?? 0 }));
  }, [tags, events, weekFrom, weekTo]);

  const scheduledTodoIds = useMemo(() => {
    const set = new Set<string>(sessionScheduledIds);
    for (const e of events) {
      if (e.linkedTodoId && !e.deletedAt) set.add(e.linkedTodoId);
    }
    return set;
  }, [events, sessionScheduledIds]);

  const unscheduledTodos = useMemo(
    () =>
      pendingTodos
        .filter((todo) => !scheduledTodoIds.has(todo.id))
        .sort((a, b) => (b.urgency ?? 0) - (a.urgency ?? 0)),
    [pendingTodos, scheduledTodoIds],
  );

  const stepWeek = useCallback(
    (delta: number) => {
      const next = addDays(selectedDate, delta * 7);
      setSelectedDate(next);
      if (next.slice(0, 7) !== activeMonth) setActiveMonth(next.slice(0, 7));
    },
    [selectedDate, activeMonth],
  );

  const goToday = useCallback(() => {
    setSelectedDate(today);
    setActiveMonth(anchorMonth);
  }, [today, anchorMonth]);

  const findNextFreeStartMin = useCallback(
    (date: string): number => {
      const baseHour =
        date === today ? Math.max(9, Math.min(22, new Date().getHours() + 1)) : 9;
      for (let h = baseHour; h < 24; h++) {
        if (getBlockUsedMinutes(events, date, h) < 60) return h * 60;
      }
      for (let h = 0; h < baseHour; h++) {
        if (getBlockUsedMinutes(events, date, h) < 60) return h * 60;
      }
      return 9 * 60;
    },
    [events, today],
  );

  const scheduleTodoTask = useCallback(
    (task: PendingTodoEntry, date: string, startMin: number) => {
      const durationMin = estimatedMinutesOf(task, 30);
      const capacity = validateBlockCapacity(events, date, startMin, durationMin);
      if (!capacity.ok) {
        notifyBlockFull(
          `El bloque de las ${formatHour(capacity.hour * 60)} solo tiene ${capacity.availableMin}m disponibles.`,
        );
        return;
      }
      const urgency =
        task.urgency === 1 || task.urgency === 2 || task.urgency === 3 ? task.urgency : null;
      const next: CalendarEventDto = {
        id: `tmp-${Date.now()}`,
        userId: 'hardcoded-user-id',
        date,
        startMin,
        durationMin,
        title: task.text,
        tagId: null,
        urgency,
        completed: false,
        reminderMinBefore: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setSessionScheduledIds((prev) => {
        const copy = new Set(prev);
        copy.add(task.id);
        return copy;
      });
      setEvents((prev) => [...prev, next]);
      api
        .createEvent({
          date,
          startMin,
          durationMin,
          title: task.text,
          tagId: null,
          urgency,
        })
        .then((saved) => {
          setEvents((prev) => prev.map((e) => (e.id === next.id ? saved : e)));
          void removeTodoFromWidget(task.id);
          setPendingTodos((prev) => prev.filter((p) => p.id !== task.id));
          widgetBus.emit('calendar:changed', { source: 'calendar-view', date });
        })
        .catch(() => {
          setEvents((prev) => prev.filter((e) => e.id !== next.id));
          setSessionScheduledIds((prev) => {
            const copy = new Set(prev);
            copy.delete(task.id);
            return copy;
          });
        });
    },
    [events],
  );

  const moveCalendarEvent = useCallback(
    (event: CalendarEventDto, targetDate: string, targetStartMin: number) => {
      if (event.id.startsWith('tmp-')) return;
      if (event.date === targetDate && event.startMin === targetStartMin) return;
      const durationMin = Math.max(1, event.durationMin || DEFAULT_DURATION_MIN);
      const capacity = validateBlockCapacity(
        events,
        targetDate,
        targetStartMin,
        durationMin,
        event.id,
      );
      if (!capacity.ok) {
        notifyBlockFull(
          `El bloque de las ${formatHour(capacity.hour * 60)} solo tiene ${capacity.availableMin}m disponibles.`,
        );
        return;
      }
      const previous = event;
      setEvents((prev) =>
        prev.map((e) =>
          e.id === event.id ? { ...e, date: targetDate, startMin: targetStartMin } : e,
        ),
      );
      api
        .updateEvent(event.id, { date: targetDate, startMin: targetStartMin })
        .then((saved) => {
          setEvents((prev) => prev.map((e) => (e.id === saved.id ? saved : e)));
          widgetBus.emit('calendar:changed', { source: 'calendar-view', date: saved.date });
        })
        .catch(() => {
          setEvents((prev) => prev.map((e) => (e.id === previous.id ? previous : e)));
        });
    },
    [events],
  );

  const swapCalendarEvents = useCallback(
    (source: CalendarEventDto, target: CalendarEventDto) => {
      if (source.id.startsWith('tmp-') || target.id.startsWith('tmp-')) return;
      if (source.id === target.id) return;

      if (source.date === target.date && source.startMin === target.startMin) {
        setEvents((prev) => {
          const idxSource = prev.findIndex((e) => e.id === source.id);
          const idxTarget = prev.findIndex((e) => e.id === target.id);
          if (idxSource === -1 || idxTarget === -1) return prev;
          const next = [...prev];
          [next[idxSource], next[idxTarget]] = [next[idxTarget], next[idxSource]];
          return next;
        });
        return;
      }

      const remaining = events.filter((e) => e.id !== source.id && e.id !== target.id);
      const sourceCheck = validateBlockCapacity(
        remaining,
        target.date,
        target.startMin,
        Math.max(1, source.durationMin),
      );
      const targetCheck = validateBlockCapacity(
        remaining,
        source.date,
        source.startMin,
        Math.max(1, target.durationMin),
      );
      if (!sourceCheck.ok || !targetCheck.ok) {
        const failed = !sourceCheck.ok ? sourceCheck : targetCheck;
        if (!failed.ok) {
          notifyBlockFull(
            `El bloque de las ${formatHour(failed.hour * 60)} solo tiene ${failed.availableMin}m disponibles.`,
          );
        }
        return;
      }

      setEvents((prev) => {
        const idxSource = prev.findIndex((e) => e.id === source.id);
        const idxTarget = prev.findIndex((e) => e.id === target.id);
        const next = prev.map((e) => {
          if (e.id === source.id) return { ...e, date: target.date, startMin: target.startMin };
          if (e.id === target.id) return { ...e, date: source.date, startMin: source.startMin };
          return e;
        });
        if (idxSource !== -1 && idxTarget !== -1) {
          [next[idxSource], next[idxTarget]] = [next[idxTarget], next[idxSource]];
        }
        return next;
      });

      Promise.all([
        api.updateEvent(source.id, { date: target.date, startMin: target.startMin }),
        api.updateEvent(target.id, { date: source.date, startMin: source.startMin }),
      ])
        .then(([savedSource, savedTarget]) => {
          setEvents((prev) =>
            prev.map((e) =>
              e.id === savedSource.id ? savedSource : e.id === savedTarget.id ? savedTarget : e,
            ),
          );
          widgetBus.emit('calendar:changed', {
            source: 'calendar-view',
            date: savedSource.date,
          });
        })
        .catch(() => {
          setEvents((prev) =>
            prev.map((e) =>
              e.id === source.id ? source : e.id === target.id ? target : e,
            ),
          );
        });
    },
    [events],
  );

  const unscheduleCalendarEvent = useCallback(async (event: CalendarEventDto) => {
    if (event.id.startsWith('tmp-')) return;
    setEvents((prev) => prev.filter((e) => e.id !== event.id));
    try {
      const created = await quickAddTodoFallback({
        text: event.title,
        estimatedTime: event.durationMin,
        estimatedTimeUnit: 'min',
        ...(event.urgency === 1 || event.urgency === 2 || event.urgency === 3
          ? { urgency: event.urgency }
          : {}),
      });
      if (created) {
        setPendingTodos((prev) =>
          prev.some((t) => t.id === created.id) ? prev : [...prev, created],
        );
      }
      await api.deleteEvent(event.id);
      widgetBus.emit('calendar:changed', { source: 'calendar-view', date: event.date });
    } catch {
      setReloadToken((n) => n + 1);
      widgetBus.emit('toast:show', {
        title: 'No se pudo devolver a la lista',
        body: event.title,
        variant: 'info',
      });
    }
  }, []);

  /* ---------------------------------------------------------------------- */
  /* Mutaciones de bloques                                                   */
  /* ---------------------------------------------------------------------- */

  const openCreateFromTodo = useCallback(
    (task: PendingTodoEntry, date: string, startMin: number) => {
      const durationMin = estimatedMinutesOf(task, DEFAULT_DURATION_MIN);
      const capacity = validateBlockCapacity(events, date, startMin, durationMin);
      if (!capacity.ok) {
        notifyBlockFull(
          `El bloque de las ${formatHour(capacity.hour * 60)} solo tiene ${capacity.availableMin}m disponibles.`,
        );
        return;
      }
      setEditor({
        mode: 'create',
        date,
        startMin,
        durationMin,
        title: task.text,
        tagId: null,
        pendingTagName: '',
        reminderMinBefore: null,
        urgency: task.urgency === 1 || task.urgency === 2 || task.urgency === 3 ? task.urgency : null,
        sourceTodoId: task.id,
      });
    },
    [events],
  );

  const startCreate = useCallback(
    (date: string, startMin: number) => {
      const hour = Math.floor(startMin / 60);
      const usedMin = getBlockUsedMinutes(events, date, hour);
      if (usedMin >= 60) {
        notifyBlockFull(`El bloque de las ${formatHour(hour * 60)} ya tiene 60m ocupados.`);
        return;
      }
      const remainingMin = 60 - usedMin;
      setEditor({
        mode: 'create',
        date,
        startMin,
        durationMin: Math.max(1, Math.min(DEFAULT_DURATION_MIN, remainingMin)),
        title: '',
        tagId: null,
        pendingTagName: '',
        reminderMinBefore: null,
      });
    },
    [events],
  );

  const startEdit = useCallback((event: CalendarEventDto) => {
    setEditor({
      mode: 'edit',
      id: event.id,
      date: event.date,
      startMin: event.startMin,
      durationMin: event.durationMin > 0 ? event.durationMin : DEFAULT_DURATION_MIN,
      title: event.title,
      tagId: event.tagId,
      pendingTagName: '',
      reminderMinBefore: event.reminderMinBefore ?? null,
    });
  }, []);

  /*
   * Enfoca el titulo SOLO cuando la barra se abre.
   *
   * La dependencia NO puede ser `[editor]`: cada tecla tipeada en el nombre de la
   * etiqueta produce un objeto `editor` nuevo, la identidad cambia y el efecto
   * volvia a enfoc ar el titulo -- con lo cual escribir "reuniones" empezaba en
   * la etiqueta y terminaba en el titulo. Depende del booleano, que solo cambia
   * al abrir y al cerrar.
   */
  const editorOpen = editor !== null;
  useEffect(() => {
    if (editorOpen) draftTitleRef.current?.focus();
  }, [editorOpen]);

  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setEditor(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editorOpen]);

  /**
   * Crea la etiqueta en modo creacion y devuelve su id, o conserva la que ya
   * habia.
   *
   * Va creations separadas y NO dentro del PATCH del bloque: si el nombre ya
   * existe el servidor devuelve la etiqueta existente en vez de fallar, y el
   * guardado del titulo no deberia depender de eso. Si la creacion falla, el
   * bloque se guarda igual con la etiqueta que tenia.
   */
  const resolveTagId = useCallback(
    async (tagId: string | null, pendingTagName: string): Promise<string | null> => {
      /*
       * La etiqueta pudo BORRARSE desde el desplegable con este bloque abierto:
       * el chip desaparece solo porque se busca en `tags`, pero `editor.tagId`
       * seguia apuntando a una etiqueta que ya no existe y el guardado mandaba su
       * id. El bloque se iba con una etiqueta fantasma o directo fallaba.
       */
      const live = tagId && tags.some((t) => t.id === tagId) ? tagId : null;
      if (!pendingTagName) return live;
      try {
        const created = await tagsApi.createTag({ name: pendingTagName });
        setTags((prev) => (prev.some((t) => t.id === created.id) ? prev : [...prev, created]));
        widgetBus.emit('tags:changed', { source: 'calendar-view' });
        return created.id;
      } catch {
        return live;
      }
    },
    [tags],
  );

  /** Refresca las cuentas de la fila sin bajar los eventos. */
  const refreshTags = useCallback(() => {
    tagsApi
      .fetchTags()
      .then(setTags)
      .catch(() => {});
  }, []);

  const commitEditor = useCallback(async () => {
    if (!editor) return;
    const title = editor.title.trim();
    const { startMin, reminderMinBefore, durationMin, date } = editor;
    if (!title) {
      setEditor(null);
      return;
    }

    const excludeEventId = editor.mode === 'edit' ? editor.id : undefined;
    const capacity = validateBlockCapacity(events, date, startMin, durationMin, excludeEventId);
    if (!capacity.ok) {
      notifyBlockFull(
        `El bloque de las ${formatHour(capacity.hour * 60)} solo tiene ${capacity.availableMin}m disponibles.`,
      );
      return;
    }

    setEditor(null);

    const tagId = await resolveTagId(editor.tagId, editor.pendingTagName);

    if (editor.mode === 'edit') {
      const previous = events.find((e) => e.id === editor.id);
      // Optimista: el cambio se ve al instante y la respuesta confirma.
      setEvents((prev) =>
        prev.map((e) =>
          e.id === editor.id ? { ...e, title, tagId, startMin, durationMin, reminderMinBefore } : e,
        ),
      );
      api
        .updateEvent(editor.id, { title, tagId, startMin, durationMin, reminderMinBefore })
        .then((saved) => {
          setEvents((prev) => prev.map((e) => (e.id === saved.id ? saved : e)));
          refreshTags();
          widgetBus.emit('calendar:changed', { source: 'calendar-view', date: saved.date });
        })
        .catch(() => {
          // Se revierte al valor que tenia antes: sin esto, un fallo dejaba la
          // pantalla mostrando un cambio que el servidor no tiene.
          if (previous) {
            setEvents((prev) => prev.map((e) => (e.id === editor.id ? previous : e)));
          }
        });
      return;
    }

    const sourceTodoId = editor.mode === 'create' ? editor.sourceTodoId : undefined;
    const urgency = editor.mode === 'create' ? (editor.urgency ?? null) : undefined;
    const next: CalendarEventDto = {
      id: `tmp-${Date.now()}`,
      userId: 'hardcoded-user-id',
      date,
      startMin,
      durationMin,
      title,
      tagId,
      ...(urgency !== undefined ? { urgency } : {}),
      completed: false,
      reminderMinBefore,
      deletedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    // Optimista: el bloque aparece al instante y la respuesta lo reemplaza con
    // el id real. Un calendario donde crear una tarea tarda un round-trip se
    // siente roto.
    setEvents((prev) => [...prev, next]);
    api
      .createEvent({
        date,
        startMin,
        durationMin,
        title,
        tagId,
        reminderMinBefore,
        ...(urgency !== undefined ? { urgency } : {}),
      })
      .then((saved) => {
        setEvents((prev) => prev.map((e) => (e.id === next.id ? saved : e)));
        if (sourceTodoId) {
          void removeTodoFromWidget(sourceTodoId);
          setPendingTodos((prev) => prev.filter((p) => p.id !== sourceTodoId));
        }
        refreshTags();
        widgetBus.emit('calendar:changed', { source: 'calendar-view', date });
      })
      .catch(() => {
        setEvents((prev) => prev.filter((e) => e.id !== next.id));
      });
  }, [editor, events, resolveTagId, refreshTags]);

  const removeEvent = useCallback((id: string) => {
    setEvents((prev) => prev.filter((e) => e.id !== id));
    api
      .deleteEvent(id)
      .then(() => {
        widgetBus.emit('calendar:changed', { source: 'calendar-view' });
      })
      .catch(() => setReloadToken((n) => n + 1));
    // Las cuentas de la fila bajan con el bloque, asi que hay que recontarlas.
    tagsApi
      .fetchTags()
      .then(setTags)
      .catch(() => {});
  }, []);

  const toggleEventCompleted = useCallback((event: CalendarEventDto) => {
    if (event.id.startsWith('tmp-')) return;
    const nextCompleted = !event.completed;
    setEvents((prev) =>
      prev.map((e) => (e.id === event.id ? { ...e, completed: nextCompleted } : e)),
    );
    api
      .updateEvent(event.id, { completed: nextCompleted })
      .then((saved) => {
        setEvents((prev) => prev.map((e) => (e.id === saved.id ? saved : e)));
        widgetBus.emit('calendar:changed', {
          source: 'calendar-view',
          date: saved.date,
        });
      })
      .catch(() => {
        setEvents((prev) =>
          prev.map((e) => (e.id === event.id ? { ...e, completed: event.completed } : e)),
        );
      });
  }, []);

  /* ---------------------------------------------------------------------- */
  /* Mutaciones de etiquetas                                                 */
  /* ---------------------------------------------------------------------- */

  const handleRenameTag = useCallback(
    async (id: string, dto: UpdateTagDto) => {
      // Optimista: el toggle cambia de nombre al instante.
      setTags((prev) => prev.map((t) => (t.id === id ? { ...t, ...dto } : t)));
      try {
        const saved = await tagsApi.updateTag(id, dto);
        setTags((prev) => prev.map((t) => (t.id === id ? saved : t)));
        widgetBus.emit('tags:changed', { source: 'calendar-view' });
      } catch {
        refreshTags();
      }
    },
    [refreshTags],
  );

  const handleDeleteTag = useCallback(async (id: string) => {
    setTags((prev) => prev.filter((t) => t.id !== id));
    try {
      await tagsApi.deleteTag(id);
      /*
       * Los bloques NO se borran, solo pierden la etiqueta. El `SetNull` del
       * servidor ya dejo la columna en NULL; aca se refleja en el cliente para
       * que el chip no siga mostrando un nombre que ya no existe.
       */
      setEvents((prev) =>
        prev.map((e) => (e.tagId === id ? { ...e, tagId: null } : e)),
      );
      refreshTags();
      widgetBus.emit('tags:changed', { source: 'calendar-view' });
    } catch {
      refreshTags();
    }
  }, [refreshTags]);

  const dayEventChipProps = (e: CalendarEventDto, evStart: number, evEnd: number) => ({
    draggable: !e.id.startsWith('tmp-'),
    onDragStart: (dragEv: ReactDragEvent) => {
      draggedEventRef.current = e;
      dragEv.dataTransfer.effectAllowed = 'move';
      dragEv.dataTransfer.setData('application/x-dashlet-calendar-event', JSON.stringify(e));
      requestAnimationFrame(() => setDraggingEventId(e.id));
    },
    onDragEnd: () => {
      draggedEventRef.current = null;
      setDraggingEventId(null);
      setDropTarget(null);
      setDropSwapEventId(null);
      setDropToUnscheduled(false);
    },
    onDragOver: (dragEv: ReactDragEvent) => {
      const isEventDrag =
        Boolean(draggedEventRef.current) ||
        dragEv.dataTransfer.types.includes('application/x-dashlet-calendar-event');
      if (!isEventDrag || draggedEventRef.current?.id === e.id) return;
      dragEv.preventDefault();
      dragEv.stopPropagation();
      dragEv.dataTransfer.dropEffect = 'move';
      if (dropTarget) setDropTarget(null);
      if (dropSwapEventId !== e.id) setDropSwapEventId(e.id);
    },
    onDragLeave: (dragEv: ReactDragEvent) => {
      if (!dragEv.currentTarget.contains(dragEv.relatedTarget as Node)) {
        if (dropSwapEventId === e.id) setDropSwapEventId(null);
      }
    },
    onDrop: (dragEv: ReactDragEvent) => {
      const isEventDrag =
        Boolean(draggedEventRef.current) ||
        dragEv.dataTransfer.types.includes('application/x-dashlet-calendar-event');
      if (!isEventDrag) return;
      dragEv.preventDefault();
      dragEv.stopPropagation();
      setDropSwapEventId(null);
      setDropTarget(null);
      setDraggingEventId(null);
      const draggedEv = parseDraggedCalendarEvent(dragEv, draggedEventRef);
      draggedEventRef.current = null;
      if (draggedEv && draggedEv.id !== e.id) {
        swapCalendarEvents(draggedEv, e);
      }
    },
    onClick: () => startEdit(e),
    role: 'button' as const,
    tabIndex: 0,
    onKeyDown: (ev: ReactKeyboardEvent) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        startEdit(e);
      }
    },
    'aria-label': `Edit ${e.title}`,
    title: `${formatHour(evStart)}–${formatHour(evEnd)} · ${e.title}`,
  });

  const renderDayEventChipContent = (e: CalendarEventDto, durationLabel?: string) => {
    const chipTag = e.tagId ? tagById.get(e.tagId) : undefined;
    const urg = urgencyVisuals(e.urgency);
    return (
      <>
        {urg && (
          <span
            title={urg.title}
            className={`shrink-0 font-mono text-[11px] font-semibold leading-none ${
              e.completed ? 'text-[#71717A]' : urg.textClass
            }`}
          >
            {urg.label}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">
          <span
            className={`transition-all duration-200 ${
              e.completed ? 'line-through text-[#71717A]' : ''
            }`}
          >
            {e.title}
          </span>
          {e.tagId && chipTag && (
            <span className="ml-1.5 inline-flex items-center gap-1">
              <span className="text-[#71717A]">·</span>
              <span
                style={{
                  color: tagColorHex(chipTag.color) ?? 'var(--color-gray-300)',
                }}
              >
                {chipTag.name}
              </span>
            </span>
          )}
        </span>
        {durationLabel && (
          <span className="shrink-0 font-mono text-[10px] leading-none text-[#71717A] tabular-nums">
            {durationLabel}
          </span>
        )}
        {e.reminderMinBefore != null && !e.completed && (
          <span title={formatReminderTooltip(e.reminderMinBefore)} className="shrink-0 text-[#A1A1AA]">
            <FiBell size={11} />
          </span>
        )}
        <button
          type="button"
          onClick={(ev) => {
            ev.stopPropagation();
            removeEvent(e.id);
          }}
          aria-label={`Delete ${e.title}`}
          className="shrink-0 text-[#71717A] transition-colors hover:text-danger cursor-pointer"
        >
          <FiTrash2 size={12} />
        </button>
      </>
    );
  };

  const unscheduledDropProps = {
    onDragOver: (ev: ReactDragEvent) => {
      if (
        !draggedEventRef.current &&
        !ev.dataTransfer.types.includes('application/x-dashlet-calendar-event')
      ) {
        return;
      }
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      if (!dropToUnscheduled) setDropToUnscheduled(true);
    },
    onDragLeave: (ev: ReactDragEvent) => {
      if (!ev.currentTarget.contains(ev.relatedTarget as Node)) {
        setDropToUnscheduled(false);
      }
    },
    onDrop: (ev: ReactDragEvent) => {
      ev.preventDefault();
      setDropToUnscheduled(false);
      const calendarEvent = parseDraggedCalendarEvent(ev, draggedEventRef);
      draggedEventRef.current = null;
      if (calendarEvent) void unscheduleCalendarEvent(calendarEvent);
    },
  };

  const renderUnscheduledContent = (collapsible: boolean) => (
    <>
      <header className="flex items-center justify-between px-1 py-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {collapsible && (
            <button
              type="button"
              onClick={() => setUnscheduledOpen(false)}
              title="Plegar tareas"
              aria-label="Plegar tareas"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED] transition-colors cursor-pointer"
            >
              <FiChevronRight size={14} />
            </button>
          )}
          <FiCheckSquare size={13} className="shrink-0 text-[#A1A1AA]" />
          <h2 className="truncate text-xs font-semibold text-[#EDEDED]">Sin agendar</h2>
          <span className="shrink-0 rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#A1A1AA]">
            {unscheduledTodos.length}
          </span>
        </div>
      </header>

      <GlowDivider className="shrink-0" />

      <div
        className={`shrink-0 px-1 py-2 text-[10px] transition-colors ${
          dropToUnscheduled ? 'font-medium text-[#FFC20D]' : 'text-[#71717A]'
        }`}
      >
        {dropToUnscheduled
          ? 'Suelta aquí para devolver a la lista.'
          : `Arrastra a un bloque horario o agenda en ${formatDayLabel(selectedDate)}.`}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto flex flex-col gap-1 pr-0.5">
        {unscheduledTodos.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#71717A]">
            Todas tus tareas pendientes están agendadas.
          </div>
        ) : (
          unscheduledTodos.map((todo) => {
            const hasDuration = typeof todo.estimatedTime === 'number' && todo.estimatedTime > 0;
            const estMins = hasDuration ? estimatedMinutesOf(todo, 30) : null;
            const urg = urgencyVisuals(todo.urgency);
            return (
              <div
                key={todo.id}
                draggable
                onDragStart={(ev) => {
                  draggedTodoRef.current = todo;
                  ev.dataTransfer.effectAllowed = 'copy';
                  ev.dataTransfer.setData('application/x-dashlet-todo', JSON.stringify(todo));
                }}
                onDragEnd={() => {
                  draggedTodoRef.current = null;
                  setDropTarget(null);
                }}
                className={`relative group flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors cursor-grab active:cursor-grabbing ${
                  urg?.bgClass ?? 'hover:bg-white/[0.035]'
                }`}
              >
                <span aria-hidden="true" className="hover-glow-border" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-[#EDEDED]">{todo.text}</p>
                  {(estMins !== null || todo.tabName) && (
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[#71717A]">
                      {estMins !== null && (
                        <span className="font-mono">{formatHoursMinutes(estMins)}</span>
                      )}
                      {estMins !== null && todo.tabName && <span>·</span>}
                      {todo.tabName && <span className="truncate">{todo.tabName}</span>}
                    </div>
                  )}
                </div>
                <span
                  title={urg?.title}
                  className={`flex h-5 shrink-0 items-center justify-center font-mono text-xs font-medium leading-none tracking-tight tabular-nums transition-opacity ${
                    urg ? urg.textClass : 'text-[#71717A] opacity-0 group-hover:opacity-100'
                  }`}
                >
                  {urg ? urg.label : '--'}
                </span>
              </div>
            );
          })
        )}
      </div>
    </>
  );

  /* ---------------------------------------------------------------------- */
  /* Render                                                                  */
  /* ---------------------------------------------------------------------- */

  return (
    <div
      ref={containerRef}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      style={{ '--mx': '-999px', '--my': '-999px', '--glow-opacity': '0' } as CSSProperties}
      className="h-full w-full overflow-hidden flex flex-col bg-[#111112] text-[#EDEDED] select-none font-sans"
    >
      {/* Analítica de Agenda compacta (Frameless sobre #111112) */}
      <div className="shrink-0 px-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 py-1.5 min-h-[42px]">
          {/* Tiempo en Agenda */}
          <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
            <FiCalendar size={12} className="shrink-0 text-[#71717A]" />
            <span className="font-mono text-base font-bold tracking-tight tabular-nums text-[#EDEDED] leading-none">
              {formatHoursMinutes(totalAgendaMinutes)}
            </span>
            <span className="text-[11px] text-[#71717A]">
              {t('calendar.inAgenda', 'en agenda')}
            </span>
            <span className="text-[11px] text-[#71717A]">·</span>
            <span className="text-[11px] text-[#A1A1AA] tabular-nums">
              {dayEvents.length}{' '}
              {dayEvents.length === 1
                ? t('calendar.event', 'evento')
                : t('calendar.events', 'eventos')}
            </span>
          </div>

          <GlowDivider orientation="vertical" className="hidden sm:block self-stretch my-0.5" />

          {/* Distribución por Categorías */}
          <div className="min-w-0 flex-1">
            {categoryDistribution.length > 0 ? (
              <div className="flex items-center gap-3 min-w-0">
                <svg
                  viewBox="0 0 36 36"
                  className="h-8 w-8 shrink-0"
                  role="img"
                  aria-label={t('calendar.categoryDistribution', 'Distribución por Categorías')}
                >
                  {categoryDistribution.length === 1 ? (
                    <circle cx={18} cy={18} r={16} fill={categoryDistribution[0].color}>
                      <title>{`${categoryDistribution[0].tagName}: ${categoryDistribution[0].percentage}% (${formatHoursMinutes(categoryDistribution[0].totalMinutes)})`}</title>
                    </circle>
                  ) : (
                    (() => {
                      const cx = 18;
                      const cy = 18;
                      const r = 16;
                      const totalPct = categoryDistribution.reduce((sum, item) => sum + item.percentage, 0);
                      const useMinutes = totalPct <= 0;
                      const denom = useMinutes
                        ? categoryDistribution.reduce((sum, item) => sum + item.totalMinutes, 0) || 1
                        : totalPct;
                      let accFraction = 0;

                      return categoryDistribution.map((tag) => {
                        const frac = (useMinutes ? tag.totalMinutes : tag.percentage) / denom;
                        const startAngle = -Math.PI / 2 + accFraction * Math.PI * 2;
                        const sweep = frac * Math.PI * 2;
                        accFraction += frac;
                        const tooltip = `${tag.tagName}: ${tag.percentage}% (${formatHoursMinutes(tag.totalMinutes)})`;

                        if (sweep >= Math.PI * 2 - 0.0001) {
                          return (
                            <circle key={tag.tagId} cx={cx} cy={cy} r={r} fill={tag.color}>
                              <title>{tooltip}</title>
                            </circle>
                          );
                        }
                        if (sweep <= 0.0001) return null;

                        const endAngle = startAngle + sweep;
                        const x1 = cx + r * Math.cos(startAngle);
                        const y1 = cy + r * Math.sin(startAngle);
                        const x2 = cx + r * Math.cos(endAngle);
                        const y2 = cy + r * Math.sin(endAngle);
                        const largeArc = sweep > Math.PI ? 1 : 0;
                        const d = `M ${cx} ${cy} L ${x1.toFixed(3)} ${y1.toFixed(3)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(3)} ${y2.toFixed(3)} Z`;

                        return (
                          <path
                            key={tag.tagId}
                            d={d}
                            fill={tag.color}
                            stroke="#111112"
                            strokeWidth={1.5}
                            strokeLinejoin="round"
                          >
                            <title>{tooltip}</title>
                          </path>
                        );
                      });
                    })()
                  )}
                </svg>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] leading-none min-w-0">
                  {categoryDistribution.map((tag, idx) => (
                    <Fragment key={tag.tagId}>
                      {idx > 0 && <GlowDivider orientation="vertical" className="h-3.5 self-center" />}
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                        <span className="truncate max-w-[110px] text-[#A1A1AA]" title={tag.tagName}>
                          {tag.tagName}
                        </span>
                        <span className="font-mono tabular-nums text-[#EDEDED]">
                          {tag.percentage}%
                        </span>
                        <span className="font-mono tabular-nums text-[#71717A]">
                          {formatHoursMinutes(tag.totalMinutes)}
                        </span>
                      </div>
                    </Fragment>
                  ))}
                </div>
              </div>
            ) : (
              <p className="truncate text-xs text-[#71717A]">
                {t('calendar.noEventsForDay', 'Sin bloques ni eventos programados para este día.')}
              </p>
            )}
          </div>
        </div>
        <GlowDivider />
      </div>

      {/* Dos columnas en vista mensual (mini-mes + Sin agendar | agenda horaria); ancho completo + sidebar colapsable en semana */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-3 lg:flex-row">
        {/* Panel izquierdo: Mini-mes compacto arriba + Sin agendar abajo (oculto en vista Semana) */}
        {viewMode === 'month' && (
          <>
            <section className="flex min-h-0 w-full max-h-[50vh] lg:max-h-none flex-col overflow-hidden lg:w-[348px] lg:flex-none lg:pr-5">
              <header className="flex items-center justify-center px-2 py-1.5 shrink-0">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveMonth((m) => addMonths(m, -1))}
                    aria-label={t('calendar.prevMonth', 'Previous month')}
                    className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#EDEDED] cursor-pointer"
                  >
                    <FiChevronLeft size={14} />
                  </button>
                  <h2 className="text-xs font-semibold text-[#EDEDED] tracking-wide capitalize px-1">
                    {formatMonthLabel(activeMonth)}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveMonth((m) => addMonths(m, 1))}
                    aria-label={t('calendar.nextMonth', 'Next month')}
                    className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#EDEDED] cursor-pointer"
                  >
                    <FiChevronRight size={14} />
                  </button>
                </div>
              </header>

              <GlowDivider className="shrink-0" />

              <div className="grid shrink-0 grid-cols-7 border-b border-white/[0.04]">
                {weekdayInitials().map((w, i) => (
                  <div
                    key={i}
                    className="py-1 text-center text-[11px] font-medium text-[#71717A]"
                    aria-hidden="true"
                  >
                    {w}
                  </div>
                ))}
              </div>

              <div className="grid shrink-0 grid-cols-7 grid-rows-6">
                {grid.map((row, ri) =>
                  row.map((cell) => {
                    const isSelected = cell.key === selectedDate;
                    const cellIsToday = isToday(cell.key);
                    const isCurrentMonth = cell.inMonth;
                    const count = countsByDate.get(cell.key) ?? 0;
                    const dayTagIds = tagsByDate.get(cell.key) ?? [];
                    const dayTags = dayTagIds
                      .map((id) => tagById.get(id))
                      .filter((t): t is TagDto => Boolean(t));
                    const cellTitle = [
                      formatDayLabel(cell.key),
                      count ? `${count} ${count === 1 ? 'event' : 'events'}` : null,
                      dayTags.length ? dayTags.map((t) => t.name).join(', ') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <button
                        key={`${ri}-${cell.key}`}
                        type="button"
                        onClick={() => {
                          setSelectedDate(cell.key);
                          if (!cell.inMonth) setActiveMonth(cell.key.slice(0, 7));
                        }}
                        onDoubleClick={() => startCreate(cell.key, 9 * 60)}
                        aria-label={cellTitle}
                        title={cellTitle}
                        aria-current={cellIsToday ? 'date' : undefined}
                        className={`relative flex min-h-[30px] flex-col items-center justify-start py-1 gap-0.5 border-r border-b border-white/[0.04] px-1 text-xs transition-colors cursor-pointer [&:nth-child(7n)]:border-r-0 [&:nth-child(n+36)]:border-b-0 ${
                          isSelected
                            ? 'bg-white/[0.06] text-[#EDEDED]'
                            : count > 0
                              ? isCurrentMonth
                                ? 'bg-white/[0.02] text-[#EDEDED] hover:bg-white/[0.05]'
                                : 'bg-white/[0.01] text-[#71717A] hover:bg-white/[0.03]'
                              : isCurrentMonth
                                ? 'text-[#D4D4D8] hover:bg-white/[0.04]'
                                : 'text-[#71717A] hover:bg-white/[0.02]'
                        }`}
                      >
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] transition-colors ${
                            isSelected
                              ? 'bg-[#EDEDED] text-[#111112] font-semibold'
                              : cellIsToday
                                ? 'ring-1 ring-white/[0.3] text-[#EDEDED] font-medium'
                                : isCurrentMonth
                                  ? 'text-[#D4D4D8]'
                                  : 'text-[#71717A]'
                          }`}
                        >
                          {dayNumber(cell.key)}
                        </span>
                        {(count > 0 || dayTags.length > 0) && (
                          <span className="flex items-center justify-center gap-1 leading-none">
                            {count > 0 && (
                              <span
                                className={`text-[9px] font-medium leading-none tabular-nums ${
                                  isSelected ? 'text-[#EDEDED]' : 'text-[#71717A]'
                                }`}
                              >
                                {count}
                              </span>
                            )}
                            {dayTags.length > 0 && (
                              <span className="flex items-center justify-center gap-0.5">
                                {dayTags.slice(0, MAX_DAY_TAG_DOTS).map((t) => (
                                  <span
                                    key={t.id}
                                    title={t.name}
                                    className={`h-1 w-1 shrink-0 rounded-full ${
                                      isCurrentMonth ? '' : 'opacity-40'
                                    }`}
                                    style={{
                                      backgroundColor:
                                        tagColorHex(t.color) ?? 'var(--color-gray-600)',
                                    }}
                                  />
                                ))}
                                {dayTags.length > MAX_DAY_TAG_DOTS && (
                                  <span
                                    title={dayTags
                                      .slice(MAX_DAY_TAG_DOTS)
                                      .map((t) => t.name)
                                      .join(', ')}
                                    className={`text-[8px] leading-none ${
                                      isCurrentMonth ? 'text-[#71717A]' : 'text-[#52525B]'
                                    }`}
                                  >
                                    +{dayTags.length - MAX_DAY_TAG_DOTS}
                                  </span>
                                )}
                              </span>
                            )}
                          </span>
                        )}
                      </button>
                    );
                  }),
                )}
              </div>

              <GlowDivider className="my-2 shrink-0" />

              {/* Lista de tareas "Sin agendar" fija en la mitad inferior izquierda */}
              <div
                {...unscheduledDropProps}
                className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg transition-colors ${
                  dropToUnscheduled ? 'bg-[#FFC20D]/10 ring-1 ring-inset ring-[#FFC20D]/50' : ''
                }`}
              >
                {renderUnscheduledContent(false)}
              </div>
            </section>

            <GlowDivider orientation="vertical" className="hidden lg:block self-stretch" />
            <GlowDivider className="lg:hidden my-2" />
          </>
        )}

        {/* ---------------------------------------------------------------- */}
        {/* Panel principal: bloques del día o vista semanal                 */}
        {/* ---------------------------------------------------------------- */}
        <section
          className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${
            viewMode === 'month' ? 'lg:pl-5' : unscheduledOpen ? 'lg:pr-5' : ''
          }`}
        >
          <header className="flex flex-wrap items-center justify-between gap-2 px-1 py-2 shrink-0">
            <div className="flex flex-wrap items-center gap-4 min-w-0">
              {viewMode === 'month' ? (
                <h2 className="truncate text-lg font-semibold tracking-tight text-[#F4F4F5]">
                  {formatDayLabel(selectedDate)}
                </h2>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => stepWeek(-1)}
                    aria-label="Semana anterior"
                    className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#EDEDED] cursor-pointer"
                  >
                    <FiChevronLeft size={14} />
                  </button>
                  <h2 className="text-lg font-semibold tracking-tight text-[#F4F4F5] whitespace-nowrap">
                    {formatWeekRangeLabel(weekFrom, weekTo)}
                  </h2>
                  <button
                    type="button"
                    onClick={() => stepWeek(1)}
                    aria-label="Semana siguiente"
                    className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#EDEDED] cursor-pointer"
                  >
                    <FiChevronRight size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={goToday}
                    disabled={weekDaysList.includes(today)}
                    className={`ml-1 bg-transparent px-1.5 text-xs font-medium transition-colors ${
                      weekDaysList.includes(today)
                        ? 'text-[#71717A]/60 cursor-default'
                        : 'text-[#A1A1AA] hover:text-[#EDEDED] cursor-pointer'
                    }`}
                  >
                    {t('calendar.today', 'Today')}
                  </button>
                </div>
              )}

            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {tags.length > 0 && (
                <>
                  <TagFilterChips
                    tags={viewMode === 'week' ? weekTags : tags}
                    activeIds={activeTagIds}
                    onToggle={handleToggleTag}
                    onClear={handleClearTags}
                  />
                  <span aria-hidden="true" className="h-4 w-px bg-white/[0.08]" />
                </>
              )}

              {/* Toggle Mes | Semana con subrayado deslizante */}
              <div
                ref={tablistRef}
                role="tablist"
                aria-label="Cambiar vista de calendario"
                className="relative mr-1 inline-flex shrink-0 items-center gap-4 select-none"
              >
                <button
                  ref={(el) => {
                    viewModeRefs.current['month'] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'month'}
                  onClick={() => setViewMode('month')}
                  className={`relative inline-flex items-center justify-center pb-1 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    viewMode === 'month'
                      ? 'text-[#EDEDED]'
                      : 'text-[#71717A] hover:text-[#A1A1AA]'
                  }`}
                >
                  Mes
                </button>
                <button
                  ref={(el) => {
                    viewModeRefs.current['week'] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'week'}
                  onClick={() => setViewMode('week')}
                  className={`relative inline-flex items-center justify-center pb-1 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    viewMode === 'week'
                      ? 'text-[#EDEDED]'
                      : 'text-[#71717A] hover:text-[#A1A1AA]'
                  }`}
                >
                  Semana
                </button>
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 h-[2px] rounded-full pointer-events-none bg-[#FFC20D] transition-[left,width,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  style={{
                    left: `${viewIndicatorStyle.left}px`,
                    width: `${viewIndicatorStyle.width}px`,
                    opacity: viewIndicatorStyle.opacity,
                  }}
                />
              </div>
            </div>
          </header>

          <GlowDivider />

          <div key={viewMode} className="flex min-h-0 flex-1 flex-col overflow-hidden animate-view-fade-in">
          {viewMode === 'month' ? (
            /* Rejilla horaria del día seleccionado (madrugada plegable 00:00–06:00) */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <button
                type="button"
                onClick={() => setEarlyHoursExpanded((v) => !v)}
                aria-expanded={earlyHoursExpanded}
                className="flex shrink-0 items-center justify-between border-b border-white/[0.04] px-2 py-1 text-[11px] text-[#71717A] transition-colors hover:bg-white/[0.02] hover:text-[#EDEDED] cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  {earlyHoursExpanded ? <FiChevronUp size={12} /> : <FiChevronDown size={12} />}
                  <span className="font-mono tabular-nums">00:00 – 06:00</span>
                  <span>
                    {earlyHoursExpanded
                      ? t('calendar.hideEarlyHours', 'Ocultar madrugada')
                      : t('calendar.showEarlyHours', 'Mostrar madrugada')}
                  </span>
                </span>
                {!earlyHoursExpanded && earlyHoursEventCount > 0 && (
                  <span className="font-mono text-[10px] tabular-nums text-[#FFC20D]/90">
                    {earlyHoursEventCount}{' '}
                    {earlyHoursEventCount === 1
                      ? t('calendar.hiddenEvent', 'evento oculto')
                      : t('calendar.hiddenEvents', 'eventos ocultos')}
                  </span>
                )}
              </button>

              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                <div className="relative flex min-h-full flex-[1_0_auto] flex-col">
                  {visibleHours.map((block) => {
                    const blockStart = block.hour * 60;
                    const blockEnd = blockStart + 60;
                    const blockSlices = dayEvents
                      .map((e) => {
                        const evStart = e.startMin;
                        const evEnd = Math.min(24 * 60, e.startMin + Math.max(1, e.durationMin));
                        const overlapMin = Math.min(evEnd, blockEnd) - Math.max(evStart, blockStart);
                        if (overlapMin <= 0) return null;
                        const widthPct = Math.min(100, (overlapMin / 60) * 100);
                        const startHour = Math.max(
                          baseHour,
                          Math.min(23, Math.floor(evStart / 60)),
                        );
                        const endHour = Math.max(
                          startHour,
                          Math.min(23, Math.floor((evEnd - 1) / 60)),
                        );
                        const isMultiHour = startHour < endHour;
                        return { event: e, evStart, evEnd, overlapMin, widthPct, isMultiHour };
                      })
                      .filter((item): item is NonNullable<typeof item> => item !== null);
                  const usedMin = getBlockUsedMinutes(events, selectedDate, block.hour);
                  const showAddButton = loaded && usedMin < 60;
                  const totalSlots = blockSlices.length + (showAddButton ? 1 : 0);
                  const gapCount = Math.max(0, totalSlots - 1);
                  const isDropHere =
                    dropTarget?.date === selectedDate && dropTarget?.startMin === block.startMin;
                  const addProps = {
                    type: 'button' as const,
                    onClick: () => startCreate(selectedDate, block.startMin),
                    'aria-label': t('calendar.addBlockAt', {
                      time: block.label,
                      defaultValue: `Add block at ${block.label}`,
                    }),
                  };
                  const addClass =
                    'flex min-h-5 items-center gap-1 rounded text-xs text-[#71717A] opacity-0 transition-opacity hover:bg-white/[0.04] hover:text-[#D4D4D8] focus-visible:opacity-100 group-hover:opacity-100';
                  return (
                    <div
                      key={block.hour}
                      onDragOver={(ev) => {
                        const isTodoDrag =
                          Boolean(draggedTodoRef.current) ||
                          ev.dataTransfer.types.includes('application/x-dashlet-todo');
                        const isEventDrag =
                          Boolean(draggedEventRef.current) ||
                          ev.dataTransfer.types.includes('application/x-dashlet-calendar-event');
                        if (!isTodoDrag && !isEventDrag) return;
                        ev.preventDefault();
                        ev.dataTransfer.dropEffect = isEventDrag ? 'move' : 'copy';
                        if (
                          dropTarget?.date !== selectedDate ||
                          dropTarget?.startMin !== block.startMin
                        ) {
                          setDropTarget({ date: selectedDate, startMin: block.startMin });
                        }
                      }}
                      onDragLeave={() => {
                        if (
                          dropTarget?.date === selectedDate &&
                          dropTarget?.startMin === block.startMin
                        ) {
                          setDropTarget(null);
                        }
                      }}
                      onDrop={(ev) => {
                        ev.preventDefault();
                        setDropTarget(null);
                        const task = parseDraggedTodo(ev, draggedTodoRef);
                        draggedTodoRef.current = null;
                        if (task) {
                          openCreateFromTodo(task, selectedDate, block.startMin);
                          return;
                        }
                        const calEv = parseDraggedCalendarEvent(ev, draggedEventRef);
                        draggedEventRef.current = null;
                        setDraggingEventId(null);
                        if (calEv) moveCalendarEvent(calEv, selectedDate, block.startMin);
                      }}
                      className={`group flex min-h-[22px] flex-1 items-stretch border-b border-white/[0.04] last:border-b-0 transition-colors ${
                        isDropHere ? 'bg-[#FFC20D]/15 ring-1 ring-inset ring-[#FFC20D]/50' : ''
                      }`}
                    >
                      <div
                        className={`flex w-14 shrink-0 items-center justify-end px-2 text-right font-mono text-xs tracking-tight tabular-nums ${
                          blockSlices.length ? 'font-medium text-[#EDEDED]' : 'text-[#71717A]'
                        }`}
                      >
                        {block.label.split(':')[0]}
                        <span className="text-[#71717A]">:</span>
                        {block.label.split(':')[1]}
                      </div>
                      <div className="flex min-w-0 flex-1 items-stretch">
                        {blockSlices.length === 0 ? (
                          !showAddButton ? null : (
                            <button {...addProps} className={`${addClass} flex-1 px-1`}>
                              <FiPlus size={12} />
                            </button>
                          )
                        ) : (
                          <div className="flex min-w-0 flex-1 items-stretch gap-1 overflow-hidden py-0.5 px-0.5">
                            {blockSlices.map(
                              ({ event: e, evStart, evEnd, overlapMin, widthPct, isMultiHour }) => {
                                const gapDeductionPx = (gapCount * 4 * overlapMin) / 60;
                                const chipWidth =
                                  gapCount === 0
                                    ? `${widthPct}%`
                                    : `calc(${widthPct}% - ${gapDeductionPx}px)`;
                                if (isMultiHour) {
                                  return (
                                    <div
                                      key={`${e.id}-${block.hour}-spacer`}
                                      aria-hidden="true"
                                      style={{ width: chipWidth }}
                                      className="pointer-events-none shrink-0"
                                    />
                                  );
                                }
                                const chipTag = e.tagId ? tagById.get(e.tagId) : undefined;
                                const accentHex = chipTag?.color
                                  ? tagColorHex(chipTag.color) ?? '#A1A1AA'
                                  : '#A1A1AA';
                                const urg = urgencyVisuals(e.urgency);
                                return (
                                  <div
                                    key={`${e.id}-${block.hour}`}
                                    {...dayEventChipProps(e, evStart, evEnd)}
                                    style={{
                                      width: chipWidth,
                                      flexShrink: 0,
                                      borderLeftColor: accentHex,
                                    }}
                                    className={`relative box-border flex min-w-0 overflow-hidden cursor-grab active:cursor-grabbing items-center gap-1.5 rounded border border-white/[0.07] border-l-[3px] px-1.5 py-0.5 text-xs text-[#EDEDED] transition-colors ${
                                      dropSwapEventId === e.id
                                        ? 'bg-[#FFC20D]/15 ring-1 ring-[#FFC20D]'
                                        : e.completed
                                          ? 'bg-white/[0.02] opacity-60 hover:bg-white/[0.05]'
                                          : (urg?.bgClass ?? 'bg-white/[0.045] hover:bg-white/[0.08]')
                                    } ${draggingEventId === e.id ? 'opacity-50' : ''}`}
                                  >
                                    <span aria-hidden="true" className="hover-glow-border" />
                                    {renderDayEventChipContent(e)}
                                  </div>
                                );
                              },
                            )}
                            {showAddButton && (
                              <button
                                {...addProps}
                                className={`${addClass} flex-1 min-w-6 justify-center`}
                              >
                                <FiPlus size={12} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                <div className="pointer-events-none absolute inset-y-0 left-14 right-0 z-[1] px-0.5">
                  <div ref={dayGridTrackRef} className="relative h-full w-full">
                    {multiHourLayouts.map((layout) => {
                      const {
                        event: e,
                        evStart,
                        evEnd,
                        startHour,
                        spanRows,
                        leftPct,
                        widthPct,
                        localRows,
                        clipPath,
                        contentRowOffset,
                        contentLeftPct,
                        contentWidthPct,
                      } = layout;
                      const chipTag = e.tagId ? tagById.get(e.tagId) : undefined;
                      const accentHex = chipTag?.color
                        ? tagColorHex(chipTag.color) ?? '#A1A1AA'
                        : '#A1A1AA';
                      const urg = urgencyVisuals(e.urgency);
                      const stateBgClass =
                        dropSwapEventId === e.id
                          ? 'bg-[#FFC20D]/15'
                          : e.completed
                            ? 'bg-white/[0.02]'
                            : (urg?.bgClass ?? 'bg-white/[0.045] group-hover/multi:bg-white/[0.08]');
                      const durationText =
                        (widthPct * contentWidthPct) / 100 >= 60
                          ? `${formatHour(evStart)}–${formatHour(evEnd)} · ${formatHoursMinutes(evEnd - evStart)}`
                          : formatHoursMinutes(evEnd - evStart);

                      const boxW = (widthPct / 100) * dayGridSize.width;
                      const boxH = (spanRows / rowCount) * dayGridSize.height - 5;
                      const svgPath =
                        clipPath && dayGridSize.width > 0 && dayGridSize.height > 0
                          ? buildRoundedStepPath(boxW, boxH, layout, 4)
                          : null;
                      const resolvedClipPath = svgPath ? `path('${svgPath}')` : clipPath;

                      return (
                        <div
                          key={e.id}
                          {...dayEventChipProps(e, evStart, evEnd)}
                          style={{
                            top: `calc(${fmtPct(((startHour - baseHour) / rowCount) * 100)} + 2px)`,
                            height: `calc(${fmtPct((spanRows / rowCount) * 100)} - 5px)`,
                            left: fmtPct(leftPct),
                            width: fmtPct(widthPct),
                            clipPath: resolvedClipPath,
                            ...(svgPath ? {} : { borderLeftColor: accentHex }),
                          }}
                          className={`group/multi pointer-events-auto absolute box-border overflow-hidden cursor-grab active:cursor-grabbing rounded bg-[#1A1A1D] text-xs text-[#EDEDED] transition-colors ${
                            svgPath
                              ? ''
                              : `border border-white/[0.07] border-l-[3px] ${
                                  dropSwapEventId === e.id ? 'ring-1 ring-[#FFC20D]' : ''
                                }`
                          } ${e.completed ? 'opacity-60' : ''} ${
                            draggingEventId === e.id ? 'opacity-50' : ''
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`pointer-events-none absolute inset-0 transition-colors ${stateBgClass}`}
                          />
                          <span aria-hidden="true" className="hover-glow-border" />
                          {svgPath && (
                            <svg
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 z-20 h-full w-full"
                              viewBox={`0 0 ${boxW} ${boxH}`}
                              preserveAspectRatio="none"
                            >
                              <path
                                d={svgPath}
                                fill="none"
                                stroke={
                                  dropSwapEventId === e.id ? '#FFC20D' : 'rgba(255,255,255,0.08)'
                                }
                                strokeWidth={dropSwapEventId === e.id ? 2.5 : 2}
                              />
                              {localRows.map((r, idx) => (
                                <rect
                                  key={idx}
                                  x={(r.left / 100) * boxW}
                                  y={(idx / spanRows) * boxH}
                                  width={3}
                                  height={
                                    idx === spanRows - 1 ? boxH / spanRows : boxH / spanRows + 0.5
                                  }
                                  fill={accentHex}
                                />
                              ))}
                            </svg>
                          )}
                          <div
                            style={{
                              top: fmtPct((contentRowOffset / spanRows) * 100),
                              height: fmtPct((1 / spanRows) * 100),
                              left: fmtPct(contentLeftPct),
                              width: fmtPct(contentWidthPct),
                            }}
                            className="absolute z-10 flex items-center gap-1.5 px-1.5 py-0.5 min-w-0"
                          >
                            {renderDayEventChipContent(e, durationText)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
              </div>
            </div>
          ) : (
            /* Vista Semanal (7 columnas Lun–Dom) */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* Cabecera fija de los 7 días */}
              <div className="grid grid-cols-[52px_repeat(7,minmax(0,1fr))] shrink-0 pr-1">
                <div className="py-2 text-center font-mono text-[10px] text-[#71717A]">Hora</div>
                {weekDaysList.map((day) => {
                  const daySelected = day === selectedDate;
                  const dayIsToday = isToday(day);
                  const totalMin = weekDayMinutes.get(day) ?? 0;
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => {
                        setSelectedDate(day);
                        if (day.slice(0, 7) !== activeMonth) setActiveMonth(day.slice(0, 7));
                      }}
                      className={`flex flex-col items-center justify-center gap-0.5 border-l border-white/[0.04] py-1.5 px-1 transition-colors cursor-pointer ${
                        daySelected
                          ? 'bg-white/[0.05] text-[#EDEDED]'
                          : 'hover:bg-white/[0.03] text-[#A1A1AA]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-medium uppercase">
                          {formatWeekdayShort(day)}
                        </span>
                        <span
                          className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums transition-colors ${
                            daySelected
                              ? 'bg-[#EDEDED] text-[#111112]'
                              : dayIsToday
                                ? 'ring-1 ring-white/[0.3] text-[#EDEDED]'
                                : 'text-[#EDEDED]'
                          }`}
                        >
                          {dayNumber(day)}
                        </span>
                      </div>
                      <span className="font-mono text-[9px] tracking-tighter tabular-nums text-[#71717A]">
                        {totalMin > 0 ? formatHoursMinutes(totalMin) : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <GlowDivider />

              {/* Cuerpo horario scrolleable 24h x 7 días */}
              <div ref={weekScrollRef} className="min-h-0 flex-1 overflow-y-auto">
                <div
                  className="grid grid-cols-[52px_repeat(7,minmax(0,1fr))]"
                  style={{ height: 24 * WEEK_HOUR_HEIGHT }}
                >
                  {/* Columna de horas */}
                  <div className="flex flex-col">
                    {hours.map((h) => (
                      <div
                        key={h.hour}
                        style={{ height: WEEK_HOUR_HEIGHT }}
                        className="flex items-start justify-end border-b border-white/[0.04] pr-2 pt-1 font-mono text-xs tracking-tight text-[#71717A] tabular-nums"
                      >
                        {h.label.split(':')[0]}
                        <span className="text-[#52525B]">:</span>
                        {h.label.split(':')[1]}
                      </div>
                    ))}
                  </div>

                  {/* 7 columnas de días */}
                  {weekDaysList.map((day) => {
                    const dayPositioned = positionedByDay.get(day) ?? [];
                    const dayIsToday = isToday(day);
                    const nowDate = new Date();
                    const nowTop =
                      ((nowDate.getHours() * 60 + nowDate.getMinutes()) / 60) * WEEK_HOUR_HEIGHT;

                    return (
                      <div
                        key={day}
                        className={`relative border-l border-white/[0.04] ${
                          day === selectedDate ? 'bg-white/[0.02]' : ''
                        }`}
                        style={{ height: 24 * WEEK_HOUR_HEIGHT }}
                      >
                        {/* Ranuras por hora (clic crea evento, drop agenda tarea) */}
                        {hours.map((h) => {
                          const isDropHere =
                            dropTarget?.date === day && dropTarget?.startMin === h.startMin;
                          const isCurrentHour =
                            dayIsToday && Math.floor(nowTop / WEEK_HOUR_HEIGHT) === h.hour;
                          return (
                            <div
                              key={h.hour}
                              style={{ height: WEEK_HOUR_HEIGHT }}
                              onClick={() => startCreate(day, h.startMin)}
                              onDragOver={(ev) => {
                                const isTodoDrag =
                                  Boolean(draggedTodoRef.current) ||
                                  ev.dataTransfer.types.includes('application/x-dashlet-todo');
                                const isEventDrag =
                                  Boolean(draggedEventRef.current) ||
                                  ev.dataTransfer.types.includes('application/x-dashlet-calendar-event');
                                if (!isTodoDrag && !isEventDrag) return;
                                ev.preventDefault();
                                ev.dataTransfer.dropEffect = isEventDrag ? 'move' : 'copy';
                                if (dropTarget?.date !== day || dropTarget?.startMin !== h.startMin) {
                                  setDropTarget({ date: day, startMin: h.startMin });
                                }
                              }}
                              onDragLeave={() => {
                                if (dropTarget?.date === day && dropTarget?.startMin === h.startMin) {
                                  setDropTarget(null);
                                }
                              }}
                              onDrop={(ev) => {
                                ev.preventDefault();
                                setDropTarget(null);
                                const task = parseDraggedTodo(ev, draggedTodoRef);
                                draggedTodoRef.current = null;
                                if (task) {
                                  openCreateFromTodo(task, day, h.startMin);
                                  return;
                                }
                                const calEv = parseDraggedCalendarEvent(ev, draggedEventRef);
                                draggedEventRef.current = null;
                                setDraggingEventId(null);
                                if (calEv) moveCalendarEvent(calEv, day, h.startMin);
                              }}
                              className={`border-b border-white/[0.04] transition-colors cursor-pointer ${
                                isDropHere
                                  ? 'bg-[#FFC20D]/20 ring-1 ring-inset ring-[#FFC20D]/60'
                                  : isCurrentHour
                                    ? 'border-x-2 border-x-[#FFC20D]/80 hover:bg-white/[0.03]'
                                    : 'hover:bg-white/[0.03]'
                              }`}
                              title={`${formatDayLabel(day)} · ${h.label}`}
                            />
                          );
                        })}

                        {/* Bloques de eventos posicionados */}
                        {dayPositioned.map(({ event: ev, top, height, colIndex, totalCols }) => {
                          const chipTag = ev.tagId ? tagById.get(ev.tagId) : undefined;
                          const accentHex = chipTag?.color
                            ? tagColorHex(chipTag.color) ?? '#A1A1AA'
                            : '#A1A1AA';
                          const urg = urgencyVisuals(ev.urgency);
                          const leftPct = (colIndex / totalCols) * 100;
                          const widthPct = 100 / totalCols;
                          return (
                            <div
                              key={ev.id}
                              draggable={!ev.id.startsWith('tmp-')}
                              onDragStart={(dragEv) => {
                                draggedEventRef.current = ev;
                                dragEv.dataTransfer.effectAllowed = 'move';
                                dragEv.dataTransfer.setData(
                                  'application/x-dashlet-calendar-event',
                                  JSON.stringify(ev),
                                );
                                requestAnimationFrame(() => setDraggingEventId(ev.id));
                              }}
                              onDragEnd={() => {
                                draggedEventRef.current = null;
                                setDraggingEventId(null);
                                setDropTarget(null);
                                setDropSwapEventId(null);
                                setDropToUnscheduled(false);
                              }}
                              onDragOver={(dragEv) => {
                                const isEventDrag =
                                  Boolean(draggedEventRef.current) ||
                                  dragEv.dataTransfer.types.includes(
                                    'application/x-dashlet-calendar-event',
                                  );
                                if (!isEventDrag || draggedEventRef.current?.id === ev.id) return;
                                dragEv.preventDefault();
                                dragEv.stopPropagation();
                                dragEv.dataTransfer.dropEffect = 'move';
                                if (dropTarget) setDropTarget(null);
                                if (dropSwapEventId !== ev.id) setDropSwapEventId(ev.id);
                              }}
                              onDragLeave={(dragEv) => {
                                if (!dragEv.currentTarget.contains(dragEv.relatedTarget as Node)) {
                                  if (dropSwapEventId === ev.id) setDropSwapEventId(null);
                                }
                              }}
                              onDrop={(dragEv) => {
                                const isEventDrag =
                                  Boolean(draggedEventRef.current) ||
                                  dragEv.dataTransfer.types.includes(
                                    'application/x-dashlet-calendar-event',
                                  );
                                if (!isEventDrag) return;
                                dragEv.preventDefault();
                                dragEv.stopPropagation();
                                setDropSwapEventId(null);
                                setDropTarget(null);
                                setDraggingEventId(null);
                                const draggedEv = parseDraggedCalendarEvent(
                                  dragEv,
                                  draggedEventRef,
                                );
                                draggedEventRef.current = null;
                                if (draggedEv && draggedEv.id !== ev.id) {
                                  swapCalendarEvents(draggedEv, ev);
                                }
                              }}
                              onClick={(clickEv) => {
                                clickEv.stopPropagation();
                                startEdit(ev);
                              }}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(keyEv) => {
                                if (keyEv.key === 'Enter' || keyEv.key === ' ') {
                                  keyEv.preventDefault();
                                  startEdit(ev);
                                }
                              }}
                              style={{
                                top: top + 1,
                                height,
                                left: `calc(${leftPct}% + 2px)`,
                                width: `calc(${widthPct}% - 4px)`,
                                borderLeftColor: accentHex,
                              }}
                              title={`${formatHour(ev.startMin)} · ${ev.title}`}
                              className={`group/ev absolute z-20 flex flex-col overflow-hidden rounded border border-white/[0.07] border-l-[3px] px-1.5 py-0.5 text-left transition-colors cursor-grab active:cursor-grabbing ${
                                dropSwapEventId === ev.id
                                  ? 'bg-[#FFC20D]/15 ring-1 ring-[#FFC20D]'
                                  : ev.completed
                                    ? 'bg-[#1A1A1D]/95 hover:bg-[#242429]'
                                    : (urg?.bgClass ?? 'bg-[#1A1A1D]/95 hover:bg-[#242429]')
                              } ${ev.completed ? 'opacity-60' : ''} ${
                                draggingEventId === ev.id ? 'pointer-events-none opacity-50' : ''
                              }`}
                            >
                              <span aria-hidden="true" className="hover-glow-border" />
                              <div className="flex items-center justify-between gap-1">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="font-mono text-[10px] tracking-tight text-[#A1A1AA] tabular-nums">
                                    {formatHour(ev.startMin).split(':')[0]}
                                    <span className="text-[#71717A]">:</span>
                                    {formatHour(ev.startMin).split(':')[1]}
                                  </span>
                                  {urg && (
                                    <span
                                      title={urg.title}
                                      className={`shrink-0 font-mono text-[10px] font-semibold leading-none ${
                                        ev.completed ? 'text-[#71717A]' : urg.textClass
                                      }`}
                                    >
                                      {urg.label}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  {ev.reminderMinBefore != null && !ev.completed && (
                                    <span
                                      title={formatReminderTooltip(ev.reminderMinBefore)}
                                      className="text-[#A1A1AA]"
                                    >
                                      <FiBell size={11} />
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(delEv) => {
                                      delEv.stopPropagation();
                                      removeEvent(ev.id);
                                    }}
                                    aria-label={`Delete ${ev.title}`}
                                    className="opacity-0 group-hover/ev:opacity-100 text-[#A1A1AA] hover:text-danger transition-opacity cursor-pointer"
                                  >
                                    <FiTrash2 size={9} />
                                  </button>
                                </div>
                              </div>
                              <p
                                className={`truncate text-[11px] font-medium leading-tight transition-all duration-200 ${
                                  ev.completed ? 'line-through text-[#71717A]' : 'text-[#EDEDED]'
                                }`}
                              >
                                {ev.title}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          </div>
        </section>

        {/* Sidebar lateral colapsable "Sin agendar" solo en vista Semana */}
        {viewMode === 'week' && (
          <>
            <GlowDivider orientation="vertical" className="hidden lg:block self-stretch" />
            <GlowDivider className="lg:hidden my-2" />
            <aside
              {...unscheduledDropProps}
              className={`flex shrink-0 flex-col overflow-hidden rounded-lg transition-all duration-200 ${
                unscheduledOpen
                  ? 'max-h-60 w-full lg:max-h-none lg:w-72 lg:pl-5'
                  : 'w-full lg:w-14 lg:pl-3'
              } ${
                dropToUnscheduled ? 'bg-[#FFC20D]/10 ring-1 ring-inset ring-[#FFC20D]/50' : ''
              }`}
            >
              {unscheduledOpen ? (
                renderUnscheduledContent(true)
              ) : (
                <div className="flex items-center justify-between lg:flex-col lg:items-center lg:gap-2 px-1 py-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setUnscheduledOpen(true)}
                      title="Desplegar tareas"
                      aria-label="Desplegar tareas"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED] transition-colors cursor-pointer"
                    >
                      <FiChevronLeft size={14} />
                    </button>
                    <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#A1A1AA]">
                      {unscheduledTodos.length}
                    </span>
                    <span className="lg:hidden text-xs font-semibold text-[#EDEDED]">Sin agendar</span>
                  </div>
                </div>
              )}
            </aside>
          </>
        )}
      </div>

      {/* Modal de creacion / edicion de evento */}
      {editor && (
        <div
          className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setEditor(null)}
        >
          <div
            className="flex w-full max-w-md flex-col overflow-hidden rounded-lg border border-[#2E2E33] bg-[#1A1A1D] shadow-[0_16px_48px_rgba(0,0,0,0.65)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#2E2E33] bg-[#111112]/80 px-4 py-2.5 select-none">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#EDEDED]">
                <FiCalendar size={15} className="text-[#A1A1AA]" />
                <span>
                  {editor.mode === 'edit'
                    ? t('calendar.editEventModal', 'Edit event')
                    : t('calendar.newEventModal', 'New event')}
                </span>
              </h2>
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="rounded p-0.5 text-[#A1A1AA] transition-colors hover:bg-danger/10 hover:text-danger leading-none cursor-pointer"
                title={t('calendar.cancel', 'Cancel')}
                aria-label={t('calendar.cancel', 'Cancel')}
              >
                <FiX size={16} />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void commitEditor();
              }}
              className="flex flex-col gap-3 p-4"
            >
              <div className="flex flex-col gap-2 rounded-lg border border-[#2E2E33] bg-[#111112]/60 px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A1A1AA]">{formatDayLabel(editor.date)}</span>
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="event-start-min" className="text-[#A1A1AA]">
                      {t('calendar.widget.startTime', 'Inicio')}
                    </label>
                    <select
                      id="event-start-min"
                      value={editor.startMin}
                      onChange={(e) => setEditor({ ...editor, startMin: Number(e.target.value) })}
                      className="rounded border border-[#2E2E33] bg-[#242429] px-2 py-0.5 text-xs tabular-nums text-[#EDEDED] [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-white/[0.2] cursor-pointer"
                    >
                      {editorStartOptions.map((startMin) => (
                        <option key={startMin} value={startMin}>
                          {formatHour(startMin)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[#2E2E33]/60 pt-2">
                  <label htmlFor="event-duration-input" className="text-[#A1A1AA]">
                    Duración
                  </label>
                  <input
                    id="event-duration-input"
                    type="time"
                    value={minutesToDurationInput(editor.durationMin)}
                    onChange={(e) =>
                      setEditor({
                        ...editor,
                        durationMin: parseDurationInput(e.target.value, DEFAULT_DURATION_MIN),
                      })
                    }
                    className="rounded border border-[#2E2E33] bg-[#242429] px-2 py-0.5 text-xs tabular-nums text-[#EDEDED] [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-white/[0.2]"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[#2E2E33]/60 pt-2">
                  <label
                    htmlFor="event-reminder-select"
                    className="flex items-center gap-1 text-[#A1A1AA]"
                  >
                    <FiBell size={11} className="text-[#A1A1AA]" />
                    <span>Recordatorio</span>
                  </label>
                  <select
                    id="event-reminder-select"
                    value={editor.reminderMinBefore ?? ''}
                    onChange={(e) => {
                      const val = e.target.value === '' ? null : Number(e.target.value);
                      if (val !== null) requestReminderPermissionIfNeeded();
                      setEditor({ ...editor, reminderMinBefore: val });
                    }}
                    className="rounded border border-[#2E2E33] bg-[#242429] px-2 py-0.5 text-xs text-[#EDEDED] [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-white/[0.2] cursor-pointer"
                  >
                    {REMINDER_OPTIONS.map((opt) => (
                      <option key={String(opt.value)} value={opt.value ?? ''}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="event-title-input" className="text-xs font-medium text-[#EDEDED]">
                  {t('calendar.blockTitle', 'Block title')}
                </label>
                <input
                  id="event-title-input"
                  ref={draftTitleRef}
                  type="text"
                  value={editor.title}
                  onChange={(e) => setEditor({ ...editor, title: e.target.value })}
                  placeholder={t('calendar.blockTitle', 'Block title')}
                  className="w-full rounded border border-[#2E2E33] bg-[#242429] px-3 py-1.5 text-sm text-[#EDEDED] placeholder-[#71717A] focus:outline-none focus:ring-1 focus:ring-white/[0.2]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#EDEDED]">
                  {t('calendar.addTag', 'Add a tag')}
                </span>
                <TagPicker
                  tags={tags}
                  tagId={editor.tagId}
                  pendingName={editor.pendingTagName}
                  onChange={(next) =>
                    setEditor({ ...editor, tagId: next.tagId, pendingTagName: next.pendingName })
                  }
                  onRename={handleRenameTag}
                  onDelete={handleDeleteTag}
                />
              </div>

              <div className="mt-2 flex items-center justify-end gap-2 border-t border-[#2E2E33] pt-3">
                <button
                  type="button"
                  onClick={() => setEditor(null)}
                  className="rounded px-3 py-1.5 text-xs text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
                >
                  {t('calendar.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded bg-[#EDEDED] px-4 py-1.5 text-xs font-semibold text-[#111112] transition-colors hover:bg-white cursor-pointer"
                >
                  {editor.mode === 'edit' ? t('calendar.save', 'Save') : t('calendar.add', 'Add')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type ReactNode,
} from 'react';
import {
  FiCheck,
  FiPlus,
  FiTrash2,
  FiChevronLeft,
  FiChevronRight,
  FiX,
  FiCalendar,
  FiBell,
  FiClock,
  FiList,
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
  formatHour,
  formatMonthLabel,
  formatWeekdayShort,
  formatWeekRangeLabel,
  hourBlocks,
  isToday,
  MONTH_KEY_RE,
  monthGrid,
  monthKey,
  monthRange,
  weekDays,
  weekRange,
  weekdayInitials,
} from './date-utils';

function formatHoursMinutes(totalMinutes: number): string {
  if (!totalMinutes || totalMinutes <= 0) return '0h 0m';
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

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
    }
  | null;

export interface CalendarViewProps {
  leading?: ReactNode;
  onClose?: () => void;
}

export function CalendarView(_props: CalendarViewProps = {}) {
  const { t } = useTranslation();
  const today = useTodayKey();
  const anchorMonth = monthKey(new Date());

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
  const [unscheduledOpen, setUnscheduledOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false,
  );
  const [pendingTodos, setPendingTodos] = useState<PendingTodoEntry[]>([]);
  const [sessionScheduledIds, setSessionScheduledIds] = useState<Set<string>>(() => new Set());
  const [dropTarget, setDropTarget] = useState<{ date: string; startMin: number } | null>(null);
  const draggedTodoRef = useRef<PendingTodoEntry | null>(null);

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

    return () => {
      cancelled = true;
      offTodoSync();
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

  const scheduledTodoIds = useMemo(() => {
    const set = new Set<string>(sessionScheduledIds);
    for (const e of events) {
      if (e.linkedTodoId && !e.deletedAt) set.add(e.linkedTodoId);
    }
    return set;
  }, [events, sessionScheduledIds]);

  const unscheduledTodos = useMemo(
    () => pendingTodos.filter((todo) => !scheduledTodoIds.has(todo.id)),
    [pendingTodos, scheduledTodoIds],
  );

  const dayLoadPct = Math.min(100, Math.round((totalAgendaMinutes / 480) * 100));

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
      const busyHours = new Set(
        events
          .filter((e) => e.date === date && !e.deletedAt)
          .map((e) => Math.floor(e.startMin / 60)),
      );
      const baseHour =
        date === today ? Math.max(9, Math.min(22, new Date().getHours() + 1)) : 9;
      for (let h = baseHour; h < 24; h++) {
        if (!busyHours.has(h)) return h * 60;
      }
      for (let h = 0; h < baseHour; h++) {
        if (!busyHours.has(h)) return h * 60;
      }
      return 9 * 60;
    },
    [events, today],
  );

  const scheduleTodoTask = useCallback(
    (task: PendingTodoEntry, date: string, startMin: number) => {
      const durationMin = estimatedMinutesOf(task, 30);
      const next: CalendarEventDto = {
        id: `tmp-${Date.now()}`,
        userId: 'hardcoded-user-id',
        date,
        startMin,
        durationMin,
        title: task.text,
        tagId: null,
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
        })
        .then((saved) => {
          setEvents((prev) => prev.map((e) => (e.id === next.id ? saved : e)));
          void removeTodoFromWidget(task.id);
          setPendingTodos((prev) => prev.filter((p) => p.id !== task.id));
          widgetBus.emit('calendar:changed', { source: 'calendar-view', date });
          widgetBus.emit('toast:show', {
            title: 'Tarea movida al calendario',
            body: `${task.text} · ${formatHour(startMin)}`,
            variant: 'success',
          });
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
    [],
  );

  /* ---------------------------------------------------------------------- */
  /* Mutaciones de bloques                                                   */
  /* ---------------------------------------------------------------------- */

  const startCreate = useCallback((date: string, startMin: number) => {
    setEditor({
      mode: 'create',
      date,
      startMin,
      durationMin: DEFAULT_DURATION_MIN,
      title: '',
      tagId: null,
      pendingTagName: '',
      reminderMinBefore: null,
    });
  }, []);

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
    setEditor(null);
    if (!title) return;

    const tagId = await resolveTagId(editor.tagId, editor.pendingTagName);

    if (editor.mode === 'edit') {
      const previous = events.find((e) => e.id === editor.id);
      // Optimista: el cambio se ve al instante y la respuesta confirma.
      setEvents((prev) =>
        prev.map((e) =>
          e.id === editor.id ? { ...e, title, tagId, startMin, reminderMinBefore } : e,
        ),
      );
      api
        .updateEvent(editor.id, { title, tagId, startMin, reminderMinBefore })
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

    const next: CalendarEventDto = {
      id: `tmp-${Date.now()}`,
      userId: 'hardcoded-user-id',
      date,
      startMin,
      durationMin,
      title,
      tagId,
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
      })
      .then((saved) => {
        setEvents((prev) => prev.map((e) => (e.id === next.id ? saved : e)));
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

  /* ---------------------------------------------------------------------- */
  /* Render                                                                  */
  /* ---------------------------------------------------------------------- */

  return (
    <div className="h-full w-full overflow-hidden flex flex-col bg-[#111112] text-[#EDEDED]">
      {/* Analítica de Agenda (Flush sobre #111112) */}
      <div className="shrink-0 px-4 pt-4">
        <div className="flex flex-col sm:flex-row items-stretch gap-6 border-b border-white/[0.04] pb-3.5">
          {/* Tiempo en Agenda */}
          <div className="w-full sm:w-60 md:w-64 shrink-0 flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-[#A1A1AA] mb-1">
              <span className="font-mono text-[10px] uppercase tracking-wider">
                {t('calendar.agendaTime', 'Tiempo en Agenda')}
              </span>
              <FiCalendar size={13} className="text-blue-400" />
            </div>
            <div>
              <div className="text-2xl font-bold tracking-tighter text-[#EDEDED] font-mono tabular-nums">
                {formatHoursMinutes(totalAgendaMinutes)}
              </div>
              <p className="mt-1 text-[11px] text-[#A1A1AA] flex items-center gap-1.5 truncate">
                <span className="text-[#EDEDED] font-medium">
                  {formatDayLabel(selectedDate)}
                </span>
                <span>·</span>
                <span>
                  {dayEvents.length}{' '}
                  {dayEvents.length === 1
                    ? t('calendar.scheduledEvent', 'evento programado')
                    : t('calendar.scheduledEvents', 'eventos programados')}
                </span>
              </p>
            </div>
          </div>

          <span className="hidden sm:block w-px bg-white/[0.06]" aria-hidden="true" />

          {/* Distribución por Categorías */}
          <div className="min-w-0 flex-1 flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between text-xs text-white/50 mb-2">
              <span className="font-mono text-[10px] uppercase tracking-wider">
                {t('calendar.categoryDistribution', 'Distribución por Categorías')}
              </span>
              <span className="font-mono text-[10px] text-white/40">
                {categoryDistribution.length}{' '}
                {categoryDistribution.length === 1
                  ? t('calendar.category', 'categoría')
                  : t('calendar.categories', 'categorías')}
              </span>
            </div>

            {categoryDistribution.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-2 overflow-y-auto max-h-[58px] pr-1 select-none">
                {categoryDistribution.map((tag) => (
                  <div key={tag.tagId} className="flex flex-col justify-center min-w-0">
                    <div className="flex items-center justify-between text-xs gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                        <span
                          className="text-[11px] font-medium text-white truncate"
                          title={tag.tagName}
                        >
                          {tag.tagName}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tracking-tighter tabular-nums text-[#71717A]">
                        <span>{formatHoursMinutes(tag.totalMinutes)}</span>
                        <span className="text-white/80 font-semibold">{tag.percentage}%</span>
                      </div>
                    </div>
                    <div className="mt-1 h-1 w-full rounded-full bg-white/[0.06] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${tag.percentage}%`,
                          backgroundColor: tag.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex h-[52px] items-center justify-center text-xs text-[#868e9a]">
                {t('calendar.noEventsForDay', 'Sin bloques ni eventos programados para este día.')}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Doble/triple columna compacta: izquierda mini-mes (en modo Mes), centro agenda (Día/Semana), derecha panel colapsable Sin agendar */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 lg:flex-row">
        {/* Panel izquierdo: Mini-mes + Tag chips (oculto en vista Semana para aprovechar ancho completo) */}
        {viewMode === 'month' && (
          <section className="flex min-h-0 w-full flex-col overflow-y-auto lg:overflow-hidden rounded-xl border border-[#2E2E33] border-t-white/[0.09] bg-[#1A1A1D] shadow-[0_4px_20px_rgba(0,0,0,0.45)] lg:w-[360px] lg:flex-none">
          <header className="flex items-center justify-center border-b border-white/[0.04] px-3.5 py-2.5 shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveMonth((m) => addMonths(m, -1))}
                aria-label={t('calendar.prevMonth', 'Previous month')}
                className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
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
                className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
              >
                <FiChevronRight size={14} />
              </button>
            </div>
          </header>

            <div className="grid grid-cols-7 border-b border-gray-800/80">
              {weekdayInitials().map((w, i) => (
                <div
                  key={i}
                  className="py-1.5 text-center text-xs font-medium text-gray-500"
                  aria-hidden="true"
                >
                  {w}
                </div>
              ))}
            </div>

          {/*
           * `grid-rows-6` sobre una caja `flex-1`: las 6 filas se estiran hasta
           * llenar el panel, que es lo que hace que las dos secciones queden a
           * la misma altura sin que la pagina scrollee. `min-h-0` es lo que le
           * permite BAJAR de la altura natural de las 42 celdas.
           */}
          <div className="grid min-h-[340px] flex-1 grid-cols-7 grid-rows-6">
            {grid.map((row, ri) =>
              row.map((cell) => {
                const isSelected = cell.key === selectedDate;
                const isCurrentMonth = cell.inMonth;
                const count = countsByDate.get(cell.key) ?? 0;
                const dayTagIds = tagsByDate.get(cell.key) ?? [];
                const dayTags = dayTagIds
                  .map((id) => tagById.get(id))
                  .filter((t): t is TagDto => Boolean(t));
                /*
                 * El nombre de las etiquetas va en el title del celda, no
                 * dibujado: una celda mide 57px y ahi no cabe "reuniones
                 * semanales". El color es la referencia rapida y el title da el
                 * nombre al pasar por encima.
                 */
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
                      /*
                       * Un dia del mes vecino se puede clickear igual: lleva su
                       * `date` puesta y arrastra el mes con ella. Sin este salto
                       * el panel de abajo mostraria un dia de otro mes, cuyos
                       * eventos ni siquiera estan cargados.
                       */
                      if (!cell.inMonth) setActiveMonth(cell.key.slice(0, 7));
                    }}
                    onDoubleClick={() => startCreate(cell.key, 9 * 60)}
                    aria-label={cellTitle}
                    title={cellTitle}
                    aria-current={isToday(cell.key) ? 'date' : undefined}
                    className={`relative flex min-h-[52px] flex-col items-center justify-start pt-1.5 pb-2 gap-1 border-r border-b border-gray-700/30 px-1 text-sm transition-colors [&:nth-child(7n)]:border-r-0 [&:nth-child(n+36)]:border-b-0 ${
                      isSelected
                        ? 'bg-p2/25 ring-1 ring-inset ring-p2/50'
                        : count > 0
                          ? isCurrentMonth
                            ? 'bg-p2/15 text-gray-100 hover:bg-p2/25'
                            : 'bg-p2/10 text-gray-400 hover:bg-p2/20'
                          : isCurrentMonth
                            ? 'text-gray-300 hover:bg-white/[0.04]'
                            : 'text-gray-600 hover:bg-white/[0.02]'
                    }`}
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs ${
                        isToday(cell.key)
                          ? 'bg-p2 font-medium text-gray-900 shadow-sm'
                          : isSelected
                            ? 'text-white'
                            : ''
                      }`}
                    >
                      {dayNumber(cell.key)}
                    </span>
                    {/*
                     * Cantidad de bloques del dia, no un punto.
                     *
                     * El punto decia "este dia tiene algo" y obligaba a entrar a
                     * ver cuanto. El numero dice cuanto, y es la pregunta que uno
                     * se hace mirando un mes. Ademas el punto ocupaba 4px y el
                     * numero ocupa el hueco que ya estaba ahi abajo.
                     *
                     * El color lo decide el estado, como en el resto de la app:
                     * ambar cuando el dia esta seleccionado, gris en reposo. El
                     * numero va en `tabular-nums` para que las columnas de la
                     * grilla alineen los digitos de a uno.
                     */}
                    {count > 0 && (
                      <span
                        className={`text-[11px] font-medium leading-none tabular-nums ${
                          isSelected ? 'text-p2' : 'text-gray-500'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                    {/*
                     * Los tags del dia, como puntos de color.
                     *
                     * El chip del panel de horas ya dice el nombre de la etiqueta
                     * de cada bloque; aca lo que hace falta es la VISTA GENERAL:
                     * de un vistazo, que dias se parecen entre si y cuales se
                     * van a los seis puntos. Con nombres seria ilegible.
                     *
                     * Van DEBAJO del numero y no al lado: la cuenta es lo primero
                     * que uno busca en un mes, y al lado lo empujaba.
                     */}
                    {dayTags.length > 0 && (
                      <span className="flex items-center justify-center gap-[3px] mt-0.5">
                        {dayTags.slice(0, MAX_DAY_TAG_DOTS).map((t) => (
                          <span
                            key={t.id}
                            title={t.name}
                            className={`h-[5px] w-[5px] shrink-0 rounded-full ${
                              isCurrentMonth ? '' : 'opacity-40'
                            }`}
                            style={{ backgroundColor: tagColorHex(t.color) ?? 'var(--color-gray-600)' }}
                          />
                        ))}
                        {/* Sobran y no caben: el "+" lo dice sin inventingar un
                            color que no corresponde a ninguna etiqueta. */}
                        {dayTags.length > MAX_DAY_TAG_DOTS && (
                          <span
                            title={dayTags
                              .slice(MAX_DAY_TAG_DOTS)
                              .map((t) => t.name)
                              .join(', ')}
                            className={`text-[9px] leading-none ${
                              isCurrentMonth ? 'text-gray-600' : 'text-gray-700'
                            }`}
                          >
                            +{dayTags.length - MAX_DAY_TAG_DOTS}
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                );
              }),
            )}
          </div>

          {/* Chips de etiquetas al pie del panel izquierdo */}
          <div className="border-t border-white/[0.04] p-2.5 shrink-0 overflow-x-auto">
            <TagFilterChips
              tags={tags}
              activeIds={activeTagIds}
              onToggle={handleToggleTag}
              onClear={handleClearTags}
            />
          </div>
          </section>
        )}

        {/* ---------------------------------------------------------------- */}
        {/* Panel principal: bloques del día o vista semanal                 */}
        {/* ---------------------------------------------------------------- */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#2E2E33] border-t-white/[0.09] bg-[#1A1A1D] shadow-[0_4px_20px_rgba(0,0,0,0.45)]">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.04] px-4 py-2.5 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              {viewMode === 'month' ? (
                <div className="flex items-baseline gap-2">
                  <h2 className="text-sm font-medium tracking-tight text-[#EDEDED]">
                    {formatDayLabel(selectedDate)}
                  </h2>
                  <span className="text-xs text-[#A1A1AA]">
                    {dayEvents.length}{' '}
                    {dayEvents.length === 1
                      ? t('calendar.block', 'block')
                      : t('calendar.blocks', 'blocks')}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => stepWeek(-1)}
                    aria-label="Semana anterior"
                    className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
                  >
                    <FiChevronLeft size={14} />
                  </button>
                  <h2 className="text-xs sm:text-sm font-semibold text-[#EDEDED] whitespace-nowrap">
                    {formatWeekRangeLabel(weekFrom, weekTo)}
                  </h2>
                  <button
                    type="button"
                    onClick={() => stepWeek(1)}
                    aria-label="Semana siguiente"
                    className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
                  >
                    <FiChevronRight size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={goToday}
                    className="ml-1 rounded-md bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#EDEDED] transition-colors cursor-pointer"
                  >
                    {t('calendar.today', 'Today')}
                  </button>
                </div>
              )}

              {/* Barra de carga diaria para el día seleccionado */}
              <div
                className="flex items-center gap-2 px-1 py-0.5"
                title={`Carga del ${formatDayLabel(selectedDate)}: ${formatHoursMinutes(totalAgendaMinutes)} de 8h`}
              >
                <FiClock size={11} className="text-[#FFC20D] shrink-0" />
                <span className="font-mono text-[11px] font-semibold tracking-tighter tabular-nums text-[#EDEDED]">
                  {formatHoursMinutes(totalAgendaMinutes)}
                </span>
                <div className="hidden sm:block h-1.5 w-14 rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${dayLoadPct}%`,
                      backgroundColor: totalAgendaMinutes > 480 ? '#e2703f' : '#FFC20D',
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Toggle Mes | Semana */}
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('month')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    viewMode === 'month'
                      ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
                      : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                  }`}
                >
                  Mes
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('week')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    viewMode === 'week'
                      ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
                      : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                  }`}
                >
                  Semana
                </button>
              </div>

              {/* Botón colapsable Sin agendar */}
              <button
                type="button"
                onClick={() => setUnscheduledOpen((v) => !v)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  unscheduledOpen
                    ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
                    : 'bg-white/[0.04] text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#EDEDED]'
                }`}
                title="Mostrar tareas pendientes sin agendar"
              >
                <FiList size={12} />
                <span className="hidden sm:inline">Sin agendar</span>
                <span className="rounded-full bg-white/[0.06] px-1.5 text-[10px] font-mono tabular-nums text-[#EDEDED]">
                  {unscheduledTodos.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => startCreate(selectedDate, 9 * 60)}
                className="flex items-center gap-1.5 rounded-md bg-[#FFC20D]/15 px-2.5 py-1 text-xs font-semibold text-[#FFC20D] transition-colors hover:bg-[#FFC20D]/25 cursor-pointer"
                title={t('calendar.addEvent', 'Add event')}
                aria-label={t('calendar.addEvent', 'Add event')}
              >
                <FiPlus size={13} />
                <span>{t('calendar.addEvent', 'Add event')}</span>
              </button>
            </div>
          </header>

          {/* Barra compacta de etiquetas en vista Semana */}
          {viewMode === 'week' && tags.length > 0 && (
            <div className="border-b border-white/[0.04] px-3 py-1.5 shrink-0 overflow-x-auto">
              <TagFilterChips
                tags={tags}
                activeIds={activeTagIds}
                onToggle={handleToggleTag}
                onClear={handleClearTags}
              />
            </div>
          )}

          {viewMode === 'month' ? (
            /* Rejilla de 24 horas del día seleccionado */
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              {hours.map((block) => {
                const inDay = dayEvents.filter((e) => Math.floor(e.startMin / 60) === block.hour);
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
                  'flex min-h-5 items-center gap-1 rounded text-xs text-gray-600 opacity-0 transition-opacity hover:bg-white/[0.04] hover:text-gray-300 focus-visible:opacity-100 group-hover:opacity-100';
                return (
                  <div
                    key={block.hour}
                    onDragOver={(ev) => {
                      ev.preventDefault();
                      ev.dataTransfer.dropEffect = 'copy';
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
                      if (task) scheduleTodoTask(task, selectedDate, block.startMin);
                    }}
                    className={`group flex min-h-[22px] flex-[1_0_auto] items-stretch border-b border-gray-700/20 last:border-b-0 transition-colors ${
                      isDropHere ? 'bg-[#FFC20D]/15 ring-1 ring-inset ring-[#FFC20D]/50' : ''
                    }`}
                  >
                    <div
                      className={`flex w-14 shrink-0 items-center justify-end px-2 text-right font-mono text-xs tracking-tight tabular-nums ${
                        inDay.length ? 'font-medium text-p2' : 'text-[#A1A1AA]'
                      }`}
                    >
                      {block.label.split(':')[0]}
                      <span className={inDay.length ? 'text-p2/60' : 'text-[#71717A]'}>:</span>
                      {block.label.split(':')[1]}
                    </div>
                    <div className="flex min-w-0 flex-1 items-stretch">
                      {inDay.length === 0 ? (
                        !loaded ? null : (
                          <button {...addProps} className={`${addClass} flex-1 px-1`}>
                            <FiPlus size={12} />
                          </button>
                        )
                      ) : (
                        <>
                          <div className="flex min-w-0 flex-1 flex-wrap gap-0.5 overflow-hidden p-0.5">
                            {inDay.map((e) => {
                              const chipTag = e.tagId ? tagById.get(e.tagId) : undefined;
                              return (
                                <div
                                  key={e.id}
                                  onClick={() => startEdit(e)}
                                  role="button"
                                  tabIndex={0}
                                  onKeyDown={(ev) => {
                                    if (ev.key === 'Enter' || ev.key === ' ') {
                                      ev.preventDefault();
                                      startEdit(e);
                                    }
                                  }}
                                  aria-label={`Edit ${e.title}`}
                                  title={`${formatHour(e.startMin)} · ${e.title}`}
                                  className={`flex min-w-0 flex-[1_1_130px] cursor-pointer items-center gap-1.5 rounded px-1.5 text-xs text-gray-200 transition-colors ${
                                    e.completed
                                      ? 'bg-p2/10 opacity-65 hover:bg-p2/15'
                                      : 'bg-p2/15 hover:bg-p2/25'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      toggleEventCompleted(e);
                                    }}
                                    aria-label={
                                      e.completed
                                        ? `Marcar ${e.title} como pendiente`
                                        : `Marcar ${e.title} como completado`
                                    }
                                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-75 cursor-pointer ${
                                      e.completed
                                        ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
                                        : 'border-[#3B3B42] hover:border-[#FFC20D]'
                                    }`}
                                  >
                                    {e.completed && <FiCheck size={9} strokeWidth={3} />}
                                  </button>
                                  {e.tagId && chipTag && (
                                    <span className="flex shrink-0 items-center gap-1">
                                      <span
                                        style={{
                                          color:
                                            tagColorHex(chipTag.color) ?? 'var(--color-gray-300)',
                                        }}
                                      >
                                        {chipTag.name}
                                      </span>
                                      <span className="text-gray-500">·</span>
                                    </span>
                                  )}
                                  <span
                                    className={`min-w-0 flex-1 break-words transition-all duration-200 ${
                                      e.completed ? 'line-through text-[#71717A]' : ''
                                    }`}
                                  >
                                    {e.title}
                                  </span>
                                  {e.reminderMinBefore != null && !e.completed && (
                                    <span
                                      title={formatReminderTooltip(e.reminderMinBefore)}
                                      className="shrink-0 text-[#A1A1AA]"
                                    >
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
                                    className="shrink-0 text-gray-500 transition-colors hover:text-danger"
                                  >
                                    <FiTrash2 size={12} />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                          {loaded && (
                            <button
                              {...addProps}
                              className={`${addClass} w-6 shrink-0 justify-center`}
                            >
                              <FiPlus size={12} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Vista Semanal (7 columnas Lun–Dom) */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* Cabecera fija de los 7 días */}
              <div className="grid grid-cols-[52px_repeat(7,minmax(0,1fr))] border-b border-[#2E2E33] bg-[#111112]/60 shrink-0 pr-1">
                <div className="py-2 text-center font-mono text-[10px] text-[#A1A1AA]">Hora</div>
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
                      className={`flex flex-col items-center justify-center gap-0.5 border-l border-[#2E2E33]/60 py-1.5 px-1 transition-colors cursor-pointer ${
                        daySelected
                          ? 'bg-[#FFC20D]/10 text-[#EDEDED]'
                          : 'hover:bg-[#242429]/60 text-[#A1A1AA]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-medium uppercase">
                          {formatWeekdayShort(day)}
                        </span>
                        <span
                          className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums ${
                            dayIsToday
                              ? 'bg-[#FFC20D] text-[#111112]'
                              : daySelected
                                ? 'ring-1 ring-[#FFC20D]/60 text-[#EDEDED]'
                                : 'text-[#EDEDED]'
                          }`}
                        >
                          {dayNumber(day)}
                        </span>
                      </div>
                      <span className="font-mono text-[9px] tracking-tighter tabular-nums text-[#A1A1AA]">
                        {totalMin > 0 ? formatHoursMinutes(totalMin) : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Cuerpo horario scrolleable 24h x 7 días */}
              <div ref={weekScrollRef} className="min-h-0 flex-1 overflow-y-auto">
                <div
                  className="grid grid-cols-[52px_repeat(7,minmax(0,1fr))]"
                  style={{ height: 24 * WEEK_HOUR_HEIGHT }}
                >
                  {/* Columna de horas */}
                  <div className="flex flex-col bg-[#111112]/30">
                    {hours.map((h) => (
                      <div
                        key={h.hour}
                        style={{ height: WEEK_HOUR_HEIGHT }}
                        className="flex items-start justify-end border-b border-[#2E2E33]/40 pr-2 pt-1 font-mono text-xs tracking-tight text-[#A1A1AA] tabular-nums"
                      >
                        {h.label.split(':')[0]}
                        <span className="text-[#71717A]">:</span>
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
                        className={`relative border-l border-[#2E2E33]/60 ${
                          day === selectedDate ? 'bg-[#FFC20D]/[0.02]' : ''
                        }`}
                        style={{ height: 24 * WEEK_HOUR_HEIGHT }}
                      >
                        {/* Ranuras por hora (clic crea evento, drop agenda tarea) */}
                        {hours.map((h) => {
                          const isDropHere =
                            dropTarget?.date === day && dropTarget?.startMin === h.startMin;
                          return (
                            <div
                              key={h.hour}
                              style={{ height: WEEK_HOUR_HEIGHT }}
                              onClick={() => startCreate(day, h.startMin)}
                              onDragOver={(ev) => {
                                ev.preventDefault();
                                ev.dataTransfer.dropEffect = 'copy';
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
                                if (task) scheduleTodoTask(task, day, h.startMin);
                              }}
                              className={`border-b border-[#2E2E33]/40 transition-colors cursor-pointer ${
                                isDropHere
                                  ? 'bg-[#FFC20D]/20 ring-1 ring-inset ring-[#FFC20D]/60'
                                  : 'hover:bg-[#242429]/40'
                              }`}
                              title={`${formatDayLabel(day)} · ${h.label}`}
                            />
                          );
                        })}

                        {/* Línea de hora actual */}
                        {dayIsToday && (
                          <div
                            aria-hidden="true"
                            style={{ top: nowTop }}
                            className="pointer-events-none absolute left-0 right-0 z-10 flex items-center"
                          >
                            <span className="-ml-1 h-2 w-2 rounded-full bg-[#FFC20D]" />
                            <span className="h-[1.5px] flex-1 bg-[#FFC20D]/80" />
                          </div>
                        )}

                        {/* Bloques de eventos posicionados */}
                        {dayPositioned.map(({ event: ev, top, height, colIndex, totalCols }) => {
                          const chipTag = ev.tagId ? tagById.get(ev.tagId) : undefined;
                          const accentHex = chipTag?.color
                            ? tagColorHex(chipTag.color) ?? '#FFC20D'
                            : '#FFC20D';
                          const leftPct = (colIndex / totalCols) * 100;
                          const widthPct = 100 / totalCols;
                          return (
                            <div
                              key={ev.id}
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
                              className={`group/ev absolute z-20 flex flex-col overflow-hidden rounded border border-[#2E2E33] border-l-[3px] bg-[#242429]/95 px-1.5 py-0.5 text-left shadow-sm transition-colors hover:bg-[#2E2E33] cursor-pointer ${
                                ev.completed ? 'opacity-65' : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <div className="flex items-center gap-1 min-w-0">
                                  <button
                                    type="button"
                                    onClick={(checkEv) => {
                                      checkEv.stopPropagation();
                                      toggleEventCompleted(ev);
                                    }}
                                    aria-label={
                                      ev.completed
                                        ? `Marcar ${ev.title} como pendiente`
                                        : `Marcar ${ev.title} como completado`
                                    }
                                    className={`flex h-3 w-3 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-75 cursor-pointer ${
                                      ev.completed
                                        ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
                                        : 'border-[#3B3B42] hover:border-[#FFC20D]'
                                    }`}
                                  >
                                    {ev.completed && <FiCheck size={8} strokeWidth={3} />}
                                  </button>
                                  <span className="font-mono text-[10px] tracking-tight text-[#A1A1AA] tabular-nums">
                                    {formatHour(ev.startMin).split(':')[0]}
                                    <span className="text-[#71717A]">:</span>
                                    {formatHour(ev.startMin).split(':')[1]}
                                  </span>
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
                                    className="opacity-0 group-hover/ev:opacity-100 text-[#A1A1AA] hover:text-danger transition-opacity"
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
        </section>

        {/* Panel lateral colapsable "Sin agendar" (To-Do -> Calendario) */}
        {unscheduledOpen && (
          <aside className="flex max-h-60 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-[#2E2E33] border-t-white/[0.09] bg-[#1A1A1D] shadow-[0_4px_20px_rgba(0,0,0,0.45)] lg:max-h-none lg:w-72">
            <header className="flex items-center justify-between border-b border-white/[0.04] px-3.5 py-2.5 shrink-0">
              <div className="flex items-center gap-1.5">
                <FiCheckSquare size={13} className="text-[#FFC20D]" />
                <h2 className="text-xs font-semibold text-[#EDEDED]">Sin agendar</h2>
                <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
                  {unscheduledTodos.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setUnscheduledOpen(false)}
                aria-label="Ocultar tareas sin agendar"
                className="rounded p-0.5 text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED] cursor-pointer"
              >
                <FiX size={13} />
              </button>
            </header>

            <div className="border-b border-white/[0.04] px-3.5 py-2 text-[10px] text-[#A1A1AA]">
              Arrastra a un bloque horario o agenda en {formatDayLabel(selectedDate)}.
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2 divide-y divide-white/[0.03]">
              {unscheduledTodos.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#A1A1AA]">
                  Todas tus tareas pendientes están agendadas.
                </div>
              ) : (
                unscheduledTodos.map((todo) => {
                  const estMins = estimatedMinutesOf(todo, 30);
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
                      className="group flex items-center gap-2 rounded-md px-2.5 py-2.5 text-xs transition-colors hover:bg-white/[0.03] cursor-grab active:cursor-grabbing"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-[#EDEDED]">{todo.text}</p>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[#A1A1AA]">
                          <span className="font-mono">{estMins}m</span>
                          {todo.tabName && (
                            <>
                              <span>·</span>
                              <span className="truncate">{todo.tabName}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          scheduleTodoTask(todo, selectedDate, findNextFreeStartMin(selectedDate))
                        }
                        title={`Agendar en ${formatDayLabel(selectedDate)}`}
                        aria-label={`Agendar ${todo.text}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/[0.04] text-[#A1A1AA] transition-colors hover:bg-[#FFC20D]/15 hover:text-[#FFC20D] cursor-pointer"
                      >
                        <FiPlus size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Modal de creacion / edicion de evento */}
      {editor && (
        <div
          className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setEditor(null)}
        >
          <div
            className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-[#2E2E33] bg-[#1A1A1D] shadow-[0_16px_48px_rgba(0,0,0,0.65)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#2E2E33] bg-[#111112]/80 px-4 py-2.5 select-none">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#EDEDED]">
                <FiCalendar size={15} className="text-[#FFC20D]" />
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
                      className="rounded border border-[#2E2E33] bg-[#242429] px-2 py-0.5 text-xs tabular-nums text-[#EDEDED] [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-[#FFC20D] cursor-pointer"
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
                  <label
                    htmlFor="event-reminder-select"
                    className="flex items-center gap-1 text-[#A1A1AA]"
                  >
                    <FiBell size={11} className="text-[#FFC20D]" />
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
                    className="rounded border border-[#2E2E33] bg-[#242429] px-2 py-0.5 text-xs text-[#EDEDED] [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-[#FFC20D] cursor-pointer"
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
                  className="w-full rounded border border-[#2E2E33] bg-[#242429] px-3 py-1.5 text-sm text-[#EDEDED] placeholder-[#A1A1AA]/50 focus:outline-none focus:ring-1 focus:ring-[#FFC20D]"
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
                  className="rounded bg-[#FFC20D] px-4 py-1.5 text-xs font-semibold text-[#111112] transition-colors hover:bg-[#E6AD05] cursor-pointer"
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

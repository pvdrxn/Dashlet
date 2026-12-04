import {
  Fragment,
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
  FiArrowUpRight,
  FiBell,
  FiCalendar,
  FiCheck,
  FiCheckCircle,
  FiChevronDown,
  FiChevronRight,
  FiClock,
  FiLink2,
  FiPlay,
  FiPlus,
  FiTrash2,
  FiX,
} from 'react-icons/fi';
import { LuFlame } from 'react-icons/lu';
import {
  DEFAULT_DURATION_MIN,
  REMINDER_PRESETS,
  tagColorHex,
  type CalendarEventDto,
  type TagDto,
} from '@widget-master/shared';
import type { ViewId } from '../registry';
import * as calendarApi from '../../api/calendar';
import * as notesApi from '../../api/notes';
import * as statsApi from '../../api/stats';
import * as tagsApi from '../../api/tags';
import * as widgetsApi from '../../api/widgets';
import {
  formatDurationMinutes,
  formatHour,
  minutesToDurationInput,
  nextHalfHourMin,
  parseDurationInput,
  parseTimeToMin,
} from '../calendar/date-utils';
import { openCalendarView } from '../../widgets/calendar/CalendarWidget';
import {
  type HabitItem,
  computeHabitStreak,
  computeHabitsSummary,
  formatHabitDate,
  isHabitCompletedOnDate,
  isHabitTargetDay,
  syncCompletedDatesForDate,
} from '../../widgets/habit-tracker/habit-streak-utils';
import { getLiveConfig, subscribeLiveConfig } from '../../widgets/live-config';
import { PrecisionTimerDial } from '../../components/PrecisionTimerDial';
import { RollingNumber } from '../../components/RollingNumber';
import { formatStopwatch, normalizeConfig } from '../../widgets/pomodoro/shared';
import {
  getPrimaryPomodoroId,
  registerPomodoroTimer,
  resetPomodoro,
  skipPomodoroPhase,
  startFocusSession,
  togglePomodoro,
  unlinkPomodoroTask,
  unregisterPomodoroTimer,
} from '../../widgets/pomodoro/timer';
import {
  estimatedMinutesOf,
  extractPendingTodos,
  genTodoId,
  removeTodoFromConfig,
  type TodoItem,
  type TodoTab,
} from '../../widgets/todo-list/todo-utils';
import type { WidgetData } from '../../widgets/types';
import { widgetBus } from '../../widgets/widget-bus';
import { useTodayKey } from '../../hooks/useTodayKey';

export interface DashboardViewProps {
  onOpenCalendar?: () => void;
  onSelectView?: (viewId: ViewId) => void;
}

const DEFAULT_CONFIGS: Record<string, Record<string, unknown>> = {
  'todo-list': { title: 'To-Do List', items: [] },
  pomodoro: {
    title: 'Timer',
    technique: 'pomodoro',
    workMinutes: 25,
    restMinutes: 5,
    state: 'idle',
    remainingSeconds: 1500,
    elapsedSeconds: 0,
    cycleCount: 0,
  },
  'habit-tracker': { title: 'Hábitos diarios', habits: [] },
  calendar: { title: 'Calendar', viewMode: 'month', agenda: null },
};

const WEEKDAYS_ES = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

const MONTHS_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

function formatNaturalSpanishDate(d: Date): string {
  const wd = WEEKDAYS_ES[d.getDay()];
  const month = MONTHS_ES[d.getMonth()];
  return `${wd}, ${d.getDate()} de ${month}`;
}

function formatMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatRelativeMinutes(diffMin: number): string {
  if (diffMin <= 0) return 'Ahora';
  if (diffMin < 60) return `En ${diffMin} min`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  return m === 0 ? `En ${h}h` : `En ${h}h ${m}m`;
}

function extractActiveTodoTab(config: Record<string, unknown> | undefined): {
  tabs: TodoTab[];
  activeTabId: string;
  items: TodoItem[];
  hasTabs: boolean;
} {
  if (!config) {
    return { tabs: [], activeTabId: 'default', items: [], hasTabs: false };
  }
  if (Array.isArray(config.tabs) && config.tabs.length > 0) {
    const tabs = (config.tabs as Record<string, unknown>[]).map((raw, i) => ({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `tab-${i}`,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : `Lista ${i + 1}`,
      items: Array.isArray(raw.items) ? (raw.items as TodoItem[]) : [],
    }));
    const activeTabId =
      typeof config.activeTabId === 'string' && tabs.some((t) => t.id === config.activeTabId)
        ? config.activeTabId
        : tabs[0].id;
    const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
    return { tabs, activeTabId, items: activeTab.items, hasTabs: true };
  }
  const items = Array.isArray(config.items) ? (config.items as TodoItem[]) : [];
  return { tabs: [], activeTabId: 'default', items, hasTabs: false };
}

function DimColon({ text }: { text: string }) {
  const parts = text.split(':');
  if (parts.length < 2) return <>{text}</>;
  return (
    <>
      {parts.map((part, idx) => (
        <span key={idx}>
          {idx > 0 && <span className="text-[#71717A]">:</span>}
          {part}
        </span>
      ))}
    </>
  );
}

const FOCUS_TODAY_STORAGE_KEY = 'dashlet-focus-today';

function readStoredFocusMinutes(dateStr: string): number {
  try {
    const raw = localStorage.getItem(FOCUS_TODAY_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { date?: unknown; minutes?: unknown };
    if (
      parsed?.date === dateStr &&
      typeof parsed.minutes === 'number' &&
      Number.isFinite(parsed.minutes) &&
      parsed.minutes >= 0
    ) {
      return Math.floor(parsed.minutes);
    }
  } catch {
    // Ignorar almacenamiento corrupto
  }
  return 0;
}

function writeStoredFocusMinutes(dateStr: string, minutes: number): void {
  try {
    localStorage.setItem(
      FOCUS_TODAY_STORAGE_KEY,
      JSON.stringify({ date: dateStr, minutes: Math.max(0, Math.floor(minutes)) }),
    );
  } catch {
    // Ignorar límites de almacenamiento
  }
}

const GLOW_DIVIDER_STYLE: CSSProperties = {
  opacity: 'var(--glow-opacity, 0)',
  backgroundImage:
    'radial-gradient(180px circle at var(--mx, -999px) var(--my, -999px), rgba(255, 194, 13, 0.85), transparent 70%)',
  filter: 'drop-shadow(0 0 3px rgba(255, 194, 13, 0.45))',
};

export function DashboardView({ onOpenCalendar, onSelectView }: DashboardViewProps) {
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
  const todayStr = useTodayKey();
  const today = useMemo(() => new Date(`${todayStr}T00:00:00`), [todayStr]);
  const naturalDateLabel = useMemo(() => formatNaturalSpanishDate(today), [today]);

  const [widgetsMap, setWidgetsMap] = useState<Record<string, WidgetData>>({});
  const [loadingWidgets, setLoadingWidgets] = useState(true);

  const [todayEvents, setTodayEvents] = useState<CalendarEventDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [focusMinutesToday, setFocusMinutesToday] = useState(() =>
    readStoredFocusMinutes(todayStr),
  );
  const [nowMin, setNowMin] = useState(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });

  // Quick add task & todo UI state
  const [quickTaskText, setQuickTaskText] = useState('');
  const [quickTaskUrgency, setQuickTaskUrgency] = useState<0 | 1 | 2 | 3>(0);
  const [quickTaskDurationMin, setQuickTaskDurationMin] = useState<number | null>(null);
  const [quickDurationOpen, setQuickDurationOpen] = useState(false);
  const [todoTabMenuOpen, setTodoTabMenuOpen] = useState(false);
  const [showCompletedTodos, setShowCompletedTodos] = useState(false);
  const [showPastEvents, setShowPastEvents] = useState(false);
  const todoTabMenuRef = useRef<HTMLDivElement>(null);
  const quickDurationRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!quickDurationOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!quickDurationRef.current?.contains(e.target as Node)) {
        setQuickDurationOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickDurationOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [quickDurationOpen]);

  useEffect(() => {
    if (!todoTabMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!todoTabMenuRef.current?.contains(e.target as Node)) {
        setTodoTabMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTodoTabMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [todoTabMenuOpen]);

  // Quick event modal
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventTime, setNewEventTime] = useState(() => formatHour(nextHalfHourMin()));
  const [newEventDuration, setNewEventDuration] = useState<number>(DEFAULT_DURATION_MIN);
  const [newEventTagId, setNewEventTagId] = useState<string>('');
  const [newEventReminder, setNewEventReminder] = useState<number | null>(10);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const eventTitleInputRef = useRef<HTMLInputElement>(null);

  // Quick Daily Note
  const [dailyNoteFilename, setDailyNoteFilename] = useState<string | null>(null);
  const [dailyNoteContent, setDailyNoteContent] = useState('');
  const [noteSaveStatus, setNoteSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const noteDirtyRef = useRef(false);
  const noteDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dailyNoteFilenameRef = useRef<string | null>(null);
  const dailyNoteTextareaRef = useRef<HTMLTextAreaElement>(null);

  const autoResizeNote = useCallback(() => {
    const el = dailyNoteTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  useEffect(() => {
    autoResizeNote();
  }, [dailyNoteContent, autoResizeNote]);

  const updateTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const habitWidgetIdRef = useRef<string | null>(null);
  const todoWidgetRef = useRef<WidgetData | undefined>(undefined);
  const widgetsMapRef = useRef<Record<string, WidgetData>>({});
  const lastTickMinuteRef = useRef<number | null>(null);

  useEffect(() => {
    widgetsMapRef.current = widgetsMap;
    habitWidgetIdRef.current = widgetsMap['habit-tracker']?.id ?? null;
    todoWidgetRef.current = widgetsMap['todo-list'];
  }, [widgetsMap]);

  useEffect(() => {
    dailyNoteFilenameRef.current = dailyNoteFilename;
  }, [dailyNoteFilename]);

  const navigate = useCallback(
    (viewId: ViewId) => {
      if (onSelectView) {
        onSelectView(viewId);
        return;
      }
      if (viewId === 'calendar') {
        if (onOpenCalendar) onOpenCalendar();
        else openCalendarView();
      }
    },
    [onSelectView, onOpenCalendar],
  );

  // Reloj cada 30s para estado de agenda ("En curso" / "En X min")
  useEffect(() => {
    const id = setInterval(() => {
      const n = new Date();
      setNowMin(n.getHours() * 60 + n.getMinutes());
    }, 30_000);
    return () => clearInterval(id);
  }, []);

  // Guardado debounced de la configuración de un widget
  const handleConfigChange = useCallback(
    (widgetId: string, type: string, newConfig: Record<string, unknown>) => {
      setWidgetsMap((prev) => {
        const current = prev[type];
        if (!current) return prev;
        return {
          ...prev,
          [type]: {
            ...current,
            config: newConfig,
          },
        };
      });

      const existingTimer = updateTimersRef.current.get(widgetId);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        widgetsApi.updateWidget(widgetId, { config: newConfig }).catch(() => {});
        updateTimersRef.current.delete(widgetId);
      }, 350);

      updateTimersRef.current.set(widgetId, timer);
    },
    [],
  );

  // Cargar los widgets base del usuario
  useEffect(() => {
    let cancelled = false;
    setLoadingWidgets(true);

    async function syncWidgets() {
      try {
        const existingList = await widgetsApi.fetchWidgets();
        if (cancelled) return;

        const map: Record<string, WidgetData> = {};
        const typesNeeded = ['todo-list', 'pomodoro', 'habit-tracker', 'calendar'];

        for (const type of typesNeeded) {
          let found = existingList.find((w) => w.type === type && !w.deletedAt);
          if (!found) {
            found = await widgetsApi.createWidget(
              type,
              DEFAULT_CONFIGS[type],
              { x: 0, y: 0, w: 1, h: 1 },
            );
          }
          if (found) {
            map[type] = found;
          }
        }

        if (!cancelled) {
          setWidgetsMap(map);
          setLoadingWidgets(false);
        }
      } catch {
        if (!cancelled) setLoadingWidgets(false);
      }
    }

    void syncWidgets();
    return () => {
      cancelled = true;
    };
  }, []);

  // Cargar eventos de hoy, etiquetas y minutos de foco acumulado hoy
  const loadAgendaAndTags = useCallback(async () => {
    try {
      const [evList, tagList] = await Promise.all([
        calendarApi.fetchEvents(todayStr, todayStr),
        tagsApi.fetchTags(),
      ]);
      setTodayEvents([...evList].sort((a, b) => a.startMin - b.startMin));
      setTags(tagList);
    } catch {
      // Silencioso
    }
  }, [todayStr]);

  const loadTodayFocus = useCallback(async () => {
    try {
      const stats = await statsApi.fetchStatsOverview(todayStr, todayStr);
      const todayEntry = stats.dailyFocus.find((d) => d.date === todayStr);
      const backendMins = todayEntry?.minutes ?? stats.summary.totalFocusMinutes ?? 0;
      setFocusMinutesToday((prev) => {
        const stored = readStoredFocusMinutes(todayStr);
        const next = Math.max(prev, stored, backendMins);
        writeStoredFocusMinutes(todayStr, next);
        return next;
      });
    } catch {
      // Silencioso
    }
  }, [todayStr]);

  useEffect(() => {
    void loadAgendaAndTags();
    void loadTodayFocus();
  }, [loadAgendaAndTags, loadTodayFocus]);

  // Cargar / crear Nota de Hoy (YYYY-MM-DD.md)
  useEffect(() => {
    let cancelled = false;
    void notesApi
      .getOrCreateDailyNote(todayStr)
      .then((note) => {
        if (cancelled) return;
        setDailyNoteFilename(note.filename);
        setDailyNoteContent(note.content ?? '');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [todayStr]);

  // Sincronizar cambios externos en Nota de Hoy
  useEffect(() => {
    const off = widgetBus.on('notes:changed', ({ filename }) => {
      const currentFile = dailyNoteFilenameRef.current;
      if (!currentFile || (filename && filename !== currentFile)) return;
      if (noteDirtyRef.current) return;
      void notesApi
        .fetchNoteContent(currentFile)
        .then((note) => {
          if (!noteDirtyRef.current) {
            setDailyNoteContent(note.content ?? '');
          }
        })
        .catch(() => {});
    });
    return () => off();
  }, []);

  // Sincronizar calendario y etiquetas con bus
  useEffect(() => {
    const offCal = widgetBus.on('calendar:changed', () => {
      void loadAgendaAndTags();
    });
    const offTags = widgetBus.on('tags:changed', () => {
      void loadAgendaAndTags();
    });
    return () => {
      offCal();
      offTags();
    };
  }, [loadAgendaAndTags]);

  // Resetear al cambiar de día (medianoche)
  useEffect(() => {
    lastTickMinuteRef.current = null;
    const stored = readStoredFocusMinutes(todayStr);
    setFocusMinutesToday(stored);
  }, [todayStr]);

  // Actualizar minutos de foco en vivo con ticks y bloques completados
  useEffect(() => {
    const offTick = widgetBus.on('timer:tick', ({ elapsed }) => {
      const currentBucket = Math.floor(elapsed / 60);
      if (elapsed === 0) {
        lastTickMinuteRef.current = 0;
        return;
      }
      if (lastTickMinuteRef.current === null || currentBucket < lastTickMinuteRef.current) {
        lastTickMinuteRef.current = currentBucket;
        return;
      }
      if (currentBucket > lastTickMinuteRef.current) {
        const delta = currentBucket - lastTickMinuteRef.current;
        lastTickMinuteRef.current = currentBucket;
        setFocusMinutesToday((prev) => {
          const next = prev + delta;
          writeStoredFocusMinutes(todayStr, next);
          return next;
        });
      }
    });
    const offReset = widgetBus.on('timer:reset', () => {
      lastTickMinuteRef.current = 0;
    });
    const offComplete = widgetBus.on('timer:complete', () => {
      lastTickMinuteRef.current = 0;
      void loadTodayFocus();
    });
    return () => {
      offTick();
      offReset();
      offComplete();
    };
  }, [todayStr, loadTodayFocus]);

  // Registrar el temporizador Pomodoro en el motor central de reloj
  const pomodoroWidget = widgetsMap['pomodoro'];
  const pomodoroWidgetId = pomodoroWidget?.id ?? null;

  useEffect(() => {
    if (!pomodoroWidget) return;
    registerPomodoroTimer(pomodoroWidget.id, pomodoroWidget.config, (nextCfg) => {
      handleConfigChange(pomodoroWidget.id, 'pomodoro', nextCfg);
    });
  }, [pomodoroWidget, handleConfigChange]);

  useEffect(() => {
    return () => {
      if (pomodoroWidgetId) {
        unregisterPomodoroTimer(pomodoroWidgetId);
      }
    };
  }, [pomodoroWidgetId]);

  const livePomoRaw = useSyncExternalStore(
    subscribeLiveConfig,
    useCallback(
      () => (pomodoroWidgetId ? getLiveConfig(pomodoroWidgetId) : null),
      [pomodoroWidgetId],
    ),
  );

  const timerCfg = useMemo(
    () => normalizeConfig(livePomoRaw ?? pomodoroWidget?.config ?? {}),
    [livePomoRaw, pomodoroWidget?.config],
  );
  const [activeLinkedTaskId, setActiveLinkedTaskId] = useState<string | undefined>(undefined);
  const linkedTaskId = (timerCfg as unknown as Record<string, unknown>)?.linkedTaskId as
    | string
    | undefined;
  const currentFocusedTaskId = linkedTaskId ?? activeLinkedTaskId;

  // Escuchar toggle global desde CommandPalette
  useEffect(() => {
    const off = widgetBus.on('pomodoro:toggle', () => {
      const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
      if (targetId) togglePomodoro(targetId);
    });
    return () => off();
  }, [pomodoroWidgetId]);

  // Escuchar task:select, task:deselect y task:deleted desde otros módulos
  useEffect(() => {
    const offSelect = widgetBus.on('task:select', (data) => {
      setActiveLinkedTaskId(data.taskId);
      const targetId = data.targetWidgetId ?? pomodoroWidgetId ?? getPrimaryPomodoroId();
      if (!targetId) return;
      startFocusSession(targetId, {
        taskId: data.taskId,
        taskName: data.taskName,
        workMinutes: data.estimatedMinutes,
      });
    });
    const offDeselect = widgetBus.on('task:deselect', () => {
      setActiveLinkedTaskId(undefined);
    });
    const offDeleted = widgetBus.on('task:deleted', () => {
      setActiveLinkedTaskId(undefined);
    });
    return () => {
      offSelect();
      offDeselect();
      offDeleted();
    };
  }, [pomodoroWidgetId]);

  // Refrescar widgets desde Papelera
  useEffect(() => {
    let cancelled = false;
    const off = widgetBus.on('trash:restored', (data) => {
      if (
        data.type !== 'todo_task' &&
        data.type !== 'todo_tab' &&
        data.type !== 'pomodoro_tab' &&
        data.type !== 'habit'
      ) {
        return;
      }
      if (data.widgetId) {
        const pendingTimer = updateTimersRef.current.get(data.widgetId);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          updateTimersRef.current.delete(data.widgetId);
        }
      }
      void widgetsApi
        .fetchWidgets()
        .then((freshList) => {
          if (cancelled) return;
          setWidgetsMap((prev) => {
            const next = { ...prev };
            const types = ['todo-list', 'pomodoro', 'habit-tracker', 'calendar'] as const;
            for (const type of types) {
              const preferred = data.widgetId
                ? freshList.find((w) => w.type === type && !w.deletedAt && w.id === data.widgetId)
                : undefined;
              const match = preferred ?? freshList.find((w) => w.type === type && !w.deletedAt);
              if (match) next[type] = match;
            }
            return next;
          });
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  // Sincronización inmediata desde la vista dedicada de Hábitos (HabitsView)
  useEffect(() => {
    let cancelled = false;
    const off = widgetBus.on('habits:changed', (data) => {
      if (data.source !== 'habits-view') return;
      const targetId = data.widgetId ?? habitWidgetIdRef.current;
      if (targetId) {
        const pendingTimer = updateTimersRef.current.get(targetId);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          updateTimersRef.current.delete(targetId);
        }
      }
      if (!habitWidgetIdRef.current) {
        void widgetsApi
          .fetchWidgets()
          .then((freshList) => {
            if (cancelled) return;
            const match = freshList.find((w) => w.type === 'habit-tracker' && !w.deletedAt);
            if (match) {
              setWidgetsMap((prev) => ({
                ...prev,
                'habit-tracker': {
                  ...match,
                  config: {
                    ...match.config,
                    habits: data.habits,
                  },
                },
              }));
            }
          })
          .catch(() => {});
        return;
      }
      setWidgetsMap((prev) => {
        const current = prev['habit-tracker'];
        if (!current) return prev;
        return {
          ...prev,
          'habit-tracker': {
            ...current,
            config: {
              ...current.config,
              habits: data.habits,
            },
          },
        };
      });
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  // Sincronización de tareas desde ZenView / CommandPalette
  useEffect(() => {
    const offTabsSync = widgetBus.on('todo:tabs-sync', (data) => {
      const current = todoWidgetRef.current;
      if (!current) return;
      const activeItems =
        data.tabs.find((t) => t.id === data.activeTabId)?.items ?? data.tabs[0]?.items ?? [];
      setWidgetsMap((prev) => {
        const w = prev['todo-list'];
        if (!w) return prev;
        return {
          ...prev,
          'todo-list': {
            ...w,
            config: {
              ...w.config,
              tabs: data.tabs,
              activeTabId: data.activeTabId,
              items: activeItems,
            },
          },
        };
      });
    });

    const offQuickAdd = widgetBus.on('todo:quick-add', (payload) => {
      const current = todoWidgetRef.current;
      if (!current) return;
      const extracted = extractActiveTodoTab(current.config);
      const newItem: TodoItem = {
        id: genTodoId('todo'),
        text: payload.text.trim(),
        completed: false,
        ...(payload.urgency !== undefined ? { urgency: payload.urgency } : {}),
        ...(payload.estimatedTime !== undefined
          ? {
              estimatedTime: payload.estimatedTime,
              estimatedTimeUnit: payload.estimatedTimeUnit ?? 'min',
            }
          : {}),
      };
      if (!newItem.text) return;

      let nextConfig: Record<string, unknown>;
      if (extracted.hasTabs) {
        const targetTabId =
          payload.tabId && extracted.tabs.some((t) => t.id === payload.tabId)
            ? payload.tabId
            : extracted.activeTabId;
        let nextActiveItems: TodoItem[] = [];
        const nextTabs = extracted.tabs.map((t) => {
          if (t.id === targetTabId) {
            const updatedItems = [...t.items, newItem];
            if (t.id === extracted.activeTabId) nextActiveItems = updatedItems;
            return { ...t, items: updatedItems };
          }
          if (t.id === extracted.activeTabId) nextActiveItems = t.items;
          return t;
        });
        nextConfig = {
          ...current.config,
          tabs: nextTabs,
          activeTabId: extracted.activeTabId,
          items: nextActiveItems,
        };
        handleConfigChange(current.id, 'todo-list', nextConfig);
        widgetBus.emit('todo:tabs-sync', {
          widgetId: current.id,
          activeTabId: extracted.activeTabId,
          tabs: nextTabs,
        });
        widgetBus.emit('todo:sync', {
          items: extractPendingTodos(nextConfig),
        });
      } else {
        const nextItems = [...extracted.items, newItem];
        nextConfig = {
          ...current.config,
          items: nextItems,
        };
        handleConfigChange(current.id, 'todo-list', nextConfig);
        widgetBus.emit('todo:sync', {
          widgetId: current.id,
          title:
            typeof current.config.title === 'string' && current.config.title.trim()
              ? current.config.title
              : 'General',
          items: nextItems,
        });
      }
    });

    const offRemove = widgetBus.on('todo:remove', ({ todoId }) => {
      const current = todoWidgetRef.current;
      if (!current) return;
      const { changed, nextConfig } = removeTodoFromConfig(current.config, todoId);
      if (!changed) return;
      handleConfigChange(current.id, 'todo-list', nextConfig);
      widgetBus.emit('task:deleted', { taskId: todoId });
      widgetBus.emit('todo:sync', { items: extractPendingTodos(nextConfig) });
      if (Array.isArray(nextConfig.tabs)) {
        widgetBus.emit('todo:tabs-sync', {
          widgetId: current.id,
          activeTabId:
            typeof nextConfig.activeTabId === 'string'
              ? nextConfig.activeTabId
              : ((nextConfig.tabs[0] as TodoTab | undefined)?.id ?? 'tab-default'),
          tabs: nextConfig.tabs as TodoTab[],
        });
      }
    });

    return () => {
      offTabsSync();
      offQuickAdd();
      offRemove();
    };
  }, [handleConfigChange]);

  // Datos derivados de Tareas de Hoy
  const todoWidget = widgetsMap['todo-list'];
  const todoData = useMemo(() => extractActiveTodoTab(todoWidget?.config), [todoWidget?.config]);
  const pendingTodos = useMemo(
    () =>
      todoData.items
        .filter((i) => !i.completed)
        .sort((a, b) => (b.urgency ?? 0) - (a.urgency ?? 0)),
    [todoData.items],
  );
  const completedTodos = useMemo(() => todoData.items.filter((i) => i.completed), [todoData.items]);
  const orderedPendingTodos = useMemo(() => {
    if (!currentFocusedTaskId) return pendingTodos;
    const focused = pendingTodos.find((i) => i.id === currentFocusedTaskId);
    if (!focused) return pendingTodos;
    return [focused, ...pendingTodos.filter((i) => i.id !== currentFocusedTaskId)];
  }, [pendingTodos, currentFocusedTaskId]);
  const activeTodoTabName = useMemo(
    () =>
      todoData.tabs.find((t) => t.id === todoData.activeTabId)?.name ??
      todoData.tabs[0]?.name ??
      'Lista',
    [todoData.tabs, todoData.activeTabId],
  );

  const commitTodoItems = useCallback(
    (nextItems: TodoItem[]) => {
      if (!todoWidget) return;
      let nextConfig: Record<string, unknown>;
      if (todoData.hasTabs) {
        const nextTabs = todoData.tabs.map((t) =>
          t.id === todoData.activeTabId ? { ...t, items: nextItems } : t,
        );
        nextConfig = {
          ...todoWidget.config,
          tabs: nextTabs,
          activeTabId: todoData.activeTabId,
          items: nextItems,
        };
        widgetBus.emit('todo:tabs-sync', {
          widgetId: todoWidget.id,
          activeTabId: todoData.activeTabId,
          tabs: nextTabs,
        });
      } else {
        nextConfig = {
          ...todoWidget.config,
          items: nextItems,
        };
      }
      widgetBus.emit('todo:sync', { items: extractPendingTodos(nextConfig) });
      handleConfigChange(todoWidget.id, 'todo-list', nextConfig);
    },
    [todoWidget, todoData, handleConfigChange],
  );

  const handleSelectTodoTab = useCallback(
    (nextTabId: string) => {
      if (!todoWidget || !todoData.hasTabs) return;
      const targetTab = todoData.tabs.find((t) => t.id === nextTabId);
      if (!targetTab) return;
      const nextConfig: Record<string, unknown> = {
        ...todoWidget.config,
        tabs: todoData.tabs,
        activeTabId: targetTab.id,
        items: targetTab.items,
      };
      widgetBus.emit('todo:tabs-sync', {
        widgetId: todoWidget.id,
        activeTabId: targetTab.id,
        tabs: todoData.tabs,
      });
      handleConfigChange(todoWidget.id, 'todo-list', nextConfig);
    },
    [todoWidget, todoData, handleConfigChange],
  );

  const handleToggleTodo = (todoId: string) => {
    const nextItems = todoData.items.map((item) =>
      item.id === todoId
        ? {
            ...item,
            completed: !item.completed,
            completedAt: !item.completed ? Date.now() : undefined,
          }
        : item,
    );
    commitTodoItems(nextItems);
  };

  const handleDeleteTodo = (todoId: string) => {
    const nextItems = todoData.items
      .filter((item) => item.id !== todoId)
      .map((item) => (item.parentId === todoId ? { ...item, parentId: undefined } : item));
    commitTodoItems(nextItems);
    widgetBus.emit('task:deleted', { taskId: todoId });
  };

  const handleLinkAndStartTodo = (item: TodoItem) => {
    const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
    if (!targetId) return;
    setActiveLinkedTaskId(item.id);
    const mins = estimatedMinutesOf(item, timerCfg.workMinutes || 25);
    startFocusSession(targetId, {
      taskId: item.id,
      taskName: item.text,
      workMinutes: mins,
    });
    widgetBus.emit('timer:start', {
      taskId: item.id,
      taskName: item.text,
      technique: 'pomodoro',
    });
    widgetBus.emit('toast:show', {
      title: 'Foco iniciado',
      body: item.text,
      variant: 'info',
    });
  };

  const handleQuickAddTask = (e: FormEvent) => {
    e.preventDefault();
    const text = quickTaskText.trim();
    if (!text || !todoWidget) return;
    const newItem: TodoItem = {
      id: genTodoId('todo'),
      text,
      completed: false,
      ...(quickTaskUrgency > 0 ? { urgency: quickTaskUrgency as 1 | 2 | 3 } : {}),
      ...(quickTaskDurationMin !== null && quickTaskDurationMin > 0
        ? { estimatedTime: quickTaskDurationMin, estimatedTimeUnit: 'min' as const }
        : {}),
    };
    commitTodoItems([...todoData.items, newItem]);
    setQuickTaskText('');
    setQuickTaskUrgency(0);
    setQuickTaskDurationMin(null);
    setQuickDurationOpen(false);
  };

  // Datos derivados de Hábitos de Hoy
  const habitWidget = widgetsMap['habit-tracker'];
  const habits = useMemo(
    () =>
      Array.isArray(habitWidget?.config?.habits)
        ? (habitWidget.config.habits as HabitItem[])
        : [],
    [habitWidget?.config],
  );
  const habitsSummary = useMemo(() => computeHabitsSummary(habits, today), [habits, today]);

  const todaysHabits = useMemo(() => {
    const dayOfWeekMon0 = (today.getDay() + 6) % 7;
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - dayOfWeekMon0);

    return habits.filter((h) => {
      if (isHabitCompletedOnDate(h, todayStr)) return true;
      if (h.frequencyType === 'specific_days') {
        return isHabitTargetDay(h, today);
      }
      if (h.frequencyType === 'times_per_week') {
        const weeklyTarget = Math.min(6, Math.max(1, Math.round(h.weeklyTargetCount ?? 3)));
        let weekDone = 0;
        for (let offset = 0; offset <= dayOfWeekMon0; offset++) {
          const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset);
          if (isHabitCompletedOnDate(h, formatHabitDate(d))) weekDone++;
        }
        return weekDone < weeklyTarget;
      }
      return true;
    });
  }, [habits, today, todayStr]);

  const commitHabits = useCallback(
    (nextHabits: HabitItem[]) => {
      if (!habitWidget) return;
      handleConfigChange(habitWidget.id, 'habit-tracker', {
        ...habitWidget.config,
        habits: nextHabits,
      });
      widgetBus.emit('habits:changed', {
        widgetId: habitWidget.id,
        habits: nextHabits,
        source: 'dashboard',
      });
    },
    [habitWidget, handleConfigChange],
  );

  const handleToggleHabitToday = (habitId: string) => {
    const nextHabits = habits.map((h) => {
      if (h.id !== habitId) return h;
      if (h.mode === 'quantitative') {
        const target = h.targetValue ?? 1;
        const current = h.completions?.[todayStr] ?? 0;
        const nextVal = current >= target ? 0 : target;
        const newCompletions = { ...h.completions, [todayStr]: nextVal };
        if (nextVal === 0) delete newCompletions[todayStr];
        const newCompletedDates = syncCompletedDatesForDate(h, todayStr, newCompletions);
        return { ...h, completions: newCompletions, completedDates: newCompletedDates };
      }
      return {
        ...h,
        completedDates: h.completedDates.includes(todayStr)
          ? h.completedDates.filter((d) => d !== todayStr)
          : [...h.completedDates, todayStr],
      };
    });
    commitHabits(nextHabits);
  };

  const handleLogHabitValue = (habitId: string, rawVal: number) => {
    const safeVal = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 0;
    const nextHabits = habits.map((h) => {
      if (h.id !== habitId) return h;
      const newCompletions = { ...h.completions, [todayStr]: safeVal };
      if (safeVal === 0) delete newCompletions[todayStr];
      const newCompletedDates = syncCompletedDatesForDate(h, todayStr, newCompletions);
      return { ...h, completions: newCompletions, completedDates: newCompletedDates };
    });
    commitHabits(nextHabits);
  };

  // Datos derivados de Agenda de Hoy
  const tagMap = useMemo(() => {
    const map = new Map<string, TagDto>();
    for (const t of tags) map.set(t.id, t);
    return map;
  }, [tags]);

  const featuredEvent = useMemo(() => {
    if (todayEvents.length === 0) return null;
    const activeOrNext = todayEvents.find(
      (ev) => !ev.completed && ev.startMin + ev.durationMin > nowMin,
    );
    if (!activeOrNext) return null;
    const isRunning = activeOrNext.startMin <= nowMin;
    const diffMin = activeOrNext.startMin - nowMin;
    return {
      event: activeOrNext,
      isRunning,
      statusLabel: isRunning ? 'En curso' : formatRelativeMinutes(diffMin),
    };
  }, [todayEvents, nowMin]);

  // Modal rápido de evento para hoy
  useEffect(() => {
    if (!eventModalOpen) return;
    const frameId = requestAnimationFrame(() => {
      eventTitleInputRef.current?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setEventModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [eventModalOpen]);

  const handleCreateQuickEvent = async (e: FormEvent) => {
    e.preventDefault();
    const title = newEventTitle.trim();
    const startMin = parseTimeToMin(newEventTime);
    if (!title || startMin === null || creatingEvent) return;

    setCreatingEvent(true);
    try {
      await calendarApi.createEvent({
        date: todayStr,
        startMin,
        durationMin: newEventDuration,
        title,
        tagId: newEventTagId || null,
        reminderMinBefore: newEventReminder,
      });
      widgetBus.emit('calendar:changed', { source: 'calendar-widget', date: todayStr });
      widgetBus.emit('toast:show', {
        title: 'Evento agendado hoy',
        body: `${title} · ${formatHour(startMin)}`,
        variant: 'success',
      });
      setNewEventTitle('');
      setEventModalOpen(false);
    } catch {
      widgetBus.emit('toast:show', {
        title: 'No se pudo crear el evento',
        variant: 'info',
      });
    } finally {
      setCreatingEvent(false);
    }
  };

  // Auto-guardado de Nota Diaria Rápida
  const handleDailyNoteChange = (nextVal: string) => {
    setDailyNoteContent(nextVal);
    if (!dailyNoteFilename) return;
    noteDirtyRef.current = true;
    setNoteSaveStatus('saving');
    if (noteDebounceRef.current) clearTimeout(noteDebounceRef.current);
    const targetFilename = dailyNoteFilename;
    noteDebounceRef.current = setTimeout(() => {
      noteDebounceRef.current = null;
      void notesApi
        .updateNote(targetFilename, { content: nextVal })
        .then(() => {
          noteDirtyRef.current = false;
          setNoteSaveStatus('saved');
          widgetBus.emit('notes:changed', { filename: targetFilename });
        })
        .catch(() => {
          setNoteSaveStatus('idle');
        });
    }, 500);
  };

  useEffect(() => {
    return () => {
      if (noteDebounceRef.current) clearTimeout(noteDebounceRef.current);
    };
  }, []);

  const timerDisplay =
    timerCfg.technique === 'countup'
      ? formatStopwatch(timerCfg.elapsedMs)
      : formatMMSS(timerCfg.remainingSeconds);

  const greeting = useMemo(() => {
    const hour = Math.floor(nowMin / 60);
    if (hour < 12) return 'Buenos días';
    if (hour < 20) return 'Buenas tardes';
    return 'Buenas noches';
  }, [nowMin]);

  const remainingEventsCount = useMemo(
    () =>
      todayEvents.filter((ev) => !ev.completed && ev.startMin + ev.durationMin > nowMin).length,
    [todayEvents, nowMin],
  );

  const chronologicalTodayEvents = useMemo(
    () =>
      [...todayEvents].sort(
        (a, b) => a.startMin - b.startMin || a.durationMin - b.durationMin,
      ),
    [todayEvents],
  );

  const hasRunningEvent = useMemo(
    () =>
      chronologicalTodayEvents.some(
        (ev) => !ev.completed && ev.startMin <= nowMin && ev.startMin + ev.durationMin > nowMin,
      ),
    [chronologicalTodayEvents, nowMin],
  );

  const insertNowAtIndex = useMemo(() => {
    if (hasRunningEvent) return -1;
    const idx = chronologicalTodayEvents.findIndex((ev) => ev.startMin > nowMin);
    return idx === -1 ? chronologicalTodayEvents.length : idx;
  }, [chronologicalTodayEvents, hasRunningEvent, nowMin]);

  const contextualSummary = useMemo(() => {
    const tasksCount = pendingTodos.length;
    if (tasksCount === 0 && remainingEventsCount === 0) {
      return 'Día despejado. Todo listo para cerrar o descansar.';
    }
    if (tasksCount > 0 && remainingEventsCount === 0) {
      return `${tasksCount} ${tasksCount === 1 ? 'tarea pendiente' : 'tareas pendientes'} por delante`;
    }
    if (tasksCount === 0 && remainingEventsCount > 0) {
      return `${remainingEventsCount} ${remainingEventsCount === 1 ? 'bloque en agenda restante' : 'bloques en agenda restantes'}`;
    }
    return `${tasksCount} ${tasksCount === 1 ? 'tarea pendiente' : 'tareas pendientes'} y ${remainingEventsCount} ${remainingEventsCount === 1 ? 'bloque restante' : 'bloques restantes'} hoy`;
  }, [pendingTodos.length, remainingEventsCount]);

  const timerProgressPct = useMemo(() => {
    if (timerCfg.technique === 'countup') {
      const elapsedSec =
        timerCfg.elapsedSeconds || Math.floor((timerCfg.elapsedMs ?? 0) / 1000);
      if (elapsedSec <= 0 && timerCfg.state !== 'running') return 0;
      return Math.min(100, Math.max(0, ((elapsedSec % 3600) / 3600) * 100));
    }
    const totalSeconds =
      (timerCfg.phase === 'break' ? timerCfg.restMinutes : timerCfg.workMinutes) * 60;
    if (totalSeconds <= 0) return 0;
    const elapsed = Math.max(0, totalSeconds - timerCfg.remainingSeconds);
    return Math.min(100, Math.max(0, (elapsed / totalSeconds) * 100));
  }, [
    timerCfg.technique,
    timerCfg.elapsedSeconds,
    timerCfg.elapsedMs,
    timerCfg.state,
    timerCfg.phase,
    timerCfg.restMinutes,
    timerCfg.workMinutes,
    timerCfg.remainingSeconds,
  ]);

  const todoCompletedCount = completedTodos.length;

  return (
    <div
      ref={containerRef}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      style={{ '--mx': '-999px', '--my': '-999px', '--glow-opacity': '0' } as CSSProperties}
      className="h-full w-full bg-[#111112] text-[#EDEDED] pl-6 pr-8 py-6 flex flex-col overflow-y-auto select-none font-sans"
    >
      {/* A. Cabecera Status Bar superior (al ras del lienzo) */}
      <header className="pb-5 flex flex-wrap items-center justify-between gap-6 shrink-0">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[#A1A1AA]">
            {naturalDateLabel}
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[#F4F4F5]">
            {greeting}
          </h1>
          <p className="mt-0.5 text-xs text-[#A1A1AA]">
            {contextualSummary}
          </p>
        </div>

        {/* Pulso del Día: 3 métricas grandes estilo scorecard al ras del lienzo */}
        <div className="flex flex-wrap items-stretch gap-6 shrink-0">
          {/* Métrica 1: Foco hoy */}
          <button
            type="button"
            onClick={() => navigate('stats')}
            className="text-left group cursor-pointer transition-opacity hover:opacity-90"
            title="Ver estadísticas de foco"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#71717A]">
              <FiClock size={12} className="shrink-0" />
              <span>Foco hoy</span>
            </div>
            <div className="mt-1 font-mono text-2xl font-bold tracking-tighter tabular-nums text-[#EDEDED] leading-none">
              {formatDurationMinutes(focusMinutesToday)}
            </div>
          </button>

          {/* Métrica 2: Tareas hoy */}
          <button
            type="button"
            onClick={() => navigate('stats')}
            className="relative pl-6 text-left group cursor-pointer transition-opacity hover:opacity-90"
            title="Ver estadísticas de tareas"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 bottom-0 w-px bg-white/[0.06]"
            >
              <span
                className="absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                  style={GLOW_DIVIDER_STYLE}
              />
            </div>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#71717A]">
              <FiCheckCircle size={12} className="shrink-0" />
              <span>Tareas</span>
            </div>
            <div className="mt-1 font-mono text-2xl font-bold tracking-tighter tabular-nums text-[#EDEDED] leading-none">
              {todoCompletedCount}{' '}
              <span className="text-base font-medium text-[#71717A]">
                / {todoData.items.length}
              </span>
            </div>
          </button>

          {/* Métrica 3: Hábitos hoy */}
          <button
            type="button"
            onClick={() => navigate('stats')}
            className="relative pl-6 text-left group cursor-pointer transition-opacity hover:opacity-90"
            title="Ver estadísticas de hábitos"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 bottom-0 w-px bg-white/[0.06]"
            >
              <span
                className="absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                  style={GLOW_DIVIDER_STYLE}
              />
            </div>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#71717A]">
              <LuFlame
                size={12}
                className={`shrink-0 ${
                  habitsSummary.completedToday > 0 ? 'text-[#FFC20D]' : 'text-[#71717A]'
                }`}
              />
              <span>Hábitos hoy</span>
            </div>
            <div className="mt-1 font-mono text-2xl font-bold tracking-tighter tabular-nums text-[#EDEDED] leading-none">
              <RollingNumber value={habitsSummary.completedToday} />{' '}
              <span className="text-base font-medium text-[#71717A]">
                / <RollingNumber value={habitsSummary.scheduledToday} />
              </span>
            </div>
            <div className="mt-1.5 flex items-center gap-1">
              {habitsSummary.scheduledToday > 0 ? (
                Array.from({ length: Math.min(8, habitsSummary.scheduledToday) }).map((_, idx) => {
                  const isDone = idx < habitsSummary.completedToday;
                  return (
                    <span
                      key={idx}
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        isDone ? 'bg-[#FFC20D]' : 'bg-white/[0.12]'
                      }`}
                    />
                  );
                })
              ) : (
                <span className="text-[11px] text-[#A1A1AA]">Sin hábitos hoy</span>
              )}
            </div>
          </button>
        </div>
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

      {/* Cuerpo Central de 3 Columnas Frameless */}
      {loadingWidgets ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#FFC20D]/20 border-t-[#FFC20D]" />
        </div>
      ) : (
        <div className="flex-1 pt-6 grid grid-cols-1 lg:grid-cols-[1.25fr_1fr_0.95fr] gap-y-8 lg:gap-x-0 items-stretch">
          {/* B. COLUMNA 1: Foco y Tareas Flotantes */}
          <section className="relative flex flex-col gap-5 min-w-0 lg:pr-8">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium tracking-tight text-[#A1A1AA]">
                Enfoque y tareas
              </h2>
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  onClick={() => navigate('zen')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <span>Modo Zen</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>
            </div>

            {/* Dial radial de precisión */}
            <div className="relative -top-6 -mb-6 flex justify-center pb-1">
              <PrecisionTimerDial
                progressPct={timerCfg.technique === 'countup' ? 100 : timerProgressPct}
                stopwatchMode={timerCfg.technique === 'countup'}
                timeText={timerDisplay}
                phase={timerCfg.phase}
                state={timerCfg.state}
                onToggle={() => {
                  const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                  if (targetId) togglePomodoro(targetId);
                }}
                onReset={() => {
                  const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                  if (targetId) resetPomodoro(targetId);
                }}
                onSkip={
                  timerCfg.technique !== 'countup'
                    ? () => {
                        const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                        if (targetId) skipPomodoroPhase(targetId);
                      }
                    : undefined
                }
              />
            </div>

            {/* Input de tarea rápida frameless + selector de lista */}
            <div className="flex items-center gap-2.5">
              <form
                onSubmit={handleQuickAddTask}
                className="flex flex-1 min-w-0 items-center gap-2 border-b border-white/[0.08] bg-transparent px-1 py-2 focus-within:border-white/[0.28] focus-within:bg-white/[0.015] transition-colors"
              >
                <FiPlus size={14} className="text-[#71717A] shrink-0" />
                <input
                  type="text"
                  value={quickTaskText}
                  onChange={(e) => setQuickTaskText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && quickTaskText) {
                      e.preventDefault();
                      setQuickTaskText('');
                    }
                  }}
                  placeholder={`Añadir a ${activeTodoTabName}...`}
                  aria-label={`Añadir a ${activeTodoTabName}`}
                  className="w-full bg-transparent text-xs text-[#EDEDED] placeholder-[#71717A] outline-none select-text"
                />
                <button
                  type="button"
                  onClick={() =>
                    setQuickTaskUrgency((u) => ((u + 1) % 4) as 0 | 1 | 2 | 3)
                  }
                  title={
                    quickTaskUrgency === 0
                      ? 'Urgencia: ninguna (clic para cambiar)'
                      : quickTaskUrgency === 1
                        ? 'Urgencia: baja (clic para cambiar)'
                        : quickTaskUrgency === 2
                          ? 'Urgencia: media (clic para cambiar)'
                          : 'Urgencia: alta (clic para cambiar)'
                  }
                  aria-label={
                    quickTaskUrgency === 0
                      ? 'Urgencia: ninguna'
                      : quickTaskUrgency === 1
                        ? 'Urgencia: baja'
                        : quickTaskUrgency === 2
                          ? 'Urgencia: media'
                          : 'Urgencia: alta'
                  }
                  className="flex h-6 min-w-[26px] shrink-0 items-center justify-center px-1.5 rounded text-[#71717A] hover:bg-white/[0.05] transition-colors cursor-pointer"
                >
                  <span className="font-mono text-[13px] font-medium leading-none tracking-tight tabular-nums">
                    {quickTaskUrgency === 0 && <span className="text-[#71717A]">--</span>}
                    {quickTaskUrgency === 1 && <span className="text-[#D4D4D8]">!</span>}
                    {quickTaskUrgency === 2 && <span className="text-p2/60">!!</span>}
                    {quickTaskUrgency === 3 && <span className="text-p2">!!!</span>}
                  </span>
                </button>
                <div ref={quickDurationRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setQuickDurationOpen((v) => !v)}
                    aria-expanded={quickDurationOpen}
                    title={
                      quickTaskDurationMin !== null
                        ? `Duración: ${formatDurationMinutes(quickTaskDurationMin)} (clic para cambiar)`
                        : 'Establecer duración'
                    }
                    aria-label="Establecer duración"
                    className={`flex h-6 shrink-0 items-center gap-1 rounded px-1.5 font-mono text-[11px] transition-colors cursor-pointer ${
                      quickTaskDurationMin !== null
                        ? 'text-[#FFC20D] hover:bg-white/[0.05]'
                        : 'text-[#71717A] hover:bg-white/[0.05] hover:text-[#EDEDED]'
                    }`}
                  >
                    <FiClock size={12} />
                    {quickTaskDurationMin !== null && (
                      <span className="tabular-nums">{formatDurationMinutes(quickTaskDurationMin)}</span>
                    )}
                  </button>

                  {quickDurationOpen && (
                    <div className="absolute right-0 top-full z-[var(--z-menu)] mt-2 w-52 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-2.5 shadow-2xl">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[#A1A1AA]">Duración</span>
                        {quickTaskDurationMin !== null && (
                          <button
                            type="button"
                            onClick={() => {
                              setQuickTaskDurationMin(null);
                              setQuickDurationOpen(false);
                            }}
                            className="text-[10px] text-[#71717A] hover:text-[#EDEDED] cursor-pointer"
                          >
                            Quitar
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        {[15, 30, 45, 60, 90, 120].map((mins) => (
                          <button
                            key={mins}
                            type="button"
                            onClick={() => {
                              setQuickTaskDurationMin(mins);
                              setQuickDurationOpen(false);
                            }}
                            className={`rounded border px-1.5 py-1 font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                              quickTaskDurationMin === mins
                                ? 'border-[#FFC20D]/40 bg-[#FFC20D]/15 text-[#FFC20D]'
                                : 'border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED]'
                            }`}
                          >
                            {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                          </button>
                        ))}
                      </div>
                      <input
                        type="time"
                        value={minutesToDurationInput(quickTaskDurationMin ?? 30)}
                        onChange={(e) =>
                          setQuickTaskDurationMin(parseDurationInput(e.target.value, 30))
                        }
                        aria-label="Duración personalizada"
                        className="mt-2 w-full rounded border border-[#2E2E33] bg-[#111112] px-2 py-1 text-xs text-[#EDEDED] [color-scheme:dark] outline-none focus:border-[#FFC20D]"
                      />
                    </div>
                  )}
                </div>
              </form>

              {todoData.hasTabs && todoData.tabs.length > 0 && (
                <div ref={todoTabMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setTodoTabMenuOpen((v) => !v)}
                    aria-haspopup="listbox"
                    aria-expanded={todoTabMenuOpen}
                    aria-label="Seleccionar lista de tareas"
                    className="inline-flex h-8 items-center gap-1.5 px-1 text-xs font-medium text-[#A1A1AA] hover:text-[#EDEDED] transition-colors cursor-pointer"
                  >
                    <span className="max-w-[120px] truncate">{activeTodoTabName}</span>
                    <RollingNumber
                      value={pendingTodos.length}
                      className="font-mono text-sm text-[#71717A]"
                    />
                    <FiChevronDown
                      size={12}
                      className={`shrink-0 transition-transform duration-150 ${
                        todoTabMenuOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {todoTabMenuOpen && (
                    <div
                      role="listbox"
                      aria-label="Listas de tareas"
                      className="absolute right-0 top-full mt-1.5 w-48 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-1 shadow-[0_12px_32px_rgba(0,0,0,0.6)] z-[var(--z-menu)]"
                    >
                      {todoData.tabs.map((tab) => {
                        const isSelected = tab.id === todoData.activeTabId;
                        const tabPendingCount = tab.items.filter((i) => !i.completed).length;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onClick={() => {
                              handleSelectTodoTab(tab.id);
                              setTodoTabMenuOpen(false);
                            }}
                            className={`relative flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-white/[0.08] text-[#EDEDED] font-medium'
                                : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                            }`}
                          >
                            <span aria-hidden="true" className="hover-glow-border" />
                            <span className="min-w-0 truncate">{tab.name}</span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              <span className="font-mono text-sm text-[#71717A] tabular-nums">
                                {tabPendingCount}
                              </span>
                              {isSelected && <FiCheck size={12} className="shrink-0" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Flujo de tareas flotantes */}
            <div className="flex flex-col gap-1">
              {orderedPendingTodos.length === 0 ? (
                <div className="py-6 text-center text-xs text-[#71717A]">
                  {completedTodos.length > 0
                    ? 'Todo listo por hoy.'
                    : 'Sin tareas pendientes. Añade una arriba para empezar.'}
                </div>
              ) : (
                orderedPendingTodos.map((item) => {
                  const isFocused = currentFocusedTaskId === item.id;
                  const isRunningFocus =
                    isFocused && timerCfg.state === 'running' && timerCfg.phase !== 'break';
                  const isPausedFocus = isFocused && !isRunningFocus;
                  return (
                    <div
                      key={item.id}
                      className={`relative group flex items-center gap-2.5 rounded-lg px-2.5 py-2.5 transition-colors ${
                        isRunningFocus
                          ? 'bg-[#FFC20D] border border-transparent text-[#111112] [filter:drop-shadow(0_0_4px_rgba(255,194,13,0.68))_drop-shadow(0_0_8px_rgba(255,194,13,0.34))]'
                          : isPausedFocus
                            ? 'bg-[#EDEDED]/85 border border-transparent text-[#111112] [filter:drop-shadow(0_0_3px_rgba(237,237,237,0.45))_drop-shadow(0_0_7px_rgba(237,237,237,0.2))]'
                            : `border border-transparent ${
                                item.urgency === 1
                                  ? 'bg-[#D4D4D8]/[0.04] hover:bg-[#D4D4D8]/[0.09]'
                                  : item.urgency === 2
                                    ? 'bg-p2/[0.05] hover:bg-p2/[0.10]'
                                    : item.urgency === 3
                                      ? 'bg-p2/[0.10] hover:bg-p2/[0.18]'
                                      : 'bg-transparent hover:bg-white/[0.035]'
                              }`
                      }`}
                    >
                      {!isRunningFocus && (
                        <span aria-hidden="true" className="hover-glow-border" />
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleTodo(item.id)}
                        aria-label={`Marcar "${item.text}"`}
                        aria-pressed={item.completed}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-75 cursor-pointer ${
                          isFocused
                            ? 'border-[#111112]/40 bg-transparent hover:border-[#111112]'
                            : 'border-[#3F3F46] bg-transparent hover:border-[#A1A1AA]'
                        }`}
                      />

                      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <span
                          className={`min-w-0 truncate text-xs transition-all duration-200 ${
                            isFocused ? 'font-semibold text-[#111112]' : 'text-[#D4D4D8]'
                          }`}
                        >
                          {item.text}
                        </span>
                        {typeof item.estimatedTime === 'number' && item.estimatedTime > 0 && (
                          <span
                            className={`shrink-0 font-mono text-[11px] leading-none tabular-nums ${
                              isFocused ? 'text-[#111112]/65' : 'text-[#71717A]'
                            }`}
                          >
                            {formatDurationMinutes(estimatedMinutesOf(item))}
                          </span>
                        )}
                      </div>

                      {isFocused && (
                        <span className="shrink-0 text-[10px] font-semibold text-[#111112]">
                          {isRunningFocus
                            ? 'En curso'
                            : timerCfg.phase === 'break'
                              ? 'Descanso'
                              : 'En pausa'}
                        </span>
                      )}

                      <div
                        className={`flex shrink-0 items-center gap-1 transition-opacity ${
                          isFocused ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        {isFocused ? (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveLinkedTaskId(undefined);
                              const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                              if (targetId) unlinkPomodoroTask(targetId);
                            }}
                            title="En foco (clic para desvincular)"
                            aria-label={`Desvincular foco de ${item.text}`}
                            className="flex h-6 w-6 items-center justify-center rounded text-[#111112]/80 hover:text-[#111112] hover:bg-[#111112]/10 transition-colors cursor-pointer"
                          >
                            <FiLink2 size={12} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleLinkAndStartTodo(item)}
                            title="Vincular e iniciar temporizador"
                            aria-label={`Iniciar foco en ${item.text}`}
                            className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#FFC20D] transition-colors cursor-pointer"
                          >
                            <FiPlay size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteTodo(item.id)}
                          title="Eliminar tarea"
                          aria-label={`Eliminar ${item.text}`}
                          className={`flex h-6 w-6 items-center justify-center rounded opacity-0 group-hover:opacity-100 transition-all cursor-pointer ${
                            isFocused
                              ? 'text-[#111112]/70 hover:text-[#111112] hover:bg-[#111112]/10'
                              : 'text-[#A1A1AA] hover:bg-red-500/15 hover:text-red-400'
                          }`}
                        >
                          <FiTrash2 size={11} />
                        </button>
                      </div>

                      <span
                        className={`flex h-5 shrink-0 items-center justify-center font-mono text-xs font-medium leading-none tracking-tight tabular-nums transition-all ${
                          isFocused
                            ? 'text-[#111112]/80 opacity-100'
                            : item.urgency && item.urgency > 0
                              ? `${
                                  item.urgency === 1
                                    ? 'text-[#D4D4D8]'
                                    : item.urgency === 2
                                      ? 'text-p2/60'
                                      : 'text-p2'
                                } opacity-100`
                              : 'text-[#71717A] opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        {item.urgency === 1
                          ? '!'
                          : item.urgency === 2
                            ? '!!'
                            : item.urgency === 3
                              ? '!!!'
                              : '--'}
                      </span>
                    </div>
                  );
                })
              )}

              {/* Acordeón discreto de tareas completadas */}
              {completedTodos.length > 0 && (
                <div className="relative mt-2 pt-2">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 left-0 right-0 h-px bg-white/[0.04]"
                  >
                    <span
                      data-glow-divider=""
                      className="absolute inset-0 transition-opacity duration-300"
                      style={GLOW_DIVIDER_STYLE}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCompletedTodos((v) => !v)}
                    aria-expanded={showCompletedTodos}
                    className="inline-flex items-center gap-1.5 px-1.5 py-1 text-[11px] font-medium text-[#71717A] hover:text-[#A1A1AA] transition-colors cursor-pointer"
                  >
                    {showCompletedTodos ? (
                      <FiChevronDown size={12} />
                    ) : (
                      <FiChevronRight size={12} />
                    )}
                    <span>Completadas ({completedTodos.length})</span>
                  </button>

                  {showCompletedTodos && (
                    <div className="mt-1 flex flex-col gap-0.5">
                      {completedTodos.map((item) => (
                        <div
                          key={item.id}
                          className="relative group flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-white/[0.03] transition-colors"
                        >
                          <span aria-hidden="true" className="hover-glow-border" />
                          <button
                            type="button"
                            onClick={() => handleToggleTodo(item.id)}
                            aria-label={`Desmarcar "${item.text}"`}
                            aria-pressed={true}
                            className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-transparent bg-white/[0.15] text-[#EDEDED] active:scale-90 transition-all duration-75 cursor-pointer"
                          >
                            <FiCheck size={11} strokeWidth={3} />
                          </button>

                          <span className="min-w-0 flex-1 truncate text-xs line-through text-[#71717A] transition-all duration-200">
                            {item.text}
                          </span>

                          <button
                            type="button"
                            onClick={() => handleDeleteTodo(item.id)}
                            title="Eliminar tarea"
                            aria-label={`Eliminar ${item.text}`}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#A1A1AA] opacity-0 group-hover:opacity-100 hover:bg-red-500/15 hover:text-red-400 transition-all cursor-pointer"
                          >
                            <FiTrash2 size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div
              aria-hidden="true"
              className="hidden lg:block pointer-events-none absolute right-0 top-0 bottom-0 w-px bg-white/[0.05]"
            >
              <span
                className="absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                  style={GLOW_DIVIDER_STYLE}
              />
            </div>
          </section>

          {/* C. COLUMNA 2: Agenda y Línea de Tiempo de Hoy al Ras */}
          <section className="relative flex flex-col gap-5 min-w-0 lg:px-8">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium tracking-tight text-[#A1A1AA]">
                Agenda de hoy
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setNewEventTime(formatHour(nextHalfHourMin()));
                    setEventModalOpen(true);
                  }}
                  title="Nuevo evento para hoy"
                  aria-label="Nuevo evento para hoy"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <FiPlus size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => navigate('calendar')}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <span>Calendario</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>
            </div>

            {chronologicalTodayEvents.length === 0 ? (
              <div className="flex flex-col items-start gap-2 py-6">
                <p className="text-xs text-[#71717A]">Día despejado.</p>
                <button
                  type="button"
                  onClick={() => {
                    setNewEventTime(formatHour(nextHalfHourMin()));
                    setEventModalOpen(true);
                  }}
                  className="text-xs font-medium text-[#FFC20D] hover:text-[#E6AD05] transition-colors cursor-pointer"
                >
                  + Agendar bloque
                </button>
              </div>
            ) : (
              (() => {
                const nowIndicator = (
                  <div
                    className="relative flex items-center gap-2 py-1"
                    aria-label={`Ahora ${formatHour(nowMin)}`}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -left-[13px] top-1/2 -translate-y-1/2 h-14 w-[2px] bg-gradient-to-b from-transparent via-[#FFC20D]/80 to-transparent"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute -left-[16px] top-1/2 -translate-y-1/2 h-2 w-2 rounded-full bg-[#FFC20D] shadow-[0_0_8px_#FFC20D,0_0_14px_rgba(255,194,13,0.6)]"
                    />
                    <span className="shrink-0 font-mono text-[11px] font-semibold tracking-tighter tabular-nums text-[#FFC20D]">
                      <DimColon text={formatHour(nowMin)} />
                    </span>
                    <span className="h-px flex-1 bg-gradient-to-r from-[#FFC20D]/60 via-[#FFC20D]/25 to-transparent" />
                    <span className="shrink-0 text-[10px] font-medium text-[#FFC20D]/90">
                      Ahora
                    </span>
                  </div>
                );

                const pastEventsCount = chronologicalTodayEvents.filter(
                  (ev) => ev.completed || ev.startMin + ev.durationMin <= nowMin,
                ).length;

                return (
                  <div className="relative pl-5 space-y-3">
                    {/* Línea guía vertical continua de 2px */}
                    <div
                      className="pointer-events-none absolute left-[7px] top-2 bottom-2 w-[2px] bg-white/[0.06]"
                      aria-hidden="true"
                    />

                    {pastEventsCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowPastEvents((v) => !v)}
                        aria-expanded={showPastEvents}
                        className="inline-flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] font-medium text-[#71717A] hover:text-[#A1A1AA] transition-colors cursor-pointer"
                      >
                        {showPastEvents ? (
                          <FiChevronDown size={12} />
                        ) : (
                          <FiChevronRight size={12} />
                        )}
                        <span>
                          {pastEventsCount}{' '}
                          {pastEventsCount === 1
                            ? 'evento transcurrido'
                            : 'eventos transcurridos'}
                        </span>
                      </button>
                    )}

                    {chronologicalTodayEvents.map((ev, idx) => {
                      const tag = ev.tagId ? tagMap.get(ev.tagId) : undefined;
                      const accentColor = tagColorHex(tag?.color);
                      const endMin = Math.min(1440, ev.startMin + ev.durationMin);
                      const isRunningNow =
                        !ev.completed && ev.startMin <= nowMin && ev.startMin + ev.durationMin > nowMin;
                      const isDoneOrPast = ev.completed || ev.startMin + ev.durationMin <= nowMin;
                      if (isDoneOrPast && !showPastEvents) {
                        return idx === insertNowAtIndex ? (
                          <Fragment key={ev.id}>{nowIndicator}</Fragment>
                        ) : null;
                      }
                      const isFeatured =
                        isRunningNow || (!hasRunningEvent && featuredEvent?.event.id === ev.id);
                      const statusText = isRunningNow
                        ? 'En curso'
                        : isFeatured && featuredEvent
                          ? featuredEvent.statusLabel
                          : null;
                      const urgBadge =
                        ev.urgency === 1
                          ? { label: '!', color: 'text-[#D4D4D8]', bg: 'bg-[#D4D4D8]/[0.04]' }
                          : ev.urgency === 2
                            ? { label: '!!', color: 'text-p2/60', bg: 'bg-p2/[0.05]' }
                            : ev.urgency === 3
                              ? { label: '!!!', color: 'text-p2', bg: 'bg-p2/[0.10]' }
                              : null;

                      return (
                        <Fragment key={ev.id}>
                          {idx === insertNowAtIndex && nowIndicator}
                          <div className="relative">
                            {isRunningNow && (
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute -left-[13px] top-[17px] -translate-y-1/2 h-14 w-[2px] bg-gradient-to-b from-transparent via-[#FFC20D]/80 to-transparent"
                              />
                            )}
                            {/* Punto conector sobre la línea guía */}
                            <span
                              aria-hidden="true"
                              className={`absolute -left-[17px] top-3 h-2.5 w-2.5 rounded-full ${
                                isRunningNow
                                  ? 'bg-[#FFC20D] shadow-[0_0_8px_#FFC20D,0_0_16px_rgba(255,194,13,0.55)]'
                                  : isDoneOrPast
                                    ? 'bg-[#3F3F46] opacity-50'
                                    : ''
                              }`}
                              style={
                                isRunningNow || isDoneOrPast
                                  ? undefined
                                  : { backgroundColor: accentColor ?? '#3F3F46' }
                              }
                            />

                            <div
                              className={`rounded-lg px-3 py-2 transition-all ${
                                isFeatured
                                  ? 'bg-white/[0.03] border border-white/[0.06]'
                                  : `${urgBadge && !isDoneOrPast ? urgBadge.bg : ''} hover:bg-white/[0.03]`
                              } ${
                                !isRunningNow && isDoneOrPast
                                  ? 'opacity-45 hover:opacity-80 transition-opacity'
                                  : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-mono text-xs text-[#A1A1AA] tracking-tighter tabular-nums">
                                    <DimColon text={formatHour(ev.startMin)} /> –{' '}
                                    <DimColon text={formatHour(endMin)} />
                                  </span>
                                  {statusText && (
                                    <span
                                      className={`text-[10px] font-semibold ${
                                        isRunningNow ? 'text-[#FFC20D]' : 'text-[#A1A1AA]'
                                      }`}
                                    >
                                      {statusText}
                                    </span>
                                  )}
                                </div>

                                {ev.reminderMinBefore !== null &&
                                  ev.reminderMinBefore !== undefined && (
                                    <div className="flex items-center gap-1 shrink-0 text-[10px] text-[#71717A]">
                                      <FiBell size={11} />
                                      <span className="font-mono">
                                        {ev.reminderMinBefore === 0
                                          ? 'Al momento'
                                          : ev.reminderMinBefore === 60
                                            ? '1 h antes'
                                            : `${ev.reminderMinBefore} min antes`}
                                      </span>
                                    </div>
                                  )}
                              </div>

                              <div className="mt-0.5 flex items-center justify-between gap-2 min-w-0">
                                <p
                                  className={`min-w-0 flex-1 truncate text-xs font-medium text-[#EDEDED] ${
                                    ev.completed ? 'line-through text-[#71717A]' : ''
                                  }`}
                                >
                                  {ev.title}
                                </p>
                                {urgBadge && (
                                  <span
                                    className={`inline-flex h-5 shrink-0 items-center justify-center font-mono text-xs font-medium leading-none tracking-tight tabular-nums ${
                                      ev.completed ? 'text-[#71717A]' : urgBadge.color
                                    }`}
                                  >
                                    {urgBadge.label}
                                  </span>
                                )}
                              </div>

                              {tag && (
                                <span
                                  className="mt-1 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: `${accentColor ?? '#868e9a'}20`,
                                    color: accentColor ?? '#868e9a',
                                  }}
                                >
                                  {tag.name}
                                </span>
                              )}
                            </div>
                          </div>
                        </Fragment>
                      );
                    })}

                    {insertNowAtIndex === chronologicalTodayEvents.length && nowIndicator}
                  </div>
                );
              })()
            )}

            <div
              aria-hidden="true"
              className="hidden lg:block pointer-events-none absolute right-0 top-0 bottom-0 w-px bg-white/[0.05]"
            >
              <span
                className="absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                  style={GLOW_DIVIDER_STYLE}
              />
            </div>
          </section>

          {/* D. COLUMNA 3: Hábitos Flotantes y Nota del Día Dinámica */}
          <section className="flex flex-col gap-7 min-w-0 lg:pl-8">
            {/* Bloque Hábitos */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-medium tracking-tight text-[#A1A1AA]">
                  Hábitos de hoy
                </h2>
                <button
                  type="button"
                  onClick={() => navigate('habits')}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <span>Hábitos</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                {todaysHabits.length === 0 ? (
                  <div className="flex flex-col items-start gap-2 py-4">
                    <p className="text-xs text-[#71717A]">Sin hábitos programados para hoy.</p>
                    <button
                      type="button"
                      onClick={() => navigate('habits')}
                      className="text-xs font-medium text-[#FFC20D] hover:text-[#E6AD05] transition-colors cursor-pointer"
                    >
                      Configurar hábitos
                    </button>
                  </div>
                ) : (
                  todaysHabits.map((habit) => {
                    const completed = isHabitCompletedOnDate(habit, todayStr);
                    const { streak } = computeHabitStreak(habit, today);
                    const currentVal = habit.completions?.[todayStr] ?? 0;
                    const targetVal = habit.targetValue ?? 1;

                    return (
                      <div
                        key={habit.id}
                        className="relative flex items-center justify-between gap-2.5 rounded-lg bg-transparent hover:bg-white/[0.035] px-2.5 py-2 transition-colors"
                      >
                        <span aria-hidden="true" className="hover-glow-border" />
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {habit.mode === 'quantitative' ? (
                            currentVal >= targetVal ? (
                              <button
                                type="button"
                                onClick={() => handleLogHabitValue(habit.id, 0)}
                                title="Reiniciar progreso de hoy"
                                aria-label={`Desmarcar ${habit.name}`}
                                aria-pressed={true}
                                className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-transparent bg-white/[0.15] text-[#EDEDED] active:scale-90 transition-all duration-75 cursor-pointer"
                              >
                                <FiCheck size={11} strokeWidth={3} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleLogHabitValue(habit.id, currentVal + 1)}
                                title="Sumar 1"
                                aria-label={`Sumar 1 a ${habit.name}`}
                                className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-white/[0.05] text-[9px] font-bold leading-none text-[#EDEDED] hover:bg-[#FFC20D]/20 hover:text-[#FFC20D] active:scale-90 transition-all duration-75 cursor-pointer"
                              >
                                +1
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleHabitToday(habit.id)}
                              aria-label={`Completar ${habit.name}`}
                              aria-pressed={completed}
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-75 cursor-pointer ${
                                completed
                                  ? 'border-transparent bg-white/[0.15] text-[#EDEDED]'
                                  : 'border-[#3F3F46] bg-transparent hover:border-[#A1A1AA]'
                              }`}
                            >
                              {completed && <FiCheck size={11} strokeWidth={3} />}
                            </button>
                          )}

                          <div className="flex items-baseline gap-2 min-w-0 flex-1">
                            <p
                              className={`truncate text-xs font-medium transition-all duration-200 ${
                                completed ? 'line-through text-[#71717A]' : 'text-[#EDEDED]'
                              }`}
                            >
                              {habit.name}
                            </p>
                            {habit.mode === 'quantitative' && (
                              <span className="shrink-0 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                                {currentVal} / {targetVal}
                                {habit.unit ? ` ${habit.unit}` : ''}
                              </span>
                            )}
                          </div>
                        </div>

                        <span
                          className={`inline-flex shrink-0 items-center gap-1 font-mono font-bold text-sm tracking-tight tabular-nums ${
                            streak > 0 ? 'text-[#FFC20D]' : 'text-[#71717A]'
                          }`}
                        >
                          <LuFlame size={13} />
                          {streak}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Bloque Nota del Día con Auto-Expansión Dinámica */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-xs font-medium tracking-tight text-[#A1A1AA] shrink-0">
                    Nota del día
                  </h2>
                  <span className="truncate font-mono text-[11px] font-normal text-[#71717A]">
                    ({todayStr}.md)
                  </span>
                  {noteSaveStatus === 'saving' && (
                    <span className="text-[10px] text-[#A1A1AA]">Guardando...</span>
                  )}
                  {noteSaveStatus === 'saved' && (
                    <span className="text-[10px] text-[#71717A]">Guardado</span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => navigate('notes')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <span>Notas</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>

              <textarea
                ref={dailyNoteTextareaRef}
                value={dailyNoteContent}
                onChange={(e) => {
                  handleDailyNoteChange(e.target.value);
                  autoResizeNote();
                }}
                placeholder="Anota ideas rápidas, pendientes o pensamientos de hoy..."
                aria-label="Nota del día"
                className="bg-transparent border-l-2 border-[#2E2E33] focus:border-[#FFC20D] pl-3.5 pr-1 py-1 text-xs leading-relaxed text-[#EDEDED] placeholder-[#71717A] outline-none resize-none overflow-hidden min-h-[140px] w-full transition-colors select-text"
              />
            </div>
          </section>
        </div>
      )}

      {/* Modal Rápido de Nuevo Evento para Hoy */}
      {eventModalOpen && (
        <div
          className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/65 px-4 backdrop-blur-sm"
          onClick={() => setEventModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Nuevo evento para hoy"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-[#2E2E33] bg-[#1A1A1D] shadow-[0_20px_60px_rgba(0,0,0,0.75)]"
          >
            <div className="flex items-center justify-between border-b border-[#2E2E33] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <FiCalendar size={15} className="text-[#FFC20D]" />
                <h3 className="text-sm font-semibold text-[#EDEDED]">
                  Nuevo evento para hoy ({todayStr})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEventModalOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
                aria-label="Cerrar modal"
              >
                <FiX size={15} />
              </button>
            </div>

            <form onSubmit={handleCreateQuickEvent} className="flex flex-col gap-3.5 p-5">
              <div>
                <label
                  htmlFor="quick-event-title"
                  className="mb-1 block text-xs font-medium text-[#A1A1AA]"
                >
                  Título
                </label>
                <input
                  id="quick-event-title"
                  ref={eventTitleInputRef}
                  type="text"
                  value={newEventTitle}
                  onChange={(e) => setNewEventTitle(e.target.value)}
                  placeholder="Ej. Revisión de sprint, Deep work..."
                  className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-2 text-xs text-[#EDEDED] placeholder-[#A1A1AA]/45 outline-none focus:border-[#FFC20D]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="quick-event-time"
                    className="mb-1 block text-xs font-medium text-[#A1A1AA]"
                  >
                    Hora inicio
                  </label>
                  <input
                    id="quick-event-time"
                    type="time"
                    value={newEventTime}
                    onChange={(e) => setNewEventTime(e.target.value)}
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-1.5 text-xs text-[#EDEDED] outline-none focus:border-[#FFC20D]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="quick-event-duration"
                    className="mb-1 block text-xs font-medium text-[#A1A1AA]"
                  >
                    Duración
                  </label>
                  <input
                    id="quick-event-duration"
                    type="time"
                    value={minutesToDurationInput(newEventDuration)}
                    onChange={(e) =>
                      setNewEventDuration(parseDurationInput(e.target.value, DEFAULT_DURATION_MIN))
                    }
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-1.5 text-xs text-[#EDEDED] [color-scheme:dark] outline-none focus:border-[#FFC20D]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="quick-event-tag"
                    className="mb-1 block text-xs font-medium text-[#A1A1AA]"
                  >
                    Etiqueta
                  </label>
                  <select
                    id="quick-event-tag"
                    value={newEventTagId}
                    onChange={(e) => setNewEventTagId(e.target.value)}
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-1.5 text-xs text-[#EDEDED] outline-none focus:border-[#FFC20D]"
                  >
                    <option value="">Sin etiqueta</option>
                    {tags.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="quick-event-reminder"
                    className="mb-1 block text-xs font-medium text-[#A1A1AA]"
                  >
                    Recordatorio
                  </label>
                  <select
                    id="quick-event-reminder"
                    value={newEventReminder === null ? '' : String(newEventReminder)}
                    onChange={(e) =>
                      setNewEventReminder(e.target.value === '' ? null : Number(e.target.value))
                    }
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-1.5 text-xs text-[#EDEDED] outline-none focus:border-[#FFC20D]"
                  >
                    <option value="">Sin recordatorio</option>
                    {REMINDER_PRESETS.map((min) => (
                      <option key={min} value={min}>
                        {min === 0 ? 'Al momento' : `${min} min antes`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-1 flex items-center justify-end gap-2 border-t border-[#2E2E33] pt-3.5">
                <button
                  type="button"
                  onClick={() => setEventModalOpen(false)}
                  className="rounded-lg border border-[#2E2E33] bg-[#242429] px-4 py-1.5 text-xs font-medium text-[#A1A1AA] hover:text-[#EDEDED] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!newEventTitle.trim() || creatingEvent}
                  className="rounded-lg bg-[#FFC20D] px-4 py-1.5 text-xs font-semibold text-[#111112] hover:bg-[#E6AD05] disabled:opacity-50 cursor-pointer"
                >
                  {creatingEvent ? 'Guardando...' : 'Agendar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import {
  FiArrowUpRight,
  FiBell,
  FiCalendar,
  FiCheck,
  FiCheckCircle,
  FiClock,
  FiLink,
  FiPause,
  FiPlay,
  FiPlus,
  FiRotateCcw,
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
import { dateKey, formatHour, nextHalfHourMin, parseTimeToMin } from '../calendar/date-utils';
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
import { formatStopwatch, normalizeConfig } from '../../widgets/pomodoro/shared';
import {
  getPrimaryPomodoroId,
  registerPomodoroTimer,
  resetPomodoro,
  startFocusSession,
  togglePomodoro,
  unlinkPomodoroTask,
  unregisterPomodoroTimer,
} from '../../widgets/pomodoro/timer';
import {
  estimatedMinutesOf,
  genTodoId,
  type TodoItem,
  type TodoTab,
} from '../../widgets/todo-list/todo-utils';
import type { WidgetData } from '../../widgets/types';
import { widgetBus } from '../../widgets/widget-bus';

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

function formatDurationMinutes(totalMinutes: number): string {
  if (!totalMinutes || totalMinutes <= 0) return '0m';
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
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

export function DashboardView({ onOpenCalendar, onSelectView }: DashboardViewProps) {
  const [widgetsMap, setWidgetsMap] = useState<Record<string, WidgetData>>({});
  const [loadingWidgets, setLoadingWidgets] = useState(true);

  const [todayEvents, setTodayEvents] = useState<CalendarEventDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [focusMinutesToday, setFocusMinutesToday] = useState(0);
  const [nowMin, setNowMin] = useState(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });

  // Quick add task
  const [quickTaskText, setQuickTaskText] = useState('');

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

  const updateTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const habitWidgetIdRef = useRef<string | null>(null);
  const todoWidgetRef = useRef<WidgetData | undefined>(undefined);
  const widgetsMapRef = useRef<Record<string, WidgetData>>({});
  const lastTickMinuteRef = useRef<number>(0);

  const today = useMemo(() => new Date(), []);
  const todayStr = useMemo(() => dateKey(today), [today]);
  const naturalDateLabel = useMemo(() => formatNaturalSpanishDate(today), [today]);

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
      setFocusMinutesToday(todayEntry?.minutes ?? stats.summary.totalFocusMinutes ?? 0);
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

  // Actualizar minutos de foco en vivo con ticks y bloques completados
  useEffect(() => {
    const offTick = widgetBus.on('timer:tick', ({ elapsed }) => {
      const currentBucket = Math.floor(elapsed / 60);
      if (currentBucket > lastTickMinuteRef.current && elapsed > 0) {
        lastTickMinuteRef.current = currentBucket;
        setFocusMinutesToday((prev) => prev + 1);
      } else if (elapsed === 0) {
        lastTickMinuteRef.current = 0;
      }
    });
    const offComplete = widgetBus.on('timer:complete', () => {
      lastTickMinuteRef.current = 0;
      void loadTodayFocus();
    });
    return () => {
      offTick();
      offComplete();
    };
  }, [loadTodayFocus]);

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

  // Escuchar toggle global desde CommandPalette
  useEffect(() => {
    const off = widgetBus.on('pomodoro:toggle', () => {
      const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
      if (targetId) togglePomodoro(targetId);
    });
    return () => off();
  }, [pomodoroWidgetId]);

  // Escuchar task:select desde otros módulos
  useEffect(() => {
    const off = widgetBus.on('task:select', (data) => {
      const targetId = data.targetWidgetId ?? pomodoroWidgetId ?? getPrimaryPomodoroId();
      if (!targetId) return;
      startFocusSession(targetId, {
        taskId: data.taskId,
        taskName: data.taskName,
        workMinutes: data.estimatedMinutes,
      });
    });
    return () => off();
  }, [pomodoroWidgetId]);

  // Refrescar widgets desde Papelera
  useEffect(() => {
    let cancelled = false;
    const off = widgetBus.on('trash:restored', (data) => {
      if (
        data.type !== 'todo_task' &&
        data.type !== 'todo_tab' &&
        data.type !== 'pomodoro_tab'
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
      } else {
        nextConfig = {
          ...current.config,
          items: [...extracted.items, newItem],
        };
      }
      handleConfigChange(current.id, 'todo-list', nextConfig);
    });

    return () => {
      offTabsSync();
      offQuickAdd();
    };
  }, [handleConfigChange]);

  // Datos derivados de Tareas de Hoy
  const todoWidget = widgetsMap['todo-list'];
  const todoData = useMemo(() => extractActiveTodoTab(todoWidget?.config), [todoWidget?.config]);
  const todoCompletedCount = useMemo(
    () => todoData.items.filter((i) => i.completed).length,
    [todoData.items],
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
    };
    commitTodoItems([...todoData.items, newItem]);
    setQuickTaskText('');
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

  return (
    <div className="h-full w-full bg-[#111112] text-[#EDEDED] pl-4 pr-8 py-6 flex flex-col overflow-hidden select-none font-sans">
      {/* Cabecera Superior: Status Bar del Día (Flush sobre #111112) */}
      <header className="mb-5 pb-4 border-b border-white/[0.04] flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex flex-wrap items-baseline gap-6 min-w-0">
          <h1 className="text-lg font-semibold tracking-tight text-[#F4F4F5]">
            {naturalDateLabel}
          </h1>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            {/* Indicador 1: Foco acumulado hoy */}
            <div className="flex items-center gap-1.5">
              <FiClock size={13} className="text-[#FFC20D] shrink-0" />
              <span className="font-normal text-[#A1A1AA]">Foco hoy</span>
              <span className="font-mono font-semibold text-[#EDEDED] tracking-tighter tabular-nums">
                {formatDurationMinutes(focusMinutesToday)}
              </span>
            </div>

            <span className="h-3 w-px bg-white/[0.08]" aria-hidden="true" />

            {/* Indicador 2: Tareas de hoy */}
            <div className="flex items-center gap-1.5">
              <FiCheckCircle size={13} className="text-emerald-400 shrink-0" />
              <span className="font-mono font-semibold text-[#EDEDED] tracking-tighter tabular-nums">
                {todoCompletedCount} / {todoData.items.length}
              </span>
              <span className="font-normal text-[#A1A1AA]">tareas</span>
            </div>

            <span className="h-3 w-px bg-white/[0.08]" aria-hidden="true" />

            {/* Indicador 3: Hábitos de hoy */}
            <div className="flex items-center gap-1.5">
              <LuFlame size={13} className="text-[#FFC20D] shrink-0" />
              <span className="font-mono font-semibold text-[#EDEDED] tracking-tighter tabular-nums">
                {habitsSummary.completedToday} / {habitsSummary.scheduledToday}
              </span>
              <span className="font-normal text-[#A1A1AA]">hábitos</span>
            </div>
          </div>
        </div>
      </header>

      {/* Cuerpo Central de 3 Columnas (Un solo nivel de caja: la columna) */}
      {loadingWidgets ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#FFC20D]/20 border-t-[#FFC20D]" />
        </div>
      ) : (
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-3 gap-6 overflow-y-auto lg:overflow-hidden">
          {/* COLUMNA 1: Foco y Tareas de Hoy */}
          <section className="bg-[#1A1A1D] rounded-xl border border-[#2E2E33] border-t-white/[0.09] shadow-[0_4px_20px_rgba(0,0,0,0.45)] p-5 flex flex-col h-full min-h-0">
            <div className="mb-4 flex items-center justify-between gap-2 shrink-0">
              <h2 className="text-sm font-medium tracking-tight text-[#EDEDED]">Tareas y Foco de Hoy</h2>
              <div className="flex items-center gap-1.5 min-w-0">
                {todoData.hasTabs && todoData.tabs.length > 0 && (
                  <select
                    value={todoData.activeTabId}
                    onChange={(e) => handleSelectTodoTab(e.target.value)}
                    aria-label="Seleccionar lista de tareas"
                    className="max-w-[140px] truncate rounded-md bg-white/[0.04] hover:bg-white/[0.07] px-2 py-1 text-[11px] font-medium text-[#EDEDED] [color-scheme:dark] outline-none transition-colors cursor-pointer"
                  >
                    {todoData.tabs.map((tab) => (
                      <option key={tab.id} value={tab.id} className="bg-[#1A1A1D] text-[#EDEDED]">
                        {tab.name}
                      </option>
                    ))}
                  </select>
                )}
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

            {/* Temporizador Compacto (flota sobre #1A1A1D, sin caja anidada) */}
            <div className="mb-3 pb-4 border-b border-white/[0.05] shrink-0">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 mb-1.5">
                    <span
                      className={`text-[11px] font-medium ${
                        timerCfg.phase === 'break' ? 'text-emerald-400' : 'text-[#FFC20D]'
                      }`}
                    >
                      {timerCfg.phase === 'break' ? 'Descanso' : 'Enfoque'}
                    </span>
                    {timerCfg.state === 'running' && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[#FFC20D] animate-pulse" />
                    )}
                  </div>
                  <div className="font-mono text-3xl font-semibold tracking-tighter text-[#EDEDED] tabular-nums leading-none">
                    <DimColon text={timerDisplay} />
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                      if (targetId) togglePomodoro(targetId);
                    }}
                    title={timerCfg.state === 'running' ? 'Pausar' : 'Iniciar'}
                    aria-label={timerCfg.state === 'running' ? 'Pausar' : 'Iniciar'}
                    className={`flex h-9 w-9 items-center justify-center rounded-lg bg-[#FFC20D] text-[#111112] hover:bg-[#E6AD05] active:scale-[0.96] transition-all duration-100 cursor-pointer ${
                      timerCfg.state === 'running' ? 'shadow-[0_0_20px_rgba(255,194,13,0.2)]' : ''
                    }`}
                  >
                    {timerCfg.state === 'running' ? (
                      <FiPause size={15} />
                    ) : (
                      <FiPlay size={15} className="translate-x-[1px]" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                      if (targetId) resetPomodoro(targetId);
                    }}
                    title="Reiniciar"
                    aria-label="Reiniciar"
                    className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.04] text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#EDEDED] transition-colors cursor-pointer"
                  >
                    <FiRotateCcw size={14} />
                  </button>
                </div>
              </div>

              {timerCfg.linkedTaskName && (
                <div className="mt-3 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <FiLink size={12} className="text-[#FFC20D] shrink-0" />
                    <span className="truncate font-medium text-[#EDEDED]">
                      {timerCfg.linkedTaskName}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = pomodoroWidgetId ?? getPrimaryPomodoroId();
                      if (targetId) unlinkPomodoroTask(targetId);
                    }}
                    title="Desvincular tarea"
                    aria-label="Desvincular tarea"
                    className="text-[#A1A1AA] hover:text-[#EDEDED] shrink-0 cursor-pointer"
                  >
                    <FiX size={12} />
                  </button>
                </div>
              )}
            </div>

            {/* Lista de Tareas de Hoy */}
            <div className="flex-1 min-h-0 overflow-y-auto pr-1 divide-y divide-white/[0.03]">
              {todoData.items.length === 0 ? (
                <div className="flex h-full min-h-[120px] items-center justify-center text-xs text-[#A1A1AA]">
                  Sin tareas en la lista activa
                </div>
              ) : (
                todoData.items.map((item) => (
                  <div
                    key={item.id}
                    className="group flex items-center gap-2.5 rounded-md px-2 py-2.5 hover:bg-white/[0.03] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleTodo(item.id)}
                      aria-label={`Marcar "${item.text}"`}
                      aria-pressed={item.completed}
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-75 cursor-pointer ${
                        item.completed
                          ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
                          : 'border-[#3B3B42] bg-transparent hover:border-[#A1A1AA]'
                      }`}
                    >
                      {item.completed && <FiCheck size={11} strokeWidth={3} />}
                    </button>

                    <span
                      className={`min-w-0 flex-1 truncate text-xs transition-all duration-200 ${
                        item.completed ? 'line-through text-[#71717A]' : 'text-[#EDEDED]'
                      }`}
                    >
                      {item.text}
                    </span>

                    <div className="flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {!item.completed && (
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
                        className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer"
                      >
                        <FiTrash2 size={11} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Input rápido flush al pie de la lista */}
            <form
              onSubmit={handleQuickAddTask}
              className="mt-2 pt-2.5 border-t border-white/[0.05] flex items-center gap-2 shrink-0"
            >
              <FiPlus size={14} className="text-[#A1A1AA]/60 shrink-0" />
              <input
                type="text"
                value={quickTaskText}
                onChange={(e) => setQuickTaskText(e.target.value)}
                placeholder="Añadir tarea para hoy (Enter)..."
                aria-label="Añadir tarea para hoy"
                className="w-full bg-transparent py-1 text-xs text-[#EDEDED] placeholder-[#A1A1AA]/45 outline-none focus:placeholder-[#A1A1AA]/70 transition-colors"
              />
            </form>
          </section>

          {/* COLUMNA 2: Agenda y Línea de Tiempo de Hoy */}
          <section className="bg-[#1A1A1D] rounded-xl border border-[#2E2E33] border-t-white/[0.09] shadow-[0_4px_20px_rgba(0,0,0,0.45)] p-5 flex flex-col h-full min-h-0">
            <div className="mb-4 flex items-center justify-between gap-2 shrink-0">
              <h2 className="text-sm font-medium tracking-tight text-[#EDEDED]">Agenda de Hoy</h2>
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
                  <span>Ver Calendario Completo</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>
            </div>

            {/* Destacado de Próximo Evento (flota con acento lateral, sin caja cerrada) */}
            <div className="mb-3 pb-4 border-b border-white/[0.05] shrink-0">
              {featuredEvent ? (
                (() => {
                  const tag = featuredEvent.event.tagId
                    ? tagMap.get(featuredEvent.event.tagId)
                    : undefined;
                  const accentColor = tagColorHex(tag?.color) ?? '#FFC20D';
                  const endMin = Math.min(
                    1440,
                    featuredEvent.event.startMin + featuredEvent.event.durationMin,
                  );

                  return (
                    <div
                      className="pl-3.5 py-1 border-l-2"
                      style={{ borderLeftColor: accentColor }}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className={`text-[11px] font-semibold ${
                            featuredEvent.isRunning ? 'text-[#FFC20D]' : 'text-[#A1A1AA]'
                          }`}
                        >
                          {featuredEvent.statusLabel}
                        </span>
                        <span className="font-mono text-xs text-[#A1A1AA] tracking-tight tabular-nums">
                          <DimColon text={formatHour(featuredEvent.event.startMin)} /> – <DimColon text={formatHour(endMin)} />
                        </span>
                      </div>
                      <p className="truncate text-sm font-semibold text-[#EDEDED]">
                        {featuredEvent.event.title}
                      </p>
                      {tag && (
                        <span
                          className="mt-1.5 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: `${accentColor}20`,
                            color: accentColor,
                          }}
                        >
                          {tag.name}
                        </span>
                      )}
                    </div>
                  );
                })()
              ) : (
                <div className="py-3 text-xs text-[#A1A1AA]">
                  {todayEvents.length === 0
                    ? 'Sin eventos programados para hoy'
                    : 'Todos los eventos de hoy han finalizado'}
                </div>
              )}
            </div>

            {/* Línea de tiempo cronológica vertical (siguientes eventos sin duplicar el de turno) */}
            <div className="flex-1 min-h-0 overflow-y-auto pr-1 divide-y divide-white/[0.03]">
              {todayEvents
                .filter((ev) => ev.id !== featuredEvent?.event.id)
                .map((ev) => {
                  const tag = ev.tagId ? tagMap.get(ev.tagId) : undefined;
                  const accentColor = tagColorHex(tag?.color) ?? '#868e9a';
                  const endMin = Math.min(1440, ev.startMin + ev.durationMin);
                  const isPast = ev.startMin + ev.durationMin <= nowMin;

                  return (
                    <div
                      key={ev.id}
                      className={`flex items-stretch gap-3 rounded-md px-2 py-2.5 hover:bg-white/[0.03] transition-colors ${
                        ev.completed || isPast ? 'opacity-55' : ''
                      }`}
                    >
                      <div
                        className="w-0.5 shrink-0 rounded-full"
                        style={{ backgroundColor: accentColor }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs text-[#A1A1AA] tracking-tight tabular-nums">
                            <DimColon text={formatHour(ev.startMin)} /> - <DimColon text={formatHour(endMin)} />
                          </span>
                          {ev.reminderMinBefore !== null &&
                            ev.reminderMinBefore !== undefined && (
                              <div className="flex items-center gap-1.5 shrink-0 text-[10px] text-[#A1A1AA]">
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
                        <p
                          className={`mt-0.5 truncate text-xs font-medium text-[#EDEDED] ${
                            ev.completed ? 'line-through' : ''
                          }`}
                        >
                          {ev.title}
                        </p>
                        {tag && (
                          <span
                            className="mt-1 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium"
                            style={{
                              backgroundColor: `${accentColor}20`,
                              color: accentColor,
                            }}
                          >
                            {tag.name}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </section>

          {/* COLUMNA 3: Hábitos de Hoy + Nota Diaria Rápida */}
          <div className="h-full flex flex-col gap-5 min-h-0">
            {/* Panel Superior: Hábitos de Hoy */}
            <section className="flex-1 min-h-0 bg-[#1A1A1D] rounded-xl border border-[#2E2E33] border-t-white/[0.09] shadow-[0_4px_20px_rgba(0,0,0,0.45)] p-5 flex flex-col">
              <div className="mb-3 flex items-center justify-between gap-2 shrink-0">
                <h2 className="text-sm font-medium tracking-tight text-[#EDEDED]">Hábitos de Hoy</h2>
                <button
                  type="button"
                  onClick={() => navigate('habits')}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <span>Ver Hábitos</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-1 divide-y divide-white/[0.03]">
                {todaysHabits.length === 0 ? (
                  <div className="flex h-full min-h-[80px] items-center justify-center text-xs text-[#A1A1AA]">
                    Sin hábitos programados para hoy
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
                        className="flex items-center justify-between gap-2.5 rounded-md px-2 py-2.5 hover:bg-white/[0.03] transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {habit.mode === 'quantitative' ? (
                            <button
                              type="button"
                              onClick={() => handleLogHabitValue(habit.id, currentVal + 1)}
                              title="Sumar 1"
                              aria-label={`Sumar 1 a ${habit.name}`}
                              className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#FFC20D]/15 text-[10px] font-bold leading-none text-[#FFC20D] hover:bg-[#FFC20D]/25 transition-colors cursor-pointer"
                            >
                              +1
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleHabitToday(habit.id)}
                              aria-label={`Completar ${habit.name}`}
                              aria-pressed={completed}
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border active:scale-90 transition-all duration-75 cursor-pointer ${
                                completed
                                  ? 'border-[#FFC20D] bg-[#FFC20D] text-[#111112]'
                                  : 'border-[#3B3B42] bg-transparent hover:border-[#A1A1AA]'
                              }`}
                            >
                              {completed && <FiCheck size={12} strokeWidth={3} />}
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
                              <span className="shrink-0 text-[11px] text-[#A1A1AA] tabular-nums">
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
                          <LuFlame size={13} className="text-[#FFC20D]" />
                          {streak}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* Panel Inferior: Nota Diaria Rápida (Flush sobre #1A1A1D) */}
            <section className="flex-1 min-h-0 bg-[#1A1A1D] rounded-xl border border-[#2E2E33] border-t-white/[0.09] shadow-[0_4px_20px_rgba(0,0,0,0.45)] p-5 flex flex-col">
              <div className="mb-3 pb-2.5 border-b border-white/[0.04] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-sm font-medium tracking-tight text-[#EDEDED] shrink-0">Nota de Hoy</h2>
                  <span className="truncate font-mono text-[11px] font-normal text-[#71717A]">
                    {todayStr}.md
                  </span>
                  {noteSaveStatus === 'saving' && (
                    <span className="text-[10px] text-[#FFC20D]">Guardando...</span>
                  )}
                  {noteSaveStatus === 'saved' && (
                    <span className="text-[10px] text-emerald-400">Guardado</span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => navigate('notes')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#FFC20D] transition-colors cursor-pointer"
                >
                  <span>Abrir Notas</span>
                  <FiArrowUpRight size={12} />
                </button>
              </div>

              <textarea
                value={dailyNoteContent}
                onChange={(e) => handleDailyNoteChange(e.target.value)}
                placeholder="Anota ideas rápidas, pendientes o pensamientos de hoy..."
                aria-label="Nota diaria rápida"
                className="flex-1 min-h-0 w-full resize-none bg-transparent p-0 text-xs leading-relaxed text-[#EDEDED] placeholder-[#A1A1AA]/45 outline-none select-text"
              />
            </section>
          </div>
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
                  <select
                    id="quick-event-duration"
                    value={newEventDuration}
                    onChange={(e) => setNewEventDuration(Number(e.target.value))}
                    className="w-full rounded-lg border border-[#2E2E33] bg-[#111112] px-3 py-1.5 text-xs text-[#EDEDED] outline-none focus:border-[#FFC20D]"
                  >
                    {[15, 30, 45, 60, 90, 120].map((m) => (
                      <option key={m} value={m}>
                        {m} min
                      </option>
                    ))}
                  </select>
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

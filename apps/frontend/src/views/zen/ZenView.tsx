import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  FiCheck,
  FiCheckSquare,
  FiChevronDown,
  FiChevronRight,
  FiEdit2,
  FiFileText,
  FiPlus,
  FiSkipForward,
  FiTrash2,
  FiVolume2,
  FiVolumeX,
  FiX,
} from 'react-icons/fi';
import { HugeiconsIcon } from '@hugeicons/react';
import { Yoga02Icon } from '@hugeicons/core-free-icons';
import type { NoteFileDto } from '@widget-master/shared';
import * as widgetsApi from '../../api/widgets';
import {
  fetchNotes,
  fetchNoteContent,
  createNote,
  updateNote,
} from '../../api/notes';
import { PrecisionTimerDial } from '../../components/PrecisionTimerDial';
import { RollingNumber } from '../../components/RollingNumber';
import { RichMarkdownEditor } from '../../components/notes/RichMarkdownEditor';
import { getLiveConfig, subscribeLiveConfig } from '../../widgets/live-config';
import {
  TECHNIQUES,
  TECHNIQUE_KEYS,
  formatStopwatch,
  normalizeConfig,
  type Technique,
} from '../../widgets/pomodoro/shared';
import {
  getPrimaryPomodoroId,
  resetPomodoro,
  selectPomodoroTechnique,
  skipPomodoroPhase,
  togglePomodoro,
  unlinkPomodoroTask,
} from '../../widgets/pomodoro/timer';
import {
  estimatedMinutesOf,
  quickAddTodoFallback,
  removeTodoFromWidget,
  type TodoItem,
  type TodoTab,
} from '../../widgets/todo-list/todo-utils';
import { widgetBus } from '../../widgets/widget-bus';
import { AmbientAudioEngine, type AmbientNoiseType } from './ambient-audio';

const AMBIENT_STORAGE_KEY = 'dashlet-zen-ambient';

const AMBIENT_OPTIONS: ReadonlyArray<{ value: AmbientNoiseType; label: string }> = [
  { value: 'none', label: 'Sin ruido' },
  { value: 'brown', label: 'Marrón' },
  { value: 'pink', label: 'Rosa' },
  { value: 'white', label: 'Blanco' },
  { value: 'campfire', label: 'Fogata' },
  { value: 'rain', label: 'Lluvia' },
];

function readStoredAmbientPrefs(): { type: AmbientNoiseType; volume: number } {
  try {
    const raw = window.localStorage.getItem(AMBIENT_STORAGE_KEY);
    if (!raw) return { type: 'none', volume: 40 };
    const parsed = JSON.parse(raw) as { type?: unknown; volume?: unknown };
    const validType = AMBIENT_OPTIONS.some((o) => o.value === parsed.type)
      ? (parsed.type as AmbientNoiseType)
      : 'none';
    const validVolume =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.max(0, Math.min(100, Math.round(parsed.volume)))
        : 40;
    return { type: validType, volume: validVolume };
  } catch {
    return { type: 'none', volume: 40 };
  }
}

function formatMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const GLOW_DIVIDER_STYLE: CSSProperties = {
  opacity: 'var(--glow-opacity, 0)',
  backgroundImage:
    'radial-gradient(180px circle at var(--mx, -999px) var(--my, -999px), rgba(255, 194, 13, 0.85), transparent 70%)',
  filter: 'drop-shadow(0 0 3px rgba(255, 194, 13, 0.45))',
};

function extractTabsFromConfig(config: Record<string, unknown>): {
  tabs: TodoTab[];
  activeTabId: string;
} {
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
    return { tabs, activeTabId };
  }

  const fallbackItems = Array.isArray(config.items) ? (config.items as TodoItem[]) : [];
  return {
    tabs: [{ id: 'default', name: 'General', items: fallbackItems }],
    activeTabId: 'default',
  };
}

export function ZenView() {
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

  const [pomoWidgetId, setPomoWidgetId] = useState<string | null>(() => getPrimaryPomodoroId());

  const [todoTabs, setTodoTabs] = useState<TodoTab[]>([]);
  const [selectedTabId, setSelectedTabId] = useState<string>('');
  const [quickTaskText, setQuickTaskText] = useState('');
  const [quickTaskUrgency, setQuickTaskUrgency] = useState<0 | 1 | 2 | 3>(0);
  const [linkingOutTaskId, setLinkingOutTaskId] = useState<string | null>(null);
  const linkingOutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [enteringTaskId, setEnteringTaskId] = useState<string | null>(null);
  const enteringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showCompletedTodos, setShowCompletedTodos] = useState(false);
  const [todoTabMenuOpen, setTodoTabMenuOpen] = useState(false);
  const todoTabMenuRef = useRef<HTMLDivElement>(null);

  // Estado espejo vía widgetBus por si aún no existe config vivo registrado
  const [busLinkedTask, setBusLinkedTask] = useState<{ id: string; name: string } | null>(null);
  const [busTickInfo, setBusTickInfo] = useState<{ remaining?: number; elapsed?: number } | null>(
    null,
  );

  // Suscripción al estado vivo del Pomodoro
  const liveRawConfig = useSyncExternalStore(
    subscribeLiveConfig,
    useCallback(() => (pomoWidgetId ? getLiveConfig(pomoWidgetId) : null), [pomoWidgetId]),
  );

  const timerCfg = useMemo(() => normalizeConfig(liveRawConfig ?? {}), [liveRawConfig]);
  const linkedTaskId = timerCfg.linkedTaskId ?? busLinkedTask?.id;

  const techniqueRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicatorStyle, setIndicatorStyle] = useState<{ left: number; width: number; opacity: number }>({ left: 0, width: 0, opacity: 0 });

  const panelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [panelIndicatorStyle, setPanelIndicatorStyle] = useState<{ left: number; width: number; opacity: number }>({ left: 0, width: 0, opacity: 0 });
  const [panelMode, setPanelMode] = useState<'todo' | 'notes'>('todo');

  useLayoutEffect(() => {
    if (linkedTaskId) {
      setIndicatorStyle((s) => ({ ...s, opacity: 0 }));
      return;
    }
    const btn = techniqueRefs.current[timerCfg.technique];
    if (btn) {
      setIndicatorStyle({
        left: btn.offsetLeft,
        width: btn.offsetWidth,
        opacity: 1,
      });
    }
  }, [timerCfg.technique, linkedTaskId]);

  useLayoutEffect(() => {
    const btn = panelRefs.current[panelMode];
    if (btn) {
      setPanelIndicatorStyle({
        left: btn.offsetLeft,
        width: btn.offsetWidth,
        opacity: 1,
      });
    }
  }, [panelMode]);

  useEffect(() => {
    const handleResize = () => {
      if (!linkedTaskId) {
        const btn = techniqueRefs.current[timerCfg.technique];
        if (btn) {
          setIndicatorStyle({
            left: btn.offsetLeft,
            width: btn.offsetWidth,
            opacity: 1,
          });
        }
      }
      const pBtn = panelRefs.current[panelMode];
      if (pBtn) {
        setPanelIndicatorStyle({
          left: pBtn.offsetLeft,
          width: pBtn.offsetWidth,
          opacity: 1,
        });
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [timerCfg.technique, linkedTaskId, panelMode]);





  // Ruido ambiental offline (Web Audio API)
  const [ambientType, setAmbientType] = useState<AmbientNoiseType>(
    () => readStoredAmbientPrefs().type,
  );
  const [ambientVolume, setAmbientVolume] = useState<number>(
    () => readStoredAmbientPrefs().volume,
  );
  const [ambientMuted, setAmbientMuted] = useState<boolean>(
    () => readStoredAmbientPrefs().type !== 'none',
  );
  const [noiseMenuOpen, setNoiseMenuOpen] = useState(false);
  const noiseMenuRef = useRef<HTMLDivElement>(null);
  const ambientEngineRef = useRef<AmbientAudioEngine | null>(null);

  const getAmbientEngine = useCallback((): AmbientAudioEngine => {
    if (!ambientEngineRef.current) {
      ambientEngineRef.current = new AmbientAudioEngine();
    }
    return ambientEngineRef.current;
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        AMBIENT_STORAGE_KEY,
        JSON.stringify({ type: ambientType, volume: ambientVolume }),
      );
    } catch {
      // Silencioso si localStorage no está disponible
    }
  }, [ambientType, ambientVolume]);

  useEffect(() => {
    return () => {
      ambientEngineRef.current?.dispose();
      ambientEngineRef.current = null;
    };
  }, []);

  // Toggle panel derecho: To-Do vs Notas
  const [notesList, setNotesList] = useState<NoteFileDto[]>([]);
  const [selectedNoteFilename, setSelectedNoteFilename] = useState<string>('');
  const [noteMenuOpen, setNoteMenuOpen] = useState(false);
  const noteMenuRef = useRef<HTMLDivElement>(null);
  const [editingNoteFilename, setEditingNoteFilename] = useState<string | null>(null);
  const [editingNoteTitle, setEditingNoteTitle] = useState('');
  const editingNoteInputRef = useRef<HTMLInputElement>(null);
  const [noteContent, setNoteContent] = useState<string>('');
  const [noteLoading, setNoteLoading] = useState<boolean>(false);
  const [noteSaveStatus, setNoteSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  useEffect(() => {
    if (!todoTabMenuOpen && !noteMenuOpen && !noiseMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (todoTabMenuOpen && !todoTabMenuRef.current?.contains(target)) {
        setTodoTabMenuOpen(false);
      }
      if (noteMenuOpen && !noteMenuRef.current?.contains(target)) {
        setNoteMenuOpen(false);
        setEditingNoteFilename(null);
      }
      if (noiseMenuOpen && !noiseMenuRef.current?.contains(target)) {
        setNoiseMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTodoTabMenuOpen(false);
        setNoteMenuOpen(false);
        setEditingNoteFilename(null);
        setNoiseMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [todoTabMenuOpen, noteMenuOpen, noiseMenuOpen]);

  const noteSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteDirtyRef = useRef<boolean>(false);
  const selectedNoteRef = useRef<string>('');
  const noteContentRef = useRef<string>('');
  selectedNoteRef.current = selectedNoteFilename;
  noteContentRef.current = noteContent;





  // Carga inicial de widgets + descubrimiento del Pomodoro si montó después
  const loadInitialWidgets = useCallback(async () => {
    try {
      const list = await widgetsApi.fetchWidgets();
      const primaryPomo = getPrimaryPomodoroId();
      if (primaryPomo) {
        setPomoWidgetId(primaryPomo);
      } else {
        const pomoWidget = list.find((w) => w.type === 'pomodoro' && !w.deletedAt);
        if (pomoWidget) setPomoWidgetId(pomoWidget.id);
      }

      const todoWidget = list.find((w) => w.type === 'todo-list' && !w.deletedAt);
      if (todoWidget) {
        const extracted = extractTabsFromConfig(todoWidget.config ?? {});
        setTodoTabs(extracted.tabs);
        setSelectedTabId((cur) =>
          cur && extracted.tabs.some((t) => t.id === cur) ? cur : extracted.activeTabId,
        );
      }
    } catch {
      // Silencioso; seguirá sincronizando por widgetBus
    }
  }, []);

  const loadNotesList = useCallback(async (preferredFilename?: string) => {
    try {
      setNoteLoading(true);
      const list = await fetchNotes();
      setNotesList(list);
      const current = selectedNoteRef.current;
      const target =
        preferredFilename && list.some((n) => n.filename === preferredFilename)
          ? preferredFilename
          : current && list.some((n) => n.filename === current)
            ? current
            : list[0]?.filename ?? '';
      if (target) {
        setSelectedNoteFilename(target);
        const note = await fetchNoteContent(target);
        setNoteContent(note.content || '');
        noteDirtyRef.current = false;
        setNoteSaveStatus('idle');
      } else {
        setSelectedNoteFilename('');
        setNoteContent('');
        noteDirtyRef.current = false;
        setNoteSaveStatus('idle');
      }
    } catch {
      // Silencioso; seguirá funcionando To-Do sin bloquear Modo Zen
    } finally {
      setNoteLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialWidgets();
    void loadNotesList();
    const idCheck = window.setTimeout(() => {
      const primary = getPrimaryPomodoroId();
      if (primary) setPomoWidgetId((prev) => prev ?? primary);
    }, 300);
    return () => {
      window.clearTimeout(idCheck);
      if (noteSaveTimerRef.current) clearTimeout(noteSaveTimerRef.current);
    };
  }, [loadInitialWidgets, loadNotesList]);

  // Sincronización en vivo bidireccional vía widgetBus
  useEffect(() => {
    const offTabsSync = widgetBus.on('todo:tabs-sync', (data) => {
      if (data.tabs.length === 0) return;
      const normalizedTabs: TodoTab[] = data.tabs.map((t) => ({
        id: t.id,
        name: t.name,
        items: t.items as TodoItem[],
      }));
      setTodoTabs(normalizedTabs);
      setSelectedTabId((cur) =>
        cur && normalizedTabs.some((t) => t.id === cur) ? cur : data.activeTabId,
      );
    });

    const offTodoSync = widgetBus.on('todo:sync', (data) => {
      setTodoTabs((prev) => {
        if (prev.length > 0) return prev;
        return [
          {
            id: 'default',
            name: 'General',
            items: data.items.map((item) => ({
              id: item.id,
              text: item.text,
              completed: item.completed,
              urgency: item.urgency,
              estimatedTime: item.estimatedTime,
              estimatedTimeUnit: item.estimatedTimeUnit,
            })),
          },
        ];
      });
    });

    const offTaskSelect = widgetBus.on('task:select', (data) => {
      setBusLinkedTask({ id: data.taskId, name: data.taskName });
      const primary = getPrimaryPomodoroId();
      if (primary) setPomoWidgetId((prev) => prev ?? primary);
    });

    const offTaskDeselect = widgetBus.on('task:deselect', () => {
      setBusLinkedTask(null);
    });

    const offTaskDeleted = widgetBus.on('task:deleted', ({ taskId }) => {
      setBusLinkedTask((cur) => (cur?.id === taskId ? null : cur));
    });

    const offTimerStart = widgetBus.on('timer:start', (data) => {
      setBusLinkedTask({ id: data.taskId, name: data.taskName });
    });

    const offTimerPause = widgetBus.on('timer:pause', () => {});

    const offTimerComplete = widgetBus.on('timer:complete', () => {
      setBusTickInfo(null);
    });

    const offTimerTick = widgetBus.on('timer:tick', (data) => {
      setBusTickInfo({ remaining: data.remaining, elapsed: data.elapsed });
    });

    const offTrashRestored = widgetBus.on('trash:restored', (data) => {
      if (data.type === 'todo_task' || data.type === 'todo_tab' || data.type === 'pomodoro_tab') {
        void loadInitialWidgets();
      }
    });

    const offNotesChanged = widgetBus.on('notes:changed', ({ filename }) => {
      void fetchNotes()
        .then((list) => setNotesList(list))
        .catch(() => {});
      if (filename && filename === selectedNoteRef.current && !noteDirtyRef.current) {
        void fetchNoteContent(filename)
          .then((note) => {
            if (!noteDirtyRef.current && selectedNoteRef.current === filename) {
              setNoteContent(note.content || '');
            }
          })
          .catch(() => {});
      }
    });

    return () => {
      offTabsSync();
      offTodoSync();
      offTaskSelect();
      offTaskDeselect();
      offTaskDeleted();
      offTimerStart();
      offTimerPause();
      offTimerComplete();
      offTimerTick();
      offTrashRestored();
      offNotesChanged();
    };
  }, [loadInitialWidgets]);

  const isRunning = timerCfg.state === 'running';
  const isCountup = timerCfg.technique === 'countup';
  const isLongBreak =
    !isCountup &&
    timerCfg.phase === 'break' &&
    timerCfg.cycleCount > 0 &&
    timerCfg.cycleCount % 4 === 0;

  const displaySeconds =
    liveRawConfig !== null
      ? timerCfg.remainingSeconds
      : busTickInfo?.remaining ?? timerCfg.remainingSeconds;
  const displayElapsedMs =
    liveRawConfig !== null
      ? timerCfg.elapsedMs
      : (busTickInfo?.elapsed ?? 0) * 1000;

  const formattedClock = isCountup
    ? formatStopwatch(displayElapsedMs)
    : formatMMSS(displaySeconds);

  const totalPhaseSeconds = isCountup
    ? 0
    : timerCfg.phase === 'break'
      ? (isLongBreak ? timerCfg.longRestMinutes : timerCfg.restMinutes) * 60
      : timerCfg.workMinutes * 60;
  const progressPct =
    totalPhaseSeconds > 0
      ? Math.max(0, Math.min(100, ((totalPhaseSeconds - displaySeconds) / totalPhaseSeconds) * 100))
      : 0;

  const linkedTaskName = timerCfg.linkedTaskName ?? busLinkedTask?.name;

  const resolvePomoId = useCallback((): string | null => {
    const id = pomoWidgetId ?? getPrimaryPomodoroId();
    if (id && !pomoWidgetId) setPomoWidgetId(id);
    return id;
  }, [pomoWidgetId]);

  const handleTogglePlay = useCallback(() => {
    const id = resolvePomoId();
    if (id) {
      togglePomodoro(id);
      return;
    }
    widgetBus.emit('pomodoro:toggle', {});
  }, [resolvePomoId]);

  const handleResetTimer = useCallback(() => {
    const id = resolvePomoId();
    if (id) resetPomodoro(id);
  }, [resolvePomoId]);

  const handleSkipPhase = useCallback(() => {
    const id = resolvePomoId();
    if (id) skipPomodoroPhase(id);
  }, [resolvePomoId]);

  const handleSelectTechnique = useCallback(
    (tech: Technique) => {
      const id = resolvePomoId();
      if (id) selectPomodoroTechnique(id, tech);
    },
    [resolvePomoId],
  );

  const handleUnlinkTask = useCallback(() => {
    const id = resolvePomoId();
    if (linkedTaskId) {
      if (enteringTimerRef.current) clearTimeout(enteringTimerRef.current);
      setEnteringTaskId(linkedTaskId);
      enteringTimerRef.current = setTimeout(() => {
        setEnteringTaskId(null);
        enteringTimerRef.current = null;
      }, 180);
    }
    setBusLinkedTask(null);
    if (id) {
      unlinkPomodoroTask(id);
    } else {
      widgetBus.emit('task:deselect', {});
    }
  }, [resolvePomoId, linkedTaskId]);

  const handleToggleTask = useCallback(
    (todoId: string) => {
      const wasLinked = linkedTaskId === todoId;
      setTodoTabs((prev) =>
        prev.map((tab) => ({
          ...tab,
          items: tab.items.map((item) =>
            item.id === todoId
              ? {
                  ...item,
                  completed: !item.completed,
                  completedAt: !item.completed ? Date.now() : undefined,
                }
              : item,
          ),
        })),
      );
      widgetBus.emit('todo:toggle', { todoId });
      if (wasLinked) {
        handleUnlinkTask();
      }
    },
    [linkedTaskId, handleUnlinkTask],
  );

  const handleCompleteLinkedTask = useCallback(() => {
    if (!linkedTaskId) return;
    handleToggleTask(linkedTaskId);
  }, [linkedTaskId, handleToggleTask]);

  const handleDeleteTask = useCallback(
    (todoId: string) => {
      setTodoTabs((prev) => {
        const nextTabs = prev.map((tab) => ({
          ...tab,
          items: tab.items
            .filter((item) => item.id !== todoId)
            .map((item) => (item.parentId === todoId ? { ...item, parentId: undefined } : item)),
        }));
        const activeId = selectedTabId || nextTabs[0]?.id || 'default';
        widgetBus.emit('todo:tabs-sync', {
          widgetId: 'zen',
          activeTabId: activeId,
          tabs: nextTabs,
        });
        return nextTabs;
      });
      void removeTodoFromWidget(todoId);
      widgetBus.emit('task:deleted', { taskId: todoId });
    },
    [selectedTabId],
  );

  const handleFocusTask = useCallback(
    (item: TodoItem) => {
      const id = resolvePomoId();
      const mins = estimatedMinutesOf(item, 0);
      if (linkingOutTimerRef.current) clearTimeout(linkingOutTimerRef.current);
      setLinkingOutTaskId(item.id);
      linkingOutTimerRef.current = setTimeout(() => {
        setLinkingOutTaskId(null);
        linkingOutTimerRef.current = null;
      }, 180);
      widgetBus.emit('task:select', {
        taskId: item.id,
        taskName: item.text,
        ...(mins > 0 ? { estimatedMinutes: mins } : {}),
        widgetId: 'zen',
        ...(id ? { targetWidgetId: id } : {}),
      });
    },
    [resolvePomoId],
  );

  const activeTab = useMemo(
    () => todoTabs.find((t) => t.id === selectedTabId) ?? todoTabs[0] ?? null,
    [todoTabs, selectedTabId],
  );

  const pendingItems = useMemo(() => {
    if (!activeTab) return [];
    const list = activeTab.items.filter((item) => !item.completed);
    return [...list].sort((a, b) => ((b.urgency ?? 0) - (a.urgency ?? 0)));
  }, [activeTab]);

  const completedItems = useMemo(
    () => (activeTab ? activeTab.items.filter((item) => item.completed) : []),
    [activeTab],
  );

  const orderedPendingItems = useMemo(() => {
    if (!linkedTaskId && !linkingOutTaskId) return pendingItems;
    return pendingItems.filter(
      (i) => i.id !== linkedTaskId || i.id === linkingOutTaskId,
    );
  }, [pendingItems, linkedTaskId, linkingOutTaskId]);

  const handleQuickAddTask = useCallback(async () => {
    const clean = quickTaskText.trim();
    if (!clean) return;
    const urgencyPayload =
      quickTaskUrgency > 0 ? { urgency: quickTaskUrgency as 1 | 2 | 3 } : {};
    setQuickTaskText('');
    setQuickTaskUrgency(0);

    const targetTabId = activeTab ? { tabId: activeTab.id } : {};
    if (widgetBus.hasListeners('todo:quick-add')) {
      widgetBus.emit('todo:quick-add', {
        text: clean,
        ...targetTabId,
        ...urgencyPayload,
      });
    } else {
      await quickAddTodoFallback({ text: clean, ...targetTabId, ...urgencyPayload });
      void loadInitialWidgets();
    }
  }, [quickTaskText, quickTaskUrgency, activeTab, loadInitialWidgets]);

  const flushPendingNoteSave = useCallback(async () => {
    if (noteSaveTimerRef.current) {
      clearTimeout(noteSaveTimerRef.current);
      noteSaveTimerRef.current = null;
    }
    const targetFilename = selectedNoteRef.current;
    if (!noteDirtyRef.current || !targetFilename) return;
    noteDirtyRef.current = false;
    try {
      await updateNote(targetFilename, { content: noteContentRef.current });
      widgetBus.emit('notes:changed', { filename: targetFilename });
      setNoteSaveStatus('saved');
    } catch {
      // Silencioso
    }
  }, []);

  const handleSelectNote = useCallback(
    async (filename: string) => {
      if (!filename || filename === selectedNoteRef.current) return;
      await flushPendingNoteSave();
      setSelectedNoteFilename(filename);
      setNoteLoading(true);
      try {
        const note = await fetchNoteContent(filename);
        if (selectedNoteRef.current === filename) {
          setNoteContent(note.content || '');
          noteDirtyRef.current = false;
          setNoteSaveStatus('idle');
        }
      } catch {
        // Silencioso
      } finally {
        setNoteLoading(false);
      }
    },
    [flushPendingNoteSave],
  );

  const handleNoteContentChange = useCallback((nextContent: string) => {
    setNoteContent(nextContent);
    noteContentRef.current = nextContent;
    const targetFilename = selectedNoteRef.current;
    if (!targetFilename) return;

    noteDirtyRef.current = true;
    setNoteSaveStatus('saving');
    if (noteSaveTimerRef.current) {
      clearTimeout(noteSaveTimerRef.current);
    }
    noteSaveTimerRef.current = setTimeout(() => {
      noteSaveTimerRef.current = null;
      void updateNote(targetFilename, { content: nextContent })
        .then(() => {
          if (selectedNoteRef.current === targetFilename) {
            noteDirtyRef.current = false;
            setNoteSaveStatus('saved');
          }
          widgetBus.emit('notes:changed', { filename: targetFilename });
        })
        .catch(() => {});
    }, 450);
  }, []);

  const handleCreateZenNote = useCallback(async () => {
    await flushPendingNoteSave();
    try {
      const created = await createNote({ title: 'Nueva nota', content: '' });
      widgetBus.emit('notes:changed', { filename: created.filename });
      await loadNotesList(created.filename);
    } catch {
      // Silencioso
    }
  }, [flushPendingNoteSave, loadNotesList]);

  useEffect(() => {
    if (!editingNoteFilename) return;
    const frameId = requestAnimationFrame(() => {
      editingNoteInputRef.current?.focus();
      editingNoteInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frameId);
  }, [editingNoteFilename]);

  const handleRenameNote = useCallback(
    async (filename: string) => {
      const trimmed = editingNoteTitle.trim();
      const currentTitle = filename.replace(/\.(md|txt)$/i, '');
      setEditingNoteFilename(null);
      if (!trimmed || trimmed === currentTitle) return;

      if (filename === selectedNoteFilename) {
        await flushPendingNoteSave();
      }
      try {
        const updated = await updateNote(filename, { title: trimmed });
        setNotesList((prev) =>
          prev.map((n) =>
            n.filename === filename
              ? { ...n, id: updated.id, filename: updated.filename, title: trimmed, updatedAt: updated.updatedAt }
              : n,
          ),
        );
        if (selectedNoteFilename === filename) {
          setSelectedNoteFilename(updated.filename);
        }
        widgetBus.emit('notes:changed', { filename: updated.filename });
      } catch {
        // Silencioso
      }
    },
    [editingNoteTitle, selectedNoteFilename, flushPendingNoteSave],
  );

  const selectedNoteTitle = useMemo(
    () => (selectedNoteFilename ? selectedNoteFilename.replace(/\.(md|txt)$/i, '') : ''),
    [selectedNoteFilename],
  );

  const handleSelectAmbientNoise = useCallback(
    (nextType: AmbientNoiseType) => {
      setNoiseMenuOpen(false);
      setAmbientType(nextType);
      if (nextType === 'none') {
        setAmbientMuted(false);
        ambientEngineRef.current?.stop();
        return;
      }
      const nextVol = ambientVolume === 0 ? 35 : ambientVolume;
      if (ambientVolume === 0) setAmbientVolume(35);
      setAmbientMuted(false);
      void getAmbientEngine().play(nextType, nextVol / 100);
    },
    [ambientVolume, getAmbientEngine],
  );

  const handleToggleAmbientMute = useCallback(() => {
    if (ambientType === 'none') {
      setNoiseMenuOpen((v) => !v);
      return;
    }
    if (ambientMuted) {
      const nextVol = ambientVolume === 0 ? 35 : ambientVolume;
      if (ambientVolume === 0) setAmbientVolume(35);
      setAmbientMuted(false);
      void getAmbientEngine().play(ambientType, nextVol / 100);
    } else {
      setAmbientMuted(true);
      ambientEngineRef.current?.stop();
    }
  }, [ambientType, ambientMuted, ambientVolume, getAmbientEngine]);

  const handleAmbientVolumeChange = useCallback(
    (nextVol: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
      setAmbientVolume(clamped);
      if (ambientType === 'none') return;
      if (clamped === 0) {
        setAmbientMuted(true);
        ambientEngineRef.current?.stop();
      } else if (ambientMuted) {
        setAmbientMuted(false);
        void getAmbientEngine().play(ambientType, clamped / 100);
      } else {
        getAmbientEngine().setVolume(clamped / 100);
      }
    },
    [ambientType, ambientMuted, getAmbientEngine],
  );

  const activeAmbientLabel = useMemo(
    () => AMBIENT_OPTIONS.find((o) => o.value === ambientType)?.label ?? 'Sin ruido',
    [ambientType],
  );
  const isAmbientSilent = ambientType === 'none' || ambientMuted || ambientVolume === 0;

  const isRunningWork = isRunning && (isCountup || timerCfg.phase !== 'break');
  const isBreak = !isCountup && timerCfg.phase === 'break';

  return (
    <div
      ref={containerRef}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      style={{ '--mx': '-999px', '--my': '-999px', '--glow-opacity': '0' } as CSSProperties}
      className="h-full w-full bg-[#111112] text-[#EDEDED] pl-6 pr-8 py-6 flex flex-col overflow-y-auto select-none font-sans"
    >
      {/* Cuerpo Frameless de 2 Columnas */}
      <div className="flex-1 pt-2 mx-auto w-full max-w-5xl grid grid-cols-1 lg:grid-cols-[1.05fr_1fr] gap-y-8 lg:gap-x-0 items-stretch">
        {/* Columna Izquierda: Temporizador Central de Enfoque */}
        <section className="relative flex flex-col items-center justify-center min-w-0 lg:pr-10 py-2">
          <div className="mb-3 flex items-center gap-2 text-xs text-[#A1A1AA]">
            <HugeiconsIcon
              icon={Yoga02Icon}
              size={15}
              strokeWidth={1.8}
              className={isRunningWork ? 'text-[#FFC20D]' : 'text-[#A1A1AA]'}
            />
            <span className="font-medium tracking-tight text-[#A1A1AA]">Modo Zen</span>
          </div>

          {/* Selector de técnica */}
          <div className="relative mb-6 flex w-full max-w-sm items-center justify-center gap-6 pb-2">
            {TECHNIQUE_KEYS.map((tech) => {
              const isActive = !linkedTaskId && timerCfg.technique === tech;
              return (
                <button
                  key={tech}
                  ref={(el) => {
                    techniqueRefs.current[tech] = el;
                  }}
                  type="button"
                  onClick={() => handleSelectTechnique(tech)}
                  className={`relative pb-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    isActive ? 'text-[#EDEDED]' : 'text-[#71717A] hover:text-[#A1A1AA]'
                  }`}
                >
                  {TECHNIQUES[tech].label}
                </button>
              );
            })}
            <span
              aria-hidden="true"
              className={`absolute bottom-0 h-[1.5px] rounded-full pointer-events-none transition-[left,width,background-color,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isRunningWork ? 'bg-[#FFC20D]' : 'bg-[#EDEDED]'
              }`}
              style={{
                left: `${indicatorStyle.left}px`,
                width: `${indicatorStyle.width}px`,
                opacity: indicatorStyle.opacity,
              }}
            />
          </div>

          {/* Dial radial de precisión */}
          <div className="flex justify-center pb-1">
            <PrecisionTimerDial
              progressPct={isCountup ? 100 : progressPct}
              stopwatchMode={isCountup}
              timeText={formattedClock}
              phase={timerCfg.phase}
              state={timerCfg.state}
              onToggle={handleTogglePlay}
              onReset={handleResetTimer}
              onSkip={!isCountup ? handleSkipPhase : undefined}
            />
          </div>

          {/* Control de ruido ambiental offline */}
          <div className="mt-3 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleToggleAmbientMute}
              title={isAmbientSilent ? 'Activar ruido ambiental' : 'Silenciar ruido ambiental'}
              aria-label={isAmbientSilent ? 'Activar ruido ambiental' : 'Silenciar ruido ambiental'}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded transition-colors cursor-pointer ${
                isAmbientSilent
                  ? 'text-[#71717A] hover:bg-white/[0.04] hover:text-[#A1A1AA]'
                  : 'text-[#EDEDED] hover:bg-white/[0.04]'
              }`}
            >
              {isAmbientSilent ? <FiVolumeX size={13} /> : <FiVolume2 size={13} />}
            </button>

            <div ref={noiseMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setNoiseMenuOpen((v) => !v)}
                aria-haspopup="listbox"
                aria-expanded={noiseMenuOpen}
                aria-label="Seleccionar ruido de fondo"
                className={`inline-flex h-7 items-center gap-1 px-1 text-xs font-medium transition-colors cursor-pointer ${
                  ambientType === 'none' || ambientMuted
                    ? 'text-[#A1A1AA] hover:text-[#EDEDED]'
                    : 'text-[#EDEDED]'
                }`}
              >
                <span className="whitespace-nowrap">{activeAmbientLabel}</span>
                <FiChevronDown
                  size={12}
                  className={`shrink-0 transition-transform duration-150 ${
                    noiseMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {noiseMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Opciones de ruido de fondo"
                  className="absolute left-1/2 -translate-x-1/2 top-full mt-1.5 w-36 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-1 shadow-[0_12px_32px_rgba(0,0,0,0.6)] z-[var(--z-menu)]"
                >
                  {AMBIENT_OPTIONS.map((option) => {
                    const isSelected = option.value === ambientType;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleSelectAmbientNoise(option.value)}
                        className={`relative flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-white/[0.08] text-[#EDEDED] font-medium'
                            : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                        }`}
                      >
                        <span aria-hidden="true" className="hover-glow-border" />
                        <span className="truncate">{option.label}</span>
                        {isSelected && <FiCheck size={12} className="shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 pl-0.5">
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={ambientVolume}
                onChange={(e) => handleAmbientVolumeChange(Number(e.target.value))}
                aria-label="Volumen de ruido ambiental"
                className={`h-1 w-20 appearance-none rounded-full bg-white/[0.12] accent-[#EDEDED] cursor-pointer outline-none transition-opacity [&::-webkit-slider-thumb]:h-2.5 [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#EDEDED] [&::-webkit-slider-thumb]:transition-transform [&::-webkit-slider-thumb]:hover:scale-110 [&::-moz-range-thumb]:h-2.5 [&::-moz-range-thumb]:w-2.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[#EDEDED] ${
                  isAmbientSilent ? 'opacity-50' : 'opacity-100'
                }`}
              />
              <span className="w-7 text-right font-mono text-[10px] text-[#71717A] tabular-nums">
                {ambientVolume}%
              </span>
            </div>
          </div>

          {/* Chip de tarea vinculada en foco */}
          {linkedTaskId && linkedTaskName ? (
            <div
              key={linkedTaskId}
              className={`animate-task-chip-enter relative mt-6 flex w-full max-w-sm items-center gap-2.5 rounded-lg px-3 py-2 transition-colors ${
                isRunningWork
                  ? 'bg-[#FFC20D] border border-transparent text-[#111112] [filter:drop-shadow(0_0_4px_rgba(255,194,13,0.68))_drop-shadow(0_0_8px_rgba(255,194,13,0.34))]'
                  : 'bg-[#EDEDED]/85 border border-transparent text-[#111112] [filter:drop-shadow(0_0_3px_rgba(237,237,237,0.45))_drop-shadow(0_0_7px_rgba(237,237,237,0.2))]'
              }`}
            >
              {!isRunningWork && <span aria-hidden="true" className="hover-glow-border" />}
              <span className="shrink-0 font-mono text-xs font-medium text-[#111112]">⏱</span>
              <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#111112]">
                {linkedTaskName}
              </span>
              <span className="shrink-0 text-[10px] font-semibold text-[#111112]/80">
                {isRunningWork ? 'En curso' : isBreak ? 'Descanso' : 'En pausa'}
              </span>
              <button
                type="button"
                onClick={handleCompleteLinkedTask}
                title="Marcar tarea como completada"
                aria-label="Marcar tarea como completada"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#111112]/75 transition-colors hover:bg-[#111112]/10 hover:text-[#111112] cursor-pointer"
              >
                <FiCheck size={13} />
              </button>
              <button
                type="button"
                onClick={handleUnlinkTask}
                title="Desvincular tarea"
                aria-label="Desvincular tarea"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#111112]/75 transition-colors hover:bg-[#111112]/10 hover:text-[#111112] cursor-pointer"
              >
                <FiX size={13} />
              </button>
            </div>
          ) : (
            <p className="mt-6 text-[11px] text-[#71717A] select-none text-center">
              Haz clic en una tarea de la derecha para enfocarla en este sprint.
            </p>
          )}

          {/* Divider vertical con glow entre columnas (desktop) */}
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

          {/* Divider horizontal con glow entre secciones (móvil) */}
          <div
            aria-hidden="true"
            className="lg:hidden relative mt-8 h-px w-full bg-white/[0.05] overflow-hidden"
          >
            <span
              className="pointer-events-none absolute inset-0 transition-opacity duration-300"
              data-glow-divider=""
              style={GLOW_DIVIDER_STYLE}
            />
          </div>
        </section>

        {/* Columna Derecha: Lista de Tareas / Notas (Frameless sobre #111112) */}
        <aside className="flex flex-col min-w-0 lg:pl-10 py-2 min-h-[400px]">
          {/* Cabecera con toggle To-Do / Notas y selector */}
          <div className="flex shrink-0 items-center justify-between gap-2 pb-3 select-none">
          <div
            role="tablist"
            aria-label="Cambiar panel entre To-Do y Notas"
            className="relative inline-flex shrink-0 items-center gap-4 select-none"
          >
            <button
              ref={(el) => {
                panelRefs.current['todo'] = el;
              }}
              type="button"
              role="tab"
              aria-selected={panelMode === 'todo'}
              onClick={() => setPanelMode('todo')}
              className={`relative flex items-center gap-1.5 pb-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                panelMode === 'todo'
                  ? 'text-[#EDEDED]'
                  : 'text-[#71717A] hover:text-[#A1A1AA]'
              }`}
            >
              <FiCheckSquare size={12} />
              <span>To-Do</span>
            </button>
            <button
              ref={(el) => {
                panelRefs.current['notes'] = el;
              }}
              type="button"
              role="tab"
              aria-selected={panelMode === 'notes'}
              onClick={() => {
                setPanelMode('notes');
                if (notesList.length === 0) void loadNotesList();
              }}
              className={`relative flex items-center gap-1.5 pb-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                panelMode === 'notes'
                  ? 'text-[#EDEDED]'
                  : 'text-[#71717A] hover:text-[#A1A1AA]'
              }`}
            >
              <FiFileText size={12} />
              <span>Notas</span>
            </button>
            <span
              aria-hidden="true"
              className="absolute bottom-0 h-[1.5px] rounded-full pointer-events-none bg-[#EDEDED] transition-[left,width,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{
                left: `${panelIndicatorStyle.left}px`,
                width: `${panelIndicatorStyle.width}px`,
                opacity: panelIndicatorStyle.opacity,
              }}
            />
          </div>

            {panelMode === 'todo' ? (
              <div className="flex min-w-0 items-center">
                {todoTabs.length > 0 && (
                  <div ref={todoTabMenuRef} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setTodoTabMenuOpen((v) => !v)}
                      aria-haspopup="listbox"
                      aria-expanded={todoTabMenuOpen}
                      aria-label="Seleccionar lista de tareas"
                      className="inline-flex h-8 items-center gap-1.5 px-1 text-xs font-medium text-[#A1A1AA] hover:text-[#EDEDED] transition-colors cursor-pointer"
                    >
                      <span className="max-w-[120px] truncate">{activeTab?.name ?? 'Lista'}</span>
                      <RollingNumber
                        value={pendingItems.length}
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
                        {todoTabs.map((tab) => {
                          const isSelected = tab.id === activeTab?.id;
                          const tabPendingCount = tab.items.filter((i) => !i.completed).length;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onClick={() => {
                                setSelectedTabId(tab.id);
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
                                <span className="font-mono text-[10px] text-[#71717A] tabular-nums">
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
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                {notesList.length > 0 && (
                  <div ref={noteMenuRef} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setNoteMenuOpen((v) => !v)}
                      aria-haspopup="listbox"
                      aria-expanded={noteMenuOpen}
                      aria-label="Seleccionar nota"
                      className="inline-flex h-8 items-center gap-1.5 px-1 text-xs font-medium text-[#A1A1AA] hover:text-[#EDEDED] transition-colors cursor-pointer"
                    >
                      <span className="max-w-[140px] truncate">
                        {selectedNoteTitle || 'Seleccionar nota'}
                      </span>
                      <RollingNumber
                        value={notesList.length}
                        className="font-mono text-sm text-[#71717A]"
                      />
                      <FiChevronDown
                        size={12}
                        className={`shrink-0 transition-transform duration-150 ${
                          noteMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {noteMenuOpen && (
                      <div
                        role="listbox"
                        aria-label="Notas disponibles"
                        className="absolute right-0 top-full mt-1.5 max-h-60 w-52 overflow-y-auto rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-1 shadow-[0_12px_32px_rgba(0,0,0,0.6)] z-[var(--z-menu)]"
                      >
                        {notesList.map((note) => {
                          const isSelected = note.filename === selectedNoteFilename;
                          const isEditing = editingNoteFilename === note.filename;
                          const label = note.filename.replace(/\.(md|txt)$/i, '');
                          return (
                            <div
                              key={note.filename}
                              role="option"
                              aria-selected={isSelected}
                              onClick={() => {
                                if (isEditing) return;
                                setNoteMenuOpen(false);
                                void handleSelectNote(note.filename);
                              }}
                              className={`group relative flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-white/[0.08] text-[#EDEDED] font-medium'
                                  : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                              }`}
                            >
                              <span aria-hidden="true" className="hover-glow-border" />
                              {isEditing ? (
                                <input
                                  ref={editingNoteInputRef}
                                  type="text"
                                  value={editingNoteTitle}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setEditingNoteTitle(e.target.value)}
                                  onBlur={() => void handleRenameNote(note.filename)}
                                  onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleRenameNote(note.filename);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingNoteFilename(null);
                                    }
                                  }}
                                  aria-label="Nuevo nombre de la nota"
                                  className="min-w-0 flex-1 rounded border border-[#FFC20D]/50 bg-[#111112] px-1.5 py-0.5 text-xs text-[#EDEDED] outline-none"
                                />
                              ) : (
                                <>
                                  <span className="min-w-0 flex-1 truncate">{label}</span>
                                  <span className="flex shrink-0 items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setEditingNoteFilename(note.filename);
                                        setEditingNoteTitle(label);
                                      }}
                                      title="Cambiar nombre"
                                      aria-label={`Cambiar nombre de ${label}`}
                                      className="flex h-5 w-5 items-center justify-center rounded text-[#A1A1AA] opacity-0 group-hover:opacity-100 hover:bg-white/[0.08] hover:text-[#FFC20D] transition-all cursor-pointer"
                                    >
                                      <FiEdit2 size={11} />
                                    </button>
                                    {isSelected && <FiCheck size={12} className="shrink-0" />}
                                  </span>
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void handleCreateZenNote()}
                  title="Nueva nota"
                  aria-label="Nueva nota"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.04] text-[#A1A1AA] transition-colors hover:bg-white/[0.07] hover:text-[#EDEDED] cursor-pointer"
                >
                  <FiPlus size={13} />
                </button>
              </div>
            )}
          </div>

          {/* Divider horizontal del panel derecho con glow radial */}
          <div
            aria-hidden="true"
            className="relative mb-4 h-px w-full bg-white/[0.05] overflow-hidden shrink-0"
          >
            <span
              className="pointer-events-none absolute inset-0 transition-opacity duration-300"
              data-glow-divider=""
              style={GLOW_DIVIDER_STYLE}
            />
          </div>

          {panelMode === 'todo' ? (
            <>
              {/* Input rápido frameless con línea base para agregar tarea */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleQuickAddTask();
                }}
                className="mb-3 flex shrink-0 items-center gap-2 border-b border-white/[0.08] bg-transparent px-1 py-2 focus-within:border-white/[0.28] focus-within:bg-white/[0.015] transition-colors"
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
                  placeholder={`Añadir a ${activeTab?.name ?? 'lista'}...`}
                  aria-label={`Añadir a ${activeTab?.name ?? 'lista'}`}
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
                {quickTaskText.trim() && (
                  <button
                    type="submit"
                    title="Añadir tarea (Enter)"
                    aria-label="Añadir tarea"
                    className="flex h-5 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-white/[0.06] px-1.5 font-mono text-[10px] leading-none text-[#A1A1AA] transition-colors hover:bg-white/[0.12] hover:text-[#EDEDED] cursor-pointer"
                  >
                    ↵
                  </button>
                )}
              </form>

              {/* Flujo de tareas flotantes sobre #111112 */}
              <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pr-0.5">
                {orderedPendingItems.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-1.5 py-10 px-4 text-center text-xs text-[#71717A]">
                    <FiCheckSquare size={20} className="text-[#71717A]/50 mb-1" />
                    <p className="font-medium text-[#A1A1AA]">
                      {completedItems.length > 0
                        ? 'Todo listo en esta lista'
                        : 'Sin tareas pendientes en esta lista'}
                    </p>
                    <p className="text-[11px] text-[#71717A]">
                      Añade una arriba o cambia de lista.
                    </p>
                  </div>
                ) : (
                  orderedPendingItems.map((item) => {
                    const isExiting = linkingOutTaskId === item.id;
                    const isEntering = enteringTaskId === item.id;
                    const isFocused = linkedTaskId === item.id && !isExiting;
                    const isRunningFocus =
                      isFocused && timerCfg.state === 'running' && timerCfg.phase !== 'break';
                    const isPausedFocus = isFocused && !isRunningFocus;
                    const estLabel =
                      item.estimatedTime != null && item.estimatedTime > 0
                        ? `${item.estimatedTime}${item.estimatedTimeUnit ?? 'min'}`
                        : null;
                    return (
                      <div
                        key={item.id}
                        className={`relative group flex items-center gap-2.5 rounded-lg px-2.5 py-2.5 transition-colors ${
                          isExiting
                            ? 'animate-task-link-exit '
                            : isEntering
                              ? 'animate-task-link-enter '
                              : ''
                        }${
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
                          onClick={() => handleToggleTask(item.id)}
                          aria-label={`Marcar "${item.text}"`}
                          aria-pressed={item.completed}
                          title="Marcar como completada"
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border bg-transparent active:scale-90 transition-all duration-75 cursor-pointer ${
                            isFocused
                              ? 'border-[#111112]/40 hover:border-[#111112]'
                              : 'border-[#3F3F46] hover:border-[#A1A1AA]'
                          }`}
                        />

                        <button
                          type="button"
                          onClick={() => handleFocusTask(item)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                          title="Vincular al temporizador Zen"
                        >
                          <span
                            className={`min-w-0 flex-1 truncate text-xs transition-all duration-200 ${
                              isFocused ? 'font-semibold text-[#111112]' : 'text-[#D4D4D8]'
                            }`}
                          >
                            {item.text}
                          </span>
                          {estLabel && (
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                isFocused
                                  ? 'bg-[#111112]/12 text-[#111112] font-semibold'
                                  : 'text-[#71717A]'
                              }`}
                            >
                              {estLabel}
                            </span>
                          )}
                          {isFocused && (
                            <span className="shrink-0 text-[10px] font-semibold text-[#111112]">
                              {isRunningFocus
                                ? 'En curso'
                                : timerCfg.phase === 'break'
                                  ? 'Descanso'
                                  : 'En pausa'}
                            </span>
                          )}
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
                            {item.urgency === 1 ? '!' : item.urgency === 2 ? '!!' : item.urgency === 3 ? '!!!' : '--'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteTask(item.id)}
                          title="Eliminar tarea"
                          aria-label={`Eliminar ${item.text}`}
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-0 group-hover:opacity-100 transition-all cursor-pointer ${
                            isFocused
                              ? 'text-[#111112]/70 hover:text-[#111112] hover:bg-[#111112]/10'
                              : 'text-[#A1A1AA] hover:bg-red-500/15 hover:text-red-400'
                          }`}
                        >
                          <FiTrash2 size={11} />
                        </button>
                      </div>
                    );
                  })
                )}

                {/* Acordeón discreto de tareas completadas */}
                {completedItems.length > 0 && (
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
                      <span>Completadas ({completedItems.length})</span>
                    </button>

                    {showCompletedTodos && (
                      <div className="mt-1 flex flex-col gap-0.5">
                        {completedItems.map((item) => (
                          <div
                            key={item.id}
                            className="relative group flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-white/[0.03] transition-colors"
                          >
                            <span aria-hidden="true" className="hover-glow-border" />
                            <button
                              type="button"
                              onClick={() => handleToggleTask(item.id)}
                              aria-label={`Desmarcar "${item.text}"`}
                              aria-pressed={true}
                              className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-transparent bg-white/[0.15] text-[#EDEDED] active:scale-90 transition-all duration-75 cursor-pointer"
                            >
                              <FiCheck size={11} strokeWidth={3} />
                            </button>

                            <span className="min-w-0 flex-1 truncate text-xs line-through text-[#71717A] transition-all duration-200">
                              {item.text}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {noteLoading && !noteContent ? (
                <div className="flex flex-1 items-center justify-center p-6">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/[0.12] border-t-[#EDEDED]" />
                </div>
              ) : notesList.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-[#71717A]">
                  <FiFileText size={20} className="text-[#71717A]/50" />
                  <p className="font-medium text-[#A1A1AA]">Sin notas todavía</p>
                  <button
                    type="button"
                    onClick={() => void handleCreateZenNote()}
                    className="mt-1 inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-[11px] font-medium text-[#EDEDED] hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <FiPlus size={12} />
                    <span>Crear nota</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex-1 min-h-0 flex flex-col overflow-hidden border-l-2 border-[#2E2E33] focus-within:border-[#FFC20D] pl-3.5 pr-1 transition-colors select-text">
                    <RichMarkdownEditor
                      noteKey={selectedNoteFilename}
                      content={noteContent}
                      placeholder="Escribe tu nota..."
                      onChange={handleNoteContentChange}
                    />
                  </div>
                  <div className="relative mt-3 pt-2.5 flex shrink-0 items-center gap-2 text-[11px] text-[#71717A] min-h-[26px]">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 left-0 right-0 h-px bg-white/[0.05] overflow-hidden"
                    >
                      <span
                        data-glow-divider=""
                        className="absolute inset-0 transition-opacity duration-300"
                        style={GLOW_DIVIDER_STYLE}
                      />
                    </div>
                    <span className="shrink-0 text-[10px] text-[#71717A]">
                      {noteSaveStatus === 'saving'
                        ? 'Guardando...'
                        : noteSaveStatus === 'saved'
                          ? 'Guardado'
                          : ''}
                    </span>
                  </div>
                </>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

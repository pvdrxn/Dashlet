import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  FiCheck,
  FiClock,
  FiFileText,
  FiPause,
  FiPlay,
  FiPlus,
  FiRotateCcw,
  FiSkipForward,
  FiCheckSquare,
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
import { RichMarkdownEditor } from '../../components/notes/RichMarkdownEditor';
import { getLiveConfig, subscribeLiveConfig } from '../../widgets/live-config';
import {
  TECHNIQUES,
  TECHNIQUE_KEYS,
  formatStopwatch,
  formatTimeShort,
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
  type TodoItem,
  type TodoTab,
} from '../../widgets/todo-list/todo-utils';
import { widgetBus } from '../../widgets/widget-bus';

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
  const [pomoWidgetId, setPomoWidgetId] = useState<string | null>(() => getPrimaryPomodoroId());

  const [todoTabs, setTodoTabs] = useState<TodoTab[]>([]);
  const [selectedTabId, setSelectedTabId] = useState<string>('');
  const [quickTaskText, setQuickTaskText] = useState('');

  // Toggle panel derecho: To-Do vs Notas
  const [panelMode, setPanelMode] = useState<'todo' | 'notes'>('todo');
  const [notesList, setNotesList] = useState<NoteFileDto[]>([]);
  const [selectedNoteFilename, setSelectedNoteFilename] = useState<string>('');
  const [noteContent, setNoteContent] = useState<string>('');
  const [noteLoading, setNoteLoading] = useState<boolean>(false);
  const [noteSaveStatus, setNoteSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  const noteSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteDirtyRef = useRef<boolean>(false);
  const selectedNoteRef = useRef<string>('');
  const noteContentRef = useRef<string>('');
  selectedNoteRef.current = selectedNoteFilename;
  noteContentRef.current = noteContent;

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
    : formatTimeShort(displaySeconds);

  const totalPhaseSeconds = isCountup
    ? 0
    : timerCfg.phase === 'break'
      ? (isLongBreak ? timerCfg.longRestMinutes : timerCfg.restMinutes) * 60
      : timerCfg.workMinutes * 60;
  const progressPct =
    totalPhaseSeconds > 0
      ? Math.max(0, Math.min(100, ((totalPhaseSeconds - displaySeconds) / totalPhaseSeconds) * 100))
      : 0;

  const linkedTaskId = timerCfg.linkedTaskId ?? busLinkedTask?.id;
  const linkedTaskName = timerCfg.linkedTaskName ?? busLinkedTask?.name;

  const phaseBadge = isCountup
    ? {
        label: 'Cronómetro',
        classes: 'border-[#FFC20D]/40 bg-[#FFC20D]/15 text-[#FFC20D]',
      }
    : timerCfg.phase === 'break'
      ? isLongBreak
        ? {
            label: 'Descanso largo',
            classes: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
          }
        : {
            label: 'Descanso corto',
            classes: 'border-[#3B3B42] bg-[#242429] text-[#EDEDED]',
          }
      : {
          label: 'Enfoque',
          classes: 'border-[#FFC20D]/40 bg-[#FFC20D]/15 text-[#FFC20D]',
        };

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
    setBusLinkedTask(null);
    if (id) {
      unlinkPomodoroTask(id);
    } else {
      widgetBus.emit('task:deselect', {});
    }
  }, [resolvePomoId]);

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

  const handleFocusTask = useCallback(
    (item: TodoItem) => {
      const id = resolvePomoId();
      const mins = estimatedMinutesOf(item, 0);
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

  const pendingItems = useMemo(
    () => (activeTab ? activeTab.items.filter((item) => !item.completed) : []),
    [activeTab],
  );

  const handleQuickAddTask = useCallback(async () => {
    const clean = quickTaskText.trim();
    if (!clean) return;
    setQuickTaskText('');

    const targetTabId = activeTab ? { tabId: activeTab.id } : {};
    if (widgetBus.hasListeners('todo:quick-add')) {
      widgetBus.emit('todo:quick-add', {
        text: clean,
        ...targetTabId,
      });
    } else {
      await quickAddTodoFallback({ text: clean, ...targetTabId });
      void loadInitialWidgets();
    }
  }, [quickTaskText, activeTab, loadInitialWidgets]);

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

  const selectedNoteTitle = useMemo(
    () => (selectedNoteFilename ? selectedNoteFilename.replace(/\.(md|txt)$/i, '') : ''),
    [selectedNoteFilename],
  );

  const cycleDots = useMemo(() => {
    const count = timerCfg.cycleCount % 4;
    return Array.from({ length: 4 }, (_, i) => i < count);
  }, [timerCfg.cycleCount]);

  return (
    <div className="flex h-full w-full overflow-y-auto bg-[#111112] text-[#EDEDED] font-sans pl-6 pr-6 sm:pl-10 sm:pr-10">
      <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col items-center justify-center gap-8 py-8 lg:flex-row lg:items-center lg:gap-12">
        {/* Columna Izquierda: Temporizador Central de Enfoque */}
        <section className="flex w-full max-w-md flex-1 flex-col items-center">
          {/* Cabecera sutil de Modo Zen + selector de técnica */}
          <div className="mb-5 flex items-center gap-2 text-xs text-[#A1A1AA] select-none">
            <HugeiconsIcon icon={Yoga02Icon} size={15} strokeWidth={1.8} className="text-[#FFC20D]" />
            <span className="font-semibold uppercase tracking-widest text-[11px]">
              Modo Zen
            </span>
          </div>

          <div className="mb-5 flex w-full max-w-xs items-center gap-1">
            {TECHNIQUE_KEYS.map((tech) => {
              const isActive = !linkedTaskId && timerCfg.technique === tech;
              return (
                <button
                  key={tech}
                  type="button"
                  onClick={() => handleSelectTechnique(tech)}
                  className={`min-w-0 flex-1 truncate rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-white/[0.08] text-[#EDEDED] font-semibold'
                      : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                  }`}
                >
                  {TECHNIQUES[tech].label}
                </button>
              );
            })}
          </div>

          {/* Pill indicador de fase */}
          <span
            className={`mb-3 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium select-none ${phaseBadge.classes}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isRunning ? 'animate-pulse bg-[#FFC20D]' : 'bg-current opacity-70'
              }`}
            />
            {phaseBadge.label}
          </span>

          {/* Reloj grande limpio */}
          <div className="my-2 select-none text-center">
            <div className="font-mono text-6xl sm:text-7xl font-semibold tracking-tighter tabular-nums text-[#EDEDED]">
              {formattedClock}
            </div>
            {!isCountup && (
              <div className="mx-auto mt-4 flex w-56 flex-col items-center gap-2.5">
                <div className="h-1 w-full overflow-hidden rounded-full bg-[#2E2E33]">
                  <div
                    className="h-full rounded-full bg-[#FFC20D] transition-[width] duration-700 ease-linear"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                  <div className="flex items-center gap-1.5">
                    {cycleDots.map((filled, idx) => (
                      <span
                        key={idx}
                        className={`h-2 w-2 rounded-full transition-colors ${
                          filled ? 'bg-[#FFC20D]' : 'bg-[#2E2E33]'
                        }`}
                      />
                    ))}
                  </div>
                  <span className="tabular-nums">· {timerCfg.cycleCount} ciclos</span>
                </div>
              </div>
            )}
          </div>

          {/* Tarea vinculada en foco (flush sobre #111112) */}
          {linkedTaskId && linkedTaskName ? (
            <div className="mt-4 flex w-full max-w-sm items-center gap-2 border-b border-white/[0.06] px-1 py-2">
              <FiClock size={14} className="shrink-0 text-[#FFC20D]" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-[#EDEDED]">
                {linkedTaskName}
              </span>
              <button
                type="button"
                onClick={handleCompleteLinkedTask}
                title="Marcar tarea como completada"
                aria-label="Marcar tarea como completada"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#A1A1AA] transition-colors hover:bg-emerald-500/15 hover:text-emerald-400 cursor-pointer"
              >
                <FiCheck size={13} />
              </button>
              <button
                type="button"
                onClick={handleUnlinkTask}
                title="Desvincular tarea"
                aria-label="Desvincular tarea"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#EDEDED] cursor-pointer"
              >
                <FiX size={13} />
              </button>
            </div>
          ) : (
            <p className="mt-4 text-xs text-[#A1A1AA]/80 select-none">
              Haz clic en una tarea de la derecha para enfocarla en este sprint.
            </p>
          )}

          {/* Controles principales de acción */}
          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              onClick={handleResetTimer}
              title="Reiniciar"
              aria-label="Reiniciar temporizador"
              className="flex h-11 items-center gap-1.5 rounded-full bg-white/[0.04] px-4 text-xs font-medium text-[#A1A1AA] transition-colors hover:bg-white/[0.08] hover:text-[#EDEDED] cursor-pointer"
            >
              <FiRotateCcw size={14} />
              <span>Reiniciar</span>
            </button>

            <button
              type="button"
              onClick={handleTogglePlay}
              title={isRunning ? 'Pausar' : 'Iniciar'}
              aria-label={isRunning ? 'Pausar temporizador' : 'Iniciar temporizador'}
              className={`flex h-12 items-center gap-2 rounded-full bg-[#FFC20D] px-7 text-sm font-semibold text-[#111112] transition-all duration-100 hover:bg-[#E6AD05] active:scale-[0.96] cursor-pointer ${
                isRunning ? 'shadow-[0_0_20px_rgba(255,194,13,0.2)]' : ''
              }`}
            >
              {isRunning ? <FiPause size={17} /> : <FiPlay size={17} className="ml-0.5" />}
              <span>{isRunning ? 'Pausar' : 'Iniciar'}</span>
            </button>

            <button
              type="button"
              onClick={handleSkipPhase}
              title="Saltar fase"
              aria-label="Saltar fase"
              className="flex h-11 items-center gap-1.5 rounded-full bg-white/[0.04] px-4 text-xs font-medium text-[#A1A1AA] transition-colors hover:bg-white/[0.08] hover:text-[#EDEDED] cursor-pointer"
            >
              <span>Saltar fase</span>
              <FiSkipForward size={14} />
            </button>
          </div>
        </section>

        {/* Columna Derecha: Lista de Tareas / Notas de Enfoque (Único nivel de caja) */}
        <aside className="flex w-full max-w-[400px] lg:w-[390px] shrink-0 flex-col rounded-xl border border-[#2E2E33] border-t-white/[0.09] bg-[#1A1A1D] shadow-[0_4px_20px_rgba(0,0,0,0.45)] overflow-hidden max-h-[540px] min-h-[380px]">
          {/* Cabecera con toggle To-Do / Notas y selector */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.05] px-4 py-3 select-none">
            <div
              role="tablist"
              aria-label="Cambiar panel entre To-Do y Notas"
              className="inline-flex shrink-0 items-center gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={panelMode === 'todo'}
                onClick={() => setPanelMode('todo')}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  panelMode === 'todo'
                    ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
                    : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                }`}
              >
                <FiCheckSquare size={12} />
                <span>To-Do</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelMode === 'notes'}
                onClick={() => {
                  setPanelMode('notes');
                  if (notesList.length === 0) void loadNotesList();
                }}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  panelMode === 'notes'
                    ? 'bg-[#FFC20D]/15 text-[#FFC20D]'
                    : 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDED]'
                }`}
              >
                <FiFileText size={12} />
                <span>Notas</span>
              </button>
            </div>

            {panelMode === 'todo' ? (
              <div className="flex min-w-0 items-center gap-2">
                {todoTabs.length > 0 && (
                  <select
                    value={activeTab?.id ?? ''}
                    onChange={(e) => setSelectedTabId(e.target.value)}
                    aria-label="Seleccionar lista de tareas"
                    className="max-w-[140px] truncate rounded-md bg-white/[0.04] hover:bg-white/[0.08] px-2 py-1 text-[11px] font-medium text-[#EDEDED] [color-scheme:dark] outline-none transition-colors cursor-pointer"
                  >
                    {todoTabs.map((tab) => (
                      <option key={tab.id} value={tab.id} className="bg-[#1A1A1D]">
                        {tab.name}
                      </option>
                    ))}
                  </select>
                )}
                <span className="shrink-0 rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] font-medium text-[#A1A1AA] tabular-nums">
                  {pendingItems.length}
                </span>
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                {notesList.length > 0 && (
                  <select
                    value={selectedNoteFilename}
                    onChange={(e) => void handleSelectNote(e.target.value)}
                    aria-label="Seleccionar nota"
                    className="max-w-[150px] truncate rounded-md bg-white/[0.04] hover:bg-white/[0.08] px-2 py-1 text-[11px] font-medium text-[#EDEDED] [color-scheme:dark] outline-none transition-colors cursor-pointer"
                  >
                    {notesList.map((note) => (
                      <option key={note.filename} value={note.filename} className="bg-[#1A1A1D]">
                        {note.filename.replace(/\.(md|txt)$/i, '')}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => void handleCreateZenNote()}
                  title="Nueva nota"
                  aria-label="Nueva nota"
                  className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md bg-white/[0.04] text-[#FFC20D] transition-colors hover:bg-white/[0.08] cursor-pointer"
                >
                  <FiPlus size={13} />
                </button>
              </div>
            )}
          </div>

          {panelMode === 'todo' ? (
            <>
              {/* Lista de tareas pendientes (flotan sobre #1A1A1D) */}
              <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2 divide-y divide-white/[0.03]">
                {pendingItems.length === 0 ? (
                  <div className="flex h-48 flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-[#A1A1AA]">
                    <FiCheckSquare size={22} className="text-[#A1A1AA]/40 mb-1" />
                    <p className="font-medium text-[#EDEDED]">Sin tareas pendientes en esta lista</p>
                    <p className="text-[11px] text-[#A1A1AA]/80">
                      Agrega una abajo o cambia de lista arriba.
                    </p>
                  </div>
                ) : (
                  pendingItems.map((item) => {
                    const isFocused = linkedTaskId === item.id;
                    const estLabel =
                      item.estimatedTime != null && item.estimatedTime > 0
                        ? `${item.estimatedTime}${item.estimatedTimeUnit ?? 'min'}`
                        : null;
                    return (
                      <div
                        key={item.id}
                        className={`group flex items-center gap-2.5 rounded-md px-2.5 py-2.5 transition-colors ${
                          isFocused
                            ? 'bg-[#FFC20D]/10'
                            : 'hover:bg-white/[0.03]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleToggleTask(item.id)}
                          aria-label={`Completar tarea ${item.text}`}
                          title="Marcar como completada"
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-[#3B3B42] bg-transparent text-transparent transition-all duration-75 active:scale-90 hover:border-[#FFC20D] cursor-pointer"
                        >
                          <FiCheck size={10} />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleFocusTask(item)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                          title="Vincular al temporizador Zen"
                        >
                          <span
                            className={`min-w-0 flex-1 truncate text-xs font-medium ${
                              isFocused ? 'text-[#FFC20D]' : 'text-[#EDEDED]'
                            }`}
                          >
                            {item.text}
                          </span>
                          {estLabel && (
                            <span className="shrink-0 font-mono text-[10px] text-[#A1A1AA]/80">
                              {estLabel}
                            </span>
                          )}
                          <span
                            className={`shrink-0 transition-opacity ${
                              isFocused
                                ? 'text-[#FFC20D]'
                                : 'text-[#A1A1AA] opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <FiClock size={12} />
                          </span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Input rápido flush para agregar tarea sin salir de Modo Zen */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleQuickAddTask();
                }}
                className="flex shrink-0 items-center gap-2 border-t border-white/[0.05] px-4 py-2.5"
              >
                <input
                  type="text"
                  value={quickTaskText}
                  onChange={(e) => setQuickTaskText(e.target.value)}
                  placeholder="Añadir tarea rápida..."
                  aria-label="Añadir tarea rápida"
                  className="min-w-0 flex-1 bg-transparent px-1 text-xs text-[#EDEDED] placeholder-[#A1A1AA]/50 outline-none select-text"
                />
                <button
                  type="submit"
                  disabled={!quickTaskText.trim()}
                  title="Añadir tarea"
                  aria-label="Añadir tarea"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/[0.04] text-[#FFC20D] transition-colors hover:bg-white/[0.08] disabled:opacity-35 cursor-pointer"
                >
                  <FiPlus size={14} />
                </button>
              </form>
            </>
          ) : (
            <>
              {noteLoading && !noteContent ? (
                <div className="flex flex-1 items-center justify-center p-6">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#FFC20D]/20 border-t-[#FFC20D]" />
                </div>
              ) : notesList.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-[#A1A1AA]">
                  <FiFileText size={22} className="text-[#A1A1AA]/40" />
                  <p className="font-medium text-[#EDEDED]">Sin notas todavía</p>
                  <button
                    type="button"
                    onClick={() => void handleCreateZenNote()}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#FFC20D]/15 px-3 py-1.5 text-[11px] font-medium text-[#FFC20D] hover:bg-[#FFC20D]/25 transition-colors cursor-pointer"
                  >
                    <FiPlus size={12} />
                    <span>Crear nota</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 select-text">
                    <RichMarkdownEditor
                      noteKey={selectedNoteFilename}
                      content={noteContent}
                      placeholder="Escribe tu nota..."
                      onChange={handleNoteContentChange}
                    />
                  </div>
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/[0.05] px-4 py-2 text-[11px] text-[#A1A1AA]">
                    <span className="truncate font-medium text-[#EDEDED]/80">
                      {selectedNoteTitle}
                    </span>
                    <span className="shrink-0 text-[10px]">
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

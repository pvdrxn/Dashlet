import { useEffect, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  FiX,
  FiClock,
  FiList,
  FiSearch,
  FiFolder,
  FiChevronDown,
} from 'react-icons/fi';
import * as api from '../api/widgets';
import { widgetBus } from '../widgets/widget-bus';
import type { WidgetData } from '../widgets/types';
import type { TodoItem, TodoTab } from '../widgets/todo-list/todo-utils';

interface TaskPickerModalProps {
  /**
   * Timer que pidio el selector. Sin destino, `task:select` lo reciben todos los
   * pomodoros y la tarea queda atada a cada uno.
   */
  targetWidgetId?: string;
  onClose: () => void;
}

interface TodoListOption {
  key: string;
  widgetId: string;
  name: string;
  items: TodoItem[];
}

function formatEstimatedTime(time?: number, unit?: 'min' | 'hr'): string | null {
  if (!time || time <= 0) return null;
  return unit === 'hr' ? `${time}hr` : `${time}min`;
}

function filterPendingItems(rawItems: unknown): TodoItem[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.filter(
    (item): item is TodoItem =>
      Boolean(item) &&
      typeof (item as TodoItem).id === 'string' &&
      typeof (item as TodoItem).text === 'string' &&
      !(item as TodoItem).completed &&
      (item as TodoItem).text.trim().length > 0,
  );
}

export function TaskPickerModal({ targetWidgetId, onClose }: TaskPickerModalProps) {
  const [todoWidgets, setTodoWidgets] = useState<WidgetData[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedListKey, setSelectedListKey] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  const load = useCallback(() => {
    api
      .fetchWidgets()
      .then((widgets) => {
        setTodoWidgets(widgets.filter((w) => w.type === 'todo-list' && !w.deletedAt));
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const lists = useMemo<TodoListOption[]>(() => {
    const multipleWidgets = todoWidgets.length > 1;
    const result: TodoListOption[] = [];

    for (const widget of todoWidgets) {
      const cfg = (widget.config ?? {}) as Record<string, unknown>;
      const widgetTitle =
        typeof cfg.title === 'string' && cfg.title.trim() ? cfg.title.trim() : 'To-Do List';

      if (Array.isArray(cfg.tabs) && cfg.tabs.length > 0) {
        const tabs = cfg.tabs as Partial<TodoTab>[];
        tabs.forEach((tab, index) => {
          const tabId = typeof tab?.id === 'string' && tab.id ? tab.id : `tab-${index}`;
          const tabName =
            typeof tab?.name === 'string' && tab.name.trim() ? tab.name.trim() : 'General';
          result.push({
            key: `${widget.id}::${tabId}`,
            widgetId: widget.id,
            name: multipleWidgets ? `${widgetTitle} · ${tabName}` : tabName,
            items: filterPendingItems(tab?.items),
          });
        });
      } else {
        result.push({
          key: `${widget.id}::default`,
          widgetId: widget.id,
          name: widgetTitle,
          items: filterPendingItems(cfg.items),
        });
      }
    }

    return result;
  }, [todoWidgets]);

  const totalPendingCount = useMemo(
    () => lists.reduce((sum, list) => sum + list.items.length, 0),
    [lists],
  );

  const visibleLists = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const scoped =
      selectedListKey === 'all'
        ? lists
        : lists.filter((list) => list.key === selectedListKey);

    return scoped
      .map((list) => {
        const filtered = normalizedQuery
          ? list.items.filter((item) => item.text.toLowerCase().includes(normalizedQuery))
          : list.items;
        return { ...list, items: filtered };
      })
      .filter((list) => list.items.length > 0);
  }, [lists, selectedListKey, searchQuery]);

  const handleSelect = useCallback(
    (item: TodoItem, widgetId: string) => {
      if (item.completed) return;
      const estimatedMinutes =
        item.estimatedTime != null
          ? item.estimatedTimeUnit === 'hr'
            ? item.estimatedTime * 60
            : item.estimatedTime
          : undefined;
      widgetBus.emit('task:select', {
        taskId: item.id,
        taskName: item.text,
        estimatedMinutes,
        widgetId,
        targetWidgetId,
      });
      onClose();
    },
    [onClose, targetWidgetId],
  );

  return createPortal(
    <div
      data-task-picker-modal="true"
      className="fixed inset-0 z-[var(--z-overlay)] flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Vincular tarea"
        className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[#2E2E33] bg-[#1A1A1D] text-[#EDEDED] shadow-2xl"
      >
        {/* Cabecera */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#2E2E33] bg-[#111112] px-4 select-none">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#2E2E33] bg-[#242429] text-[#FFC20D]">
              <FiClock size={14} />
            </div>
            <h2 className="text-sm font-semibold tracking-wide text-[#EDEDED]">
              Vincular tarea
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
            title="Cerrar"
            aria-label="Cerrar selector de tareas"
          >
            <FiX size={16} />
          </button>
        </div>

        {/* Filtros: selector de lista y búsqueda */}
        <div className="flex shrink-0 flex-col gap-2 border-b border-[#2E2E33] bg-[#111112]/60 px-4 py-2.5 sm:flex-row">
          <div className="relative flex-1 min-w-0">
            <FiFolder
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#FFC20D]"
            />
            <select
              value={selectedListKey}
              onChange={(e) => setSelectedListKey(e.target.value)}
              aria-label="Seleccionar lista de tareas"
              className="w-full appearance-none rounded-lg border border-[#2E2E33] bg-[#242429] py-1.5 pl-8 pr-7 text-xs font-medium text-[#EDEDED] outline-none transition-colors focus:border-[#FFC20D]/50 [color-scheme:dark] cursor-pointer"
            >
              <option value="all">Todas las listas ({totalPendingCount})</option>
              {lists.map((list) => (
                <option key={list.key} value={list.key}>
                  {list.name} ({list.items.length})
                </option>
              ))}
            </select>
            <FiChevronDown
              size={13}
              className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A1A1AA]"
            />
          </div>

          <div className="flex flex-1 items-center gap-1.5 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] px-2.5 py-1.5 transition-colors focus-within:border-[#FFC20D]/50">
            <FiSearch size={13} className="shrink-0 text-[#A1A1AA]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar tarea..."
              aria-label="Buscar tarea"
              className="w-full min-w-0 bg-transparent text-xs text-[#EDEDED] placeholder-[#A1A1AA]/50 outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Limpiar búsqueda"
                className="text-[#A1A1AA] hover:text-[#EDEDED] cursor-pointer"
              >
                <FiX size={12} />
              </button>
            )}
          </div>
        </div>

        {/* Lista de tareas */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {!loaded ? (
            <div className="flex flex-col gap-2" aria-hidden="true">
              <div className="skeleton h-10 w-full rounded-lg bg-[#242429]" />
              <div className="skeleton h-10 w-full rounded-lg bg-[#242429]" />
              <div className="skeleton h-10 w-2/3 rounded-lg bg-[#242429]" />
            </div>
          ) : lists.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#2E2E33] bg-[#242429] text-[#A1A1AA]/70">
                <FiList size={20} />
              </div>
              <p className="text-sm font-medium text-[#EDEDED]">
                No se encontraron listas de tareas
              </p>
              <p className="max-w-[22rem] text-xs text-[#A1A1AA]">
                Agrega tareas en tu widget To-Do List para poder vincularlas al temporizador.
              </p>
            </div>
          ) : visibleLists.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#2E2E33] bg-[#242429] text-[#A1A1AA]/70">
                <FiSearch size={18} />
              </div>
              <p className="text-sm font-medium text-[#EDEDED]">
                {searchQuery.trim()
                  ? 'Sin tareas que coincidan con la búsqueda'
                  : 'No hay tareas pendientes en esta lista'}
              </p>
              <p className="max-w-[22rem] text-xs text-[#A1A1AA]">
                {searchQuery.trim()
                  ? 'Prueba con otro texto o cambia el filtro de lista.'
                  : 'Selecciona otra lista o agrega una tarea pendiente.'}
              </p>
            </div>
          ) : (
            visibleLists.map((list) => (
              <div key={list.key} className="mb-4 last:mb-0">
                {(selectedListKey === 'all' || lists.length > 1) && (
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                      {list.name}
                    </h3>
                    <span className="rounded bg-[#242429] px-1.5 py-0.5 text-[10px] font-medium text-[#A1A1AA] tabular-nums">
                      {list.items.length}
                    </span>
                  </div>
                )}
                <ul className="flex flex-col gap-1.5">
                  {list.items.map((item) => {
                    const est = formatEstimatedTime(item.estimatedTime, item.estimatedTimeUnit);
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => handleSelect(item, list.widgetId)}
                          className="flex w-full items-center gap-2.5 rounded-lg border border-[#2E2E33] bg-[#242429] px-3 py-2 text-left transition-colors hover:border-[#FFC20D]/40 hover:bg-[#242429]/80 cursor-pointer"
                        >
                          <FiClock size={14} className="shrink-0 text-[#A1A1AA]" />
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#EDEDED]">
                            {item.text}
                          </span>
                          {est && (
                            <span className="shrink-0 rounded border border-[#2E2E33] bg-[#1A1A1D] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
                              {est}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

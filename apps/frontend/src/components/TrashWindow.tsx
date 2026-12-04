import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  FiX,
  FiTrash2,
  FiRotateCcw,
  FiClock,
  FiFolder,
  FiCheckSquare,
  FiCheckCircle,
  FiFileText,
} from 'react-icons/fi';
import { LuFlame } from 'react-icons/lu';
import type { TrashItemDto } from '@widget-master/shared';
import {
  fetchTrash,
  restoreTrashItem,
  deleteTrashItemForever,
  emptyTrash,
} from '../api/trash';
import { widgetBus } from '../widgets/widget-bus';

const PURGE_REFRESH_MS = 60 * 1000;

interface TrashWindowProps {
  onClose: () => void;
}

type TrashFilter = 'all' | 'tasks' | 'habits' | 'tabs' | 'notes';

function isCompletedTodoTask(item: TrashItemDto): boolean {
  if (item.type !== 'todo_task') return false;
  const rawItem = item.payload?.item;
  return Boolean(
    rawItem &&
      typeof rawItem === 'object' &&
      (rawItem as { completed?: unknown }).completed,
  );
}

function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return 'Recientemente';
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Hace un momento';
  if (mins < 60) return `Hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Hace ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'Hace 1 día' : `Hace ${days} días`;
}

function renderItemIcon(item: TrashItemDto) {
  if (item.type === 'todo_task') {
    return isCompletedTodoTask(item) ? (
      <FiCheckCircle size={16} className="text-emerald-400" />
    ) : (
      <FiCheckSquare size={16} className="text-[#FFC20D]" />
    );
  }
  if (item.type === 'todo_tab') {
    return <FiFolder size={16} className="text-[#FFC20D]" />;
  }
  if (item.type === 'pomodoro_tab') {
    return <FiClock size={16} className="text-[#FFC20D]" />;
  }
  if (item.type === 'habit') {
    return <LuFlame size={16} className="text-[#FFC20D]" />;
  }
  return <FiFileText size={16} className="text-[#A1A1AA]" />;
}

function renderItemBadge(item: TrashItemDto) {
  if (item.type === 'todo_task') {
    if (isCompletedTodoTask(item)) {
      return (
        <span className="shrink-0 rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
          Completada
        </span>
      );
    }
    return null;
  }
  if (item.type === 'todo_tab') {
    return (
      <span className="shrink-0 rounded border border-[#FFC20D]/30 bg-[#FFC20D]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#FFC20D]">
        Tab To-Do
      </span>
    );
  }
  if (item.type === 'pomodoro_tab') {
    return (
      <span className="shrink-0 rounded border border-[#FFC20D]/30 bg-[#FFC20D]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#FFC20D]">
        Tab Pomodoro
      </span>
    );
  }
  if (item.type === 'habit') {
    return (
      <span className="shrink-0 rounded border border-[#FFC20D]/30 bg-[#FFC20D]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#FFC20D]">
        Hábito
      </span>
    );
  }
  return (
    <span className="shrink-0 rounded border border-[#2E2E33] bg-[#1A1A1D] px-1.5 py-0.5 text-[10px] font-medium text-[#A1A1AA]">
      Nota
    </span>
  );
}

export function TrashWindow({ onClose }: TrashWindowProps) {
  const [items, setItems] = useState<TrashItemDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<TrashFilter>('all');
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchTrash()
      .then(setItems)
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, PURGE_REFRESH_MS);
    return () => clearInterval(interval);
  }, [load]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmEmpty) {
          setConfirmEmpty(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, confirmEmpty]);

  const counts = useMemo(
    () => ({
      all: items.length,
      tasks: items.filter((i) => i.type === 'todo_task').length,
      habits: items.filter((i) => i.type === 'habit').length,
      tabs: items.filter((i) => i.type === 'todo_tab' || i.type === 'pomodoro_tab').length,
      notes: items.filter((i) => i.type === 'note').length,
    }),
    [items],
  );

  const filteredItems = useMemo(() => {
    if (filter === 'all') return items;
    if (filter === 'tasks') return items.filter((i) => i.type === 'todo_task');
    if (filter === 'habits') return items.filter((i) => i.type === 'habit');
    if (filter === 'tabs') {
      return items.filter((i) => i.type === 'todo_tab' || i.type === 'pomodoro_tab');
    }
    return items.filter((i) => i.type === 'note');
  }, [items, filter]);

  const handleRestore = useCallback(async (item: TrashItemDto) => {
    setBusyId(item.id);
    try {
      const result = await restoreTrashItem(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      widgetBus.emit('trash:restored', result);
      if (result.type === 'note') {
        widgetBus.emit('notes:changed', { filename: result.filename });
      }
      widgetBus.emit('toast:show', {
        title: 'Elemento restaurado',
        body: item.title,
        variant: 'success',
      });
    } catch {
      widgetBus.emit('toast:show', {
        title: 'No se pudo restaurar el elemento',
        body: item.title,
        variant: 'info',
      });
    } finally {
      setBusyId(null);
    }
  }, []);

  const handleDeleteForever = useCallback(async (item: TrashItemDto) => {
    setBusyId(item.id);
    try {
      await deleteTrashItemForever(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
    } catch {
      widgetBus.emit('toast:show', {
        title: 'No se pudo eliminar definitivamente',
        body: item.title,
        variant: 'info',
      });
    } finally {
      setBusyId(null);
    }
  }, []);

  const handleEmptyTrash = useCallback(async () => {
    setEmptying(true);
    try {
      await emptyTrash();
      setItems([]);
      setConfirmEmpty(false);
      widgetBus.emit('toast:show', {
        title: 'Papelera vaciada',
        variant: 'success',
      });
    } catch {
      widgetBus.emit('toast:show', {
        title: 'No se pudo vaciar la papelera',
        variant: 'info',
      });
    } finally {
      setEmptying(false);
    }
  }, []);

  const filterTabs: { key: TrashFilter; label: string; count: number }[] = [
    { key: 'all', label: 'Todos', count: counts.all },
    { key: 'tasks', label: 'Tareas', count: counts.tasks },
    { key: 'habits', label: 'Hábitos', count: counts.habits },
    { key: 'tabs', label: 'Tabs', count: counts.tabs },
    { key: 'notes', label: 'Notas', count: counts.notes },
  ];

  return (
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Papelera"
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#2E2E33] bg-[#1A1A1D] text-[#EDEDED] shadow-2xl"
      >
        {/* Cabecera */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#2E2E33] bg-[#111112] px-4 select-none">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#2E2E33] bg-[#242429] text-[#FFC20D]">
              <FiTrash2 size={14} />
            </div>
            <h2 className="text-sm font-semibold text-[#EDEDED] tracking-wide">Papelera</h2>
            <span className="rounded-full border border-[#2E2E33] bg-[#242429] px-2 py-0.5 text-[11px] font-medium text-[#A1A1AA] tabular-nums">
              {items.length}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {items.length > 0 &&
              (confirmEmpty ? (
                <div className="flex items-center gap-1.5 rounded-lg border border-danger/40 bg-[#242429] px-2 py-1">
                  <span className="text-[11px] text-[#EDEDED]">¿Vaciar todo?</span>
                  <button
                    type="button"
                    disabled={emptying}
                    onClick={() => void handleEmptyTrash()}
                    className="rounded bg-danger px-2 py-0.5 text-[11px] font-medium text-white hover:bg-danger/85 disabled:opacity-50 cursor-pointer"
                  >
                    Vaciar
                  </button>
                  <button
                    type="button"
                    disabled={emptying}
                    onClick={() => setConfirmEmpty(false)}
                    className="rounded border border-[#2E2E33] bg-[#1A1A1D] px-2 py-0.5 text-[11px] text-[#A1A1AA] hover:text-[#EDEDED] disabled:opacity-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmEmpty(true)}
                  className="flex items-center gap-1.5 rounded-lg border border-[#2E2E33] bg-[#242429] px-2.5 py-1 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-danger/40 hover:bg-danger/10 hover:text-danger cursor-pointer"
                >
                  <FiTrash2 size={12} />
                  Vaciar papelera
                </button>
              ))}

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#A1A1AA] transition-colors hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
              title="Cerrar papelera"
              aria-label="Cerrar papelera"
            >
              <FiX size={16} />
            </button>
          </div>
        </div>

        {/* Filtros por categoría */}
        <div className="flex shrink-0 items-center gap-1.5 border-b border-[#2E2E33] bg-[#1A1A1D] px-4 py-2.5 overflow-x-auto">
          {filterTabs.map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors cursor-pointer shrink-0 ${
                  active
                    ? 'border-[#FFC20D]/40 bg-[#FFC20D]/15 font-semibold text-[#FFC20D]'
                    : 'border-[#2E2E33] bg-[#242429] font-medium text-[#A1A1AA] hover:border-[#3B3B42] hover:text-[#EDEDED]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded px-1 text-[10px] tabular-nums ${
                    active ? 'bg-[#FFC20D]/20 text-[#FFC20D]' : 'bg-[#1A1A1D] text-[#A1A1AA]'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Lista de elementos */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {!loaded ? (
            <div className="flex flex-col gap-2.5" aria-hidden="true">
              <div className="skeleton h-14 w-full rounded-lg bg-[#242429]" />
              <div className="skeleton h-14 w-full rounded-lg bg-[#242429]" />
              <div className="skeleton h-14 w-3/4 rounded-lg bg-[#242429]" />
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-[#A1A1AA]">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[#2E2E33] bg-[#242429] text-[#A1A1AA]/70">
                <FiTrash2 size={22} />
              </div>
              <p className="text-sm font-medium text-[#EDEDED]">
                {items.length === 0
                  ? 'La papelera está vacía'
                  : 'No hay elementos en esta categoría'}
              </p>
              <p className="mt-1 max-w-[24rem] text-center text-xs text-[#A1A1AA]">
                {items.length === 0
                  ? 'Las tareas, tabs y notas eliminadas se guardan aquí durante 30 días.'
                  : 'Prueba otro filtro para ver el resto de elementos eliminados.'}
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {filteredItems.map((item) => {
                const isBusy = busyId === item.id || emptying;
                return (
                  <li
                    key={item.id}
                    className="flex items-center gap-3 rounded-lg border border-[#2E2E33] bg-[#242429] p-3 transition-colors hover:border-[#3B3B42]"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2E2E33] bg-[#1A1A1D]">
                      {renderItemIcon(item)}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <p className="truncate text-sm font-medium text-[#EDEDED]">
                          {item.title}
                        </p>
                        {renderItemBadge(item)}
                      </div>
                      {item.subtitle && (
                        <p className="mt-0.5 line-clamp-1 text-xs text-[#A1A1AA]">
                          {item.subtitle}
                        </p>
                      )}
                      <p className="mt-0.5 text-[11px] text-[#A1A1AA]/75">
                        {formatRelativeTime(item.deletedAt)}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRestore(item)}
                        className="flex items-center gap-1.5 rounded-lg border border-[#2E2E33] bg-[#1A1A1D] px-2.5 py-1.5 text-xs font-medium text-[#EDEDED] transition-colors hover:border-[#FFC20D]/40 hover:text-[#FFC20D] disabled:opacity-40 cursor-pointer"
                        title="Restaurar elemento"
                      >
                        <FiRotateCcw size={13} />
                        <span>Restaurar</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDeleteForever(item)}
                        className="flex items-center justify-center rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-1.5 text-[#A1A1AA] transition-colors hover:border-danger/50 hover:bg-danger/15 hover:text-danger disabled:opacity-40 cursor-pointer"
                        title="Eliminar definitivamente"
                        aria-label={`Eliminar definitivamente ${item.title}`}
                      >
                        <FiTrash2 size={13} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Pie informativo */}
        {items.length > 0 && (
          <div className="shrink-0 border-t border-[#2E2E33] bg-[#111112]/60 px-4 py-2 text-[11px] text-[#A1A1AA]">
            Los elementos se eliminan automáticamente después de 30 días en la papelera.
          </div>
        )}
      </div>
    </div>
  );
}

import { memo, useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { FiPlus } from 'react-icons/fi';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, useSortable, rectSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import * as trashApi from '../../api/trash';
import { widgetBus } from '../widget-bus';
import {
  type HabitItem,
  computeHabitStreak,
  formatFrequencyLabel,
  formatHabitDate,
  isHabitCompletedOnDate,
  syncCompletedDatesForDate,
} from './habit-streak-utils';

interface HabitTrackerConfig {
  title?: string;
  habits?: HabitItem[];
}

interface HabitTrackerWidgetProps {
  config: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
}

function genId(prefix = 'habit'): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

function ensureUniqueIds(habits: HabitItem[]): HabitItem[] {
  const seen = new Set<string>();
  let hasDuplicates = false;

  const sanitized = habits.map((habit) => {
    if (!habit || !habit.id || seen.has(habit.id)) {
      hasDuplicates = true;
      return {
        ...habit,
        id: genId('habit'),
        name: habit?.name ?? '',
        completedDates: Array.isArray(habit?.completedDates) ? habit.completedDates : [],
      };
    }
    seen.add(habit.id);
    return habit;
  });

  return hasDuplicates ? sanitized : habits;
}

const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function getMonthGrid(): { date: string; day: number; empty: boolean }[][] {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const cells: { date: string; day: number; empty: boolean }[] = [];

  for (let i = 0; i < firstDay; i++) {
    cells.push({ date: '', day: 0, empty: true });
  }

  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ date: formatHabitDate(new Date(year, month, d)), day: d, empty: false });
  }

  const rows: { date: string; day: number; empty: boolean }[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    rows.push(cells.slice(i, i + 7));
  }
  return rows;
}

const MONTH_GRID = getMonthGrid();

const SortableHabit = memo(function SortableHabit({
  habit,
  toggleToday,
  toggleDate,
  editHabit,
  removeHabit,
  logValue,
}: {
  habit: HabitItem;
  toggleToday: (id: string) => void;
  toggleDate: (id: string, date: string) => void;
  editHabit: (id: string, name: string) => void;
  removeHabit: (id: string) => void;
  logValue: (id: string, date: string, value: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: habit.id,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [editText, setEditText] = useState(habit.name);
  const editInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing && editInputRef.current) editInputRef.current.focus();
  }, [editing]);
  const today = useMemo(() => formatHabitDate(new Date()), []);
  const isCompletedToday = isHabitCompletedOnDate(habit, today);
  const { streak } = useMemo(() => computeHabitStreak(habit), [habit]);
  const monthGrid = MONTH_GRID;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className="group/item cursor-grab active:cursor-grabbing rounded px-0.5 py-1 hover:bg-[#242429]/60"
    >
      <div className="flex items-center gap-2">
        {habit.mode === 'quantitative' ? (
          <div className="ml-1 flex items-center gap-1 shrink-0">
            <input
              type="number"
              min={0}
              step={1}
              value={habit.completions?.[today] ?? ''}
              placeholder={String(habit.targetValue ?? 1)}
              onChange={(e) => {
                const val = e.target.value === '' ? 0 : Number(e.target.value);
                logValue(habit.id, today, val);
              }}
              className="w-8 rounded-none border-0 border-b border-[#2E2E33] bg-transparent px-1 py-0.5 text-xs text-[#EDEDED] outline-none focus:border-[#FFC20D] transition-colors [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              aria-label={`Log value for "${habit.name}"`}
            />
            {habit.unit && (
              <span className="text-xs text-[#A1A1AA]">{habit.unit}</span>
            )}
          </div>
        ) : (
          <input
            type="checkbox"
            checked={isCompletedToday}
            onChange={() => toggleToday(habit.id)}
            className="ml-1 h-5 w-5 shrink-0 cursor-pointer appearance-none rounded border border-[#3B3B42] bg-[#242429] transition-all checked:border-[#FFC20D] checked:bg-[#FFC20D] checked:bg-[url('data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%20fill=%27none%27%20stroke=%27%23111112%27%20stroke-width=%272.5%27%20stroke-linecap=%27round%27%20stroke-linejoin=%27round%27%3E%3Cpath%20d=%27M3.5%208.5l3%203%206-7%27/%3E%3C/svg%3E')] checked:bg-center checked:bg-no-repeat checked:bg-[length:14px_14px] hover:border-[#A1A1AA]"
            aria-label={`Mark "${habit.name}" as completed`}
          />
        )}
        <div className="flex-1 flex items-center gap-2 min-w-0 overflow-hidden">
          {editing ? (
            <div className="relative inline-flex min-w-0 max-w-full items-center">
              <span
                aria-hidden="true"
                className="invisible whitespace-pre px-1 py-0.5 pr-1.5 text-sm min-w-[2ch] max-w-full overflow-hidden"
              >
                {editText || ' '}
              </span>
              <input
                ref={editInputRef}
                type="text"
                size={1}
                value={editText}
                spellCheck={false}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => setEditText(e.target.value)}
                onBlur={() => {
                  editHabit(habit.id, editText);
                  setEditing(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    editHabit(habit.id, editText);
                    setEditing(false);
                  }
                  if (e.key === 'Escape') {
                    setEditText(habit.name);
                    setEditing(false);
                  }
                }}
                className="absolute inset-0 w-full min-w-0 rounded-none border-0 border-b border-[#FFC20D] bg-transparent px-1 py-0.5 text-sm text-[#EDEDED] outline-none"
                aria-label="Edit habit name"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setEditText(habit.name);
                setEditing(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setEditText(habit.name);
                  setEditing(true);
                }
              }}
              className="min-w-0 max-w-full text-sm text-[#EDEDED] cursor-text truncate bg-transparent border-none p-0 text-left"
            >
              {habit.name}
            </button>
          )}
          {streak >= 2 && (
            <span className="shrink-0 font-mono text-sm font-bold tracking-tight text-[#FFC20D] tabular-nums">
              &#x1F525;{streak}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => removeHabit(habit.id)}
          className="invisible group-hover/item:visible text-xs text-[#A1A1AA] hover:text-danger mr-1"
        >
          &#x2715;
        </button>
      </div>
      {/*
       * La tira de dias es flexible y no fija a proposito: con `w-5` la tarjeta no
       * bajaba de 206px de ancho minimo (7*20 + 6 gaps + pl-6 + el boton), y eso
       * era lo que dejaba a la grilla en una sola columna hasta las 6 celdas; bajar
       * el `minmax` de arriba solo no alcanzaba. `flex-1` con `max-w-5` la deja
       * igual a 20px cuando hay lugar y la encoge a ~13px cuando dos columnas se
       * reparten 155px; `min-w-0` es lo que le permite bajar del ancho del numero.
       */}
      <div className="flex items-center gap-1 pl-6 mt-1">
        {DAY_LABELS.map((l) => (
          <span key={l} className="flex-1 min-w-0 max-w-5 text-center text-[9px] text-[#A1A1AA]">
            {l}
          </span>
        ))}
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="ml-1 text-xs text-[#A1A1AA] hover:text-[#EDEDED]"
        >
          {expanded ? '\u25B2' : '\u25BC'}
        </button>
      </div>
      {(expanded
        ? monthGrid
        : [monthGrid.find((row) => row.some((c) => !c.empty && c.date === today)) ?? monthGrid[0]]
      ).map((row, ri) => {
        const rowIndex = expanded ? ri : monthGrid.indexOf(row);
        return (
          <div key={rowIndex} className="flex items-center gap-1 pl-6 mt-0.5">
            {row.map((cell) => {
              if (cell.empty) {
                return <div key={`e${rowIndex}${cell.day}`} className="h-5 flex-1 min-w-0 max-w-5" />;
              }
              const completed = isHabitCompletedOnDate(habit, cell.date);
              return (
                <button
                  type="button"
                  key={cell.date}
                  onClick={() => {
                    if (habit.mode === 'quantitative') {
                      const current = habit.completions?.[cell.date] ?? 0;
                      const target = habit.targetValue ?? 1;
                      logValue(habit.id, cell.date, current >= target ? 0 : target);
                    } else {
                      toggleDate(habit.id, cell.date);
                    }
                  }}
                  className={`flex flex-1 min-w-0 max-w-5 items-center justify-center h-5 rounded text-[10px] cursor-pointer select-none ${
                    cell.date === today ? 'ring-1 ring-[#FFC20D]' : ''
                  } ${
                    completed
                      ? 'bg-[#FFC20D] text-[#111112] hover:bg-[#E6AD05] font-semibold'
                      : 'border border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED]'
                  }`}
                  title={cell.date}
                  aria-label={`${cell.date} - ${completed ? 'completed' : 'not completed'}`}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
});

export const HabitTrackerWidget = memo(function HabitTrackerWidget({
  config,
  onConfigChange,
}: HabitTrackerWidgetProps) {
  const { habits: rawHabits = [] } = (config ?? {}) as HabitTrackerConfig;
  const [newName, setNewName] = useState('');
  const [newMode, setNewMode] = useState<'binary' | 'quantitative'>('binary');
  const [newUnit, setNewUnit] = useState('');
  const [newTarget, setNewTarget] = useState(1);

  const habits = useMemo(() => ensureUniqueIds(rawHabits), [rawHabits]);

  useEffect(() => {
    if (habits !== rawHabits) {
      onConfigChange({ ...config, habits });
    }
  }, [habits, rawHabits, config, onConfigChange]);

  const commitHabits = useCallback(
    (nextHabits: HabitItem[]) => {
      onConfigChange({ ...config, habits: nextHabits });
      widgetBus.emit('habits:changed', { habits: nextHabits, source: 'dashboard' });
    },
    [config, onConfigChange],
  );

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const addHabit = useCallback(() => {
    if (!newName.trim()) return;
    const newHabit: HabitItem = {
      id: genId(),
      name: newName.trim(),
      completedDates: [],
    };
    if (newMode === 'quantitative') {
      newHabit.mode = 'quantitative';
      newHabit.unit = newUnit.trim() || undefined;
      newHabit.targetValue = newTarget >= 1 ? newTarget : 1;
      newHabit.completions = {};
    }
    commitHabits([...habits, newHabit]);
    setNewName('');
    setNewUnit('');
    setNewTarget(1);
  }, [newName, newMode, newUnit, newTarget, habits, commitHabits]);

  const toggleToday = useCallback(
    (id: string) => {
      const today = formatHabitDate(new Date());
      commitHabits(
        habits.map((h) => {
          if (h.id !== id) return h;
          if (h.mode === 'quantitative') {
            const target = h.targetValue ?? 1;
            const current = h.completions?.[today] ?? 0;
            const newVal = current >= target ? 0 : target;
            const newCompletions = { ...h.completions, [today]: newVal };
            if (newVal === 0) delete newCompletions[today];
            const newCompletedDates = syncCompletedDatesForDate(h, today, newCompletions);
            return { ...h, completions: newCompletions, completedDates: newCompletedDates };
          }
          return {
            ...h,
            completedDates: h.completedDates.includes(today)
              ? h.completedDates.filter((d) => d !== today)
              : [...h.completedDates, today],
          };
        }),
      );
    },
    [habits, commitHabits],
  );

  const toggleDate = useCallback(
    (id: string, date: string) => {
      commitHabits(
        habits.map((h) => {
          if (h.id !== id) return h;
          if (h.mode === 'quantitative') {
            const target = h.targetValue ?? 1;
            const current = h.completions?.[date] ?? 0;
            const newVal = current >= target ? 0 : target;
            const newCompletions = { ...h.completions, [date]: newVal };
            if (newVal === 0) delete newCompletions[date];
            const newCompletedDates = syncCompletedDatesForDate(h, date, newCompletions);
            return { ...h, completions: newCompletions, completedDates: newCompletedDates };
          }
          return {
            ...h,
            completedDates: h.completedDates.includes(date)
              ? h.completedDates.filter((d) => d !== date)
              : [...h.completedDates, date],
          };
        }),
      );
    },
    [habits, commitHabits],
  );

  const logValue = useCallback(
    (id: string, date: string, value: number) => {
      commitHabits(
        habits.map((h) => {
          if (h.id !== id || h.mode !== 'quantitative') return h;
          const newCompletions = { ...h.completions, [date]: value };
          if (value === 0) delete newCompletions[date];
          const newCompletedDates = syncCompletedDatesForDate(h, date, newCompletions);
          return { ...h, completions: newCompletions, completedDates: newCompletedDates };
        }),
      );
    },
    [habits, commitHabits],
  );

  const editHabit = useCallback(
    (id: string, name: string) => {
      commitHabits(habits.map((h) => (h.id === id ? { ...h, name } : h)));
    },
    [habits, commitHabits],
  );

  const removeHabit = useCallback(
    (id: string) => {
      const target = habits.find((h) => h.id === id);
      commitHabits(habits.filter((h) => h.id !== id));
      if (target) {
        void trashApi
          .createTrashItem({
            type: 'habit',
            title: target.name,
            subtitle: formatFrequencyLabel(target),
            payload: { habit: target },
          })
          .catch(() => {});
      }
    },
    [habits, commitHabits],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const oldIndex = habits.findIndex((h) => h.id === active.id);
      const newIndex = habits.findIndex((h) => h.id === over.id);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...habits];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved);

      commitHabits(reordered);
    },
    [habits, commitHabits],
  );

  return (
    <div className="flex h-full flex-col gap-1">
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={habits.map((h) => h.id)} strategy={rectSortingStrategy}>
          <div
            className="max-h-[400px] flex-1 content-start items-start gap-x-2 gap-y-0.5 overflow-auto"
            style={{
              display: 'grid',
              /*
               * 150px es lo que hace entrar DOS columnas a 4 celdas. El cuerpo del
               * widget es `p-3` (24px) mas borde, o sea 318px utiles a 4 celdas
               * (344px), y dos columnas con `gap-x-2` necesitan 2*150 + 8 = 308. Con
               * los 230px de antes la segunda columna no aparecia hasta las 6 celdas:
               * 468px no entran en 5 (406px utiles).
               *
               * El `auto-fit` sigue mandando por arriba: a 6 celdas entran 3
               * (3*150 + 16 = 466 <= 494px) y a 8, cuatro.
               */
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(150px, 100%), 1fr))',
            }}
          >
            {habits.map((habit) => (
              <SortableHabit
                key={habit.id}
                habit={habit}
                toggleToday={toggleToday}
                toggleDate={toggleDate}
                editHabit={editHabit}
                removeHabit={removeHabit}
                logValue={logValue}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          addHabit();
        }}
        className="border-t border-[#2E2E33] pt-1.5 flex items-center gap-1.5"
      >
        <input
          value={newName}
          spellCheck={false}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Add a habit..."
          className="flex-1 min-w-0 rounded-none border-0 border-b border-[#2E2E33] bg-transparent px-1 py-1 text-xs text-[#EDEDED] outline-none focus:border-[#FFC20D] placeholder-[#A1A1AA]/40 transition-colors"
          aria-label="New habit name"
        />
        <button
          type="button"
          onClick={() => setNewMode(newMode === 'binary' ? 'quantitative' : 'binary')}
          className={`shrink-0 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors cursor-pointer ${
            newMode === 'quantitative'
              ? 'bg-[#FFC20D]/15 text-[#FFC20D] border border-[#FFC20D]/30 font-semibold'
              : 'border border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED]'
          }`}
        >
          {newMode === 'binary' ? 'Bin' : 'Num'}
        </button>
        {newMode === 'quantitative' && (
          <>
            <input
              type="number"
              min={1}
              step={1}
              value={newTarget}
              onChange={(e) => setNewTarget(Number(e.target.value) || 1)}
              className="w-10 shrink-0 rounded-none border-0 border-b border-[#2E2E33] bg-transparent px-1 py-1 text-[10px] text-[#EDEDED] outline-none focus:border-[#FFC20D] transition-colors [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              aria-label="Target value"
            />
            <input
              value={newUnit}
              spellCheck={false}
              onChange={(e) => setNewUnit(e.target.value)}
              placeholder="unit"
              className="w-12 shrink-0 rounded-none border-0 border-b border-[#2E2E33] bg-transparent px-1 py-1 text-[10px] text-[#EDEDED] outline-none focus:border-[#FFC20D] placeholder-[#A1A1AA]/40 transition-colors"
              aria-label="Unit"
            />
          </>
        )}
        <button
          type="submit"
          title="Add habit"
          className="shrink-0 rounded border border-[#2E2E33] bg-[#242429] p-1 text-[#A1A1AA] hover:text-[#EDEDED] hover:bg-[#2E2E33] disabled:opacity-30 cursor-pointer"
          disabled={!newName.trim()}
          aria-label="Add habit"
        >
          <FiPlus size={16} />
        </button>
      </form>
    </div>
  );
});


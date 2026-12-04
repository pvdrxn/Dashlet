import {
  Fragment,
  memo,
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  FiBell,
  FiCalendar,
  FiChevronDown,
  FiChevronRight,
  FiCornerDownRight,
  FiPlus,
  FiTag,
  FiTrash2,
  FiClock,
  FiX,
} from 'react-icons/fi';
import { tagColorHex, type TagDto, type CreateTrashItemDto } from '@widget-master/shared';
import { widgetBus } from '../widget-bus';
import { WidgetInternalTabs } from '../../components/WidgetInternalTabs';
import { linkedTaskIds } from '../pomodoro/timer';
import * as calendarApi from '../../api/calendar';
import * as tagsApi from '../../api/tags';
import * as trashApi from '../../api/trash';
import {
  REMINDER_OPTIONS,
  requestReminderPermissionIfNeeded,
} from '../../hooks/useEventReminders';
import {
  dateKey,
  formatHour,
  nextHalfHourMin,
  parseTimeToMin,
} from '../../views/calendar/date-utils';
import {
  estimatedMinutesOf,
  extractPendingTodos,
  genTodoId,
  removeTodoFromConfig,
  type TodoItem,
  type TodoTab,
} from './todo-utils';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

export type { TodoTab };

interface TaskRowProps {
  item: TodoItem;
  level: number;
  childCount: number;
  completedChildCount: number;
  isActive: boolean;
  toggleItem: (id: string) => void;
  removeItem: (id: string) => void;
  editItem: (id: string, text: string) => void;
  onEditUrgency: (id: string) => void;
  onEditEstimatedTime: (id: string, time: number | undefined, unit: 'min' | 'hr' | undefined) => void;
  onLinkTask: (id: string, text: string, estimatedTime?: number, estimatedTimeUnit?: 'min' | 'hr') => void;
  onScheduleTask: (item: TodoItem, anchorRect: DOMRect) => void;
  toggleIndent: (id: string) => void;
  toggleCollapse: (id: string) => void;
}

interface TodoListConfig {
  title?: string;
  items?: TodoItem[];
  tabs?: TodoTab[];
  activeTabId?: string;
  activeTaskId?: string;
}

interface TodoListWidgetProps {
  config: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
  widgetId?: string;
}

function ensureUniqueIds(items: TodoItem[]): TodoItem[] {
  const seen = new Set<string>();
  let hasDuplicates = false;

  const sanitized = items.map((item) => {
    if (!item || !item.id || seen.has(item.id)) {
      hasDuplicates = true;
      return {
        id: genTodoId('todo'),
        text: item?.text ?? '',
        completed: Boolean(item?.completed),
        completedAt: item?.completedAt ?? undefined,
        parentId: item?.parentId ?? undefined,
        collapsed: Boolean(item?.collapsed),
        urgency: item?.urgency,
        estimatedTime: item?.estimatedTime,
        estimatedTimeUnit: item?.estimatedTimeUnit,
      };
    }
    seen.add(item.id);
    return item;
  });

  return hasDuplicates ? sanitized : items;
}

function buildChildrenMap(items: TodoItem[]): Map<string, TodoItem[]> {
  const map = new Map<string, TodoItem[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const siblings = map.get(item.parentId);
    if (siblings) {
      siblings.push(item);
    } else {
      map.set(item.parentId, [item]);
    }
  }
  return map;
}

function toTreeOrder(items: TodoItem[]): TodoItem[] {
  const childrenMap = buildChildrenMap(items);
  const ids = new Set(items.map((i) => i.id));
  const roots = items.filter((i) => !i.parentId || !ids.has(i.parentId));
  const ordered: TodoItem[] = [];
  const visit = (item: TodoItem) => {
    ordered.push(item);
    for (const child of childrenMap.get(item.id) ?? []) visit(child);
  };
  for (const root of roots) visit(root);
  return ordered;
}

function getCompletedItemIds(items: TodoItem[], childrenMap: Map<string, TodoItem[]>): Set<string> {
  const ids = new Set(items.map((i) => i.id));
  const isRoot = (item: TodoItem) => !item.parentId || !ids.has(item.parentId);
  const excludedIds = new Set<string>();
  const collect = (parentId: string) => {
    for (const child of childrenMap.get(parentId) ?? []) {
      if (excludedIds.has(child.id)) continue;
      excludedIds.add(child.id);
      collect(child.id);
    }
  };
  for (const root of items) {
    if (root.completed && isRoot(root)) {
      excludedIds.add(root.id);
      collect(root.id);
    }
  }
  return excludedIds;
}

function AutoGrowInput({
  value,
  inputRef,
  minWidth = 48,
  maxWidth = 240,
  expand = false,
  className = '',
  placeholder,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  inputRef?: RefObject<HTMLInputElement | null>;
  minWidth?: number;
  maxWidth?: number | string;
  expand?: boolean;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (spanRef.current) setWidth(spanRef.current.offsetWidth);
  }, [value, placeholder]);

  const fontClass = className.includes('text-xs') ? 'text-xs' : 'text-sm';
  const paddingClass = className.includes('px-2') ? 'px-2' : 'px-1';
  const verticalPadClass = className.includes('py-1') ? 'py-1' : 'py-0.5';

  return (
    <div
      className={`relative inline-block ${expand ? 'min-w-0 flex-1' : ''}`}
      style={
        expand
          ? undefined
          : { width: Math.max(width, minWidth), minWidth, maxWidth }
      }
    >
      <span
        ref={spanRef}
        aria-hidden
        className={`invisible inline-block whitespace-pre ${fontClass} ${paddingClass} ${verticalPadClass} border border-transparent`}
      >
        {value || placeholder || ''}
      </span>
      <input
        {...rest}
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        className={`absolute inset-0 w-full ${className}`}
      />
    </div>
  );
}

const urgencyLabels: Record<number, string> = { 1: 'Low', 2: 'Medium', 3: 'High' };

/*
 * Urgencia = rampa de prioridad. Antes era gris / orange / red: tres tonos
 * distintos para tres niveles de lo mismo. Ahora sube el brillo dentro de un
 * solo tono, asi que "mucho de lo mismo" se distingue de "poco de lo mismo".
 */
function getUrgencyClass(urgency: 1 | 2 | 3): string {
  switch (urgency) {
    case 1:
      return 'bg-p1/15 text-p1';
    case 2:
      return 'bg-p2/15 text-p2';
    case 3:
      return 'bg-p3/20 text-p3';
  }
}

function getUrgencyLabel(urgency: 1 | 2 | 3): string {
  return urgencyLabels[urgency];
}

const TaskRowContent = memo(function TaskRowContent({
  item,
  level,
  childCount,
  completedChildCount,
  editing,
  onEditingChange,
  isActive,
  toggleItem,
  removeItem,
  editItem,
  onEditUrgency,
  onEditEstimatedTime,
  onLinkTask,
  onScheduleTask,
  toggleIndent,
  toggleCollapse,
}: {
  item: TodoItem;
  level: number;
  childCount: number;
  completedChildCount: number;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  isActive: boolean;
  toggleItem: (id: string) => void;
  removeItem: (id: string) => void;
  editItem: (id: string, text: string) => void;
  onEditUrgency: (id: string) => void;
  onEditEstimatedTime: (id: string, time: number | undefined, unit: 'min' | 'hr' | undefined) => void;
  onLinkTask: (id: string, text: string, estimatedTime?: number, estimatedTimeUnit?: 'min' | 'hr') => void;
  onScheduleTask: (item: TodoItem, anchorRect: DOMRect) => void;
  toggleIndent: (id: string) => void;
  toggleCollapse: (id: string) => void;
}) {
  const [editText, setEditText] = useState(item.text);
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setEditText(item.text);
  }, [item.text]);

  useEffect(() => {
    if (editing && editInputRef.current) editInputRef.current.focus();
  }, [editing]);

  return (
    <>
      <button
        type="button"
        onClick={() => toggleIndent(item.id)}
        style={{ left: 4 + level * 20 }}
        title={item.parentId ? 'Outdent (make it a task)' : 'Indent (make it a subtask)'}
        className={`absolute top-1/2 -translate-y-1/2 flex items-center px-0 leading-none ${
          item.parentId
            ? 'text-gray-400'
            : 'invisible text-gray-600 group-hover/item:visible hover:text-gray-300'
        }`}
        aria-label={
          item.parentId
            ? `Convert subtask ${item.text} to a task`
            : `Convert task ${item.text} to a subtask`
        }
      >
        <FiCornerDownRight size={15} />
      </button>
      <input
        type="checkbox"
        checked={item.completed}
        onChange={() => toggleItem(item.id)}
        className="h-4 w-4 shrink-0 cursor-pointer appearance-none rounded border border-[#3B3B42] bg-[#242429] transition-all duration-75 active:scale-90 checked:border-[#FFC20D] checked:bg-[#FFC20D] checked:bg-[url('data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%20fill=%27none%27%20stroke=%27%23111112%27%20stroke-width=%272.5%27%20stroke-linecap=%27round%27%20stroke-linejoin=%27round%27%3E%3Cpath%20d=%27M3.5%208.5l3%203%206-7%27/%3E%3C/svg%3E')] checked:bg-center checked:bg-no-repeat checked:bg-[length:12px_12px] hover:border-[#A1A1AA]"
        aria-label={`Mark "${item.text}" as completed`}
      />
      {editing ? (
        <>
          <AutoGrowInput
            inputRef={editInputRef}
            value={editText}
            minWidth={48}
            maxWidth="calc(100% - 5rem)"
            onChange={(e) => setEditText(e.target.value)}
            onBlur={() => {
              if (editText.trim() !== item.text) {
                editItem(item.id, editText.trim());
              }
              onEditingChange(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (editText.trim() !== item.text) {
                  editItem(item.id, editText.trim());
                }
                onEditingChange(false);
              }
              if (e.key === 'Escape') {
                setEditText(item.text);
                onEditingChange(false);
              }
            }}
            className="rounded-none border-0 border-b border-[#FFC20D] bg-transparent px-1 py-0.5 text-sm text-[#EDEDED] outline-none"
            aria-label="Edit task text"
          />
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => {
              setEditText(item.text);
              onEditingChange(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setEditText(item.text);
                onEditingChange(true);
              }
            }}
            className={`min-w-0 flex-1 cursor-text break-words bg-transparent p-0 text-left text-sm transition-all duration-200 ${
              item.completed ? 'text-[#71717A] line-through' : 'text-[#EDEDED]'
            }`}
          >
            {item.text}
          </button>
          {item.urgency != null && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onEditUrgency(item.id);
              }}
              className={`inline-flex items-center rounded px-1 text-xs font-medium ${getUrgencyClass(item.urgency)} cursor-pointer hover:opacity-80 shrink-0`}
            >
              {getUrgencyLabel(item.urgency)}
            </button>
          )}
          {item.estimatedTime != null && item.estimatedTime > 0 && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onEditEstimatedTime(item.id, undefined, undefined);
              }}
              className="inline-flex items-center rounded bg-gray-600/40 px-1 text-xs text-gray-400 cursor-pointer hover:bg-gray-600/60 shrink-0"
              title="Click to remove time estimate"
            >
              {item.estimatedTime} {item.estimatedTimeUnit}
            </button>
          )}
        </>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        {childCount > 0 && (
          <button
            type="button"
            onClick={() => toggleCollapse(item.id)}
            className="flex items-center text-gray-400 hover:text-gray-200"
            aria-label={
              item.collapsed
                ? `Expand subtasks of ${item.text}`
                : `Collapse subtasks of ${item.text}`
            }
          >
            {item.collapsed ? <FiChevronDown size={16} /> : <FiChevronRight size={16} />}
          </button>
        )}
        {childCount > 0 && (
          <span className="rounded-full bg-gray-600/50 px-1.5 text-xs leading-4 text-gray-300 tabular-nums">
            {completedChildCount}/{childCount}
          </span>
        )}
        {!item.completed && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onScheduleTask(item, e.currentTarget.getBoundingClientRect());
            }}
            className="invisible text-base text-[#A1A1AA] group-hover/item:visible hover:text-[#FFC20D] shrink-0 cursor-pointer"
            title="Agendar en calendario"
            aria-label={`Agendar "${item.text}" en calendario`}
          >
            <FiCalendar size={13} />
          </button>
        )}
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onLinkTask(item.id, item.text, item.estimatedTime, item.estimatedTimeUnit);
          }}
          className={`invisible text-base group-hover/item:visible shrink-0 ${
            isActive ? 'text-p2' : 'text-gray-500 hover:text-p2'
          }`}
          title={isActive ? 'Active task' : 'Start timer for this task'}
          aria-label={`Start timer for ${item.text}`}
        >
          <FiClock size={13} />
        </button>
        <button
          type="button"
          onClick={() => removeItem(item.id)}
          className="invisible mr-1 text-base text-gray-500 group-hover/item:visible hover:text-danger cursor-pointer"
          aria-label={`Delete task ${item.text}`}
        >
          <FiTrash2 size={13} />
        </button>
      </div>
    </>
  );
});

const SortableItem = memo(function SortableItem({
  item,
  level,
  childCount,
  completedChildCount,
  isActive,
  toggleItem,
  removeItem,
  editItem,
  onEditUrgency,
  onEditEstimatedTime,
  onLinkTask,
  onScheduleTask,
  toggleIndent,
  toggleCollapse,
  activeId,
  parentMap,
  transformMapRef,
}: TaskRowProps & {
  activeId: string | null;
  parentMap: Map<string, string | undefined>;
  transformMapRef: React.MutableRefObject<Map<string, { x: number; y: number } | null>>;
}) {
  const [editing, setEditing] = useState(false);

  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: editing,
  });

  if (activeId) {
    transformMapRef.current.set(item.id, transform);
  }

  const isDescendantOfActive = useMemo(() => {
    if (!activeId || activeId === item.id) return false;
    let currentId: string | undefined = item.parentId ?? undefined;
    while (currentId) {
      if (currentId === activeId) return true;
      currentId = parentMap.get(currentId);
    }
    return false;
  }, [activeId, item.id, item.parentId, parentMap]);

  const effectiveTransform = useMemo(() => {
    if (isDescendantOfActive && activeId) {
      return transformMapRef.current.get(activeId) ?? transform;
    }
    return transform;
  }, [isDescendantOfActive, activeId, transform, transformMapRef]);

  const style = {
    transform: CSS.Transform.toString(effectiveTransform as any),
    transition,
    opacity: isDragging || isDescendantOfActive ? 0.4 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      style={{ ...style, paddingLeft: 21 + level * 20 }}
      className={`group/item mx-0.5 relative flex cursor-grab touch-none items-center gap-1.5 rounded py-0.5 hover:bg-gray-700/50 active:cursor-grabbing ${
        isActive ? 'border-l-2 border-p2 bg-p2/5' : ''
      }`}
    >
      <TaskRowContent
        item={item}
        level={level}
        childCount={childCount}
        completedChildCount={completedChildCount}
        editing={editing}
        onEditingChange={setEditing}
        isActive={isActive}
        toggleItem={toggleItem}
        removeItem={removeItem}
        editItem={editItem}
        onEditUrgency={onEditUrgency}
        onEditEstimatedTime={onEditEstimatedTime}
        onLinkTask={onLinkTask}
        onScheduleTask={onScheduleTask}
        toggleIndent={toggleIndent}
        toggleCollapse={toggleCollapse}
      />
    </div>
  );
});

const StaticItemRow = memo(function StaticItemRow({
  item,
  level,
  childCount,
  completedChildCount,
  isActive,
  toggleItem,
  removeItem,
  editItem,
  onEditUrgency,
  onEditEstimatedTime,
  onLinkTask,
  onScheduleTask,
  toggleIndent,
  toggleCollapse,
}: TaskRowProps) {
  const [editing, setEditing] = useState(false);

  return (
    <div
      style={{ paddingLeft: 21 + level * 20 }}
      className={`group/item mx-0.5 relative flex cursor-default items-center gap-1.5 rounded py-0.5 hover:bg-gray-700/50 ${
        isActive ? 'border-l-2 border-p2 bg-p2/5' : ''
      }`}
    >
      <TaskRowContent
        item={item}
        level={level}
        childCount={childCount}
        completedChildCount={completedChildCount}
        editing={editing}
        onEditingChange={setEditing}
        isActive={isActive}
        toggleItem={toggleItem}
        removeItem={removeItem}
        editItem={editItem}
        onEditUrgency={onEditUrgency}
        onEditEstimatedTime={onEditEstimatedTime}
        onLinkTask={onLinkTask}
        onScheduleTask={onScheduleTask}
        toggleIndent={toggleIndent}
        toggleCollapse={toggleCollapse}
      />
    </div>
  );
});

export const TodoListWidget = memo(function TodoListWidget({
  config,
  onConfigChange,
  widgetId,
}: TodoListWidgetProps) {
  const cfg = (config ?? {}) as TodoListConfig;
  const rawTabs: TodoTab[] = useMemo(() => {
    if (Array.isArray(cfg.tabs) && cfg.tabs.length > 0) {
      return cfg.tabs;
    }
    return [
      {
        id: 'default',
        name: 'General',
        items: Array.isArray(cfg.items) ? cfg.items : [],
      },
    ];
  }, [cfg.tabs, cfg.items]);

  const activeTabId =
    cfg.activeTabId && rawTabs.some((t) => t.id === cfg.activeTabId)
      ? cfg.activeTabId
      : rawTabs[0]?.id ?? 'default';

  const currentTab = rawTabs.find((t) => t.id === activeTabId) ?? rawTabs[0];
  const rawItems = currentTab?.items ?? [];
  const activeTaskId = cfg.activeTaskId;

  const [newText, setNewText] = useState('');
  const [newUrgency, setNewUrgency] = useState<'' | '1' | '2' | '3'>('');
  const [newTimeInput, setNewTimeInput] = useState('');
  const [newTimeUnit, setNewTimeUnit] = useState<'min' | 'hr'>('min');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [completedExpanded, setCompletedExpanded] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);

  /*
   * Tarea a la que se pidio confirmacion antes de borrar, con su texto para el
   * dialogo. `null` cuando no hay nada pendiente.
   */
  const [pendingDelete, setPendingDelete] = useState<{ id: string; text: string } | null>(null);

  const items = useMemo(() => ensureUniqueIds(rawItems), [rawItems]);
  const childrenMap = useMemo(() => buildChildrenMap(items), [items]);
  const parentMap = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const item of items) map.set(item.id, item.parentId ?? undefined);
    return map;
  }, [items]);
  const transformMapRef = useRef(new Map<string, { x: number; y: number; scaleX: number; scaleY: number } | null>());
  const configRef = useRef(config);
  const onConfigChangeRef = useRef(onConfigChange);
  const rawTabsRef = useRef(rawTabs);
  const activeTabIdRef = useRef(activeTabId);
  const itemsRef = useRef(items);

  configRef.current = config;
  onConfigChangeRef.current = onConfigChange;
  rawTabsRef.current = rawTabs;
  activeTabIdRef.current = activeTabId;
  itemsRef.current = items;

  const [scheduleTarget, setScheduleTarget] = useState<{
    item: TodoItem;
    top: number;
    left: number;
  } | null>(null);
  const [tags, setTags] = useState<TagDto[]>([]);
  const loadTags = useCallback(() => {
    tagsApi
      .fetchTags()
      .then(setTags)
      .catch(() => {});
  }, []);
  const [scheduleDate, setScheduleDate] = useState(() => dateKey(new Date()));
  const [scheduleTime, setScheduleTime] = useState(() => formatHour(nextHalfHourMin()));
  const [scheduleTagId, setScheduleTagId] = useState<string | null>(null);
  const [scheduleReminderMinBefore, setScheduleReminderMinBefore] = useState<number | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const schedulePopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadTags();
  }, [loadTags]);

  useEffect(() => {
    const offRemove = widgetBus.on('todo:remove', ({ todoId }) => {
      const { changed, nextConfig } = removeTodoFromConfig(configRef.current, todoId);
      if (changed) {
        configRef.current = nextConfig;
        onConfigChangeRef.current(nextConfig);
      }
      setScheduleTarget((cur) => (cur?.item.id === todoId ? null : cur));
      widgetBus.emit('task:deleted', { taskId: todoId });
    });
    const offTags = widgetBus.on('tags:changed', loadTags);
    return () => {
      offRemove();
      offTags();
    };
  }, [loadTags]);

  const handleOpenSchedule = useCallback(
    (item: TodoItem, anchorRect: DOMRect) => {
      const popW = 304;
      const tagSectionH = tags.length > 0 ? Math.min(148, (tags.length + 1) * 28 + 12) + 24 : 28;
      const popH = 252 + tagSectionH;
      const left = Math.max(12, Math.min(window.innerWidth - popW - 12, anchorRect.right - popW));
      const spaceBelow = window.innerHeight - anchorRect.bottom;
      const top =
        spaceBelow >= popH + 12
          ? anchorRect.bottom + 6
          : Math.max(12, anchorRect.top - popH - 6);
      setScheduleDate(dateKey(new Date()));
      setScheduleTime(formatHour(nextHalfHourMin()));
      setScheduleTagId(null);
      setScheduleReminderMinBefore(null);
      setScheduleTarget({ item, top, left });
    },
    [tags.length],
  );

  useEffect(() => {
    if (!scheduleTarget) return;
    const onPointerDown = (e: PointerEvent) => {
      if (schedulePopoverRef.current && !schedulePopoverRef.current.contains(e.target as Node)) {
        setScheduleTarget(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setScheduleTarget(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [scheduleTarget]);

  // Publicar tareas pendientes para CalendarView / ZenView y sincronizar pestañas
  useEffect(() => {
    widgetBus.emit('todo:sync', {
      items: extractPendingTodos({ tabs: rawTabs, items }),
    });
    widgetBus.emit('todo:tabs-sync', {
      widgetId,
      activeTabId,
      tabs: rawTabs,
    });
  }, [rawTabs, items, activeTabId, widgetId]);

  useEffect(() => {
    const offQuickAdd = widgetBus.on('todo:quick-add', (data) => {
      const trimmed = data.text.trim();
      if (!trimmed) return;
      const newItem: TodoItem = {
        id: genTodoId('todo'),
        text: trimmed,
        completed: false,
        ...(data.urgency !== undefined ? { urgency: data.urgency } : {}),
        ...(data.estimatedTime !== undefined
          ? {
              estimatedTime: data.estimatedTime,
              estimatedTimeUnit: data.estimatedTimeUnit ?? 'min',
            }
          : {}),
      };
      const currentCfg = configRef.current;
      const tabsNow = rawTabsRef.current;
      const requestedTabId =
        data.tabId && tabsNow.some((t) => t.id === data.tabId)
          ? data.tabId
          : activeTabIdRef.current;
      const targetTab = tabsNow.find((t) => t.id === requestedTabId);
      const nextTabItems = [...(targetTab?.items ?? itemsRef.current), newItem];
      const nextTabs = tabsNow.map((t) =>
        t.id === requestedTabId ? { ...t, items: nextTabItems } : t,
      );
      const activeItems =
        requestedTabId === activeTabIdRef.current ? nextTabItems : itemsRef.current;
      onConfigChangeRef.current({
        ...currentCfg,
        tabs: nextTabs,
        activeTabId: activeTabIdRef.current,
        items: activeItems,
      });
    });

    const offToggle = widgetBus.on('todo:toggle', ({ todoId }) => {
      const currentCfg = configRef.current;
      const tabsNow = rawTabsRef.current;
      const ownerTab = tabsNow.find((t) => t.items.some((i) => i.id === todoId));
      if (!ownerTab) return;

      const target = ownerTab.items.find((i) => i.id === todoId);
      if (!target) return;

      const willComplete = !target.completed;
      const now = Date.now();
      const map = buildChildrenMap(ownerTab.items);

      let completedIds: Set<string> | null = null;
      if (willComplete) {
        completedIds = new Set<string>();
        const collect = (parentId: string) => {
          for (const child of map.get(parentId) ?? []) {
            if (completedIds!.has(child.id)) continue;
            completedIds!.add(child.id);
            collect(child.id);
          }
        };
        collect(todoId);
      }

      let nextTabItems = ownerTab.items.map((i) => {
        if (i.id === todoId) {
          return willComplete
            ? { ...i, completed: true, completedAt: now }
            : { ...i, completed: false, completedAt: undefined };
        }
        if (willComplete && completedIds?.has(i.id)) {
          return { ...i, completed: true, completedAt: now };
        }
        return i;
      });

      if (willComplete && target.parentId) {
        const siblings = nextTabItems.filter((i) => i.parentId === target.parentId);
        if (siblings.length > 0 && siblings.every((s) => s.completed)) {
          nextTabItems = nextTabItems.map((i) =>
            i.id === target.parentId ? { ...i, completed: true, completedAt: now } : i,
          );
        }
      }

      const nextTabs = tabsNow.map((t) =>
        t.id === ownerTab.id ? { ...t, items: nextTabItems } : t,
      );
      const activeItems =
        ownerTab.id === activeTabIdRef.current ? nextTabItems : itemsRef.current;

      onConfigChangeRef.current({
        ...currentCfg,
        tabs: nextTabs,
        activeTabId: activeTabIdRef.current,
        items: activeItems,
      });
    });

    return () => {
      offQuickAdd();
      offToggle();
    };
  }, []);

  const saveItems = useCallback(
    (nextItems: TodoItem[], extraPatch?: Record<string, unknown>) => {
      const nextTabs = rawTabs.map((t) =>
        t.id === activeTabId ? { ...t, items: nextItems } : t,
      );
      onConfigChange({
        ...config,
        ...extraPatch,
        tabs: nextTabs,
        activeTabId,
        items: nextItems,
      });
    },
    [rawTabs, activeTabId, config, onConfigChange],
  );

  const handleSelectTab = useCallback(
    (id: string) => {
      const selected = rawTabs.find((t) => t.id === id);
      onConfigChange({
        ...config,
        tabs: rawTabs,
        activeTabId: id,
        items: selected?.items ?? [],
      });
    },
    [config, rawTabs, onConfigChange],
  );

  const handleAddTab = useCallback(() => {
    const newId = genTodoId('tab');
    const newName = `Lista ${rawTabs.length + 1}`;
    const nextTabs = [...rawTabs, { id: newId, name: newName, items: [] }];
    onConfigChange({
      ...config,
      tabs: nextTabs,
      activeTabId: newId,
      items: [],
    });
  }, [config, rawTabs, onConfigChange]);

  const handleRenameTab = useCallback(
    (id: string, newName: string) => {
      const nextTabs = rawTabs.map((t) => (t.id === id ? { ...t, name: newName } : t));
      onConfigChange({
        ...config,
        tabs: nextTabs,
      });
    },
    [config, rawTabs, onConfigChange],
  );

  const handleDeleteTab = useCallback(
    (id: string) => {
      if (rawTabs.length <= 1) return;
      const removedTab = rawTabs.find((t) => t.id === id);
      if (removedTab) {
        const total = removedTab.items.length;
        const done = removedTab.items.filter((i) => i.completed).length;
        const countLabel = `${total} ${total === 1 ? 'tarea' : 'tareas'}`;
        const subtitle =
          done > 0
            ? `${countLabel} · ${done} ${done === 1 ? 'completada' : 'completadas'}`
            : countLabel;
        void trashApi
          .createTrashItem({
            type: 'todo_tab',
            title: removedTab.name.trim() || 'Lista',
            subtitle,
            payload: {
              ...(widgetId ? { widgetId } : {}),
              tab: removedTab,
            },
          })
          .catch(() => {});
      }

      const removedTabIds = new Set((removedTab?.items ?? []).map((i) => i.id));
      const nextTabs = rawTabs.filter((t) => t.id !== id);
      const nextActiveId = activeTabId === id ? nextTabs[0].id : activeTabId;
      const nextItems = nextTabs.find((t) => t.id === nextActiveId)?.items ?? [];
      const clearActiveTask =
        typeof config.activeTaskId === 'string' && removedTabIds.has(config.activeTaskId);
      onConfigChange({
        ...config,
        tabs: nextTabs,
        activeTabId: nextActiveId,
        items: nextItems,
        ...(clearActiveTask ? { activeTaskId: undefined } : {}),
      });
      for (const tid of removedTabIds) {
        if (linkedTaskIds().has(tid)) widgetBus.emit('task:deleted', { taskId: tid });
      }
    },
    [rawTabs, activeTabId, config, onConfigChange, widgetId],
  );

  const handleReorderTabs = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= rawTabs.length ||
        toIndex >= rawTabs.length
      ) {
        return;
      }
      const newTabs = [...rawTabs];
      const [moved] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, moved);
      onConfigChange({
        ...config,
        tabs: newTabs,
      });
    },
    [rawTabs, config, onConfigChange],
  );

  const activeItem = activeId ? items.find((i) => i.id === activeId) ?? null : null;
  const activeChildren = activeItem ? (childrenMap.get(activeItem.id) ?? []) : [];

  const activeDescendants = useMemo(() => {
    if (!activeId) return [];
    const descendants: TodoItem[] = [];
    const collect = (parentId: string) => {
      for (const child of childrenMap.get(parentId) ?? []) {
        descendants.push(child);
        collect(child.id);
      }
    };
    collect(activeId);
    return descendants;
  }, [activeId, childrenMap]);

  useEffect(() => {
    if (items !== rawItems) {
      saveItems(items);
    }
  }, [items, rawItems, saveItems]);

  useEffect(() => {
    const offStart = widgetBus.on('timer:start', (data) => {
      onConfigChangeRef.current({ ...configRef.current, activeTaskId: data.taskId });
    });
    const offPause = widgetBus.on('timer:pause', () => {});
    const offReset = widgetBus.on('timer:reset', (data) => {
      const cfg = configRef.current;
      if (cfg.activeTaskId === data.taskId) {
        onConfigChangeRef.current({ ...cfg, activeTaskId: undefined });
      }
    });
    const offComplete = widgetBus.on('timer:complete', (data) => {
      const cfg = configRef.current;
      if (cfg.activeTaskId === data.taskId) {
        onConfigChangeRef.current({ ...cfg, activeTaskId: undefined });
      }
    });
    return () => { offStart(); offPause(); offReset(); offComplete(); };
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const addItem = useCallback(() => {
    const trimmed = newText.trim();
    if (!trimmed) return;

    const newItem: TodoItem = {
      id: genTodoId('todo'),
      text: trimmed,
      completed: false,
    };

    if (newUrgency) newItem.urgency = Number(newUrgency) as 1 | 2 | 3;

    const timeValue = newTimeInput.trim();
    if (timeValue && !isNaN(Number(timeValue)) && Number(timeValue) > 0) {
      newItem.estimatedTime = Math.trunc(Number(timeValue));
      newItem.estimatedTimeUnit = newTimeUnit;
    }

    saveItems([...items, newItem]);
    setNewText('');
    setNewUrgency('');
    setNewTimeInput('');
  }, [newText, newUrgency, newTimeInput, newTimeUnit, items, saveItems]);

  const toggleItem = useCallback((id: string) => {
    const item = items.find((i) => i.id === id);
    if (!item) return;
    const willComplete = !item.completed;
    const now = Date.now();

    let completedIds: Set<string> | null = null;
    if (willComplete) {
      completedIds = new Set<string>();
      const collect = (parentId: string) => {
        for (const child of childrenMap.get(parentId) ?? []) {
          if (completedIds!.has(child.id)) continue;
          completedIds!.add(child.id);
          collect(child.id);
        }
      };
      collect(id);
    }

    let toggled = items.map((i) => {
      if (i.id === id) {
        return willComplete
          ? { ...i, completed: true, completedAt: now }
          : { ...i, completed: false, completedAt: undefined };
      }
      if (willComplete && completedIds?.has(i.id)) {
        return { ...i, completed: true, completedAt: now };
      }
      return i;
    });

    if (willComplete && item.parentId) {
      const siblings = toggled.filter((i) => i.parentId === item.parentId);
      if (siblings.length > 0 && siblings.every((s) => s.completed)) {
        toggled = toggled.map((i) =>
          i.id === item.parentId
            ? { ...i, completed: true, completedAt: now }
            : i,
        );
      }
    }

    saveItems(toggled);
  }, [items, childrenMap, saveItems]);

  const editItem = useCallback((id: string, text: string) => {
    saveItems(
      items.map((item) =>
        item.id === id ? { ...item, text } : item,
      ),
    );
    /*
     * Se avisa del renombre. El pomodoro guarda una COPIA del nombre en
     * `linkedTaskName`, asi que sin esto seguia mostrando el texto viejo para
     * siempre. Solo se emite al confirmar (blur o Enter), no por tecla.
     */
    widgetBus.emit('task:rename', { taskId: id, taskName: text });
  }, [items, saveItems]);

  const deleteNow = useCallback((id: string, options?: { sendToTrash?: boolean }) => {
    if (options?.sendToTrash) {
      const targetItem = items.find((item) => item.id === id);
      if (targetItem) {
        const activeTab = currentTab ?? { id: activeTabId, name: 'General', items };
        void trashApi
          .createTrashItem({
            type: 'todo_task',
            title: targetItem.text.trim() || 'Sin título',
            subtitle: targetItem.completed
              ? `Completada · Tab: ${activeTab.name}`
              : `Tab: ${activeTab.name}`,
            payload: {
              ...(widgetId ? { widgetId } : {}),
              tabId: activeTab.id,
              tabName: activeTab.name,
              item: targetItem,
            },
          })
          .catch(() => {});
      }
    }
    /*
     * UNA sola escritura. `activeTaskId` entra en el MISMO objeto que los items y
     * no en una segunda llamada: dos escrituras con el mismo `config` viejo, la
     * segunda traeria los items de antes y dejaria la tarea sin borrar.
     */
    saveItems(
      items
        .filter((item) => item.id !== id)
        .map((item) => (item.parentId === id ? { ...item, parentId: undefined } : item)),
      config.activeTaskId === id ? { activeTaskId: undefined } : undefined,
    );
    /*
     * El enlace con el pomodoro vive en el config del POMODORO y esta referencia al
     * reves: borrar la tarea no lo deshace sola. Sin este aviso el reloj seguia
     * corriendo y el readout retraido seguia mostrando el nombre de una tarea que ya
     * no existe en ninguna parte.
     */
    widgetBus.emit('task:deleted', { taskId: id });
  }, [config.activeTaskId, items, saveItems, currentTab, activeTabId, widgetId]);

  const handleConfirmSchedule = useCallback(async () => {
    if (!scheduleTarget || scheduling) return;
    const startMin = parseTimeToMin(scheduleTime);
    if (startMin === null || !/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate)) return;
    const targetItem = scheduleTarget.item;
    const durationMin = estimatedMinutesOf(targetItem, 30);

    setScheduling(true);
    try {
      await calendarApi.createEvent({
        date: scheduleDate,
        startMin,
        durationMin,
        title: targetItem.text,
        tagId: scheduleTagId,
        reminderMinBefore: scheduleReminderMinBefore,
        urgency: targetItem.urgency ?? null,
      });
      deleteNow(targetItem.id);
      widgetBus.emit('calendar:changed', { source: 'todo', date: scheduleDate });
      widgetBus.emit('toast:show', {
        title: 'Tarea movida al calendario',
        body: `${targetItem.text} · ${scheduleDate} ${formatHour(startMin)} (${durationMin}m)`,
        variant: 'success',
      });
      setScheduleTarget(null);
    } catch {
      widgetBus.emit('toast:show', {
        title: 'No se pudo agendar la tarea',
        variant: 'info',
      });
    } finally {
      setScheduling(false);
    }
  }, [
    scheduleTarget,
    scheduling,
    scheduleDate,
    scheduleTime,
    scheduleTagId,
    scheduleReminderMinBefore,
    deleteNow,
  ]);

  const removeItem = useCallback(
    (id: string) => {
      /*
       * Solo pide confirmacion si la tarea tiene un pomodoro atado. Confirmar
       * siempre seria ruido: borrar una tarea suelta no tiene nada que avisar y el
       * el modal ya de por si es un paso extra que la mayoria de las veces no corresponde.
       */
      if (!linkedTaskIds().has(id)) {
        deleteNow(id, { sendToTrash: true });
        return;
      }
      const text = items.find((item) => item.id === id)?.text ?? '';
      setPendingDelete({ id, text });
    },
    [items, deleteNow],
  );

  const clearCompleted = useCallback(() => {
    const completedItems = items.filter((item) => item.completed);
    if (completedItems.length > 0) {
      const activeTab = currentTab ?? { id: activeTabId, name: 'General', items };
      const dtos: CreateTrashItemDto[] = completedItems.map((item) => ({
        type: 'todo_task',
        title: item.text.trim() || 'Sin título',
        subtitle: `Completada · Tab: ${activeTab.name}`,
        payload: {
          ...(widgetId ? { widgetId } : {}),
          tabId: activeTab.id,
          tabName: activeTab.name,
          item,
        },
      }));
      void trashApi.createTrashItemsBatch(dtos).catch(() => {});
    }

    const removedIds = new Set(completedItems.map((item) => item.id));
    const activeId = config.activeTaskId;
    const wasActive = typeof activeId === 'string' && removedIds.has(activeId);
    /* Una sola escritura, igual que en `deleteNow`: `activeTaskId` va en el mismo
     * objeto que los items. */
    saveItems(
      items
        .filter((item) => !removedIds.has(item.id))
        .map((item) =>
          item.parentId && removedIds.has(item.parentId)
            ? { ...item, parentId: undefined }
            : item,
        ),
      wasActive ? { activeTaskId: undefined } : undefined,
    );
    /*
     * Aca NO hay modal aunque alguna de las borradas tenga un timer: el dialogo que
     * ya se abrio pregunta por N tareas, y preguntar otra vez seria una confirmacion
     * por cada tarea. Lo que no puede pasar es dejar el enlace colgando, asi que se
     * avisa igual y el pomodoro se desvincula solo.
     */
    for (const id of removedIds) {
      if (linkedTaskIds().has(id)) widgetBus.emit('task:deleted', { taskId: id });
    }
    setConfirmClear(false);
  }, [config.activeTaskId, items, saveItems, currentTab, activeTabId, widgetId]);

  const toggleIndent = useCallback((id: string) => {
    const index = items.findIndex((i) => i.id === id);
    if (index === -1) return;

    if (items[index].parentId) {
      saveItems(
        items.map((item) =>
          item.id === id ? { ...item, parentId: undefined } : item,
        ),
      );
      return;
    }

    const excludedIds = getCompletedItemIds(items, childrenMap);
    const previousRoot = [...items]
      .slice(0, index)
      .reverse()
      .find((item) => !item.parentId && !excludedIds.has(item.id));
    if (!previousRoot) return;
    saveItems(
      items.map((item) =>
        item.id === id || item.parentId === id
          ? { ...item, parentId: previousRoot.id }
          : item,
      ),
    );
  }, [items, childrenMap, saveItems]);

  const toggleCollapse = useCallback((id: string) => {
    saveItems(
      items.map((item) =>
        item.id === id ? { ...item, collapsed: !item.collapsed } : item,
      ),
    );
  }, [items, saveItems]);

  const onEditUrgency = useCallback((id: string) => {
    saveItems(
      items.map((item) => {
        if (item.id !== id) return item;
        const next = item.urgency == null ? 1 : item.urgency >= 3 ? undefined : (item.urgency + 1) as 1 | 2 | 3;
        return { ...item, urgency: next };
      }),
    );
  }, [items, saveItems]);

  const onEditEstimatedTime = useCallback((id: string, time: number | undefined, unit: 'min' | 'hr' | undefined) => {
    saveItems(
      items.map((item) => {
        if (item.id !== id) return item;
        return { ...item, estimatedTime: time, estimatedTimeUnit: unit };
      }),
    );
  }, [items, saveItems]);

  const onLinkTask = useCallback((id: string, text: string, estimatedTime?: number, estimatedTimeUnit?: 'min' | 'hr') => {
    const estimatedMinutes = estimatedTime != null
      ? estimatedTimeUnit === 'hr' ? estimatedTime * 60 : estimatedTime
      : undefined;
    widgetBus.emit('request-task-link', {
      taskId: id,
      taskName: text,
      estimatedMinutes,
      widgetId: (config as Record<string, unknown>).id as string ?? '',
    });
  }, [config]);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveId(String(event.active.id));
  }, []);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const activeId = String(active.id);
    const overId = String(over.id);

    const excludedIds = getCompletedItemIds(items, childrenMap);
    const pendingItems = items.filter((i) => !excludedIds.has(i.id));
    const completedItems = items.filter((i) => excludedIds.has(i.id));

    const oldIndex = pendingItems.findIndex((i) => i.id === activeId);
    const newIndex = pendingItems.findIndex((i) => i.id === overId);
    if (oldIndex === -1 || newIndex === -1) return;

    const reordered = [...pendingItems];
    const [moved] = reordered.splice(oldIndex, 1);
    reordered.splice(newIndex, 0, moved);

    let result = reordered;
    if (moved.parentId) {
      const movedIndex = reordered.findIndex((i) => i.id === moved.id);
      const newParent = [...reordered]
        .slice(0, movedIndex)
        .reverse()
        .find((i) => !i.parentId);
      result = reordered.map((i) =>
        i.id === moved.id
          ? { ...i, parentId: newParent?.id ?? undefined }
          : i,
      );
    }

    saveItems(toTreeOrder([...result, ...completedItems]));
  }, [items, childrenMap, saveItems]);

  const view = useMemo(() => {
    const ids = new Set(items.map((i) => i.id));
    const isRoot = (item: TodoItem) => !item.parentId || !ids.has(item.parentId);
    const roots = items.filter(isRoot);

    const completedRoots = roots
      .filter((root) => root.completed)
      .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));

    const excludedIds = getCompletedItemIds(items, childrenMap);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const renderNode = (
      node: TodoItem,
      level: number,
      Row: any,
      isSortable = false,
    ): ReactNode => {
      const children = childrenMap.get(node.id) ?? [];
      return (
        <Fragment key={node.id}>
          <Row
            item={node}
            level={level}
            childCount={children.length}
            completedChildCount={children.filter((child) => child.completed).length}
            isActive={activeTaskId === node.id}
            toggleItem={toggleItem}
            removeItem={removeItem}
            editItem={editItem}
            onEditUrgency={onEditUrgency}
            onEditEstimatedTime={onEditEstimatedTime}
            onLinkTask={onLinkTask}
            onScheduleTask={handleOpenSchedule}
            toggleIndent={toggleIndent}
            toggleCollapse={toggleCollapse}
            {...(isSortable
              ? { activeId, parentMap, transformMapRef }
              : {})}
          />
          <div
            className={`grid transition-[grid-template-rows] duration-150 ease-in-out ${
              node.collapsed ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]'
            }`}
          >
            <div className="min-h-0 space-y-0.5 overflow-hidden">
              {children.map((child) => renderNode(child, level + 1, Row))}
            </div>
          </div>
          {children.length > 0 && (
            <div className="mx-auto my-0.5 w-[97%] border-b border-gray-700/60" aria-hidden />
          )}
        </Fragment>
      );
    };

    const activeRoots = roots.filter((root) => !root.completed);
    let completedCount = 0;
    for (const root of completedRoots) {
      completedCount += 1;
      const stack = [...(childrenMap.get(root.id) ?? [])];
      while (stack.length) {
        completedCount += 1;
        const node = stack.pop()!;
        stack.push(...(childrenMap.get(node.id) ?? []));
      }
    }

    return {
      sortableIds: items.filter((i) => !excludedIds.has(i.id)).map((i) => i.id),
      activeTree: activeRoots.map((root) => renderNode(root, 0, SortableItem, true)),
      completedTree: completedExpanded
        ? completedRoots.map((root) => renderNode(root, 0, StaticItemRow, false))
        : null,
      completedCount,
    };
  }, [items, childrenMap, activeTaskId, toggleItem, removeItem, editItem, onEditUrgency, onEditEstimatedTime, onLinkTask, handleOpenSchedule, toggleIndent, toggleCollapse, completedExpanded]);

  return (
    <div className="relative flex h-full flex-col gap-2">
      <WidgetInternalTabs
        tabs={rawTabs}
        activeTabId={activeTabId}
        onSelectTab={handleSelectTab}
        onAddTab={handleAddTab}
        onRenameTab={handleRenameTab}
        onDeleteTab={handleDeleteTab}
        onReorderTabs={handleReorderTabs}
        addLabel="Nueva lista"
      />

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragCancel={() => setActiveId(null)}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={view.sortableIds} strategy={verticalListSortingStrategy}>
          <div className="-mx-3 max-h-[420px] min-h-0 flex-1 space-y-0.5 overflow-auto">
            {view.activeTree}
            {view.completedCount > 0 && (
              <div className="mt-2 border-t border-gray-700/70 pt-1">
                <div className="flex items-center">
                  <button
                    type="button"
                    onClick={() => setCompletedExpanded((v) => !v)}
                    className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left text-xs font-medium text-gray-500 hover:text-gray-300"
                    aria-expanded={completedExpanded}
                  >
                    {completedExpanded ? (
                      <FiChevronDown size={14} />
                    ) : (
                      <FiChevronRight size={14} />
                    )}
                    <span>Completed ({view.completedCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    title="Delete all completed tasks"
                    aria-label="Delete all completed tasks"
                    className="rounded p-1 text-gray-500 hover:bg-danger/10 hover:text-danger"
                  >
                    <FiTrash2 size={14} />
                  </button>
                </div>
                {view.completedTree}
              </div>
            )}
          </div>
        </SortableContext>
        <DragOverlay>
          {activeItem ? (
            <div
              className="pointer-events-none group/item flex flex-col items-stretch gap-0.5 rounded bg-gray-800 py-0.5 shadow-2xl ring-1 ring-gray-600"
            >
              <div style={{ paddingLeft: 21 }} className="relative flex items-center gap-1.5">
                <TaskRowContent
                  item={activeItem}
                  level={0}
                  childCount={activeChildren.length}
                  completedChildCount={activeChildren.filter((c) => c.completed).length}
                  editing={false}
                  onEditingChange={() => {}}
                  isActive={activeTaskId === activeItem.id}
                  toggleItem={toggleItem}
                  removeItem={removeItem}
                  editItem={editItem}
                  onEditUrgency={() => {}}
                  onEditEstimatedTime={() => {}}
                  onLinkTask={() => {}}
                  onScheduleTask={() => {}}
                  toggleIndent={toggleIndent}
                  toggleCollapse={toggleCollapse}
                />
              </div>
              {activeDescendants.map((desc) => {
                let descLevel = 0;
                let cur: string | undefined = desc.parentId ?? undefined;
                while (cur && cur !== activeItem.id) {
                  descLevel++;
                  cur = parentMap.get(cur);
                }
                return (
                  <div key={desc.id} style={{ paddingLeft: 21 + (descLevel + 1) * 20 }} className="relative flex items-center gap-1.5">
                    <TaskRowContent
                      item={desc}
                      level={descLevel + 1}
                      childCount={(childrenMap.get(desc.id) ?? []).length}
                      completedChildCount={(childrenMap.get(desc.id) ?? []).filter((c) => c.completed).length}
                      editing={false}
                      onEditingChange={() => {}}
                      isActive={false}
                      toggleItem={toggleItem}
                      removeItem={removeItem}
                      editItem={editItem}
                      onEditUrgency={() => {}}
                      onEditEstimatedTime={() => {}}
                      onLinkTask={() => {}}
                      onScheduleTask={() => {}}
                      toggleIndent={toggleIndent}
                      toggleCollapse={toggleCollapse}
                    />
                  </div>
                );
              })}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <form
        onSubmit={(e) => { e.preventDefault(); addItem(); }}
        className="flex shrink-0 items-center gap-1.5 border-t border-[#2E2E33] pt-1.5"
      >
        <AutoGrowInput
          expand
          value={newText}
          placeholder="Add a task..."
          onChange={(e) => setNewText(e.target.value)}
          className="rounded-none border-0 border-b border-[#2E2E33] bg-transparent px-1 py-1 text-xs text-[#EDEDED] outline-none placeholder-[#A1A1AA]/50 focus:border-[#FFC20D] transition-colors"
          aria-label="New task text"
        />
        <div className="relative flex w-[4.5rem] shrink-0 items-center">
          <input
            type="text"
            inputMode="numeric"
            value={newTimeInput}
            placeholder="Time"
            onChange={(e) => setNewTimeInput(e.target.value.replace(/[^0-9]/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addItem();
              }
            }}
            className="no-spinner w-full rounded-none border-0 border-b border-[#2E2E33] bg-transparent px-1 py-1 pr-8 text-xs text-[#EDEDED] outline-none placeholder-[#A1A1AA]/50 focus:border-[#FFC20D] transition-colors"
            aria-label="Estimated time"
          />
          <button
            type="button"
            onClick={() => setNewTimeUnit((u) => (u === 'min' ? 'hr' : 'min'))}
            className="absolute right-0.5 rounded px-1 text-[10px] font-medium text-[#A1A1AA] hover:text-[#EDEDED] transition-colors"
            aria-label="Toggle time unit"
          >
            {newTimeUnit}
          </button>
        </div>
        <div className="flex items-center rounded-md border border-[#2E2E33] bg-[#242429] p-0.5 text-xs">
          {(['1', '2', '3'] as const).map((val) => {
            const labels = { '1': 'Low', '2': 'Med', '3': 'High' };
            const colors = {
              '1': 'text-[#A1A1AA]',
              '2': 'text-[#FFC20D]',
              '3': 'text-[#e2703f]',
            };
            const active = newUrgency === val;
            return (
              <button
                key={val}
                type="button"
                onClick={() => setNewUrgency(active ? '' : val)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-all ${
                  active
                    ? `bg-[#242429] ${colors[val]} shadow-sm border border-[#3B3B42] font-semibold`
                    : 'text-[#A1A1AA] hover:text-[#EDEDED] hover:bg-[#242429]'
                }`}
              >
                {labels[val]}
              </button>
            );
          })}
        </div>
        <button
          type="submit"
          title="Add task"
          className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#2E2E33] bg-[#242429] text-[#A1A1AA] hover:text-[#EDEDED] hover:bg-[#2E2E33] transition-all disabled:opacity-30 cursor-pointer"
          disabled={!newText.trim()}
          aria-label="Add task"
        >
          <FiPlus size={16} />
        </button>
      </form>

      {pendingDelete && (
        <div className="absolute -inset-3 z-10 flex items-center justify-center rounded bg-black/70 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm delete linked task"
            className="w-full max-w-56 rounded-lg border border-gray-600 bg-gray-800 p-3 shadow-xl"
          >
            <p className="text-sm text-gray-200">
              {/*
               * El nombre va aparte y en `font-medium`: es lo unico que hay que
               * verificar antes de apretar. El resto del texto es el mismo aviso
               * para cualquier tarea y no necesita emphasis.
               */}
              <span className="font-medium text-gray-100">{pendingDelete.text}</span> is linked to a
              timer. Deleting it will unlink and reset it.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="rounded bg-gray-600 px-2.5 py-1 text-xs text-white hover:bg-gray-500"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  deleteNow(pendingDelete.id, { sendToTrash: true });
                  setPendingDelete(null);
                }}
                className="rounded bg-danger px-2.5 py-1 text-xs text-white hover:bg-danger/80"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmClear && (
        <div className="absolute -inset-3 z-10 flex items-center justify-center rounded bg-black/70 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm delete completed tasks"
            className="w-full max-w-56 rounded-lg border border-gray-600 bg-gray-800 p-3 shadow-xl"
          >
            <p className="text-sm text-gray-200">
              Delete {view.completedCount} completed{' '}
              {view.completedCount === 1 ? 'task' : 'tasks'}?
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded bg-gray-600 px-2.5 py-1 text-xs text-white hover:bg-gray-500"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={clearCompleted}
                className="rounded bg-danger px-2.5 py-1 text-xs text-white hover:bg-danger/80"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {scheduleTarget &&
        createPortal(
          <div
            ref={schedulePopoverRef}
            style={{ position: 'fixed', top: scheduleTarget.top, left: scheduleTarget.left }}
            className="z-[var(--z-menu)] w-[304px] rounded-xl border border-[#2E2E33] bg-[#1A1A1D] p-3 shadow-[0_12px_32px_rgba(0,0,0,0.65)] backdrop-blur-xl select-none"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <FiCalendar size={12} className="shrink-0 text-[#FFC20D]" />
                <span className="truncate text-xs font-semibold text-[#EDEDED]">
                  Agendar tarea
                </span>
              </div>
              <button
                type="button"
                onClick={() => setScheduleTarget(null)}
                aria-label="Cerrar popover"
                className="rounded p-0.5 text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED] cursor-pointer"
              >
                <FiX size={13} />
              </button>
            </div>

            <p className="mb-2.5 truncate rounded border border-[#2E2E33] bg-[#111112] px-2 py-1 text-[11px] text-[#EDEDED]">
              {scheduleTarget.item.text}
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleConfirmSchedule();
              }}
              className="space-y-2.5"
            >
              <div className="grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-2">
                <label className="flex min-w-0 flex-col gap-1 text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
                  Fecha
                  <input
                    type="date"
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="w-full min-w-0 [color-scheme:dark] tabular-nums rounded border border-[#2E2E33] bg-[#242429] px-2 py-1 text-[11px] text-[#EDEDED] outline-none focus:border-[#FFC20D] [&::-webkit-calendar-picker-indicator]:ml-1 [&::-webkit-calendar-picker-indicator]:shrink-0 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-75 [&::-webkit-calendar-picker-indicator]:hover:opacity-100"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
                  Hora
                  <input
                    type="time"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="w-full min-w-0 [color-scheme:dark] tabular-nums rounded border border-[#2E2E33] bg-[#242429] px-2 py-1 text-[11px] text-[#EDEDED] outline-none focus:border-[#FFC20D] [&::-webkit-calendar-picker-indicator]:ml-1 [&::-webkit-calendar-picker-indicator]:shrink-0 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-75 [&::-webkit-calendar-picker-indicator]:hover:opacity-100"
                  />
                </label>
              </div>

              <label className="flex min-w-0 flex-col gap-1 text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
                <span className="flex items-center gap-1">
                  <FiBell size={10} />
                  Recordatorio
                </span>
                <select
                  value={scheduleReminderMinBefore ?? ''}
                  onChange={(e) => {
                    const val = e.target.value === '' ? null : Number(e.target.value);
                    if (val !== null) requestReminderPermissionIfNeeded();
                    setScheduleReminderMinBefore(val);
                  }}
                  aria-label="Recordatorio del evento"
                  className="w-full rounded border border-[#2E2E33] bg-[#242429] px-2 py-1 text-[11px] normal-case text-[#EDEDED] outline-none [color-scheme:dark] focus:border-[#FFC20D] cursor-pointer"
                >
                  {REMINDER_OPTIONS.map((opt) => (
                    <option key={String(opt.value)} value={opt.value ?? ''}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-col gap-1">
                <span className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
                  <FiTag size={10} />
                  Etiqueta
                </span>
                {tags.length === 0 ? (
                  <p className="rounded border border-[#2E2E33] bg-[#111112] px-2 py-1.5 text-[11px] text-[#A1A1AA]/70">
                    Sin etiquetas (créalas en Calendario)
                  </p>
                ) : (
                  <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto rounded-lg border border-[#2E2E33] bg-[#111112] p-1">
                    <button
                      type="button"
                      onClick={() => setScheduleTagId(null)}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs transition-colors cursor-pointer ${
                        scheduleTagId === null
                          ? 'border border-[#FFC20D]/30 bg-[#FFC20D]/15 font-medium text-[#FFC20D]'
                          : 'border border-transparent text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED]'
                      }`}
                    >
                      <span className="h-2 w-2 shrink-0 rounded-full bg-[#3B3B42]" />
                      <span className="truncate">Sin etiqueta</span>
                    </button>
                    {tags.map((tag) => {
                      const active = scheduleTagId === tag.id;
                      const hex = tagColorHex(tag.color) ?? '#A1A1AA';
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => setScheduleTagId(tag.id)}
                          className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs transition-colors cursor-pointer ${
                            active
                              ? 'border border-[#FFC20D]/30 bg-[#FFC20D]/15 font-medium text-[#FFC20D]'
                              : 'border border-transparent text-[#EDEDED] hover:bg-[#242429]'
                          }`}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: hex }}
                          />
                          <span className="truncate">{tag.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-0.5">
                <span className="font-mono text-[10px] text-[#A1A1AA]">
                  Duración: {estimatedMinutesOf(scheduleTarget.item, 30)}m
                </span>
                <button
                  type="submit"
                  disabled={scheduling}
                  className="rounded bg-[#FFC20D] px-2.5 py-1 text-[11px] font-semibold text-[#111112] transition-colors hover:bg-[#E6AD05] disabled:opacity-50 cursor-pointer"
                >
                  {scheduling ? 'Guardando...' : 'Agendar'}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}
    </div>
  );
});


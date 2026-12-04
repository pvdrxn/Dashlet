import { widgetBus } from '../widget-bus';
import * as widgetsApi from '../../api/widgets';

export interface TodoItem {
  id: string;
  text: string;
  completed: boolean;
  completedAt?: number;
  parentId?: string | null;
  collapsed?: boolean;
  urgency?: 1 | 2 | 3;
  estimatedTime?: number;
  estimatedTimeUnit?: 'min' | 'hr';
}

export interface TodoTab {
  id: string;
  name: string;
  items: TodoItem[];
}

export interface PendingTodoEntry extends TodoItem {
  tabName?: string;
}

export function removeTodoFromConfig(
  config: Record<string, unknown>,
  todoId: string,
): { changed: boolean; nextConfig: Record<string, unknown> } {
  const filterList = (list: TodoItem[]): { changed: boolean; items: TodoItem[] } => {
    if (!list.some((item) => item.id === todoId)) {
      return { changed: false, items: list };
    }
    const nextItems = list
      .filter((item) => item.id !== todoId)
      .map((item) => (item.parentId === todoId ? { ...item, parentId: undefined } : item));
    return { changed: true, items: nextItems };
  };

  const clearActiveTask = config.activeTaskId === todoId;

  if (Array.isArray(config.tabs) && config.tabs.length > 0) {
    const rawTabs = config.tabs as TodoTab[];
    const activeTabId =
      typeof config.activeTabId === 'string' && rawTabs.some((t) => t.id === config.activeTabId)
        ? config.activeTabId
        : rawTabs[0]?.id;

    let anyChanged = false;
    const nextTabs = rawTabs.map((tab) => {
      const tabItems = Array.isArray(tab.items) ? tab.items : [];
      const res = filterList(tabItems);
      if (!res.changed) return tab;
      anyChanged = true;
      return { ...tab, items: res.items };
    });

    if (!anyChanged && !clearActiveTask) {
      return { changed: false, nextConfig: config };
    }

    const nextItemsForActive =
      nextTabs.find((t) => t.id === activeTabId)?.items ?? nextTabs[0]?.items ?? [];

    return {
      changed: true,
      nextConfig: {
        ...config,
        tabs: nextTabs,
        items: nextItemsForActive,
        ...(clearActiveTask ? { activeTaskId: undefined } : {}),
      },
    };
  }

  if (Array.isArray(config.items)) {
    const res = filterList(config.items as TodoItem[]);
    if (!res.changed && !clearActiveTask) {
      return { changed: false, nextConfig: config };
    }
    return {
      changed: true,
      nextConfig: {
        ...config,
        items: res.items,
        ...(clearActiveTask ? { activeTaskId: undefined } : {}),
      },
    };
  }

  return { changed: false, nextConfig: config };
}

let todoRemoveQueue: Promise<void> = Promise.resolve();

export async function removeTodoFromWidget(todoId: string): Promise<void> {
  if (widgetBus.hasListeners('todo:remove')) {
    widgetBus.emit('todo:remove', { todoId });
    return;
  }

  const run = async () => {
    const widgets = await widgetsApi.fetchWidgets();
    for (const w of widgets) {
      if (w.type !== 'todo-list' || w.deletedAt) continue;
      const { changed, nextConfig } = removeTodoFromConfig(w.config ?? {}, todoId);
      if (changed) {
        await widgetsApi.updateWidget(w.id, { config: nextConfig });
      }
    }
    widgetBus.emit('task:deleted', { taskId: todoId });
    if (widgetBus.hasListeners('todo:remove')) {
      widgetBus.emit('todo:remove', { todoId });
    }
  };

  const next = todoRemoveQueue.then(run, run);
  todoRemoveQueue = next.catch(() => {});
  return next.catch(() => {});
}

export function genTodoId(prefix = 'todo'): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

export function estimatedMinutesOf(
  item: { estimatedTime?: number; estimatedTimeUnit?: 'min' | 'hr' },
  fallback = 30,
): number {
  if (typeof item.estimatedTime !== 'number' || item.estimatedTime <= 0) {
    return fallback;
  }
  const mins = item.estimatedTimeUnit === 'hr' ? item.estimatedTime * 60 : item.estimatedTime;
  return Math.min(1440, Math.max(5, Math.round(mins)));
}

function isTodoItemLike(val: unknown): val is TodoItem {
  return (
    typeof val === 'object' &&
    val !== null &&
    typeof (val as TodoItem).id === 'string' &&
    typeof (val as TodoItem).text === 'string'
  );
}

export function extractPendingTodos(config: Record<string, unknown>): PendingTodoEntry[] {
  const result: PendingTodoEntry[] = [];
  const seen = new Set<string>();

  const pushEntry = (raw: unknown, tabName?: string) => {
    if (!isTodoItemLike(raw)) return;
    if (raw.completed || !raw.text.trim() || seen.has(raw.id)) return;
    seen.add(raw.id);
    result.push({ ...raw, ...(tabName ? { tabName } : {}) });
  };

  if (Array.isArray(config.tabs) && config.tabs.length > 0) {
    for (const rawTab of config.tabs) {
      if (typeof rawTab !== 'object' || rawTab === null) continue;
      const tab = rawTab as Partial<TodoTab>;
      const tabName = typeof tab.name === 'string' ? tab.name : undefined;
      if (Array.isArray(tab.items)) {
        for (const item of tab.items) pushEntry(item, tabName);
      }
    }
    return result;
  }

  if (Array.isArray(config.items)) {
    for (const item of config.items) pushEntry(item);
  }
  return result;
}

export interface QuickTodoPayload {
  text: string;
  urgency?: 1 | 2 | 3;
  estimatedTime?: number;
  estimatedTimeUnit?: 'min' | 'hr';
  tabId?: string;
}

export function parseQuickTodo(raw: string): QuickTodoPayload {
  let remaining = raw;
  let urgency: 1 | 2 | 3 | undefined;
  let estimatedTime: number | undefined;
  let estimatedTimeUnit: 'min' | 'hr' | undefined;

  const urgencyMatch = /(?:^|\s)!([123])(?=\s|$)/.exec(remaining);
  if (urgencyMatch) {
    urgency = Number(urgencyMatch[1]) as 1 | 2 | 3;
    remaining = remaining.replace(urgencyMatch[0], ' ');
  }

  const timeMatch = /(?:^|\s)(\d+)\s*(min|m|hr|h)(?=\s|$)/i.exec(remaining);
  if (timeMatch) {
    const val = Math.trunc(Number(timeMatch[1]));
    if (val > 0) {
      estimatedTime = val;
      const unitRaw = timeMatch[2].toLowerCase();
      estimatedTimeUnit = unitRaw.startsWith('h') ? 'hr' : 'min';
      remaining = remaining.replace(timeMatch[0], ' ');
    }
  }

  const text = remaining.replace(/\s+/g, ' ').trim();
  return {
    text,
    ...(urgency !== undefined ? { urgency } : {}),
    ...(estimatedTime !== undefined ? { estimatedTime, estimatedTimeUnit } : {}),
  };
}

export async function quickAddTodoFallback(
  payload: QuickTodoPayload,
): Promise<PendingTodoEntry | null> {
  const cleanText = payload.text.trim();
  if (!cleanText) return null;

  if (widgetBus.hasListeners('todo:quick-add')) {
    widgetBus.emit('todo:quick-add', { ...payload, text: cleanText });
    return null;
  }

  const widgets = await widgetsApi.fetchWidgets();
  const target = widgets.find((w) => w.type === 'todo-list' && !w.deletedAt);
  if (!target) {
    throw new Error('No todo-list widget found');
  }

  const cfg = (target.config ?? {}) as Record<string, unknown>;
  const newItem: TodoItem = {
    id: genTodoId('todo'),
    text: cleanText,
    completed: false,
    ...(payload.urgency !== undefined ? { urgency: payload.urgency } : {}),
    ...(payload.estimatedTime !== undefined
      ? { estimatedTime: payload.estimatedTime, estimatedTimeUnit: payload.estimatedTimeUnit ?? 'min' }
      : {}),
  };

  if (Array.isArray(cfg.tabs) && cfg.tabs.length > 0) {
    const rawTabs = cfg.tabs as TodoTab[];
    const activeTabId =
      typeof cfg.activeTabId === 'string' && rawTabs.some((t) => t.id === cfg.activeTabId)
        ? cfg.activeTabId
        : rawTabs[0].id;
    const targetTabId =
      payload.tabId && rawTabs.some((t) => t.id === payload.tabId) ? payload.tabId : activeTabId;
    let nextItemsForActive: TodoItem[] = [];
    let targetTabName: string | undefined;
    const nextTabs = rawTabs.map((t) => {
      const items = Array.isArray(t.items) ? t.items : [];
      if (t.id === targetTabId) {
        targetTabName = typeof t.name === 'string' ? t.name : undefined;
        const nextItems = [...items, newItem];
        if (t.id === activeTabId) nextItemsForActive = nextItems;
        return { ...t, items: nextItems };
      }
      if (t.id === activeTabId) nextItemsForActive = items;
      return t;
    });
    await widgetsApi.updateWidget(target.id, {
      config: { ...cfg, tabs: nextTabs, activeTabId, items: nextItemsForActive },
    });
    return { ...newItem, ...(targetTabName ? { tabName: targetTabName } : {}) };
  }

  const prevItems = Array.isArray(cfg.items) ? (cfg.items as TodoItem[]) : [];
  const nextItems = [...prevItems, newItem];
  await widgetsApi.updateWidget(target.id, {
    config: { ...cfg, items: nextItems },
  });
  return newItem;
}

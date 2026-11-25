import { useEffect, useRef, useCallback } from 'react';
import {
  REMINDER_PRESETS,
  type CalendarEventDto,
  type TagDto,
} from '@widget-master/shared';
import * as calendarApi from '../api/calendar';
import * as tagsApi from '../api/tags';
import { dateKey } from '../views/calendar/date-utils';
import { widgetBus } from '../widgets/widget-bus';

const CHECK_INTERVAL_MS = 30_000;
const NOTIFIED_STORAGE_KEY = 'dashlet-notified-event-reminders';

export interface ReminderOption {
  value: number | null;
  label: string;
}

const PRESET_LABELS: Record<number, string> = {
  0: 'Al momento del evento',
  5: '5 minutos antes',
  10: '10 minutos antes',
  15: '15 minutos antes',
  30: '30 minutos antes',
  60: '1 hora antes',
};

export const REMINDER_OPTIONS: ReminderOption[] = [
  { value: null, label: 'Sin recordatorio' },
  ...REMINDER_PRESETS.map((minutes) => ({
    value: minutes,
    label: PRESET_LABELS[minutes] ?? `${minutes} minutos antes`,
  })),
];

export function formatReminderTooltip(minutes: number): string {
  if (minutes === 0) return 'Recordatorio al momento del evento';
  if (minutes === 60) return 'Recordatorio 1 hora antes';
  return `Recordatorio ${minutes} min antes`;
}

function readStoredNotifiedIds(): Set<string> {
  try {
    const raw = sessionStorage.getItem(NOTIFIED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((x): x is string => typeof x === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeStoredNotifiedIds(ids: Set<string>): void {
  try {
    sessionStorage.setItem(NOTIFIED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignorar límites de almacenamiento
  }
}

function playReminderChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);

      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.12 + 0.28);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.3);
    });

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Ignorar si Web Audio está bloqueado o no disponible
  }
}

export function requestReminderPermissionIfNeeded(): void {
  if (typeof window === 'undefined') return;
  try {
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => {});
    }
  } catch {
    // Entorno sin Web Notification API
  }
}

function dispatchNativeNotification(
  event: CalendarEventDto,
  tagName?: string,
): void {
  const notifTitle = `Dashlet: ${event.title}`;
  const timing =
    event.reminderMinBefore === 0
      ? 'Empieza ahora'
      : `Comienza en ${event.reminderMinBefore} minutos`;
  const notifBody = `${timing}${tagName ? ` · ${tagName}` : ''}`;

  try {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        new Notification(notifTitle, { body: notifBody, icon: '/favicon.ico' });
        return;
      }
      if (Notification.permission === 'default') {
        void Notification.requestPermission()
          .then((perm) => {
            if (perm === 'granted') {
              new Notification(notifTitle, { body: notifBody, icon: '/favicon.ico' });
            }
          })
          .catch(() => {});
        return;
      }
    }
  } catch {
    // Fallback al puente IPC de Electron si Web Notification falla
  }

  try {
    if (typeof window !== 'undefined' && window.electronAPI?.notify) {
      window.electronAPI.notify({ title: notifTitle, body: notifBody });
    }
  } catch {
    // Ignorar fallo de notificación
  }
}

export function useEventReminders(): void {
  const eventsRef = useRef<CalendarEventDto[]>([]);
  const tagsByIdRef = useRef<Map<string, TagDto>>(new Map());
  const loadedDateRef = useRef<string>(dateKey(new Date()));
  const notifiedIdsRef = useRef<Set<string>>(readStoredNotifiedIds());
  const loadTodayDataRef = useRef<() => Promise<void>>(async () => {});

  const evaluateReminders = useCallback(() => {
    const now = new Date();
    const todayStr = dateKey(now);

    if (todayStr !== loadedDateRef.current) {
      eventsRef.current = [];
      for (const key of Array.from(notifiedIdsRef.current)) {
        if (!key.includes(`:${todayStr}:`)) {
          notifiedIdsRef.current.delete(key);
        }
      }
      writeStoredNotifiedIds(notifiedIdsRef.current);
      void loadTodayDataRef.current();
      return;
    }

    const nowMin = now.getHours() * 60 + now.getMinutes();

    for (const event of eventsRef.current) {
      if (event.deletedAt !== null || event.completed === true) continue;
      if (event.reminderMinBefore === null || typeof event.reminderMinBefore !== 'number') {
        continue;
      }

      const targetMin = event.startMin - event.reminderMinBefore;
      if (event.date === todayStr && nowMin >= targetMin && nowMin <= targetMin + 2) {
        const notifKey = `${event.id}:${event.date}:${event.startMin}:${event.reminderMinBefore}`;
        if (notifiedIdsRef.current.has(notifKey)) continue;

        notifiedIdsRef.current.add(notifKey);
        writeStoredNotifiedIds(notifiedIdsRef.current);

        playReminderChime();

        widgetBus.emit('toast:show', {
          title: 'Recordatorio de evento',
          body:
            event.reminderMinBefore === 0
              ? event.title
              : `${event.title} comienza en ${event.reminderMinBefore} min`,
          variant: 'reminder',
        });

        const tagName = event.tagId ? tagsByIdRef.current.get(event.tagId)?.name : undefined;
        dispatchNativeNotification(event, tagName);
      }
    }
  }, []);

  const loadTags = useCallback(async () => {
    try {
      const list = await tagsApi.fetchTags();
      tagsByIdRef.current = new Map(list.map((tag) => [tag.id, tag]));
    } catch {
      // Ignorar fallo temporal
    }
  }, []);

  const loadTodayData = useCallback(async () => {
    const todayStr = dateKey(new Date());
    loadedDateRef.current = todayStr;
    try {
      const [list] = await Promise.all([
        calendarApi.fetchEvents(todayStr, todayStr),
        loadTags(),
      ]);
      eventsRef.current = list.filter((e) => !e.deletedAt);
      evaluateReminders();
    } catch {
      // Ignorar fallo temporal de red
    }
  }, [evaluateReminders, loadTags]);

  loadTodayDataRef.current = loadTodayData;

  useEffect(() => {
    void loadTodayData();

    const offCalChanged = widgetBus.on('calendar:changed', () => {
      void loadTodayData();
    });
    const offTagsChanged = widgetBus.on('tags:changed', () => {
      void loadTags();
    });
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        evaluateReminders();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const intervalId = window.setInterval(() => {
      evaluateReminders();
    }, CHECK_INTERVAL_MS);

    return () => {
      offCalChanged();
      offTagsChanged();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
    };
  }, [loadTodayData, loadTags, evaluateReminders]);
}

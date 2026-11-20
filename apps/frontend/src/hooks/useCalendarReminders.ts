import { useEffect, useRef, useCallback } from 'react';
import type { CalendarEventDto } from '@widget-master/shared';
import * as calendarApi from '../api/calendar';
import { dateKey, formatHour, parseDateKey } from '../views/calendar/date-utils';
import { widgetBus } from '../widgets/widget-bus';

const CHECK_INTERVAL_MS = 60_000;
const TOLERANCE_WINDOW_MS = 10 * 60_000;

export function requestReminderPermissionIfNeeded(): void {
  if (typeof window === 'undefined') return;
  if (window.electronAPI?.notify) return;
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => {});
    }
  } catch {
    // Entorno sin Web Notification API
  }
}

function dispatchReminderNotification(title: string, body: string): void {
  if (typeof window !== 'undefined' && window.electronAPI?.notify) {
    try {
      window.electronAPI.notify({ title, body });
    } catch {
      // Fallback al toast in-app
    }
  } else {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(title, { body });
      }
    } catch {
      // Ignorar bloqueo de notificaciones del navegador
    }
  }

  widgetBus.emit('toast:show', {
    title,
    body,
    variant: 'reminder',
  });
}

export function useCalendarReminders(): void {
  const eventsRef = useRef<CalendarEventDto[]>([]);
  const loadedDateRef = useRef<string>(dateKey(new Date()));
  const notifiedIdsRef = useRef<Set<string>>(new Set());
  const loadTodayEventsRef = useRef<() => Promise<void>>(async () => {});

  const evaluateReminders = useCallback(() => {
    const today = dateKey(new Date());
    if (today !== loadedDateRef.current) {
      eventsRef.current = [];
      void loadTodayEventsRef.current();
      return;
    }

    const now = Date.now();
    for (const event of eventsRef.current) {
      if (event.deletedAt || event.completed) continue;
      if (typeof event.reminderMinBefore !== 'number') continue;

      const eventTimeMs = parseDateKey(event.date).getTime() + event.startMin * 60_000;
      const triggerTimeMs = eventTimeMs - event.reminderMinBefore * 60_000;

      if (triggerTimeMs <= now && now - triggerTimeMs <= TOLERANCE_WINDOW_MS) {
        const notifKey = `${event.id}:${event.date}:${event.startMin}:${event.reminderMinBefore}`;
        if (notifiedIdsRef.current.has(notifKey)) continue;
        notifiedIdsRef.current.add(notifKey);

        const body =
          event.reminderMinBefore === 0
            ? `Comienza ahora · ${formatHour(event.startMin)}`
            : `En ${event.reminderMinBefore} min · ${formatHour(event.startMin)}`;
        dispatchReminderNotification(event.title, body);
      }
    }
  }, []);

  const loadTodayEvents = useCallback(async () => {
    const today = dateKey(new Date());
    loadedDateRef.current = today;
    try {
      const list = await calendarApi.fetchEvents(today, today);
      eventsRef.current = list.filter((e) => !e.deletedAt);
      evaluateReminders();
    } catch {
      // Ignorar fallos temporales de red
    }
  }, [evaluateReminders]);

  loadTodayEventsRef.current = loadTodayEvents;

  useEffect(() => {
    void loadTodayEvents();

    const offChanged = widgetBus.on('calendar:changed', () => {
      void loadTodayEvents();
    });

    const intervalId = window.setInterval(() => {
      evaluateReminders();
    }, CHECK_INTERVAL_MS);

    return () => {
      offChanged();
      window.clearInterval(intervalId);
    };
  }, [loadTodayEvents, evaluateReminders]);
}

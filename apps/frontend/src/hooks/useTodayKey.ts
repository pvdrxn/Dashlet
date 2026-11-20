import { useEffect, useState } from 'react';
import { dateKey } from '../views/calendar/date-utils';

/**
 * Devuelve `YYYY-MM-DD` local y se actualiza automaticamente a las `00:00:01`
 * locales (mas chequeo al despertar/enfocar ventana por si el equipo se suspendio).
 */
export function useTodayKey(): string {
  const [todayKey, setTodayKey] = useState<string>(() => dateKey(new Date()));

  useEffect(() => {
    let timerId: number | undefined;

    const scheduleNextMidnight = () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1,
        0,
      );
      const delayMs = Math.max(1000, nextMidnight.getTime() - now.getTime());
      timerId = window.setTimeout(() => {
        const nextKey = dateKey(new Date());
        setTodayKey((prev) => (prev === nextKey ? prev : nextKey));
        scheduleNextMidnight();
      }, delayMs);
    };

    const syncNow = () => {
      const current = dateKey(new Date());
      setTodayKey((prev) => (prev === current ? prev : current));
      scheduleNextMidnight();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };

    const onFocus = () => {
      syncNow();
    };

    syncNow();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);

    return () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  return todayKey;
}

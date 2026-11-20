import { useEffect, useState, useRef, useCallback } from 'react';
import { FiBell, FiCheckCircle, FiInfo, FiX } from 'react-icons/fi';
import { widgetBus } from '../widgets/widget-bus';

interface ToastItem {
  id: string;
  title: string;
  body?: string;
  variant: 'info' | 'reminder' | 'success';
}

export function ToastHost() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const off = widgetBus.on('toast:show', (payload) => {
      const variant = payload.variant ?? 'info';
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const entry: ToastItem = {
        id,
        title: payload.title,
        body: payload.body,
        variant,
      };
      setToasts((prev) => [...prev.slice(-3), entry]);

      const ttl = variant === 'reminder' ? 8000 : 5000;
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
      timersRef.current.set(id, timer);
    });

    return () => {
      off();
      for (const timer of timersRef.current.values()) {
        clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[var(--z-overlay)] flex w-full max-w-xs flex-col gap-2 pointer-events-none select-none"
    >
      {toasts.map((toast) => {
        const isReminder = toast.variant === 'reminder';
        const isSuccess = toast.variant === 'success';
        return (
          <div
            key={toast.id}
            role="status"
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-[#141A26]/95 px-3.5 py-2.5 shadow-[0_12px_32px_rgba(0,0,0,0.6)] backdrop-blur-md transition-all ${
              isReminder ? 'border-[#FFC20D]/40' : 'border-[#232B3B]'
            }`}
          >
            <div
              className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[#232B3B] bg-[#1C2436] ${
                isReminder
                  ? 'text-[#FFC20D]'
                  : isSuccess
                    ? 'text-emerald-400'
                    : 'text-[#8B9BB0]'
              }`}
            >
              {isReminder ? (
                <FiBell size={13} />
              ) : isSuccess ? (
                <FiCheckCircle size={13} />
              ) : (
                <FiInfo size={13} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-[#DCE4EC]">{toast.title}</p>
              {toast.body && (
                <p className="mt-0.5 truncate text-[11px] text-[#8B9BB0]">{toast.body}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label="Cerrar notificación"
              className="rounded p-0.5 text-[#8B9BB0] transition-colors hover:bg-[#1C2436] hover:text-[#DCE4EC] cursor-pointer"
            >
              <FiX size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

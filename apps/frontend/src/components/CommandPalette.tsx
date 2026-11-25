import { useState, useEffect, useRef, useMemo, useCallback, type ReactNode } from 'react';
import {
  FiSearch,
  FiGrid,
  FiCalendar,
  FiBarChart2,
  FiSettings,
  FiTrash2,
  FiPlay,
  FiCheckSquare,
  FiFileText,
  FiCornerDownLeft,
} from 'react-icons/fi';
import { LuFlame } from 'react-icons/lu';
import { HugeiconsIcon } from '@hugeicons/react';
import { Yoga02Icon } from '@hugeicons/core-free-icons';
import { DEFAULT_DURATION_MIN } from '@widget-master/shared';
import type { ViewId } from '../views';
import * as calendarApi from '../api/calendar';
import { appendToDailyNote } from '../api/notes';
import { dateKey, formatHour } from '../views/calendar/date-utils';
import { parseQuickTodo, quickAddTodoFallback } from '../widgets/todo-list/todo-utils';
import { widgetBus } from '../widgets/widget-bus';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectView: (view: ViewId) => void;
  onOpenSettings: () => void;
  onOpenTrash: () => void;
}

interface PaletteCommand {
  id: string;
  label: string;
  subtitle: string;
  keywords: string;
  icon: ReactNode;
  run: () => void;
}

const URGENCY_LABELS: Record<1 | 2 | 3, string> = {
  1: 'Baja',
  2: 'Media',
  3: 'Alta',
};

export function CommandPalette({
  isOpen,
  onClose,
  onSelectView,
  onOpenSettings,
  onOpenTrash,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [executing, setExecuting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSelectedIndex(0);
    setExecuting(false);
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [isOpen]);

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: 'nav-dashboard',
        label: 'Dashboard',
        subtitle: 'Ir al tablero principal de widgets',
        keywords: 'dashboard inicio widgets panel',
        icon: <FiGrid size={15} />,
        run: () => {
          onSelectView('dashboard');
          onClose();
        },
      },
      {
        id: 'nav-zen',
        label: 'Modo Zen',
        subtitle: 'Enfoque y temporizador sin distracciones',
        keywords: 'zen foco pomodoro tareas concentracion',
        icon: <HugeiconsIcon icon={Yoga02Icon} size={15} strokeWidth={1.8} />,
        run: () => {
          onSelectView('zen');
          onClose();
        },
      },
      {
        id: 'nav-habits',
        label: 'Hábitos',
        subtitle: 'Constancia, rachas y planificación de hábitos',
        keywords: 'habitos rachas constancia rutina frecuencia streak',
        icon: <LuFlame size={15} />,
        run: () => {
          onSelectView('habits');
          onClose();
        },
      },
      {
        id: 'nav-notes',
        label: 'Notas',
        subtitle: 'Notas locales y diario en Markdown',
        keywords: 'notas markdown diario apuntes archivos locales',
        icon: <FiFileText size={15} />,
        run: () => {
          onSelectView('notes');
          onClose();
        },
      },
      {
        id: 'nav-calendar',
        label: 'Calendario',
        subtitle: 'Abrir agenda diaria, semanal y mensual',
        keywords: 'calendario agenda eventos semana mes',
        icon: <FiCalendar size={15} />,
        run: () => {
          onSelectView('calendar');
          onClose();
        },
      },
      {
        id: 'nav-stats',
        label: 'Estadísticas',
        subtitle: 'Ver foco diario, hábitos e insights',
        keywords: 'estadisticas insights metricas foco habitos',
        icon: <FiBarChart2 size={15} />,
        run: () => {
          onSelectView('stats');
          onClose();
        },
      },
      {
        id: 'action-timer',
        label: 'Iniciar / Pausar Timer',
        subtitle: 'Alternar temporizador Pomodoro activo',
        keywords: 'pomodoro timer play pause iniciar pausar foco',
        icon: <FiPlay size={15} />,
        run: () => {
          widgetBus.emit('pomodoro:toggle', {});
          widgetBus.emit('toast:show', {
            title: 'Timer alternado',
            variant: 'info',
          });
          onClose();
        },
      },
      {
        id: 'open-settings',
        label: 'Ajustes',
        subtitle: 'Abrir preferencias, idioma y tema',
        keywords: 'ajustes configuracion preferencias idioma',
        icon: <FiSettings size={15} />,
        run: () => {
          onClose();
          onOpenSettings();
        },
      },
      {
        id: 'open-trash',
        label: 'Papelera',
        subtitle: 'Restaurar widgets o eventos eliminados',
        keywords: 'papelera trash borrados restaurar',
        icon: <FiTrash2 size={15} />,
        run: () => {
          onClose();
          onOpenTrash();
        },
      },
    ],
    [onSelectView, onClose, onOpenSettings, onOpenTrash],
  );

  const captureMode = useMemo(() => {
    const trimmedStart = query.trimStart();

    const todoMatch = /^[tT]:\s*(.*)$/.exec(trimmedStart);
    if (todoMatch) {
      const parsed = parseQuickTodo(todoMatch[1]);
      return { kind: 'todo' as const, parsed };
    }

    const eventMatch = /^[eE]:\s*(.*)$/.exec(trimmedStart);
    if (eventMatch) {
      const rawBody = eventMatch[1];
      const timeMatch = /(?:^|\s)([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/.exec(rawBody);
      const startMin = timeMatch ? Number(timeMatch[1]) * 60 + Number(timeMatch[2]) : null;
      const title = (timeMatch ? rawBody.replace(timeMatch[0], ' ') : rawBody)
        .replace(/\s+/g, ' ')
        .trim();
      return { kind: 'event' as const, title, startMin };
    }

    const noteMatch = /^[nN]:\s*(.*)$/.exec(trimmedStart);
    if (noteMatch) {
      return { kind: 'note' as const, text: noteMatch[1].trim() };
    }

    return null;
  }, [query]);

  const filteredCommands = useMemo(() => {
    if (captureMode) return [];
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.subtitle.toLowerCase().includes(q) ||
        cmd.keywords.toLowerCase().includes(q),
    );
  }, [captureMode, query, commands]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const executeCapture = useCallback(async () => {
    if (!captureMode || executing) return;

    if (captureMode.kind === 'todo') {
      if (!captureMode.parsed.text) return;
      setExecuting(true);
      try {
        await quickAddTodoFallback(captureMode.parsed);
        widgetBus.emit('toast:show', {
          title: 'Tarea agregada',
          body: captureMode.parsed.text,
          variant: 'success',
        });
        onClose();
      } catch {
        widgetBus.emit('toast:show', {
          title: 'No se pudo agregar la tarea',
          variant: 'info',
        });
      } finally {
        setExecuting(false);
      }
      return;
    }

    if (captureMode.kind === 'event') {
      if (!captureMode.title || captureMode.startMin === null) return;
      const today = dateKey(new Date());
      setExecuting(true);
      try {
        await calendarApi.createEvent({
          date: today,
          startMin: captureMode.startMin,
          durationMin: DEFAULT_DURATION_MIN,
          title: captureMode.title,
        });
        widgetBus.emit('calendar:changed', { source: 'command-palette', date: today });
        widgetBus.emit('toast:show', {
          title: 'Evento agendado hoy',
          body: `${captureMode.title} · ${formatHour(captureMode.startMin)}`,
          variant: 'success',
        });
        onClose();
      } catch {
        widgetBus.emit('toast:show', {
          title: 'No se pudo crear el evento',
          variant: 'info',
        });
      } finally {
        setExecuting(false);
      }
      return;
    }

    if (captureMode.kind === 'note') {
      if (!captureMode.text) return;
      const today = dateKey(new Date());
      setExecuting(true);
      try {
        const updated = await appendToDailyNote(today, captureMode.text);
        widgetBus.emit('notes:changed', { filename: updated.filename });
        widgetBus.emit('toast:show', {
          title: 'Añadido a Nota de Hoy',
          body: captureMode.text,
          variant: 'success',
        });
        onClose();
      } catch {
        widgetBus.emit('toast:show', {
          title: 'No se pudo guardar en la nota diaria',
          variant: 'info',
        });
      } finally {
        setExecuting(false);
      }
    }
  }, [captureMode, executing, onClose]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }

    if (captureMode) {
      if (e.key === 'Enter') {
        e.preventDefault();
        void executeCapture();
      }
      return;
    }

    if (filteredCommands.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((idx) => (idx + 1) % filteredCommands.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((idx) => (idx - 1 + filteredCommands.length) % filteredCommands.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredCommands[selectedIndex] ?? filteredCommands[0];
      target?.run();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-start justify-center bg-black/65 pt-[14vh] px-4 backdrop-blur-sm select-none"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Paleta de comandos"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[#232B3B] bg-[#141A26] shadow-[0_20px_60px_rgba(0,0,0,0.75)]"
      >
        {/* Barra de entrada */}
        <div className="flex items-center gap-2.5 border-b border-[#232B3B] bg-[#0D111A]/80 px-4 py-3">
          <FiSearch size={16} className="shrink-0 text-[#FFC20D]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Ir a vista, o escribe t: tarea, e: evento 15:30, n: nota..."
            aria-label="Buscar comando o captura rápida"
            className="min-w-0 flex-1 bg-transparent text-sm text-[#DCE4EC] placeholder-[#8B9BB0]/50 outline-none"
          />
          <kbd className="rounded border border-[#232B3B] bg-[#1C2436] px-1.5 py-0.5 font-mono text-[10px] text-[#8B9BB0]">
            Esc
          </kbd>
        </div>

        {/* Resultados o vista previa de captura rápida */}
        <div className="max-h-72 overflow-y-auto p-2">
          {captureMode?.kind === 'todo' && (
            <button
              type="button"
              disabled={!captureMode.parsed.text || executing}
              onClick={() => void executeCapture()}
              className="flex w-full items-center gap-3 rounded-lg border border-[#FFC20D]/30 bg-[#FFC20D]/10 px-3 py-2.5 text-left transition-colors hover:bg-[#FFC20D]/15 disabled:opacity-50 cursor-pointer"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FFC20D] text-[#0D111A]">
                <FiCheckSquare size={15} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[#DCE4EC]">
                  {captureMode.parsed.text || 'Escribe el texto de la tarea...'}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#8B9BB0]">
                  <span>Agregar a lista activa</span>
                  {captureMode.parsed.urgency && (
                    <span className="rounded bg-[#1C2436] border border-[#232B3B] px-1.5 py-0.5 text-[10px] text-[#FFC20D]">
                      Prioridad {URGENCY_LABELS[captureMode.parsed.urgency]}
                    </span>
                  )}
                  {captureMode.parsed.estimatedTime && (
                    <span className="rounded bg-[#1C2436] border border-[#232B3B] px-1.5 py-0.5 font-mono text-[10px] text-[#DCE4EC]">
                      {captureMode.parsed.estimatedTime}
                      {captureMode.parsed.estimatedTimeUnit}
                    </span>
                  )}
                </div>
              </div>
              <FiCornerDownLeft size={14} className="shrink-0 text-[#FFC20D]" />
            </button>
          )}

          {captureMode?.kind === 'event' && (
            <button
              type="button"
              disabled={!captureMode.title || captureMode.startMin === null || executing}
              onClick={() => void executeCapture()}
              className="flex w-full items-center gap-3 rounded-lg border border-[#FFC20D]/30 bg-[#FFC20D]/10 px-3 py-2.5 text-left transition-colors hover:bg-[#FFC20D]/15 disabled:opacity-50 cursor-pointer"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FFC20D] text-[#0D111A]">
                <FiCalendar size={15} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[#DCE4EC]">
                  {captureMode.title || 'Escribe título y hora (ej. e: Reunión 15:30)'}
                </p>
                <p className="mt-0.5 text-[11px] text-[#8B9BB0]">
                  {captureMode.startMin !== null
                    ? `Agendar hoy a las ${formatHour(captureMode.startMin)}`
                    : 'Falta hora en formato HH:MM (ej. 14:30)'}
                </p>
              </div>
              <FiCornerDownLeft size={14} className="shrink-0 text-[#FFC20D]" />
            </button>
          )}

          {captureMode?.kind === 'note' && (
            <button
              type="button"
              disabled={!captureMode.text || executing}
              onClick={() => void executeCapture()}
              className="flex w-full items-center gap-3 rounded-lg border border-[#FFC20D]/30 bg-[#FFC20D]/10 px-3 py-2.5 text-left transition-colors hover:bg-[#FFC20D]/15 disabled:opacity-50 cursor-pointer"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FFC20D] text-[#0D111A]">
                <FiFileText size={15} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[#DCE4EC]">
                  {captureMode.text || 'Escribe una línea para la Nota de Hoy...'}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-[#8B9BB0]">
                  Añadir a {dateKey(new Date())}.md
                </p>
              </div>
              <FiCornerDownLeft size={14} className="shrink-0 text-[#FFC20D]" />
            </button>
          )}

          {!captureMode &&
            (filteredCommands.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#8B9BB0]">
                Sin comandos coincidentes. Prueba <code className="text-[#FFC20D]">t:</code>,{' '}
                <code className="text-[#FFC20D]">e:</code> o{' '}
                <code className="text-[#FFC20D]">n:</code>.
              </div>
            ) : (
              <div className="space-y-1">
                {filteredCommands.map((cmd, idx) => {
                  const isActive = idx === selectedIndex;
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => cmd.run()}
                      className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'border-[#FFC20D]/30 bg-[#FFC20D]/15 text-[#DCE4EC]'
                          : 'border-transparent text-[#8B9BB0] hover:bg-[#1C2436] hover:text-[#DCE4EC]'
                      }`}
                    >
                      <div
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#232B3B] bg-[#182030] ${
                          isActive ? 'text-[#FFC20D]' : 'text-[#8B9BB0]'
                        }`}
                      >
                        {cmd.icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-[#DCE4EC]">{cmd.label}</p>
                        <p className="truncate text-[11px] text-[#8B9BB0]">{cmd.subtitle}</p>
                      </div>
                      {isActive && (
                        <FiCornerDownLeft size={13} className="shrink-0 text-[#FFC20D]" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
        </div>

        {/* Footer de ayuda */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#232B3B] bg-[#0D111A]/60 px-4 py-2 text-[10px] text-[#8B9BB0]">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              <code className="font-mono text-[#FFC20D]">t:</code> tarea (!1-3, 30m)
            </span>
            <span>
              <code className="font-mono text-[#FFC20D]">e:</code> evento HH:MM
            </span>
            <span>
              <code className="font-mono text-[#FFC20D]">n:</code> nota hoy
            </span>
          </div>
          <div className="hidden sm:flex items-center gap-2 font-mono">
            <span>↑↓ navegar</span>
            <span>·</span>
            <span>↵ ejecutar</span>
          </div>
        </div>
      </div>
    </div>
  );
}

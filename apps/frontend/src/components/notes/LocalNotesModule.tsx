import { useState, useEffect, useRef, useCallback } from 'react';
import {
  FiFileText,
  FiPlus,
  FiTrash2,
  FiCheck,
  FiClock,
  FiEdit3,
  FiCalendar,
  FiSearch,
  FiX,
  FiEye,
} from 'react-icons/fi';
import {
  fetchNotes,
  fetchNoteContent,
  createNote,
  updateNote,
  deleteNote,
  getOrCreateDailyNote,
} from '../../api/notes';
import type { NoteFileDto } from '@widget-master/shared';
import { dateKey } from '../../views/calendar/date-utils';
import { widgetBus } from '../../widgets/widget-bus';
import { MarkdownPreview } from './MarkdownPreview';

export interface LocalNotesModuleProps {
  className?: string;
}

export function LocalNotesModule({ className = '' }: LocalNotesModuleProps) {
  const [notes, setNotes] = useState<NoteFileDto[]>([]);
  const [activeFilename, setActiveFilename] = useState<string | null>(null);

  const [titleDraft, setTitleDraft] = useState('');
  const [contentDraft, setContentDraft] = useState('');
  const [savingStatus, setSavingStatus] = useState<'saved' | 'saving' | 'idle'>('idle');
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDirtyRef = useRef(false);
  const activeFilenameRef = useRef<string | null>(null);
  const searchQueryRef = useRef('');
  const isFirstSearchRef = useRef(true);

  activeFilenameRef.current = activeFilename;
  searchQueryRef.current = searchQuery;

  // Cargar lista de notas al inicio
  const loadNotesList = useCallback(async (selectFilename?: string, q?: string) => {
    try {
      setLoading(true);
      const list = await fetchNotes(q);
      setNotes(list);

      const toSelect = selectFilename ?? (list.length > 0 ? list[0].filename : null);
      if (toSelect) {
        setActiveFilename(toSelect);
        const note = await fetchNoteContent(toSelect);
        setTitleDraft(note.filename.replace(/\.(md|txt)$/i, ''));
        setContentDraft(note.content || '');
      } else {
        setActiveFilename(null);
        setTitleDraft('');
        setContentDraft('');
      }
    } catch {
      // Manejo silencioso o fallback local
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotesList();
  }, [loadNotesList]);

  // Búsqueda instantánea por título y contenido
  useEffect(() => {
    if (isFirstSearchRef.current) {
      isFirstSearchRef.current = false;
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchNotes(searchQuery)
        .then((list) => {
          if (!cancelled) setNotes(list);
        })
        .catch(() => {});
    }, searchQuery.trim() ? 180 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  // Resincronización cuando se añade a la nota diaria desde CommandPalette o Modo Zen
  useEffect(() => {
    const off = widgetBus.on('notes:changed', ({ filename }) => {
      void fetchNotes(searchQueryRef.current)
        .then((list) => setNotes(list))
        .catch(() => {});
      if (filename && filename === activeFilenameRef.current && !isDirtyRef.current) {
        void fetchNoteContent(filename)
          .then((note) => {
            setContentDraft(note.content || '');
          })
          .catch(() => {});
      }
    });
    return () => {
      off();
    };
  }, []);

  // Selección de una nota de la lista
  const handleSelectNote = async (filename: string) => {
    if (filename === activeFilename) return;

    // Si había cambios pendientes en la nota anterior, guardarlos de inmediato
    if (isDirtyRef.current && activeFilename) {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      await updateNote(activeFilename, { content: contentDraft }).catch(() => {});
      isDirtyRef.current = false;
    }

    try {
      setActiveFilename(filename);
      const note = await fetchNoteContent(filename);
      const baseTitle = note.filename.replace(/\.(md|txt)$/i, '');
      setTitleDraft(baseTitle);
      setContentDraft(note.content || '');
      setSavingStatus('idle');
    } catch {
      // Ignorar
    }
  };

  // Abrir o crear Nota de Hoy
  const handleOpenDailyNote = async () => {
    if (isDirtyRef.current && activeFilename) {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      await updateNote(activeFilename, { content: contentDraft }).catch(() => {});
      isDirtyRef.current = false;
    }

    try {
      const todayStr = dateKey(new Date());
      const daily = await getOrCreateDailyNote(todayStr);
      isFirstSearchRef.current = true;
      setSearchQuery('');
      const list = await fetchNotes();
      setNotes(list);
      setActiveFilename(daily.filename);
      setTitleDraft(daily.filename.replace(/\.(md|txt)$/i, ''));
      setContentDraft(daily.content || '');
      setSavingStatus('idle');
    } catch {
      // Manejo silencioso
    }
  };

  // Crear nueva nota
  const handleCreateNote = async () => {
    try {
      const defaultTitle = `Nota ${new Date().toLocaleDateString('es-ES', {
        month: 'short',
        day: 'numeric',
      })}`;
      const newNote = await createNote({ title: defaultTitle, content: '' });
      isFirstSearchRef.current = true;
      setSearchQuery('');
      await loadNotesList(newNote.filename);
    } catch {
      // Fallback
    }
  };

  // Borrar nota activa
  const handleDeleteNote = async (e: React.MouseEvent, filename: string) => {
    e.stopPropagation();
    try {
      await deleteNote(filename);
      const nextList = notes.filter((n) => n.filename !== filename);
      setNotes(nextList);
      if (activeFilename === filename) {
        if (nextList.length > 0) {
          void handleSelectNote(nextList[0].filename);
        } else {
          setActiveFilename(null);
          setTitleDraft('');
          setContentDraft('');
        }
      }
    } catch {
      // Fallback
    }
  };

  // Auto-guardado debounced al escribir
  const triggerAutoSave = useCallback(
    (newTitle: string, newContent: string) => {
      if (!activeFilename) return;
      isDirtyRef.current = true;
      setSavingStatus('saving');

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(async () => {
        try {
          const updated = await updateNote(activeFilename, {
            title: newTitle,
            content: newContent,
          });
          isDirtyRef.current = false;
          setSavingStatus('saved');

          const nextFilename = updated.filename;
          if (nextFilename !== activeFilename) {
            setActiveFilename(nextFilename);
          }

          // Actualizar lista local de notas
          setNotes((prev) =>
            prev.map((n) =>
              n.filename === activeFilename
                ? {
                    ...n,
                    id: updated.id,
                    filename: nextFilename,
                    title: newTitle || n.title,
                    updatedAt: updated.updatedAt,
                  }
                : n,
            ),
          );

          setTimeout(() => {
            setSavingStatus('idle');
          }, 1500);
        } catch {
          setSavingStatus('idle');
        }
      }, 600);
    },
    [activeFilename],
  );

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setTitleDraft(val);
    triggerAutoSave(val, contentDraft);
  };

  const handleContentChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setContentDraft(val);
    triggerAutoSave(titleDraft, val);
  };

  const handleToggleCheckbox = (lineIndex: number) => {
    const normalized = contentDraft.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const line = lines[lineIndex];
    if (line === undefined) return;
    const match = /^(\s*[-*]\s+\[)([ xX])(\].*)$/.exec(line);
    if (!match) return;
    const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
    lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;
    const nextContent = lines.join('\n');
    setContentDraft(nextContent);
    triggerAutoSave(titleDraft, nextContent);
  };

  return (
    <div
      className={`flex h-full w-full rounded-lg border border-[#232B3B] bg-[#141A26] overflow-hidden shadow-sm ${className}`}
    >
      {/* Panel Izquierdo: Lista de Notas */}
      <div className="flex w-56 sm:w-64 shrink-0 flex-col border-r border-[#232B3B] bg-[#0D111A]">
        {/* Cabecera del panel lateral */}
        <div className="flex h-11 items-center justify-between border-b border-[#232B3B] px-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#DCE4EC]">
            <FiFileText className="text-[#FFC20D]" size={14} />
            <span>Notas & Diario</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void handleOpenDailyNote()}
              title="Abrir o crear Nota de Hoy"
              className="flex h-6 items-center gap-1 rounded border border-[#232B3B] bg-[#1C2436] px-1.5 text-[10px] font-medium text-[#DCE4EC] hover:border-[#FFC20D]/40 hover:text-[#FFC20D] transition-colors cursor-pointer"
            >
              <FiCalendar size={11} className="text-[#FFC20D]" />
              <span>Nota de Hoy</span>
            </button>
            <button
              type="button"
              onClick={handleCreateNote}
              title="Nueva nota"
              className="flex h-6 w-6 items-center justify-center rounded border border-[#232B3B] bg-[#1C2436] text-[#8B9BB0] hover:text-[#FFC20D] hover:border-[#FFC20D]/40 transition-colors cursor-pointer"
            >
              <FiPlus size={13} />
            </button>
          </div>
        </div>

        {/* Buscador instantáneo */}
        <div className="border-b border-[#232B3B] px-2.5 py-1.5 bg-[#0D111A]">
          <div className="flex items-center gap-1.5 rounded border border-[#232B3B] bg-[#141A26] px-2 py-1 focus-within:border-[#FFC20D]/40 transition-colors">
            <FiSearch size={12} className="text-[#8B9BB0] shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar notas..."
              aria-label="Buscar notas"
              className="w-full min-w-0 bg-transparent text-[11px] text-[#DCE4EC] placeholder-[#8B9BB0]/50 outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Limpiar búsqueda"
                className="text-[#8B9BB0] hover:text-[#DCE4EC] cursor-pointer"
              >
                <FiX size={11} />
              </button>
            )}
          </div>
        </div>

        {/* Lista scrolleable de notas */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loading && notes.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#8B9BB0]">Cargando...</div>
          ) : notes.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#8B9BB0]">
              <p>{searchQuery.trim() ? 'Sin coincidencias' : 'Sin notas aún'}</p>
              {!searchQuery.trim() && (
                <button
                  type="button"
                  onClick={handleCreateNote}
                  className="mt-2 text-[11px] text-[#FFC20D] hover:underline cursor-pointer"
                >
                  + Crear primera nota
                </button>
              )}
            </div>
          ) : (
            notes.map((note) => {
              const isSelected = note.filename === activeFilename;
              const dateStr = note.updatedAt
                ? new Date(note.updatedAt).toLocaleDateString('es-ES', {
                    month: 'short',
                    day: 'numeric',
                  })
                : '';

              return (
                <div
                  key={note.filename}
                  onClick={() => void handleSelectNote(note.filename)}
                  className={`group flex items-center justify-between rounded px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#FFC20D]/15 text-[#FFC20D] font-medium border border-[#FFC20D]/30'
                      : 'text-[#8B9BB0] hover:bg-[#1C2436] hover:text-[#DCE4EC] border border-transparent'
                  }`}
                >
                  <div className="min-w-0 flex-1 pr-1.5">
                    <p className="truncate font-medium leading-snug">
                      {note.title || note.filename}
                    </p>
                    <span className="flex items-center gap-1 text-[10px] text-[#8B9BB0] font-mono mt-0.5">
                      <FiClock size={10} />
                      {dateStr}
                    </span>
                  </div>
                  <button
                    type="button"
                    title="Eliminar nota"
                    onClick={(e) => void handleDeleteNote(e, note.filename)}
                    className="opacity-0 group-hover:opacity-100 p-1 text-[#8B9BB0] hover:text-red-400 transition-opacity cursor-pointer"
                  >
                    <FiTrash2 size={12} />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Panel Derecho: Editor Activo */}
      <div className="flex flex-1 min-w-0 flex-col bg-[#141A26]">
        {activeFilename ? (
          <>
            {/* Header del editor con título editable y estado de guardado */}
            <div className="flex h-11 items-center justify-between border-b border-[#232B3B] px-4">
              <div className="flex items-center gap-2 flex-1 min-w-0 mr-2">
                <FiEdit3 className="text-[#8B9BB0] shrink-0" size={13} />
                <input
                  type="text"
                  value={titleDraft}
                  onChange={handleTitleChange}
                  placeholder="Título de la nota..."
                  className="w-full bg-transparent text-xs font-semibold text-[#DCE4EC] placeholder-[#8B9BB0]/40 outline-none focus:ring-1 focus:ring-[#FFC20D]/40 rounded px-1.5 py-0.5"
                />
              </div>

              {/* Toggle Editar / Vista previa Markdown */}
              <div className="mr-2 flex shrink-0 items-center gap-0.5 rounded-md border border-[#232B3B] bg-[#182030] p-0.5">
                <button
                  type="button"
                  onClick={() => setEditorMode('edit')}
                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                    editorMode === 'edit'
                      ? 'border border-[#FFC20D]/30 bg-[#FFC20D]/15 text-[#FFC20D]'
                      : 'border border-transparent text-[#8B9BB0] hover:text-[#DCE4EC]'
                  }`}
                >
                  <FiEdit3 size={10} />
                  <span>Editar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditorMode('preview')}
                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                    editorMode === 'preview'
                      ? 'border border-[#FFC20D]/30 bg-[#FFC20D]/15 text-[#FFC20D]'
                      : 'border border-transparent text-[#8B9BB0] hover:text-[#DCE4EC]'
                  }`}
                >
                  <FiEye size={10} />
                  <span>Vista previa</span>
                </button>
              </div>

              {/* Indicador de guardado */}
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#8B9BB0] shrink-0">
                {savingStatus === 'saving' && (
                  <span className="text-[#FFC20D] animate-pulse">Guardando...</span>
                )}
                {savingStatus === 'saved' && (
                  <span className="flex items-center gap-1 text-emerald-400">
                    <FiCheck size={12} /> Guardado
                  </span>
                )}
                {savingStatus === 'idle' && (
                  <span className="text-[#8B9BB0]/60 text-[10px] truncate max-w-[100px]">
                    {activeFilename}
                  </span>
                )}
              </div>
            </div>

            {/* Área de texto / Vista previa Markdown */}
            <div className="flex-1 min-h-0 overflow-hidden p-4">
              {editorMode === 'edit' ? (
                <textarea
                  value={contentDraft}
                  onChange={handleContentChange}
                  placeholder="Escribe tus notas, reflexiones o diario aquí (formato markdown admitido)..."
                  className="h-full w-full resize-none bg-transparent font-sans text-xs leading-relaxed text-[#DCE4EC] placeholder-[#8B9BB0]/40 outline-none select-text"
                />
              ) : (
                <div className="h-full overflow-y-auto pr-1 select-text">
                  <MarkdownPreview
                    content={contentDraft}
                    onToggleCheckbox={handleToggleCheckbox}
                  />
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-xs text-[#8B9BB0] p-6 text-center">
            <FiFileText size={28} className="text-[#8B9BB0]/30 mb-2" />
            <p>Selecciona una nota para editar o crea una nueva.</p>
          </div>
        )}
      </div>
    </div>
  );
}

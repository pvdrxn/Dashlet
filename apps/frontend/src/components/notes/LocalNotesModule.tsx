import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  FiFileText,
  FiPlus,
  FiTrash2,
  FiCheck,
  FiClock,
  FiSearch,
  FiX,
  FiLink,
  FiList,
  FiCheckSquare,
  FiMinus,
  FiChevronLeft,
  FiChevronRight,
} from 'react-icons/fi';
import {
  fetchNotes,
  fetchNoteContent,
  createNote,
  updateNote,
  deleteNote,
} from '../../api/notes';
import type { NoteFileDto } from '@widget-master/shared';
import { widgetBus } from '../../widgets/widget-bus';
import { RollingNumber } from '../RollingNumber';
import { FormatToolbarButton } from './FormatToolbarButton';
import {
  RichMarkdownEditor,
  EMPTY_ACTIVE_FORMATS,
  type ActiveFormats,
  type RichMarkdownEditorHandle,
} from './RichMarkdownEditor';

const GLOW_DIVIDER_STYLE: CSSProperties = {
  opacity: 'var(--glow-opacity, 0)',
  backgroundImage:
    'radial-gradient(180px circle at var(--mx, -999px) var(--my, -999px), rgba(255, 194, 13, 0.85), transparent 70%)',
  filter: 'drop-shadow(0 0 3px rgba(255, 194, 13, 0.45))',
};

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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activeFormats, setActiveFormats] = useState<ActiveFormats>(EMPTY_ACTIVE_FORMATS);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDirtyRef = useRef(false);
  const activeFilenameRef = useRef<string | null>(null);
  const searchQueryRef = useRef('');
  const isFirstSearchRef = useRef(true);
  const editorRef = useRef<RichMarkdownEditorHandle>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const handlePointerMove = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const x = e.clientX;
    const y = e.clientY;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const root = containerRef.current;
      if (!root) return;
      root.style.setProperty('--glow-opacity', '1');
      const targets = root.querySelectorAll<HTMLElement>('[data-glow-divider], .hover-glow-border');
      for (const el of targets) {
        const rect = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${x - rect.left}px`);
        el.style.setProperty('--my', `${y - rect.top}px`);
      }
    });
  }, []);

  const handlePointerLeave = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const el = containerRef.current;
    if (el) el.style.setProperty('--glow-opacity', '0');
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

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
        const note = await fetchNoteContent(toSelect);
        setActiveFilename(note.filename);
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
      if (
        filename &&
        (filename === activeFilenameRef.current || !activeFilenameRef.current) &&
        !isDirtyRef.current
      ) {
        const selectingNew = !activeFilenameRef.current;
        void fetchNoteContent(filename)
          .then((note) => {
            if (selectingNew) {
              setActiveFilename(note.filename);
              setTitleDraft(note.filename.replace(/\.(md|txt)$/i, ''));
              setSavingStatus('idle');
            }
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
      const note = await fetchNoteContent(filename);
      const baseTitle = note.filename.replace(/\.(md|txt)$/i, '');
      setActiveFilename(note.filename);
      setTitleDraft(baseTitle);
      setContentDraft(note.content || '');
      setSavingStatus('idle');
    } catch {
      // Ignorar
    }
  };

  // Crear nueva nota
  const handleCreateNote = async () => {
    try {
      const newNote = await createNote({ title: 'Nueva nota', content: '' });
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

  const handleRichContentChange = useCallback(
    (nextMarkdown: string) => {
      setContentDraft(nextMarkdown);
      triggerAutoSave(titleDraft, nextMarkdown);
    },
    [titleDraft, triggerAutoSave],
  );

  return (
    <div
      ref={containerRef}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      style={{ '--mx': '-999px', '--my': '-999px', '--glow-opacity': '0' } as CSSProperties}
      className={`flex h-full w-full bg-transparent text-[#EDEDED] overflow-hidden font-sans ${className}`}
    >
      {/* Panel Izquierdo: Lista de Notas (Frameless) */}
      {!sidebarCollapsed && (
        <>
          <aside className="flex w-56 sm:w-64 shrink-0 flex-col bg-transparent pr-3">
            {/* Cabecera del panel lateral */}
            <div className="flex h-11 items-center justify-between px-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#EDEDED] min-w-0">
                <FiFileText className="text-[#A1A1AA] shrink-0" size={14} />
                <span className="truncate">Notas & Diario</span>
                <span className="inline-flex items-center rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#71717A] tabular-nums">
                  <RollingNumber value={notes.length} />
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleCreateNote}
                  title="Nueva nota"
                  className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED] transition-colors cursor-pointer"
                >
                  <FiPlus size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarCollapsed(true)}
                  title="Ocultar lista de notas"
                  aria-label="Ocultar lista de notas"
                  className="flex h-6 w-6 items-center justify-center rounded text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#EDEDED] transition-colors cursor-pointer"
                >
                  <FiChevronLeft size={13} />
                </button>
              </div>
            </div>

            {/* Buscador frameless con hairline inferior */}
            <div className="px-2 pb-2 pt-1">
              <div className="flex items-center gap-2 border-b border-white/[0.08] pb-1.5 transition-colors focus-within:border-white/[0.28]">
                <FiSearch size={12} className="text-[#71717A] shrink-0" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar notas..."
                  aria-label="Buscar notas"
                  className="w-full min-w-0 bg-transparent text-[11px] text-[#EDEDED] placeholder-[#71717A] outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Limpiar búsqueda"
                    className="text-[#71717A] hover:text-[#EDEDED] transition-colors cursor-pointer"
                  >
                    <FiX size={11} />
                  </button>
                )}
              </div>
            </div>

            {/* Lista scrolleable de notas */}
            <div className="flex-1 overflow-y-auto px-1 py-1.5 space-y-0.5">
              {loading && notes.length === 0 ? (
                <div className="py-6 text-center text-xs text-[#71717A]">Cargando...</div>
              ) : notes.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#71717A]">
                  <p>{searchQuery.trim() ? 'Sin coincidencias' : 'Sin notas aún'}</p>
                  {!searchQuery.trim() && (
                    <button
                      type="button"
                      onClick={handleCreateNote}
                      className="mt-2 text-[11px] text-[#EDEDED] hover:underline cursor-pointer"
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
                      className={`group relative flex items-center justify-between rounded px-2.5 py-2.5 text-xs transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-white/[0.08] text-[#EDEDED] font-medium'
                          : 'text-[#A1A1AA] hover:bg-white/[0.03] hover:text-[#EDEDED]'
                      }`}
                    >
                      <span aria-hidden="true" className="hover-glow-border" />
                      <div className="min-w-0 flex-1 pr-1.5">
                        <p className="truncate font-medium leading-snug">
                          {note.title || note.filename}
                        </p>
                        <span className="flex items-center gap-1 text-[10px] text-[#71717A] font-mono mt-0.5 tabular-nums">
                          <FiClock size={10} />
                          {dateStr}
                        </span>
                      </div>
                      <button
                        type="button"
                        title="Eliminar nota"
                        onClick={(e) => void handleDeleteNote(e, note.filename)}
                        className="opacity-0 group-hover:opacity-100 p-1 text-[#71717A] hover:text-[var(--color-danger)] transition-opacity cursor-pointer"
                      >
                        <FiTrash2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Divider vertical con glow entre sidebar y editor */}
          <div
            aria-hidden="true"
            className="pointer-events-none relative w-px shrink-0 bg-white/[0.05]"
          >
            <span
              className="absolute inset-0 transition-opacity duration-300"
              data-glow-divider=""
              style={GLOW_DIVIDER_STYLE}
            />
          </div>
        </>
      )}

      {/* Panel Derecho: Editor Activo (Frameless) */}
      <div className="flex flex-1 min-w-0 flex-col bg-transparent">
        {activeFilename ? (
          <>
            {/* Cabecera del editor con título editorial y barra de formateo */}
            <div className="shrink-0 px-4 sm:px-8 pt-2 pb-2">
              <div className="mx-auto w-full max-w-[760px]">
                {/* Título editable y estado de guardado */}
                <div className="flex min-h-10 items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 flex-1 min-w-0">
                    {sidebarCollapsed && (
                      <button
                        type="button"
                        onClick={() => setSidebarCollapsed(false)}
                        title="Mostrar lista de notas"
                        aria-label="Mostrar lista de notas"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-white/[0.04] text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#EDEDED] transition-colors cursor-pointer"
                      >
                        <FiChevronRight size={13} />
                      </button>
                    )}
                    <input
                      type="text"
                      value={titleDraft}
                      onChange={handleTitleChange}
                      placeholder="Título de la nota..."
                      className="w-full min-w-0 bg-transparent text-lg font-semibold tracking-tight text-[#EDEDED] placeholder-[#71717A] outline-none"
                    />
                  </div>

                  {/* Indicador de guardado */}
                  <div className="flex items-center gap-1.5 text-[11px] font-mono shrink-0">
                    {savingStatus === 'saving' && (
                      <span className="text-[#A1A1AA] animate-pulse">Guardando...</span>
                    )}
                    {savingStatus === 'saved' && (
                      <span className="flex items-center gap-1 text-[#71717A]">
                        <FiCheck size={12} /> Guardado
                      </span>
                    )}
                    {savingStatus === 'idle' && (
                      <span className="text-[#71717A] text-[10px] truncate max-w-[140px]">
                        {activeFilename}
                      </span>
                    )}
                  </div>
                </div>

                {/* Barra de formateo Markdown */}
                <div className="mt-1 flex h-8 items-center gap-1 overflow-x-auto scrollbar-none select-none">
                  {/* Grupo 1: Estructura */}
                  <FormatToolbarButton
                    label="Encabezado"
                    syntax="# / ## / ###"
                    active={activeFormats.heading > 0}
                    onClick={() => editorRef.current?.cycleHeading()}
                    className="text-xs font-bold"
                  >
                    {activeFormats.heading > 0 ? `H${activeFormats.heading}` : 'H'}
                  </FormatToolbarButton>

                  <div className="mx-1 h-4 w-px shrink-0 bg-white/[0.08]" />

                  {/* Grupo 2: Formato inline */}
                  <FormatToolbarButton
                    label="Negrita"
                    syntax="**texto**"
                    shortcut="Ctrl+B"
                    active={activeFormats.bold}
                    onClick={() => editorRef.current?.toggleBold()}
                    className="text-xs font-bold"
                  >
                    B
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Cursiva"
                    syntax="*texto*"
                    shortcut="Ctrl+I"
                    active={activeFormats.italic}
                    onClick={() => editorRef.current?.toggleItalic()}
                    className="font-serif text-xs italic"
                  >
                    I
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Tachado"
                    syntax="~~texto~~"
                    shortcut="Ctrl+Shift+X"
                    active={activeFormats.strike}
                    onClick={() => editorRef.current?.toggleStrike()}
                    className="text-xs line-through"
                  >
                    S
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Código"
                    syntax="`código`"
                    shortcut="Ctrl+E"
                    active={activeFormats.code}
                    onClick={() => editorRef.current?.toggleInlineCode()}
                    className="font-mono text-[10px] font-medium"
                  >
                    &lt;/&gt;
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Resaltar"
                    syntax="==texto=="
                    shortcut="Ctrl+Shift+H"
                    active={activeFormats.highlight}
                    onClick={() => editorRef.current?.toggleHighlight()}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m9 11-6 6v3h9l3-3" />
                      <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
                    </svg>
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Enlace"
                    syntax="[texto](url)"
                    shortcut="Ctrl+K"
                    active={activeFormats.link}
                    onClick={() => editorRef.current?.openLinkEditor()}
                  >
                    <FiLink size={12} />
                  </FormatToolbarButton>

                  <div className="mx-1 h-4 w-px shrink-0 bg-white/[0.08]" />

                  {/* Grupo 3: Bloques y Listas */}
                  <FormatToolbarButton
                    label="Lista"
                    syntax="- "
                    active={activeFormats.ul}
                    onClick={() => editorRef.current?.toggleBulletList()}
                  >
                    <FiList size={12} />
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Lista numerada"
                    syntax="1. "
                    active={activeFormats.ol}
                    onClick={() => editorRef.current?.toggleOrderedList()}
                    className="font-mono text-[10px] font-medium"
                  >
                    1.
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Checklist"
                    syntax="- [ ] "
                    active={activeFormats.checklist}
                    onClick={() => editorRef.current?.toggleChecklist()}
                  >
                    <FiCheckSquare size={12} />
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Cita"
                    syntax="> "
                    active={activeFormats.quote}
                    onClick={() => editorRef.current?.toggleQuote()}
                    className="font-mono text-xs"
                  >
                    &gt;
                  </FormatToolbarButton>
                  <FormatToolbarButton
                    label="Separador"
                    syntax="---"
                    onClick={() => editorRef.current?.insertDivider()}
                  >
                    <FiMinus size={12} />
                  </FormatToolbarButton>
                </div>
              </div>
            </div>

            {/* Divider horizontal con glow entre cabecera/toolbar y área de escritura */}
            <div
              aria-hidden="true"
              className="relative h-px w-full bg-white/[0.05] overflow-hidden shrink-0"
            >
              <span
                className="pointer-events-none absolute inset-0 transition-opacity duration-300"
                data-glow-divider=""
                style={GLOW_DIVIDER_STYLE}
              />
            </div>

            {/* Vista única editable WYSIWYG con ancho cómodo de lectura */}
            <div className="flex-1 min-h-0 overflow-hidden px-4 sm:px-8 py-4">
              <div className="h-full max-w-[760px] mx-auto w-full">
                <RichMarkdownEditor
                  ref={editorRef}
                  noteKey={activeFilename}
                  content={contentDraft}
                  onChange={handleRichContentChange}
                  onActiveFormatsChange={setActiveFormats}
                />
              </div>
            </div>
          </>
        ) : (
          <div className="relative flex h-full flex-col items-center justify-center text-xs text-[#71717A] p-6 text-center">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                title="Mostrar lista de notas"
                aria-label="Mostrar lista de notas"
                className="absolute left-4 top-3 flex h-7 items-center gap-1 rounded border border-white/[0.08] bg-white/[0.04] px-2.5 text-[11px] font-medium text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#EDEDED] transition-colors cursor-pointer"
              >
                <FiChevronRight size={13} />
                <span>Notas</span>
              </button>
            )}
            <FiFileText size={28} className="text-[#71717A]/40 mb-2" />
            <p>Selecciona una nota para editar o crea una nueva.</p>
          </div>
        )}
      </div>
    </div>
  );
}

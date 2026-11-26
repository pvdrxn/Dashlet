import {
  useState,
  useRef,
  useEffect,
  useCallback,
  type ReactNode,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { FiPlus, FiX, FiChevronDown, FiCheck } from 'react-icons/fi';

const INTERNAL_TAB_DRAG_MIME = 'application/x-dashlet-internal-tab';

export interface WidgetTabItem {
  id: string;
  name: string;
}

export interface WidgetInternalTabsProps {
  tabs: WidgetTabItem[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onAddTab?: () => void;
  onRenameTab?: (id: string, newName: string) => void;
  onDeleteTab?: (id: string) => void;
  onReorderTabs?: (fromIndex: number, toIndex: number) => void;
  maxTabs?: number;
  addLabel?: string;
  extraRight?: ReactNode;
  className?: string;
}

export function WidgetInternalTabs({
  tabs,
  activeTabId,
  onSelectTab,
  onAddTab,
  onRenameTab,
  onDeleteTab,
  onReorderTabs,
  maxTabs,
  addLabel = 'Nueva pestaña',
  extraRight,
  className = '',
}: WidgetInternalTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [showAllTabsMenu, setShowAllTabsMenu] = useState(false);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (!showAllTabsMenu) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setShowAllTabsMenu(false);
      }
    };

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setShowAllTabsMenu(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [showAllTabsMenu]);

  const handleStartRename = useCallback(
    (id: string, currentName: string) => {
      if (!onRenameTab) return;
      setEditingId(id);
      setEditingName(currentName);
    },
    [onRenameTab],
  );

  const handleCommitRename = useCallback(() => {
    if (editingId && onRenameTab) {
      const trimmed = editingName.trim();
      if (trimmed) {
        onRenameTab(editingId, trimmed);
      }
    }
    setEditingId(null);
  }, [editingId, editingName, onRenameTab]);

  const handleKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCommitRename();
    } else if (e.key === 'Escape') {
      setEditingId(null);
    }
  };

  const handleDragStart = (
    e: DragEvent<HTMLDivElement>,
    index: number,
    tabName: string,
  ) => {
    if (!onReorderTabs || (e.target as HTMLElement).closest('button')) {
      e.preventDefault();
      return;
    }
    e.stopPropagation();
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(INTERNAL_TAB_DRAG_MIME, String(index));
    e.dataTransfer.setData('text/plain', tabName);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>, index: number) => {
    if (draggedIndex === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetIndex !== index) {
      setDropTargetIndex(index);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>, index: number) => {
    if (draggedIndex === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (draggedIndex !== index && onReorderTabs) {
      onReorderTabs(draggedIndex, index);
    }
    setDraggedIndex(null);
    setDropTargetIndex(null);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDropTargetIndex(null);
  };

  const handleSelectFromMenu = (tabId: string) => {
    onSelectTab(tabId);
    setShowAllTabsMenu(false);
  };

  const canAdd = Boolean(onAddTab) && (maxTabs === undefined || tabs.length < maxTabs);
  const isEditingActive = Boolean(activeTab && editingId === activeTab.id);

  return (
    <div
      className={`-mx-2 px-2 flex items-center justify-between gap-2 border-b border-[#2E2E33] pb-2 mb-3 select-none ${className}`}
    >
      {/* Solo la pestaña activa, en color p2 y sin fondo */}
      <div className="flex flex-1 min-w-0 items-center py-0.5">
        {activeTab &&
          (isEditingActive ? (
            <div className="relative inline-flex max-w-full items-center">
              <span
                aria-hidden="true"
                className="invisible whitespace-pre py-0.5 pr-1 text-xs font-semibold min-w-[2ch] max-w-full overflow-hidden"
              >
                {editingName || ' '}
              </span>
              <input
                ref={inputRef}
                type="text"
                size={1}
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onBlur={handleCommitRename}
                onKeyDown={handleKeyDown}
                className="absolute inset-0 w-full min-w-0 border-b border-p2/60 bg-transparent py-0.5 text-xs font-semibold text-p2 outline-none"
                maxLength={18}
              />
            </div>
          ) : (
            <span
              onDoubleClick={() => handleStartRename(activeTab.id, activeTab.name)}
              title={
                onRenameTab
                  ? `${activeTab.name} (Doble clic para renombrar)`
                  : activeTab.name
              }
              className="min-w-0 truncate text-xs font-semibold text-p2 cursor-default"
            >
              {activeTab.name}
            </span>
          ))}
      </div>

      {/* Controles a la derecha: primero desplegable de lista, después botón agregar (+) */}
      <div className="flex items-center gap-1 shrink-0">
        <div ref={menuContainerRef} className="relative">
          <button
            type="button"
            onClick={() => setShowAllTabsMenu((prev) => !prev)}
            title="Todas las pestañas"
            aria-label="Todas las pestañas"
            aria-expanded={showAllTabsMenu}
            aria-haspopup="listbox"
            className={`flex h-6 w-6 items-center justify-center rounded border transition-colors cursor-pointer ${
              showAllTabsMenu
                ? 'border-[#FFC20D]/40 bg-[#242429] text-p2'
                : 'border-transparent bg-transparent text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED]'
            }`}
          >
            <FiChevronDown
              size={12}
              className={`transition-transform duration-150 ${showAllTabsMenu ? 'rotate-180' : ''}`}
            />
          </button>

          {showAllTabsMenu && (
            <div
              role="listbox"
              aria-label="Lista de pestañas"
              className="absolute top-full right-0 mt-1 w-48 max-h-60 overflow-y-auto scrollbar-none rounded-lg border border-[#2E2E33] bg-[#1A1A1D] p-1 shadow-xl z-[var(--z-menu)]"
            >
              {tabs.map((tab, index) => {
                const isActive = tab.id === activeTabId;
                const isDragged = draggedIndex === index;
                const isDropTarget =
                  draggedIndex !== null && dropTargetIndex === index && draggedIndex !== index;
                const dropBorderClass = isDropTarget
                  ? draggedIndex > index
                    ? 'border-t-2 !border-t-[#FFC20D]'
                    : 'border-b-2 !border-b-[#FFC20D]'
                  : '';

                return (
                  <div
                    key={tab.id}
                    role="option"
                    aria-selected={isActive}
                    draggable={Boolean(onReorderTabs)}
                    onDragStart={(e) => handleDragStart(e, index, tab.name)}
                    onDragOver={(e) => handleDragOver(e, index)}
                    onDrop={(e) => handleDrop(e, index)}
                    onDragEnd={handleDragEnd}
                    onClick={() => handleSelectFromMenu(tab.id)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setShowAllTabsMenu(false);
                      handleStartRename(tab.id, tab.name);
                    }}
                    className={`group flex w-full items-center gap-1.5 rounded border border-transparent px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#FFC20D]/15 text-p2 font-medium'
                        : 'text-[#A1A1AA] hover:bg-[#242429] hover:text-[#EDEDED]'
                    } ${isDragged ? 'opacity-40' : ''} ${dropBorderClass}`}
                  >
                    <span className="min-w-0 flex-1 truncate">{tab.name}</span>
                    {isActive && <FiCheck size={12} className="shrink-0 text-p2" />}
                    {tabs.length > 1 && onDeleteTab && (
                      <button
                        type="button"
                        draggable={false}
                        onMouseDown={(e) => e.stopPropagation()}
                        onDragStart={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteTab(tab.id);
                        }}
                        title={`Eliminar pestaña ${tab.name}`}
                        aria-label={`Eliminar pestaña ${tab.name}`}
                        className="rounded p-0.5 text-[#A1A1AA] opacity-0 group-hover:opacity-100 hover:bg-[#1A1A1D] hover:text-danger transition-opacity cursor-pointer shrink-0"
                      >
                        <FiX size={11} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {canAdd && (
          <button
            type="button"
            onClick={onAddTab}
            title={addLabel}
            aria-label={addLabel}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-dashed border-[#3B3B42] text-[#A1A1AA] hover:border-[#FFC20D]/60 hover:text-p2 hover:bg-[#FFC20D]/10 transition-colors cursor-pointer"
          >
            <FiPlus size={12} />
          </button>
        )}

        {extraRight && (
          <div className="flex items-center gap-1.5 shrink-0 ml-0.5">
            {extraRight}
          </div>
        )}
      </div>
    </div>
  );
}

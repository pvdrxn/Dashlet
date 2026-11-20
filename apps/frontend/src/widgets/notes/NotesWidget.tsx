import { memo, useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { FaHeading } from 'react-icons/fa6';
import { FiAlignCenter, FiAlignLeft, FiAlignRight, FiBold, FiChevronDown, FiItalic, FiLink, FiList, FiSearch, FiUnderline, FiX, FiMoreHorizontal } from 'react-icons/fi';

interface NotesConfig {
  title?: string;
  content?: string;
  lastModified?: string;
}

interface NotesWidgetProps {
  config: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
}

const HEADINGS = [
  { tag: 'h1', label: 'Heading 1' },
  { tag: 'h2', label: 'Heading 2' },
  { tag: 'h3', label: 'Heading 3' },
  { tag: 'p', label: 'Text' },
] as const;

const LIST_OPTIONS = [
  { type: 'ul', label: 'Bulleted list', preview: '\u2022' },
  { type: 'dash', label: 'Dash list', preview: '\u2212' },
  { type: 'ol', label: 'Numbered list', preview: '1.' },
] as const;

function sanitizeContent(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('ul, ol').forEach((list) => {
    const items = Array.from(list.children).filter((c) => c.tagName === 'LI');
    const hasContent = items.some((li) => li.textContent?.trim());
    if (!hasContent) {
      const div = document.createElement('div');
      list.replaceWith(div);
    }
  });
  template.content.querySelectorAll('a').forEach((anchor) => {
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
    const href = anchor.getAttribute('href');
    if (href && !anchor.getAttribute('title')) {
      anchor.setAttribute('title', href);
    }
  });
  return template.innerHTML;
}

function getSelectedAnchor(editor: HTMLElement | null): HTMLAnchorElement | null {
  if (!editor) return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);

  const container =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  const parentAnchor = container?.closest('a');
  if (parentAnchor && editor.contains(parentAnchor)) {
    return parentAnchor;
  }

  const anchors = editor.querySelectorAll('a');
  for (const a of anchors) {
    if (range.intersectsNode(a)) {
      return a;
    }
  }

  return null;
}

export const NotesWidget = memo(function NotesWidget({ config, onConfigChange }: NotesWidgetProps) {
  const { title = 'Notes', content = '' } = config as NotesConfig;
  const editorRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingRef = useRef(false);
  const [formats, setFormats] = useState({ bold: false, italic: false, underline: false, link: false });
  const [linkMenu, setLinkMenu] = useState<{ top: number; left: number } | null>(null);
  const [linkUrl, setLinkUrl] = useState('');
  const [align, setAlign] = useState(0);
  const [activeHeading, setActiveHeading] = useState('p');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCount, setSearchCount] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef('');
  const highlightOverlayRef = useRef<HTMLDivElement>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarWidth, setToolbarWidth] = useState(300);
  const hasOverflow = toolbarWidth < 252;

  // Estados y refs para menús desplegables fuera del widget
  const [menuOpen, setMenuOpen] = useState(false);
  const [headingMenuPos, setHeadingMenuPos] = useState<{ top: number; left: number } | null>(null);
  const headingBtnRef = useRef<HTMLButtonElement>(null);
  const headingDropdownRef = useRef<HTMLDivElement>(null);

  const [listMenuOpen, setListMenuOpen] = useState(false);
  const [listMenuPos, setListMenuPos] = useState<{ top: number; left: number } | null>(null);
  const listBtnRef = useRef<HTMLButtonElement>(null);
  const listDropdownRef = useRef<HTMLDivElement>(null);

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [moreMenuPos, setMoreMenuPos] = useState<{ top: number; left: number } | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreDropdownRef = useRef<HTMLDivElement>(null);

  const toggleHeadingMenu = useCallback(() => {
    if (menuOpen) {
      setMenuOpen(false);
      setHeadingMenuPos(null);
    } else {
      setListMenuOpen(false);
      setListMenuPos(null);
      setMoreMenuOpen(false);
      setMoreMenuPos(null);
      const rect = headingBtnRef.current?.getBoundingClientRect();
      if (rect) {
        const menuWidth = 144;
        let left = rect.left;
        if (left + menuWidth > window.innerWidth - 8) {
          left = Math.max(8, window.innerWidth - menuWidth - 8);
        }
        setHeadingMenuPos({ top: rect.bottom + 4, left });
        setMenuOpen(true);
      }
    }
  }, [menuOpen]);

  const toggleListMenu = useCallback(() => {
    if (listMenuOpen) {
      setListMenuOpen(false);
      setListMenuPos(null);
    } else {
      setMenuOpen(false);
      setHeadingMenuPos(null);
      setMoreMenuOpen(false);
      setMoreMenuPos(null);
      const rect = listBtnRef.current?.getBoundingClientRect();
      if (rect) {
        const menuWidth = 176;
        let left = rect.left;
        if (left + menuWidth > window.innerWidth - 8) {
          left = Math.max(8, window.innerWidth - menuWidth - 8);
        }
        setListMenuPos({ top: rect.bottom + 4, left });
        setListMenuOpen(true);
      }
    }
  }, [listMenuOpen]);

  const toggleMoreMenu = useCallback(() => {
    if (moreMenuOpen) {
      setMoreMenuOpen(false);
      setMoreMenuPos(null);
    } else {
      setMenuOpen(false);
      setHeadingMenuPos(null);
      setListMenuOpen(false);
      setListMenuPos(null);
      const rect = moreBtnRef.current?.getBoundingClientRect();
      if (rect) {
        const menuWidth = 180;
        let left = rect.left;
        if (left + menuWidth > window.innerWidth - 8) {
          left = Math.max(8, window.innerWidth - menuWidth - 8);
        }
        setMoreMenuPos({ top: rect.bottom + 4, left });
        setMoreMenuOpen(true);
      }
    }
  }, [moreMenuOpen]);

  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setToolbarWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!menuOpen && !listMenuOpen && !moreMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuOpen && !headingBtnRef.current?.contains(target) && !headingDropdownRef.current?.contains(target)) {
        setMenuOpen(false);
        setHeadingMenuPos(null);
      }
      if (listMenuOpen && !listBtnRef.current?.contains(target) && !listDropdownRef.current?.contains(target)) {
        setListMenuOpen(false);
        setListMenuPos(null);
      }
      if (moreMenuOpen && !moreBtnRef.current?.contains(target) && !moreDropdownRef.current?.contains(target)) {
        setMoreMenuOpen(false);
        setMoreMenuPos(null);
      }
    };
    const onScroll = () => {
      setMenuOpen(false);
      setHeadingMenuPos(null);
      setListMenuOpen(false);
      setListMenuPos(null);
      setMoreMenuOpen(false);
      setMoreMenuPos(null);
    };
    document.addEventListener('mousedown', onClick);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onClick);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [menuOpen, listMenuOpen, moreMenuOpen]);

  const scheduleSave = useCallback(
    (newContent: string) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        onConfigChange({
          title,
          content: newContent,
          lastModified: new Date().toISOString(),
        });
      }, 500);
    },
    [onConfigChange, title],
  );

  
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  
  useEffect(() => {
    if (searchOpen && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [searchOpen]);

  
  useEffect(() => {
    if (editingRef.current || linkMenu || searchOpen) return;
    const editor = editorRef.current;
    if (!editor) return;
    const clean = sanitizeContent(content);
    if (editor.innerHTML !== clean) {
      editor.innerHTML = clean;
      contentRef.current = clean;
      onConfigChange({
        title,
        content: clean,
        lastModified: new Date().toISOString(),
      });
    }
  }, [content, linkMenu, title, onConfigChange, searchOpen]);

  
  useEffect(() => {
    const overlay = highlightOverlayRef.current;
    const editor = editorRef.current;
    if (!overlay || !editor) return;

    if (!searchOpen || !searchQuery.trim()) {
      overlay.innerHTML = '';
      setSearchCount(0);
      return;
    }

    const escaped = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'gi');
    const walk = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node: Text | null;
    while ((node = walk.nextNode() as Text | null)) {
      textNodes.push(node);
    }

    let count = 0;
    const frag = document.createDocumentFragment();
    for (const textNode of textNodes) {
      const text = textNode.textContent || '';
      if (!regex.test(text)) {
        frag.appendChild(document.createTextNode(text));
        regex.lastIndex = 0;
        continue;
      }
      regex.lastIndex = 0;
      let lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
          frag.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        }
        count++;
        const mark = document.createElement('mark');
        mark.textContent = match[0];
        frag.appendChild(mark);
        lastIndex = regex.lastIndex;
      }
      if (lastIndex < text.length) {
        frag.appendChild(document.createTextNode(text.slice(lastIndex)));
      }
    }
    overlay.innerHTML = '';
    overlay.appendChild(frag);
    setSearchCount(count);
  }, [searchQuery, searchOpen]);

  const handleInput = useCallback(() => {
    if (editorRef.current) {
      contentRef.current = editorRef.current.innerHTML;
      scheduleSave(editorRef.current.innerHTML);
    }
  }, [scheduleSave]);

  const isCaretAtBlockStart = useCallback((container: Node, offset: number): boolean => {
    if (container instanceof Text && offset === 0) {
      const prev = container.previousSibling;
      if (!prev) {
        const parent = container.parentElement;
        if (!parent) return true;
        const block = parent.closest('h1, h2, h3, p, li');
        if (!block || block === parent) return true;
        return false;
      }
      return false;
    }
    if (container instanceof HTMLElement && offset === 0) {
      return !container.previousSibling;
    }
    return false;
  }, []);

  const handleEditorKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const editor = editorRef.current;
      if (!editor) return;
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      const node = range.startContainer;
      const offset = range.startOffset;

      const getBlock = (): HTMLElement | null => {
        if (node instanceof HTMLElement) return node.closest('h1, h2, h3, p, li');
        return node.parentElement?.closest('h1, h2, h3, p, li') ?? null;
      };

      const getListItem = (): HTMLLIElement | null => {
        if (node instanceof HTMLElement) return node.closest('li');
        return node.parentElement?.closest('li') ?? null;
      };

      const isAtStart = isCaretAtBlockStart(node, offset);

      const replaceBlockWith = (tag: string) => {
        const block = getBlock();
        if (!block || block.tagName.toLowerCase() === tag) return false;
        const newEl = document.createElement(tag);
        newEl.innerHTML = block.innerHTML;
        block.replaceWith(newEl);
        const r = document.createRange();
        r.selectNodeContents(newEl);
        r.collapse(false);
        selection.removeAllRanges();
        selection.addRange(r);
        return true;
      };

      const removeListAndCreateParagraph = (li: HTMLLIElement) => {
        const list = li.closest('ul, ol');
        const text = li.textContent || '';
        const p = document.createElement('p');
        p.textContent = text;
        if (list) {
          list.replaceWith(p);
        } else {
          li.replaceWith(p);
        }
        const r = document.createRange();
        r.selectNodeContents(p);
        r.collapse(false);
        selection.removeAllRanges();
        selection.addRange(r);
      };

      if (e.key === 'Enter' && !e.shiftKey) {
        const block = getBlock();
        const tag = block?.tagName.toLowerCase();

        if (tag && ['h1', 'h2', 'h3'].includes(tag)) {
          e.preventDefault();
          const p = document.createElement('p');
          p.innerHTML = '<br>';
          block!.after(p);
          const r = document.createRange();
          r.selectNodeContents(p);
          r.collapse(false);
          selection.removeAllRanges();
          selection.addRange(r);
          scheduleSave(editor.innerHTML);
          return;
        }

        const li = getListItem();
        if (li && !li.textContent?.trim()) {
          e.preventDefault();
          removeListAndCreateParagraph(li);
          scheduleSave(editor.innerHTML);
          return;
        }
      }

      if (e.key === 'Backspace' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const li = getListItem();
        if (li && isAtStart) {
          e.preventDefault();
          if (!li.textContent?.trim()) {
            removeListAndCreateParagraph(li);
          } else {
            const prevLi = li.previousElementSibling as HTMLLIElement | null;
            if (prevLi) {
              const prevText = prevLi.textContent || '';
              const thisText = li.textContent || '';
              prevLi.textContent = prevText + thisText;
              li.remove();
              const list = prevLi.closest('ul, ol');
              if (list && !list.querySelector('li')) list.remove();
              const r = document.createRange();
              r.setStart(prevLi.childNodes[0] || prevLi, prevText.length);
              r.collapse(true);
              selection.removeAllRanges();
              selection.addRange(r);
            } else {
              removeListAndCreateParagraph(li);
            }
          }
          scheduleSave(editor.innerHTML);
          return;
        }

        const block = getBlock();
        if (block && block.tagName.toLowerCase() !== 'p' && isAtStart) {
          e.preventDefault();
          replaceBlockWith('p');
          scheduleSave(editor.innerHTML);
          return;
        }

        if (block?.tagName.toLowerCase() === 'p' && isAtStart) {
          const prev = block.previousElementSibling;
          if (prev && prev instanceof HTMLElement) {
            e.preventDefault();
            const prevText = prev.textContent || '';
            const thisText = block.textContent || '';
            if (prev.tagName === 'P' || prev.tagName.match(/^H[1-3]$/)) {
              prev.textContent = prevText + thisText;
              block.remove();
              const r = document.createRange();
              r.setStart(prev.childNodes[0] || prev, prevText.length);
              r.collapse(true);
              selection.removeAllRanges();
              selection.addRange(r);
            } else {
              const li = prev.closest('li');
              if (li) {
                li.textContent = prevText + thisText;
                const list = li.closest('ul, ol');
                block.remove();
                if (list && !list.querySelector('li')) list.remove();
                const r = document.createRange();
                r.setStart(li.childNodes[0] || li, prevText.length);
                r.collapse(true);
                selection.removeAllRanges();
                selection.addRange(r);
              }
            }
            scheduleSave(editor.innerHTML);
            return;
          }
        }
      }

      if (e.key === 'Delete' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const li = getListItem();
        if (li) {
          const liEnd = document.createRange();
          liEnd.selectNodeContents(li);
          liEnd.collapse(false);
          const after = document.createRange();
          after.setStart(node, offset);
          after.setEnd(liEnd.startContainer, liEnd.startOffset);
          if (!/\S/.test(after.toString())) {
            e.preventDefault();
            document.execCommand('delete');
            scheduleSave(editor.innerHTML);
            return;
          }
        }
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        const li = getListItem();
        if (li) {
          if (e.shiftKey) {
            const nestedList = li.querySelector(':scope > ul, :scope > ol');
            if (nestedList) {
              const fragment = document.createDocumentFragment();
              while (nestedList.firstChild) fragment.appendChild(nestedList.firstChild);
              nestedList.remove();
              li.after(...Array.from(fragment.childNodes));
            } else {
              const parentList = li.closest('ul, ol');
              const parentLi = parentList?.closest('li');
              if (parentLi) {
                const parentParentList = parentLi.closest('ul, ol');
                parentParentList?.insertBefore(li, parentLi.nextSibling);
              }
            }
          } else {
            const prevLi = li.previousElementSibling;
            if (prevLi && prevLi instanceof HTMLLIElement) {
              let subList = prevLi.querySelector(':scope > ul, :scope > ol') as HTMLElement;
              if (!subList) {
                subList = document.createElement(li.parentElement?.tagName === 'OL' ? 'ol' : 'ul');
                prevLi.appendChild(subList);
              }
              subList.appendChild(li);
            }
          }
          const r = document.createRange();
          r.selectNodeContents(li);
          r.collapse(false);
          selection.removeAllRanges();
          selection.addRange(r);
          scheduleSave(editor.innerHTML);
        }
      }
    },
    [scheduleSave, isCaretAtBlockStart],
  );

  
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  
  

  const applyList = useCallback(
    (type: 'ul' | 'dash' | 'ol') => {
      if (!editorRef.current) return;
      editorRef.current.focus();
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const node = selection.getRangeAt(0).startContainer;
      const li = node instanceof HTMLElement
        ? node.closest('li')
        : node.parentElement?.closest('li');
      const existingList = li?.closest('ul, ol');
      const isAlreadySameType =
        existingList &&
        ((type === 'ol' && existingList.tagName === 'OL') ||
          (type !== 'ol' && existingList.tagName === 'UL'));
      if (isAlreadySameType) {
        const items = Array.from(existingList.querySelectorAll(':scope > li'));
        const fragment = document.createDocumentFragment();
        items.forEach((item) => {
          const p = document.createElement('p');
          p.innerHTML = item.innerHTML;
          fragment.appendChild(p);
        });
        existingList.replaceWith(fragment);
      } else {
        if (type === 'ol') {
          document.execCommand('insertOrderedList');
        } else {
          document.execCommand('insertUnorderedList');
          if (type === 'dash') {
            const sel = window.getSelection();
            const n = sel?.anchorNode;
            const liEl = n && n instanceof HTMLElement
              ? n.closest('li')
              : n?.parentElement?.closest('li');
            const ul = liEl?.closest('ul');
            if (ul) ul.classList.add('dash-list');
          }
        }
      }
      scheduleSave(editorRef.current.innerHTML);
      setListMenuOpen(false);
    },
    [scheduleSave],
  );

  const cycleAlign = useCallback(() => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    const next = (align + 1) % 3;
    const cmd = next === 1 ? 'justifyCenter' : next === 2 ? 'justifyRight' : 'justifyLeft';
    document.execCommand(cmd);
    setAlign(next);
    scheduleSave(editorRef.current.innerHTML);
  }, [align, scheduleSave]);

  const applyHeading = useCallback(
    (tag: string) => {
      if (!editorRef.current) return;
      editorRef.current.focus();
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const node = selection.getRangeAt(0).startContainer;
      const block = node instanceof HTMLElement
        ? node.closest('h1, h2, h3, p')
        : node.parentElement?.closest('h1, h2, h3, p');
      const currentTag = block?.tagName.toLowerCase() || 'p';
      document.execCommand('formatBlock', false, `<${currentTag === tag ? 'p' : tag}>`);
      setActiveHeading(currentTag === tag ? 'p' : tag);
      scheduleSave(editorRef.current.innerHTML);
      setMenuOpen(false);
    },
    [scheduleSave],
  );

  
  useEffect(() => {
    const updateFormats = () => {
      if (!editingRef.current) return;
      setFormats({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        link: Boolean(getSelectedAnchor(editorRef.current)),
      });
      setAlign(
        document.queryCommandState('justifyCenter')
          ? 1
          : document.queryCommandState('justifyRight')
            ? 2
            : 0,
      );
    };
    document.addEventListener('selectionchange', updateFormats);
    return () => document.removeEventListener('selectionchange', updateFormats);
  }, []);

  
  useEffect(() => {
    const updateActiveHeading = () => {
      if (!editingRef.current) return;
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const node = selection.getRangeAt(0).startContainer;
      const block = node instanceof HTMLElement
        ? node.closest('h1, h2, h3, p')
        : node.parentElement?.closest('h1, h2, h3, p');
      setActiveHeading(block ? block.tagName.toLowerCase() : 'p');
    };
    document.addEventListener('selectionchange', updateActiveHeading);
    return () => document.removeEventListener('selectionchange', updateActiveHeading);
  }, []);

  const execFormat = useCallback(
    (command: string) => {
      if (!editorRef.current) return;
      editorRef.current.focus();
      document.execCommand(command);
      scheduleSave(editorRef.current.innerHTML);
    },
    [scheduleSave],
  );

  const linkRangeRef = useRef<Range | null>(null);
  const linkMenuRef = useRef<HTMLDivElement>(null);

  const removeLinkAtSelection = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    const range = linkRangeRef.current || (selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null);

    document.execCommand('unlink');

    if (range) {
      const anchors = Array.from(editor.querySelectorAll('a'));
      for (const a of anchors) {
        if (range.intersectsNode(a) || a.contains(range.commonAncestorContainer)) {
          const parent = a.parentNode;
          if (parent) {
            while (a.firstChild) {
              parent.insertBefore(a.firstChild, a);
            }
            parent.removeChild(a);
          }
        }
      }
    }

    scheduleSave(editor.innerHTML);
    setFormats((prev) => ({ ...prev, link: false }));
    setLinkMenu(null);
  }, [scheduleSave]);

  const openLinkMenu = useCallback(() => {
    if (!editorRef.current) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    linkRangeRef.current = range.cloneRange();
    const container =
      range.commonAncestorContainer instanceof HTMLElement
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;
    const anchor = container?.closest('a');
    setLinkUrl(anchor ? anchor.getAttribute('href') ?? '' : '');
    setLinkMenu({ top: rect.bottom + 4, left: rect.left });
  }, []);

  const handleLinkButtonClick = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const anchor = getSelectedAnchor(editor);
    if (anchor) {
      removeLinkAtSelection();
    } else {
      openLinkMenu();
    }
  }, [openLinkMenu, removeLinkAtSelection]);

  const applyLink = useCallback(() => {
    const rawUrl = linkUrl.trim();
    const range = linkRangeRef.current;
    const editor = editorRef.current;
    if (!range || !editor) return;

    if (!rawUrl) {
      removeLinkAtSelection();
      return;
    }

    const url = /^[a-z][a-z0-9+.-]*:/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const fragment = range.extractContents();
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.title = url;
    anchor.appendChild(fragment);
    range.insertNode(anchor);
    scheduleSave(editor.innerHTML);
    setFormats((prev) => ({ ...prev, link: true }));
  }, [linkUrl, scheduleSave, removeLinkAtSelection]);

  const handleOpenLink = useCallback((rawUrl: string) => {
    let url = rawUrl.trim();
    if (!url) return;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      url = `https://${url}`;
    }
    // Entorno Electron desktop
    if (window.electronAPI?.openExternal) {
      window.electronAPI.openExternal(url);
      return;
    }
    // Entorno Web
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  }, []);

  
  useEffect(() => {
    if (!linkMenu) return;
    const onClick = (e: MouseEvent) => {
      if (linkMenuRef.current && !linkMenuRef.current.contains(e.target as Node)) {
        applyLink();
        setLinkMenu(null);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [linkMenu, applyLink]);

  return (
    <div className="relative flex h-full flex-col gap-1 w-full max-w-full min-w-0">
      <div ref={toolbarRef} className="relative flex shrink-0 items-center justify-start flex-nowrap w-full">
        {/* Encabezados */}
        <div className="relative shrink-0">
          <button
            ref={headingBtnRef}
            type="button"
            onClick={toggleHeadingMenu}
            className={`flex items-center gap-1 rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-gray-200 cursor-pointer ${
              menuOpen ? 'bg-gray-700 text-gray-200' : ''
            }`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Heading options"
          >
            <FaHeading size={14} />
            <FiChevronDown size={12} />
          </button>
        </div>

        {/* Formatos inline (Bold, Italic, Underline, Link) */}
        <div className="ml-1 flex shrink-0 items-center gap-0.5 border-l border-gray-700 pl-1">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFormat('bold')}
            className={`rounded p-1 hover:bg-gray-700 ${
              formats.bold ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'
            }`}
            aria-label="Bold"
            aria-pressed={formats.bold}
          >
            <FiBold size={14} />
          </button>

          {toolbarWidth >= 170 && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('italic')}
              className={`rounded p-1 hover:bg-gray-700 ${
                formats.italic ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'
              }`}
              aria-label="Italic"
              aria-pressed={formats.italic}
            >
              <FiItalic size={14} />
            </button>
          )}

          {toolbarWidth >= 195 && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('underline')}
              className={`rounded p-1 hover:bg-gray-700 ${
                formats.underline ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'
              }`}
              aria-label="Underline"
              aria-pressed={formats.underline}
            >
              <FiUnderline size={14} />
            </button>
          )}

          {toolbarWidth >= 252 && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleLinkButtonClick}
              className={`rounded p-1 transition-colors cursor-pointer ${
                formats.link
                  ? 'bg-gray-700 text-p2'
                  : 'text-gray-400 hover:bg-gray-700 hover:text-gray-200'
              }`}
              title={formats.link ? 'Eliminar enlace' : 'Insertar enlace'}
              aria-label={formats.link ? 'Eliminar enlace' : 'Insertar enlace'}
              aria-pressed={formats.link}
            >
              <FiLink size={14} />
            </button>
          )}
        </div>

        {/* Listas */}
        {toolbarWidth >= 145 && (
          <div className="ml-1 flex shrink-0 items-center gap-0.5 border-l border-gray-700 pl-1">
            <div className="relative">
              <button
                ref={listBtnRef}
                type="button"
                onClick={toggleListMenu}
                className={`flex items-center gap-1 rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-gray-200 cursor-pointer ${
                  listMenuOpen ? 'bg-gray-700 text-gray-200' : ''
                }`}
                aria-haspopup="menu"
                aria-expanded={listMenuOpen}
                aria-label="List options"
              >
                <FiList size={14} />
                <FiChevronDown size={12} />
              </button>
            </div>
          </div>
        )}

        {/* Alineación */}
        {toolbarWidth >= 252 && (
          <div className="ml-1 flex shrink-0 items-center gap-0.5 border-l border-gray-700 pl-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={cycleAlign}
              className="rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-gray-200"
              aria-label="Text alignment"
              title={
                align === 0 ? 'Alignment: left' : align === 1 ? 'Alignment: center' : 'Alignment: right'
              }
            >
              {align === 0 ? (
                <FiAlignLeft size={14} />
              ) : align === 1 ? (
                <FiAlignCenter size={14} />
              ) : (
                <FiAlignRight size={14} />
              )}
            </button>
          </div>
        )}

        {/* Buscador en barra cuando hay suficiente espacio */}
        {toolbarWidth >= 225 && (
          <div className="ml-1 flex shrink-0 items-center border-l border-gray-700 pl-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setSearchQuery('');
              }}
              className={`rounded p-1 hover:bg-gray-700 ${
                searchOpen ? 'bg-gray-700 text-gray-200' : 'text-gray-400 hover:text-gray-200'
              }`}
              aria-label="Search in note"
              title="Search"
            >
              <FiSearch size={14} />
            </button>
          </div>
        )}

        {/* Menú 'Más opciones' cuando la barra no puede mostrar todo */}
        {hasOverflow && (
          <div className="relative ml-1 flex shrink-0 items-center border-l border-gray-700 pl-1">
            <button
              ref={moreBtnRef}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleMoreMenu}
              className={`rounded p-1 hover:bg-gray-700 cursor-pointer ${
                moreMenuOpen ? 'bg-gray-700 text-gray-200' : 'text-gray-400 hover:text-gray-200'
              }`}
              aria-label="Más opciones"
              title="Más opciones"
            >
              <FiMoreHorizontal size={14} />
            </button>
          </div>
        )}
      </div>

      {searchOpen && (
        <div className="flex shrink-0 items-center gap-1 rounded border border-gray-600 bg-gray-800 px-2 py-1">
          <FiSearch size={12} className="shrink-0 text-gray-400" />
          <input
            ref={searchInputRef}
            autoFocus
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchOpen(false);
                setSearchQuery('');
              }
            }}
            placeholder="Search..."
            className="min-w-0 flex-1 rounded bg-transparent text-xs text-gray-200 focus:outline-none focus-visible:bg-white/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-gray-500/40 placeholder-gray-500"
            aria-label="Search in note"
          />
          {searchQuery && (
            <span className="shrink-0 text-[11px] text-gray-400 whitespace-nowrap">
              {searchCount > 0 ? (toolbarWidth < 220 ? `${searchCount}` : `${searchCount} found`) : (toolbarWidth < 220 ? '0' : 'No matches')}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery('');
            }}
            className="shrink-0 rounded p-0.5 text-gray-400 hover:text-gray-200"
            aria-label="Close search"
          >
            <FiX size={12} />
          </button>
        </div>
      )}

      <div
        ref={editorContainerRef}
        className="-mx-2 px-2 relative flex-1 min-h-[140px] w-[calc(100%+1rem)] min-w-0 overflow-y-auto overflow-x-hidden"
      >
        {searchOpen && searchQuery.trim() && (
          <div
            ref={highlightOverlayRef}
            className="pointer-events-none absolute inset-0 px-1 py-1.5 text-sm leading-[1.4] text-transparent whitespace-pre-wrap break-words [overflow-wrap:anywhere] [word-break:break-word] w-full [font-family:inherit] [&_mark]:visible [&_mark]:bg-p2/30 [&_mark]:text-white [&_mark]:rounded"
            aria-hidden="true"
          />
        )}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          onFocus={() => (editingRef.current = true)}
          onBlur={() => (editingRef.current = false)}
          onInput={handleInput}
          onKeyDown={handleEditorKeyDown}
          onClick={(e) => {
            const target = e.target as Node | null;
            const anchor = (target instanceof Element ? target.closest('a') : target?.parentElement?.closest('a')) as HTMLAnchorElement | null;
            if (anchor) {
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              const rawUrl = anchor.getAttribute('href') || anchor.href;
              if (rawUrl) {
                handleOpenLink(rawUrl);
              }
            }
          }}
          onAuxClick={(e) => {
            if (e.button === 1) {
              const target = e.target as Node | null;
              const anchor = (target instanceof Element ? target.closest('a') : target?.parentElement?.closest('a')) as HTMLAnchorElement | null;
              if (anchor) {
                e.preventDefault();
                e.stopPropagation();
                const rawUrl = anchor.getAttribute('href') || anchor.href;
                if (rawUrl) {
                  handleOpenLink(rawUrl);
                }
              }
            }
          }}
          spellCheck={false}
          data-placeholder="Write your notes here..."
          className="relative z-[1] min-h-[140px] w-full px-1 py-1.5 text-sm leading-[1.4] text-gray-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] [word-break:break-word] focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-gray-500/40 [font-family:inherit] [&_h1]:my-1 [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:text-gray-100 [&_h2]:my-1 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:text-gray-100 [&_h3]:my-0.5 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-gray-100 [&_a]:text-blue-400 [&_a]:underline [&_a]:cursor-pointer hover:[&_a]:text-blue-300 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul.dash-list]:list-none [&_ul.dash-list_li]:relative [&_ul.dash-list_li]:pl-4 [&_ul.dash-list_li:before]:absolute [&_ul.dash-list_li:before]:left-0 [&_ul.dash-list_li:before]:content-['-'] [&:empty:before]:pointer-events-none [&:empty:before]:absolute [&:empty:before]:content-[attr(data-placeholder)] [&:empty:before]:text-gray-500"
          aria-label="Note content"
        />
      </div>
      {linkMenu && (
        <div
          ref={linkMenuRef}
          role="dialog"
          aria-label="Insert link"
          className="fixed z-20 flex items-center gap-1 rounded-lg border border-gray-600 bg-gray-800 p-1 shadow-xl"
          style={{ top: linkMenu.top, left: linkMenu.left }}
        >
          <input
            autoFocus
            value={linkUrl}
            spellCheck={false}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
                setLinkMenu(null);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setLinkMenu(null);
              }
            }}
            placeholder="https://..."
            className="w-44 rounded border border-gray-600 bg-gray-700 px-2 py-1 text-xs text-gray-200 outline-none focus:border-gray-400 placeholder-gray-500"
            aria-label="Link URL"
          />
          {linkUrl && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                removeLinkAtSelection();
                setLinkMenu(null);
              }}
              className="p-1 rounded text-red-400 hover:bg-gray-700 hover:text-red-300 transition-colors cursor-pointer"
              title="Eliminar enlace"
              aria-label="Eliminar enlace"
            >
              <FiX size={14} />
            </button>
          )}
        </div>
      )}

      {/* Portales de menús desplegables fuera del widget para no ser cortados por overflow */}
      {menuOpen && headingMenuPos && createPortal(
        <div
          ref={headingDropdownRef}
          role="menu"
          style={{ top: headingMenuPos.top, left: headingMenuPos.left }}
          className="fixed z-[var(--z-menu,2000)] w-36 overflow-hidden rounded-lg border border-gray-600 bg-gray-800 shadow-2xl"
        >
          {HEADINGS.map((h) => (
            <button
              key={h.tag}
              type="button"
              role="menuitem"
              onClick={() => {
                applyHeading(h.tag);
                setMenuOpen(false);
                setHeadingMenuPos(null);
              }}
              className={`block w-full px-3 py-1.5 text-left hover:bg-gray-700 cursor-pointer ${
                activeHeading === h.tag ? 'bg-gray-700 text-white' : 'text-gray-200'
              } ${
                h.tag === 'h1' ? 'text-2xl' : h.tag === 'h2' ? 'text-xl' : h.tag === 'h3' ? 'text-lg' : 'text-sm'
              }`}
            >
              {h.label}
            </button>
          ))}
        </div>,
        document.body,
      )}

      {listMenuOpen && listMenuPos && createPortal(
        <div
          ref={listDropdownRef}
          role="menu"
          style={{ top: listMenuPos.top, left: listMenuPos.left }}
          className="fixed z-[var(--z-menu,2000)] w-44 overflow-hidden rounded-lg border border-gray-600 bg-gray-800 shadow-2xl"
        >
          {LIST_OPTIONS.map((opt) => (
            <button
              key={opt.type}
              type="button"
              role="menuitem"
              onClick={() => {
                applyList(opt.type);
                setListMenuOpen(false);
                setListMenuPos(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-gray-200 hover:bg-gray-700 cursor-pointer"
            >
              <span className="w-4 text-left text-gray-400">{opt.preview}</span>
              {opt.label}
            </button>
          ))}
        </div>,
        document.body,
      )}

      {hasOverflow && moreMenuOpen && moreMenuPos && createPortal(
        <div
          ref={moreDropdownRef}
          role="menu"
          style={{ top: moreMenuPos.top, left: moreMenuPos.left }}
          className="fixed z-[var(--z-menu,2000)] min-w-[170px] overflow-hidden rounded-lg border border-gray-600 bg-gray-800 p-1.5 shadow-2xl text-xs"
        >
          {/* Formatos inline que no cupieron */}
          {(toolbarWidth < 170 || toolbarWidth < 195 || toolbarWidth < 252) && (
            <div className="flex items-center gap-1 pb-1 mb-1 border-b border-gray-700/60">
              {toolbarWidth < 170 && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    execFormat('italic');
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                  }}
                  className={`flex-1 flex items-center justify-center gap-1 rounded py-1 px-1.5 hover:bg-gray-700 cursor-pointer ${
                    formats.italic ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'
                  }`}
                  title="Cursiva"
                >
                  <FiItalic size={13} />
                  <span>Cursiva</span>
                </button>
              )}
              {toolbarWidth < 195 && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    execFormat('underline');
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                  }}
                  className={`flex-1 flex items-center justify-center gap-1 rounded py-1 px-1.5 hover:bg-gray-700 cursor-pointer ${
                    formats.underline ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'
                  }`}
                  title="Subrayado"
                >
                  <FiUnderline size={13} />
                  <span>Subrayado</span>
                </button>
              )}
              {toolbarWidth < 252 && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                    handleLinkButtonClick();
                  }}
                  className={`flex-1 flex items-center justify-center gap-1 rounded py-1 px-1.5 transition-colors cursor-pointer ${
                    formats.link
                      ? 'bg-gray-700 text-p2'
                      : 'text-gray-400 hover:bg-gray-700 hover:text-gray-200'
                  }`}
                  title={formats.link ? 'Eliminar enlace' : 'Insertar enlace'}
                >
                  <FiLink size={13} />
                  <span>{formats.link ? 'Quitar enlace' : 'Enlace'}</span>
                </button>
              )}
            </div>
          )}

          {/* Alineación si no cupo */}
          {toolbarWidth < 252 && (
            <div className="flex items-center justify-between px-2 py-1 text-gray-300">
              <span className="text-[11px] text-gray-400">Alineación</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setAlign(0);
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                  }}
                  className={`p-1 rounded cursor-pointer ${align === 0 ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}
                  title="Izquierda"
                >
                  <FiAlignLeft size={13} />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setAlign(1);
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                  }}
                  className={`p-1 rounded cursor-pointer ${align === 1 ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}
                  title="Centro"
                >
                  <FiAlignCenter size={13} />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setAlign(2);
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                  }}
                  className={`p-1 rounded cursor-pointer ${align === 2 ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}
                  title="Derecha"
                >
                  <FiAlignRight size={13} />
                </button>
              </div>
            </div>
          )}

          {/* Listas si no cupieron */}
          {toolbarWidth < 145 && (
            <div className="pt-1 mt-1 border-t border-gray-700/60">
              <div className="px-2 py-0.5 text-[11px] text-gray-400">Listas</div>
              {LIST_OPTIONS.map((opt) => (
                <button
                  key={opt.type}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    applyList(opt.type);
                    setMoreMenuOpen(false);
                    setMoreMenuPos(null);
                  }}
                  className="flex w-full items-center gap-2 px-2 py-1 text-left text-xs text-gray-200 hover:bg-gray-700 rounded cursor-pointer"
                >
                  <span className="w-4 text-left text-gray-400">{opt.preview}</span>
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          )}

          {/* Buscador dentro del menú si no cupo en la barra */}
          {toolbarWidth < 225 && (
            <div className="pt-1 mt-1 border-t border-gray-700/60">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setMoreMenuOpen(false);
                  setMoreMenuPos(null);
                  setSearchOpen((v) => !v);
                  if (searchOpen) setSearchQuery('');
                }}
                className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs rounded hover:bg-gray-700 cursor-pointer ${
                  searchOpen ? 'bg-gray-700 text-gray-100 font-medium' : 'text-gray-200'
                }`}
                aria-label="Buscar en nota"
              >
                <FiSearch size={13} className="text-gray-400" />
                <span>Buscar en nota</span>
              </button>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
});

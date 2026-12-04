import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { FiCheck, FiLink, FiTrash2, FiX } from 'react-icons/fi';
import { htmlToMarkdown, markdownToHtml } from './markdown-html';

export interface ActiveFormats {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  highlight: boolean;
  link: boolean;
  heading: 0 | 1 | 2 | 3;
  ul: boolean;
  ol: boolean;
  checklist: boolean;
  quote: boolean;
  codeBlock: boolean;
}

export const EMPTY_ACTIVE_FORMATS: ActiveFormats = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  highlight: false,
  link: false,
  heading: 0,
  ul: false,
  ol: false,
  checklist: false,
  quote: false,
  codeBlock: false,
};

export interface RichMarkdownEditorHandle {
  cycleHeading: () => void;
  toggleBold: () => void;
  toggleItalic: () => void;
  toggleStrike: () => void;
  toggleInlineCode: () => void;
  toggleHighlight: () => void;
  openLinkEditor: () => void;
  toggleBulletList: () => void;
  toggleOrderedList: () => void;
  toggleChecklist: () => void;
  toggleQuote: () => void;
  toggleCodeBlock: () => void;
  insertDivider: () => void;
}

export interface RichMarkdownEditorProps {
  noteKey: string;
  content: string;
  placeholder?: string;
  onChange: (markdown: string) => void;
  onActiveFormatsChange?: (formats: ActiveFormats) => void;
}

function cleanStr(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
}

function isSelectionInside(root: HTMLElement): Range | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  return range;
}

function getClosestElement(
  node: Node | null,
  root: HTMLElement,
  selector: string,
): HTMLElement | null {
  let cur: Node | null = node;
  if (cur && cur.nodeType === Node.TEXT_NODE) {
    cur = cur.parentElement;
  }
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE && (cur as HTMLElement).matches(selector)) {
      return cur as HTMLElement;
    }
    cur = cur.parentElement;
  }
  return null;
}

function handleOpenExternalUrl(rawUrl: string): void {
  let url = rawUrl.trim();
  if (!url) return;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    url = `https://${url}`;
  }
  if (window.electronAPI?.openExternal) {
    window.electronAPI.openExternal(url);
    return;
  }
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
}

function getTopLevelBlock(node: Node | null, root: HTMLElement): HTMLElement | null {
  let cur: Node | null = node;
  if (cur && cur.nodeType === Node.TEXT_NODE) {
    cur = cur.parentElement;
  }
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE && cur.parentElement === root) {
      return cur as HTMLElement;
    }
    cur = cur.parentElement;
  }
  return null;
}

function getCurrentEditableBlock(node: Node | null, root: HTMLElement): HTMLElement | null {
  return (
    getClosestElement(
      node,
      root,
      'h1, h2, h3, p, div[data-type="task-item"], blockquote, li, pre',
    ) ?? getTopLevelBlock(node, root)
  );
}

function placeCaret(node: Node, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAtStart(el: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const firstText = walker.nextNode();
  if (firstText) {
    placeCaret(firstText, 0);
    return;
  }
  placeCaret(el, 0);
}

function placeCaretAtEnd(el: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function selectNodeContents(el: Node): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

function getCaretOffsetInElement(container: HTMLElement, range: Range): number {
  const prefix = document.createRange();
  prefix.setStart(container, 0);
  prefix.setEnd(range.startContainer, range.startOffset);
  return prefix.toString().length;
}

function pruneEmptyNodes(container: HTMLElement): void {
  const walker = document.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  const toRemove: Node[] = [];
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      if ((current.nodeValue ?? '') === '') {
        toRemove.push(current);
      }
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      const nodeEl = current as HTMLElement;
      const tag = nodeEl.tagName;
      if (
        tag !== 'BR' &&
        tag !== 'IMG' &&
        tag !== 'HR' &&
        cleanStr(nodeEl.textContent ?? '') === '' &&
        !nodeEl.querySelector('br, img, hr')
      ) {
        toRemove.push(nodeEl);
      }
    }
    current = walker.nextNode();
  }
  for (const node of toRemove) {
    node.parentNode?.removeChild(node);
  }
}

function createTaskItemElement(checked = false, indent = 0, html = '<br>'): HTMLDivElement {
  const div = document.createElement('div');
  div.setAttribute('data-type', 'task-item');
  div.setAttribute('data-checked', checked ? 'true' : 'false');
  div.setAttribute('data-indent', String(Math.max(0, Math.min(3, indent))));

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.setAttribute('contenteditable', 'false');
  cb.checked = checked;

  const span = document.createElement('span');
  span.className = 'task-text';
  span.innerHTML = html || '<br>';

  div.appendChild(cb);
  div.appendChild(span);
  return div;
}

function extractSelectionHtml(range: Range): string {
  const fragment = range.cloneContents();
  const tmp = document.createElement('div');
  tmp.appendChild(fragment);
  return tmp.innerHTML;
}

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

function sameFormats(a: ActiveFormats, b: ActiveFormats): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.highlight === b.highlight &&
    a.link === b.link &&
    a.heading === b.heading &&
    a.ul === b.ul &&
    a.ol === b.ol &&
    a.checklist === b.checklist &&
    a.quote === b.quote &&
    a.codeBlock === b.codeBlock
  );
}

export const RichMarkdownEditor = forwardRef<RichMarkdownEditorHandle, RichMarkdownEditorProps>(
  function RichMarkdownEditor(
    {
      noteKey,
      content,
      placeholder = 'Escribe aquí (Markdown en vivo o usa la barra superior)...',
      onChange,
      onActiveFormatsChange,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement>(null);
    const lastSyncedKeyRef = useRef<string>('');
    const lastSerializedMdRef = useRef<string>('');
    const lastFormatsRef = useRef<ActiveFormats>(EMPTY_ACTIVE_FORMATS);

    // Estado del diálogo inline de enlace
    const activeLinkElRef = useRef<HTMLAnchorElement | null>(null);
    const [isEditingExistingLink, setIsEditingExistingLink] = useState(false);
    const [linkEditorOpen, setLinkEditorOpen] = useState(false);
    const [linkText, setLinkText] = useState('');
    const [linkUrl, setLinkUrl] = useState('https://');
    const savedLinkRangeRef = useRef<Range | null>(null);
    const linkUrlInputRef = useRef<HTMLInputElement>(null);
    const linkTextInputRef = useRef<HTMLInputElement>(null);

    const refreshFormats = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = isSelectionInside(el);
      if (!range) {
        return;
      }

      const preEl = getClosestElement(range.startContainer, el, 'pre');
      const codeEl = getClosestElement(range.startContainer, el, 'code');
      const markEl = getClosestElement(range.startContainer, el, 'mark');
      let linkEl = getClosestElement(range.startContainer, el, 'a') as HTMLAnchorElement | null;
      if (!linkEl && range.endContainer) {
        linkEl = getClosestElement(range.endContainer, el, 'a') as HTMLAnchorElement | null;
      }
      if (!linkEl && range.commonAncestorContainer) {
        const parentA = (
          range.commonAncestorContainer instanceof HTMLElement
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement
        )?.closest('a');
        if (parentA && el.contains(parentA)) {
          linkEl = parentA as HTMLAnchorElement;
        }
      }
      const hEl = getClosestElement(range.startContainer, el, 'h1, h2, h3');
      const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
      const quoteEl = getClosestElement(range.startContainer, el, 'blockquote');

      let heading: 0 | 1 | 2 | 3 = 0;
      if (hEl?.tagName === 'H1') heading = 1;
      else if (hEl?.tagName === 'H2') heading = 2;
      else if (hEl?.tagName === 'H3') heading = 3;

      let bold = false;
      let italic = false;
      let strike = false;
      let ul = false;
      let ol = false;
      try {
        bold = document.queryCommandState('bold');
        italic = document.queryCommandState('italic');
        strike = document.queryCommandState('strikeThrough');
        ul = document.queryCommandState('insertUnorderedList');
        ol = document.queryCommandState('insertOrderedList');
      } catch {
        // Ignorar si selection no permite queryCommandState
      }

      const next: ActiveFormats = {
        bold,
        italic,
        strike,
        code: Boolean(codeEl && !preEl),
        highlight: Boolean(markEl),
        link: Boolean(linkEl),
        heading,
        ul,
        ol,
        checklist: Boolean(taskEl),
        quote: Boolean(quoteEl),
        codeBlock: Boolean(preEl),
      };

      if (!sameFormats(next, lastFormatsRef.current)) {
        lastFormatsRef.current = next;
        onActiveFormatsChange?.(next);
      }
    }, [onActiveFormatsChange]);

    const updateEmptyFlag = useCallback((el: HTMLElement, md: string) => {
      el.setAttribute('data-empty', md.trim() === '' ? 'true' : 'false');
    }, []);

    // Sincronizar Markdown externo al DOM solo al cambiar de nota o recibir cambio externo real
    useLayoutEffect(() => {
      const el = editorRef.current;
      if (!el) return;

      const normalized = content.replace(/\r\n/g, '\n');
      const keyChanged = noteKey !== lastSyncedKeyRef.current;
      if (keyChanged || normalized !== lastSerializedMdRef.current) {
        const html = markdownToHtml(normalized);
        el.innerHTML = html;
        lastSyncedKeyRef.current = noteKey;
        lastSerializedMdRef.current = htmlToMarkdown(el);
        updateEmptyFlag(el, normalized);
        if (keyChanged) {
          setLinkEditorOpen(false);
          setIsEditingExistingLink(false);
          activeLinkElRef.current = null;
          savedLinkRangeRef.current = null;
        }
      }
    }, [noteKey, content, updateEmptyFlag]);

    // Al cambiar de nota asegurar que link editor se cierre
    useEffect(() => {
      setLinkEditorOpen(false);
      setIsEditingExistingLink(false);
      activeLinkElRef.current = null;
      savedLinkRangeRef.current = null;
    }, [noteKey]);

    // Escuchar selección global mientras esté dentro del editor
    useEffect(() => {
      const handleSelectionChange = () => {
        refreshFormats();
      };
      document.addEventListener('selectionchange', handleSelectionChange);
      return () => {
        document.removeEventListener('selectionchange', handleSelectionChange);
      };
    }, [refreshFormats]);

    const emitChange = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      if (el.childNodes.length === 0) {
        el.innerHTML = '<p><br></p>';
        placeCaret(el.firstElementChild!, 0);
      }
      const md = htmlToMarkdown(el);
      lastSerializedMdRef.current = md;
      updateEmptyFlag(el, md);
      onChange(md);
      refreshFormats();
    }, [onChange, refreshFormats, updateEmptyFlag]);

    const ensureFocusedSelection = useCallback((): Range | null => {
      const el = editorRef.current;
      if (!el) return null;
      let range = isSelectionInside(el);
      if (!range) {
        el.focus();
        const target = (el.lastElementChild as HTMLElement | null) ?? el;
        placeCaretAtEnd(target);
        range = isSelectionInside(el);
      } else {
        el.focus();
      }
      return range;
    }, []);

    const toggleInlineTag = useCallback(
      (tagName: 'CODE' | 'MARK', placeholderText: string) => {
        const el = editorRef.current;
        if (!el) return;
        const range = ensureFocusedSelection();
        if (!range) return;

        const preEl = getClosestElement(range.startContainer, el, 'pre');
        if (preEl) return;

        const existing = getClosestElement(
          range.startContainer,
          el,
          tagName.toLowerCase(),
        );
        if (existing) {
          const sel = window.getSelection();
          if (sel) {
            const unwrapRange = document.createRange();
            unwrapRange.selectNode(existing);
            sel.removeAllRanges();
            sel.addRange(unwrapRange);
            const inner = existing.innerHTML;
            document.execCommand('insertHTML', false, inner);
          }
          emitChange();
          return;
        }

        const tagLower = tagName.toLowerCase();
        if (!range.collapsed) {
          const innerHtml = extractSelectionHtml(range);
          document.execCommand(
            'insertHTML',
            false,
            `<${tagLower}>${innerHtml}</${tagLower}>`,
          );
          emitChange();
          return;
        }

        // Sin selección: insertar etiqueta con placeholder seleccionable
        const nodeEl = document.createElement(tagLower);
        const textNode = document.createTextNode(placeholderText);
        nodeEl.appendChild(textNode);
        range.insertNode(nodeEl);

        const zwsp = document.createTextNode('\u200b');
        nodeEl.after(zwsp);

        selectNodeContents(textNode);
        emitChange();
      },
      [emitChange, ensureFocusedSelection],
    );

    const convertTaskItemToParagraph = useCallback((taskEl: HTMLElement): HTMLParagraphElement => {
      const p = document.createElement('p');
      const textSpan = taskEl.querySelector('.task-text') as HTMLElement | null;
      p.innerHTML = textSpan && textSpan.innerHTML ? textSpan.innerHTML : '<br>';
      taskEl.replaceWith(p);
      return p;
    }, []);

    const cycleHeading = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
      if (taskEl) {
        const h1 = document.createElement('h1');
        const span = taskEl.querySelector('.task-text') as HTMLElement | null;
        h1.innerHTML = span && span.innerHTML ? span.innerHTML : '<br>';
        taskEl.replaceWith(h1);
        placeCaretAtEnd(h1);
        emitChange();
        return;
      }

      const hEl = getClosestElement(range.startContainer, el, 'h1, h2, h3');
      let nextTag = 'H1';
      if (hEl?.tagName === 'H1') nextTag = 'H2';
      else if (hEl?.tagName === 'H2') nextTag = 'H3';
      else if (hEl?.tagName === 'H3') nextTag = 'P';

      document.execCommand('formatBlock', false, nextTag);
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    const toggleBold = useCallback(() => {
      if (!ensureFocusedSelection()) return;
      document.execCommand('bold');
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    const toggleItalic = useCallback(() => {
      if (!ensureFocusedSelection()) return;
      document.execCommand('italic');
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    const toggleStrike = useCallback(() => {
      if (!ensureFocusedSelection()) return;
      document.execCommand('strikeThrough');
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    const toggleInlineCode = useCallback(() => {
      toggleInlineTag('CODE', 'código');
    }, [toggleInlineTag]);

    const toggleHighlight = useCallback(() => {
      toggleInlineTag('MARK', 'texto resaltado');
    }, [toggleInlineTag]);

    const closeLinkEditor = useCallback(() => {
      setLinkEditorOpen(false);
      setIsEditingExistingLink(false);
      activeLinkElRef.current = null;
      savedLinkRangeRef.current = null;
      editorRef.current?.focus();
    }, []);

    const handleRemoveLink = useCallback(
      (targetAnchor?: HTMLAnchorElement | null) => {
        const el = editorRef.current;
        let anchor = targetAnchor ?? activeLinkElRef.current;

        if (!anchor && savedLinkRangeRef.current && el) {
          const r = savedLinkRangeRef.current;
          const inside = (getClosestElement(r.startContainer, el, 'a') ||
            getClosestElement(r.endContainer, el, 'a')) as HTMLAnchorElement | null;
          if (inside) anchor = inside;
        }

        if (!el || !anchor || !el.contains(anchor)) {
          setLinkEditorOpen(false);
          setIsEditingExistingLink(false);
          activeLinkElRef.current = null;
          savedLinkRangeRef.current = null;
          return;
        }

        const label = cleanStr(anchor.textContent ?? '');
        const textNode = document.createTextNode(label);
        anchor.replaceWith(textNode);
        setLinkEditorOpen(false);
        setIsEditingExistingLink(false);
        activeLinkElRef.current = null;
        savedLinkRangeRef.current = null;
        el.focus();
        placeCaret(textNode, label.length);
        emitChange();
      },
      [emitChange],
    );

    const openLinkEditor = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      let existingLink = (getClosestElement(
        range.startContainer,
        el,
        'a',
      ) || getClosestElement(
        range.endContainer,
        el,
        'a',
      )) as HTMLAnchorElement | null;

      if (!existingLink && range.cloneContents) {
        const frag = range.cloneContents();
        if (frag.querySelector('a')) {
          const allA = el.querySelectorAll('a');
          for (const a of allA) {
            if (range.intersectsNode(a)) {
              existingLink = a;
              break;
            }
          }
        }
      }

      if (!existingLink && range.commonAncestorContainer) {
        const parentA = (
          range.commonAncestorContainer instanceof HTMLElement
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement
        )?.closest('a');
        if (parentA && el.contains(parentA)) {
          existingLink = parentA as HTMLAnchorElement;
        }
      }

      if (existingLink) {
        activeLinkElRef.current = existingLink;
        savedLinkRangeRef.current = range.cloneRange();
        setIsEditingExistingLink(true);
        setLinkText(cleanStr(existingLink.textContent ?? ''));
        setLinkUrl(existingLink.getAttribute('href') ?? 'https://');
        setLinkEditorOpen(true);
        requestAnimationFrame(() => linkTextInputRef.current?.select());
        return;
      }

      activeLinkElRef.current = null;
      savedLinkRangeRef.current = range.cloneRange();
      setIsEditingExistingLink(false);
      const selected = cleanStr(range.toString()).trim();
      if (/^https?:\/\//i.test(selected)) {
        setLinkText('enlace');
        setLinkUrl(selected);
        setLinkEditorOpen(true);
        requestAnimationFrame(() => linkTextInputRef.current?.select());
      } else {
        setLinkText(selected);
        setLinkUrl('https://');
        setLinkEditorOpen(true);
        requestAnimationFrame(() => {
          if (selected) {
            linkUrlInputRef.current?.select();
          } else {
            linkTextInputRef.current?.focus();
          }
        });
      }
    }, [ensureFocusedSelection]);

    const handleApplyLink = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;

      if (!linkUrl.trim()) {
        handleRemoveLink();
        return;
      }

      const normalized = normalizeUrl(linkUrl);
      if (!normalized) {
        linkUrlInputRef.current?.focus();
        return;
      }
      const label = linkText.trim() || normalized;

      let existing = activeLinkElRef.current;
      if (!existing && savedLinkRangeRef.current) {
        const r = savedLinkRangeRef.current;
        const inside = (getClosestElement(r.startContainer, el, 'a') ||
          getClosestElement(r.endContainer, el, 'a')) as HTMLAnchorElement | null;
        if (inside) existing = inside;
      }

      if (existing && el.contains(existing)) {
        existing.setAttribute('href', normalized);
        existing.setAttribute('target', '_blank');
        existing.setAttribute('rel', 'noopener noreferrer');
        existing.textContent = label;
        setLinkEditorOpen(false);
        setIsEditingExistingLink(false);
        activeLinkElRef.current = null;
        savedLinkRangeRef.current = null;
        el.focus();
        placeCaretAtEnd(existing);
        emitChange();
        return;
      }

      const range = savedLinkRangeRef.current;
      setLinkEditorOpen(false);
      setIsEditingExistingLink(false);
      activeLinkElRef.current = null;
      savedLinkRangeRef.current = null;
      el.focus();

      if (range && el.contains(range.commonAncestorContainer)) {
        range.deleteContents();
        const newAnchor = document.createElement('a');
        newAnchor.setAttribute('href', normalized);
        newAnchor.setAttribute('target', '_blank');
        newAnchor.setAttribute('rel', 'noopener noreferrer');
        newAnchor.textContent = label;
        range.insertNode(newAnchor);

        const spacer = document.createTextNode('\u200B');
        newAnchor.after(spacer);
        placeCaret(spacer, 1);
      } else {
        const newAnchor = document.createElement('a');
        newAnchor.setAttribute('href', normalized);
        newAnchor.setAttribute('target', '_blank');
        newAnchor.setAttribute('rel', 'noopener noreferrer');
        newAnchor.textContent = label;
        el.appendChild(newAnchor);
        placeCaretAtEnd(newAnchor);
      }

      emitChange();
    }, [emitChange, handleRemoveLink, linkText, linkUrl]);

    const toggleBulletList = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
      if (taskEl) {
        const p = convertTaskItemToParagraph(taskEl);
        placeCaretAtEnd(p);
      }

      document.execCommand('insertUnorderedList');
      emitChange();
    }, [convertTaskItemToParagraph, emitChange, ensureFocusedSelection]);

    const toggleOrderedList = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
      if (taskEl) {
        const p = convertTaskItemToParagraph(taskEl);
        placeCaretAtEnd(p);
      }

      document.execCommand('insertOrderedList');
      emitChange();
    }, [convertTaskItemToParagraph, emitChange, ensureFocusedSelection]);

    const toggleChecklist = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
      if (taskEl) {
        const p = convertTaskItemToParagraph(taskEl);
        placeCaretAtEnd(p);
        emitChange();
        return;
      }

      const liEl = getClosestElement(range.startContainer, el, 'li');
      if (liEl) {
        const listEl = liEl.parentElement;
        const inner = liEl.innerHTML;
        const task = createTaskItemElement(false, 0, inner);
        if (listEl && listEl.children.length === 1) {
          listEl.replaceWith(task);
        } else if (listEl) {
          listEl.after(task);
          liEl.remove();
        }
        const span = task.querySelector('.task-text') as HTMLElement;
        placeCaretAtEnd(span);
        emitChange();
        return;
      }

      const block = getCurrentEditableBlock(range.startContainer, el);
      if (block && block.parentElement === el) {
        const task = createTaskItemElement(false, 0, block.innerHTML || '<br>');
        block.replaceWith(task);
        const span = task.querySelector('.task-text') as HTMLElement;
        placeCaretAtEnd(span);
        emitChange();
        return;
      }

      const task = createTaskItemElement(false, 0, '<br>');
      el.appendChild(task);
      const span = task.querySelector('.task-text') as HTMLElement;
      placeCaretAtStart(span);
      emitChange();
    }, [convertTaskItemToParagraph, emitChange, ensureFocusedSelection]);

    const toggleQuote = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const quoteEl = getClosestElement(range.startContainer, el, 'blockquote');
      if (quoteEl) {
        const p = document.createElement('p');
        p.innerHTML = quoteEl.innerHTML || '<br>';
        quoteEl.replaceWith(p);
        placeCaretAtEnd(p);
        emitChange();
        return;
      }

      const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
      if (taskEl) {
        const bq = document.createElement('blockquote');
        const span = taskEl.querySelector('.task-text') as HTMLElement | null;
        bq.innerHTML = span && span.innerHTML ? span.innerHTML : '<br>';
        taskEl.replaceWith(bq);
        placeCaretAtEnd(bq);
        emitChange();
        return;
      }

      document.execCommand('formatBlock', false, 'BLOCKQUOTE');
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    const toggleCodeBlock = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const preEl = getClosestElement(range.startContainer, el, 'pre');
      if (preEl) {
        const codeEl = preEl.querySelector('code');
        const raw = cleanStr((codeEl ?? preEl).textContent ?? '');
        const lines = raw ? raw.split('\n') : [''];
        const frag = document.createDocumentFragment();
        let lastP: HTMLParagraphElement | null = null;
        for (const line of lines) {
          const p = document.createElement('p');
          p.textContent = line;
          if (!line) p.innerHTML = '<br>';
          frag.appendChild(p);
          lastP = p;
        }
        preEl.replaceWith(frag);
        if (lastP) placeCaretAtEnd(lastP);
        emitChange();
        return;
      }

      if (!range.collapsed) {
        const selected = cleanStr(range.toString());
        const block = getTopLevelBlock(range.startContainer, el);
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = selected;
        pre.appendChild(code);

        if (block && cleanStr(block.textContent ?? '').trim() === selected.trim()) {
          block.replaceWith(pre);
        } else {
          range.deleteContents();
          if (block) {
            block.after(pre);
          } else {
            el.appendChild(pre);
          }
        }
        placeCaretAtEnd(code);
        emitChange();
        return;
      }

      const block = getCurrentEditableBlock(range.startContainer, el);
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      const blockText = block ? cleanStr(block.textContent ?? '') : '';
      code.textContent = blockText;
      pre.appendChild(code);

      if (block && block.parentElement === el) {
        block.replaceWith(pre);
      } else {
        el.appendChild(pre);
      }
      placeCaretAtEnd(code);
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    const insertDivider = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = ensureFocusedSelection();
      if (!range) return;

      const topBlock = getTopLevelBlock(range.startContainer, el);
      const hr = document.createElement('hr');
      const nextP = document.createElement('p');
      nextP.innerHTML = '<br>';

      if (topBlock && topBlock.tagName === 'P' && cleanStr(topBlock.textContent ?? '').trim() === '') {
        topBlock.replaceWith(hr);
        hr.after(nextP);
      } else if (topBlock) {
        topBlock.after(hr);
        hr.after(nextP);
      } else {
        el.appendChild(hr);
        el.appendChild(nextP);
      }

      placeCaret(nextP, 0);
      emitChange();
    }, [emitChange, ensureFocusedSelection]);

    useImperativeHandle(
      ref,
      () => ({
        cycleHeading,
        toggleBold,
        toggleItalic,
        toggleStrike,
        toggleInlineCode,
        toggleHighlight,
        openLinkEditor,
        toggleBulletList,
        toggleOrderedList,
        toggleChecklist,
        toggleQuote,
        toggleCodeBlock,
        insertDivider,
      }),
      [
        cycleHeading,
        toggleBold,
        toggleItalic,
        toggleStrike,
        toggleInlineCode,
        toggleHighlight,
        openLinkEditor,
        toggleBulletList,
        toggleOrderedList,
        toggleChecklist,
        toggleQuote,
        toggleCodeBlock,
        insertDivider,
      ],
    );

    // Convertir atajos inline estilo Notion al terminar par de marcadores (**x**, ==x==, ~~x~~, `x`, *x*)
    const tryInlineMarkdownRule = useCallback((): boolean => {
      const el = editorRef.current;
      if (!el) return false;
      const range = isSelectionInside(el);
      if (!range || !range.collapsed) return false;
      if (getClosestElement(range.startContainer, el, 'pre, code, a')) return false;
      if (range.startContainer.nodeType !== Node.TEXT_NODE) return false;

      const textNode = range.startContainer as Text;
      const offset = range.startOffset;
      if (offset < 3) return false;

      const before = textNode.data.slice(0, offset);
      const after = textNode.data.slice(offset);

      let matchedToken = '';
      let innerText = '';
      let tagName: 'code' | 'strong' | 'mark' | 'del' | 'em' | null = null;

      const codeMatch = /`([^`\n]+)`$/.exec(before);
      const boldMatch = /\*\*([^*\n]+)\*\*$/.exec(before);
      const markMatch = /==([^=\n]+)==$/.exec(before);
      const delMatch = /~~([^~\n]+)~~$/.exec(before);
      const italicMatch = /(?:^|[^*])(\*([^*\n]+)\*)$/.exec(before);

      if (codeMatch && before[codeMatch.index - 1] !== '`') {
        matchedToken = codeMatch[0];
        innerText = codeMatch[1];
        tagName = 'code';
      } else if (boldMatch && boldMatch[1].trim()) {
        matchedToken = boldMatch[0];
        innerText = boldMatch[1];
        tagName = 'strong';
      } else if (markMatch && markMatch[1].trim()) {
        matchedToken = markMatch[0];
        innerText = markMatch[1];
        tagName = 'mark';
      } else if (delMatch && delMatch[1].trim()) {
        matchedToken = delMatch[0];
        innerText = delMatch[1];
        tagName = 'del';
      } else if (italicMatch && !italicMatch[2].startsWith('*') && italicMatch[2].trim()) {
        matchedToken = italicMatch[1];
        innerText = italicMatch[2];
        tagName = 'em';
      }

      if (!tagName || !matchedToken) return false;

      const prefixText = before.slice(0, before.length - matchedToken.length);
      const formattedEl = document.createElement(tagName);
      formattedEl.textContent = innerText;

      const parent = textNode.parentNode;
      if (!parent) return false;

      const frag = document.createDocumentFragment();
      if (prefixText) {
        frag.appendChild(document.createTextNode(prefixText));
      }
      frag.appendChild(formattedEl);

      const afterNode = document.createTextNode(after || '\u200b');
      frag.appendChild(afterNode);

      parent.replaceChild(frag, textNode);
      placeCaret(afterNode, after ? 0 : 1);
      return true;
    }, []);

    // Reglas de bloque tipo Notion al pulsar Space en prefijo Markdown
    const tryBlockMarkdownRule = useCallback((): boolean => {
      const el = editorRef.current;
      if (!el) return false;
      const range = isSelectionInside(el);
      if (!range || !range.collapsed) return false;
      if (getClosestElement(range.startContainer, el, 'pre, code, blockquote, li, div[data-type="task-item"], h1, h2, h3')) {
        return false;
      }

      const block = getTopLevelBlock(range.startContainer, el);
      if (!block || (block.tagName !== 'P' && block.tagName !== 'DIV')) return false;

      const beforeCaret = document.createRange();
      beforeCaret.setStart(block, 0);
      beforeCaret.setEnd(range.startContainer, range.startOffset);
      const prefix = cleanStr(beforeCaret.toString());

      let target: 'h1' | 'h2' | 'h3' | 'ul' | 'ol' | 'task-unchecked' | 'task-checked' | 'quote' | 'hr' | 'pre' | null = null;
      if (prefix === '#') target = 'h1';
      else if (prefix === '##') target = 'h2';
      else if (prefix === '###') target = 'h3';
      else if (prefix === '-' || prefix === '*') target = 'ul';
      else if (prefix === '1.') target = 'ol';
      else if (prefix === '- [ ]' || prefix === '[]' || prefix === '[ ]') target = 'task-unchecked';
      else if (prefix === '- [x]' || prefix === '- [X]' || prefix === '[x]' || prefix === '[X]') target = 'task-checked';
      else if (prefix === '>') target = 'quote';
      else if (prefix === '---') target = 'hr';
      else if (prefix === '```') target = 'pre';

      if (!target) return false;

      const afterRange = document.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(block, block.childNodes.length);
      const afterHtml = extractSelectionHtml(afterRange).replace(/^\s+/, '');

      if (target === 'h1' || target === 'h2' || target === 'h3') {
        const h = document.createElement(target);
        h.innerHTML = afterHtml || '<br>';
        block.replaceWith(h);
        placeCaretAtStart(h);
        emitChange();
        return true;
      }

      if (target === 'ul' || target === 'ol') {
        const list = document.createElement(target);
        const li = document.createElement('li');
        li.innerHTML = afterHtml || '<br>';
        list.appendChild(li);
        block.replaceWith(list);
        placeCaretAtStart(li);
        emitChange();
        return true;
      }

      if (target === 'task-unchecked' || target === 'task-checked') {
        const task = createTaskItemElement(target === 'task-checked', 0, afterHtml || '<br>');
        block.replaceWith(task);
        const span = task.querySelector('.task-text') as HTMLElement;
        placeCaretAtStart(span);
        emitChange();
        return true;
      }

      if (target === 'quote') {
        const bq = document.createElement('blockquote');
        bq.innerHTML = afterHtml || '<br>';
        block.replaceWith(bq);
        placeCaretAtStart(bq);
        emitChange();
        return true;
      }

      if (target === 'hr') {
        const hr = document.createElement('hr');
        const nextP = document.createElement('p');
        nextP.innerHTML = afterHtml || '<br>';
        block.replaceWith(hr);
        hr.after(nextP);
        placeCaretAtStart(nextP);
        emitChange();
        return true;
      }

      const pre = document.createElement('pre');
      const code = document.createElement('code');
      if (afterHtml) {
        const tmp = document.createElement('div');
        tmp.innerHTML = afterHtml;
        code.textContent = cleanStr(tmp.textContent ?? '');
      }
      pre.appendChild(code);
      block.replaceWith(pre);
      placeCaretAtStart(code);
      emitChange();
      return true;
    }, [emitChange]);

    const handleContainerChange = useCallback(
      (e: FormEvent<HTMLDivElement>) => {
        const target = e.target;
        if (target instanceof HTMLInputElement && target.type === 'checkbox') {
          const taskEl = target.closest('[data-type="task-item"]');
          if (taskEl) {
            taskEl.setAttribute('data-checked', target.checked ? 'true' : 'false');
            emitChange();
          }
        }
      },
      [emitChange],
    );

    const handleInput = useCallback(() => {
      tryInlineMarkdownRule();
      emitChange();
    }, [emitChange, tryInlineMarkdownRule]);

    const handleClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a') as HTMLAnchorElement | null;
      if (anchor) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const href = anchor.getAttribute('href') || anchor.href;
        if (href) {
          handleOpenExternalUrl(href);
        }
      }
    }, []);

    const handlePaste = useCallback(
      (e: ClipboardEvent<HTMLDivElement>) => {
        const el = editorRef.current;
        if (!el) return;
        const text = e.clipboardData.getData('text/plain');
        if (!text) return;

        e.preventDefault();
        const range = isSelectionInside(el);
        const preEl = range ? getClosestElement(range.startContainer, el, 'pre') : null;

        if (preEl) {
          document.execCommand('insertText', false, text);
          emitChange();
          return;
        }

        const hasMarkdownSyntax =
          /\n/.test(text) ||
          /^(?:#{1,3}\s|[-*]\s|\d+\.\s|>\s|---|\s*```)/.test(text) ||
          /(\*\*[^*\n]+\*\*|==[^=\n]+==|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/.test(
            text,
          );

        if (!hasMarkdownSyntax) {
          document.execCommand('insertText', false, text);
          emitChange();
          return;
        }

        const html = markdownToHtml(text);
        document.execCommand('insertHTML', false, html);
        emitChange();
      },
      [emitChange],
    );

    const handleKeyDown = useCallback(
      (e: KeyboardEvent<HTMLDivElement>) => {
        const el = editorRef.current;
        if (!el) return;

        const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
        const key = e.key.toLowerCase();

        // Atajos de teclado Markdown
        if (mod) {
          if (!e.shiftKey && key === 'b') {
            e.preventDefault();
            toggleBold();
            return;
          }
          if (!e.shiftKey && key === 'i') {
            e.preventDefault();
            toggleItalic();
            return;
          }
          if (e.shiftKey && key === 'x') {
            e.preventDefault();
            toggleStrike();
            return;
          }
          if (!e.shiftKey && key === 'e') {
            e.preventDefault();
            toggleInlineCode();
            return;
          }
          if (e.shiftKey && key === 'h') {
            e.preventDefault();
            toggleHighlight();
            return;
          }
          if (!e.shiftKey && key === 'k') {
            e.preventDefault();
            e.stopPropagation();
            openLinkEditor();
            return;
          }
          return;
        }

        const range = isSelectionInside(el);
        if (!range) return;

        // Space: convertir prefijo Markdown de bloque en bloque visual
        if (!e.altKey && !e.shiftKey && e.key === ' ') {
          if (tryBlockMarkdownRule()) {
            e.preventDefault();
          }
          return;
        }

        // Tab / Shift+Tab: indentación
        if (!e.altKey && e.key === 'Tab') {
          e.preventDefault();
          const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
          if (taskEl) {
            const curIndent = Number(taskEl.getAttribute('data-indent') ?? '0');
            const nextIndent = e.shiftKey
              ? Math.max(0, curIndent - 1)
              : Math.min(3, curIndent + 1);
            taskEl.setAttribute('data-indent', String(nextIndent));
            emitChange();
            return;
          }

          const listEl = getClosestElement(range.startContainer, el, 'ul, ol');
          if (listEl) {
            document.execCommand(e.shiftKey ? 'outdent' : 'indent');
            emitChange();
            return;
          }

          if (!e.shiftKey) {
            document.execCommand('insertText', false, '  ');
            emitChange();
          }
          return;
        }

        // Shift+Enter dentro de blockquote: mantener salto de línea dentro de la cita
        if (!e.altKey && e.shiftKey && e.key === 'Enter') {
          const quoteEl = getClosestElement(range.startContainer, el, 'blockquote');
          if (quoteEl) {
            e.preventDefault();
            document.execCommand('insertLineBreak');
            emitChange();
            return;
          }
        }

        // Enter inteligente
        if (!e.altKey && !e.shiftKey && e.key === 'Enter') {
          const preEl = getClosestElement(range.startContainer, el, 'pre');
          if (preEl) {
            e.preventDefault();
            const codeEl = (preEl.querySelector('code') as HTMLElement | null) ?? preEl;
            const before = document.createRange();
            before.setStart(codeEl, 0);
            before.setEnd(range.startContainer, range.startOffset);
            const beforeText = cleanStr(before.toString());

            const after = document.createRange();
            after.setStart(range.endContainer, range.endOffset);
            after.setEnd(codeEl, codeEl.childNodes.length);
            const afterText = cleanStr(after.toString());

            if (beforeText.endsWith('\n') && afterText === '') {
              codeEl.textContent = beforeText.slice(0, -1);
              const nextP = document.createElement('p');
              nextP.innerHTML = '<br>';
              preEl.after(nextP);
              placeCaret(nextP, 0);
              emitChange();
              return;
            }

            document.execCommand('insertText', false, '\n');
            emitChange();
            return;
          }

          const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
          if (taskEl) {
            e.preventDefault();
            const span = (taskEl.querySelector('.task-text') as HTMLElement | null) ?? taskEl;
            const taskText = cleanStr(span.textContent ?? '').trim();

            if (!taskText) {
              const p = document.createElement('p');
              p.innerHTML = '<br>';
              taskEl.replaceWith(p);
              placeCaret(p, 0);
              emitChange();
              return;
            }

            const splitRange = document.createRange();
            splitRange.setStart(range.endContainer, range.endOffset);
            splitRange.setEnd(span, span.childNodes.length);
            const trailingFrag = splitRange.extractContents();
            const tmp = document.createElement('div');
            tmp.appendChild(trailingFrag);
            const trailingHtml = tmp.innerHTML;

            if (!cleanStr(span.textContent ?? '') && !span.querySelector('img, hr')) {
              span.innerHTML = '<br>';
            }

            const indent = Number(taskEl.getAttribute('data-indent') ?? '0');
            const nextTask = createTaskItemElement(false, indent, trailingHtml || '<br>');
            taskEl.after(nextTask);
            const nextSpan = nextTask.querySelector('.task-text') as HTMLElement;
            placeCaretAtStart(nextSpan);
            emitChange();
            return;
          }

          const headingEl = getClosestElement(range.startContainer, el, 'h1, h2, h3');
          if (headingEl && range.collapsed) {
            const afterRange = document.createRange();
            afterRange.setStart(range.endContainer, range.endOffset);
            afterRange.setEnd(headingEl, headingEl.childNodes.length);
            if (!cleanStr(afterRange.toString())) {
              e.preventDefault();
              const nextP = document.createElement('p');
              nextP.innerHTML = '<br>';
              headingEl.after(nextP);
              placeCaret(nextP, 0);
              emitChange();
              return;
            }
          }

          const quoteEl = getClosestElement(range.startContainer, el, 'blockquote');
          if (quoteEl) {
            if (!range.collapsed && !quoteEl.contains(range.endContainer)) {
              return;
            }
            e.preventDefault();
            if (!range.collapsed) {
              range.deleteContents();
            }

            if (cleanStr(quoteEl.textContent ?? '').trim() === '' && !quoteEl.querySelector('img, hr')) {
              const p = document.createElement('p');
              p.innerHTML = '<br>';
              quoteEl.replaceWith(p);
              placeCaret(p, 0);
              emitChange();
              return;
            }

            const splitRange = document.createRange();
            splitRange.setStart(range.endContainer, range.endOffset);
            splitRange.setEnd(quoteEl, quoteEl.childNodes.length);
            const trailingFrag = splitRange.extractContents();

            const nextP = document.createElement('p');
            nextP.appendChild(trailingFrag);
            pruneEmptyNodes(nextP);

            const innerBlocks = Array.from(nextP.querySelectorAll('p, div'));
            innerBlocks.forEach((block, idx) => {
              if (!block.parentNode) return;
              if (idx > 0) {
                block.parentNode.insertBefore(document.createElement('br'), block);
              }
              while (block.firstChild) {
                block.parentNode.insertBefore(block.firstChild, block);
              }
              block.parentNode.removeChild(block);
            });

            if (!cleanStr(nextP.textContent ?? '') && !nextP.querySelector('img, hr')) {
              nextP.innerHTML = '<br>';
            }

            pruneEmptyNodes(quoteEl);
            if (!cleanStr(quoteEl.textContent ?? '') && !quoteEl.querySelector('img, hr')) {
              quoteEl.innerHTML = '<br>';
            }

            quoteEl.after(nextP);
            placeCaretAtStart(nextP);
            emitChange();
            return;
          }

          const topBlock = getTopLevelBlock(range.startContainer, el);
          if (topBlock && (topBlock.tagName === 'P' || topBlock.tagName === 'DIV')) {
            const blockText = cleanStr(topBlock.textContent ?? '').trim();
            if (blockText === '---') {
              e.preventDefault();
              const hr = document.createElement('hr');
              const nextP = document.createElement('p');
              nextP.innerHTML = '<br>';
              topBlock.replaceWith(hr);
              hr.after(nextP);
              placeCaret(nextP, 0);
              emitChange();
              return;
            }
            if (blockText === '```') {
              e.preventDefault();
              const pre = document.createElement('pre');
              const code = document.createElement('code');
              pre.appendChild(code);
              topBlock.replaceWith(pre);
              placeCaret(code, 0);
              emitChange();
              return;
            }
          }
          return;
        }

        // Backspace al inicio de bloque especial -> degradar a <p> limpiamente
        if (!e.altKey && !e.shiftKey && e.key === 'Backspace' && range.collapsed) {
          const taskEl = getClosestElement(range.startContainer, el, 'div[data-type="task-item"]');
          if (taskEl) {
            const span = (taskEl.querySelector('.task-text') as HTMLElement | null) ?? taskEl;
            const offsetInSpan = getCaretOffsetInElement(span, range);
            if (offsetInSpan === 0) {
              e.preventDefault();
              const indent = Number(taskEl.getAttribute('data-indent') ?? '0');
              if (indent > 0) {
                taskEl.setAttribute('data-indent', String(indent - 1));
              } else {
                const p = convertTaskItemToParagraph(taskEl);
                placeCaretAtStart(p);
              }
              emitChange();
              return;
            }
          }

          const specialBlock = getClosestElement(
            range.startContainer,
            el,
            'h1, h2, h3, blockquote',
          );
          if (specialBlock) {
            const offsetInBlock = getCaretOffsetInElement(specialBlock, range);
            if (offsetInBlock === 0) {
              e.preventDefault();
              const p = document.createElement('p');
              p.innerHTML = specialBlock.innerHTML || '<br>';
              specialBlock.replaceWith(p);
              placeCaretAtStart(p);
              emitChange();
              return;
            }
          }

          const preEl = getClosestElement(range.startContainer, el, 'pre');
          if (preEl && cleanStr(preEl.textContent ?? '').trim() === '') {
            e.preventDefault();
            const p = document.createElement('p');
            p.innerHTML = '<br>';
            preEl.replaceWith(p);
            placeCaret(p, 0);
            emitChange();
          }
        }
      },
      [
        convertTaskItemToParagraph,
        emitChange,
        openLinkEditor,
        toggleBold,
        toggleHighlight,
        toggleInlineCode,
        toggleItalic,
        toggleStrike,
        tryBlockMarkdownRule,
      ],
    );

    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* Barra contextual para crear/editar enlaces */}
        {linkEditorOpen && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[#2E2E33] bg-[#111112] px-3 py-1.5 text-xs">
            <FiLink size={12} className="shrink-0 text-[#FFC20D]" />
            <input
              ref={linkTextInputRef}
              type="text"
              value={linkText}
              onChange={(e) => setLinkText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleApplyLink();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeLinkEditor();
                }
              }}
              placeholder="Texto del enlace"
              aria-label="Texto del enlace"
              className="w-36 min-w-0 rounded border border-[#2E2E33] bg-[#1A1A1D] px-2 py-1 text-[11px] text-[#EDEDED] placeholder-[#A1A1AA]/50 outline-none focus:border-[#FFC20D]/50"
            />
            <input
              ref={linkUrlInputRef}
              type="text"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleApplyLink();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeLinkEditor();
                }
              }}
              placeholder="https://..."
              aria-label="URL del enlace"
              className="flex-1 min-w-[160px] rounded border border-[#2E2E33] bg-[#1A1A1D] px-2 py-1 font-mono text-[11px] text-[#EDEDED] placeholder-[#A1A1AA]/50 outline-none focus:border-[#FFC20D]/50"
            />
            <button
              type="button"
              onClick={handleApplyLink}
              className="flex items-center gap-1 rounded border border-[#FFC20D]/40 bg-[#FFC20D]/15 px-2 py-1 text-[11px] font-medium text-[#FFC20D] hover:bg-[#FFC20D]/25 cursor-pointer"
            >
              <FiCheck size={11} />
              <span>Aplicar</span>
            </button>
            {isEditingExistingLink && (
              <button
                type="button"
                onClick={() => handleRemoveLink()}
                title="Quitar enlace"
                aria-label="Quitar enlace"
                className="flex items-center justify-center rounded border border-[#2E2E33] bg-[#242429] p-1 text-[#A1A1AA] hover:border-danger/40 hover:text-danger cursor-pointer"
              >
                <FiTrash2 size={11} />
              </button>
            )}
            <button
              type="button"
              onClick={closeLinkEditor}
              title="Cancelar"
              aria-label="Cancelar"
              className="flex items-center justify-center rounded border border-[#2E2E33] bg-[#242429] p-1 text-[#A1A1AA] hover:text-[#EDEDED] cursor-pointer"
            >
              <FiX size={11} />
            </button>
          </div>
        )}

        {/* Lienzo editable único WYSIWYG */}
        <div
          className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col"
          onClick={(e) => {
            if (e.target === e.currentTarget && editorRef.current) {
              editorRef.current.focus();
              const last = editorRef.current.lastElementChild as HTMLElement | null;
              if (last) placeCaretAtEnd(last);
            }
          }}
        >
          <div
            ref={editorRef}
            role="textbox"
            aria-multiline="true"
            aria-label="Editor de nota"
            contentEditable
            suppressContentEditableWarning
            data-placeholder={placeholder}
            onInput={handleInput}
            onChange={handleContainerChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onClick={handleClick}
            onKeyUp={refreshFormats}
            onMouseUp={refreshFormats}
            className="notes-editor flex-1 w-full"
          />
        </div>
      </div>
    );
  },
);

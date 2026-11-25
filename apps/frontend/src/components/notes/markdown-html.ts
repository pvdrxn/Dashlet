const INLINE_TOKEN_SOURCE =
  '(`[^`\\n]+`|\\[[^\\]\\n]+\\]\\(https?:\\/\\/[^\\s)]+\\)|==[^=\\n]+==|\\*\\*[^*\\n]+\\*\\*|~~[^~\\n]+~~|\\*[^*\\n]+\\*)';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

export function renderInlineHtml(text: string): string {
  if (!text) return '';
  let out = '';
  let lastIndex = 0;

  const tokenRe = new RegExp(INLINE_TOKEN_SOURCE, 'g');
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      out += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/.exec(token);
      if (linkMatch && /^https?:\/\//i.test(linkMatch[2])) {
        out += `<a href="${escapeAttr(linkMatch[2])}" target="_blank" rel="noopener noreferrer">${escapeHtml(linkMatch[1])}</a>`;
      } else {
        out += escapeHtml(token);
      }
    } else if (token.startsWith('==') && token.endsWith('==')) {
      out += `<mark>${renderInlineHtml(token.slice(2, -2))}</mark>`;
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out += `<strong>${renderInlineHtml(token.slice(2, -2))}</strong>`;
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      out += `<del>${renderInlineHtml(token.slice(2, -2))}</del>`;
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out += `<em>${renderInlineHtml(token.slice(1, -1))}</em>`;
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    out += escapeHtml(text.slice(lastIndex));
  }

  return out;
}

interface ParsedListItem {
  indent: number;
  ordered: boolean;
  html: string;
}

function renderListGroup(items: ParsedListItem[]): string {
  interface Frame {
    ordered: boolean;
    indent: number;
    hasOpenLi: boolean;
  }

  const stack: Frame[] = [];
  let html = '';

  const openList = (ordered: boolean, indent: number) => {
    html += ordered ? '<ol>' : '<ul>';
    stack.push({ ordered, indent, hasOpenLi: false });
  };

  const closeTopList = () => {
    const top = stack.pop();
    if (!top) return;
    if (top.hasOpenLi) {
      html += '</li>';
    }
    html += top.ordered ? '</ol>' : '</ul>';
  };

  for (const item of items) {
    if (stack.length === 0) {
      openList(item.ordered, item.indent);
    } else {
      while (stack.length > 1 && stack[stack.length - 1].indent > item.indent) {
        closeTopList();
      }
      const top = stack[stack.length - 1];
      if (item.indent > top.indent) {
        if (!top.hasOpenLi) {
          html += '<li>';
          top.hasOpenLi = true;
        }
        openList(item.ordered, item.indent);
      } else if (top.ordered !== item.ordered) {
        closeTopList();
        openList(item.ordered, item.indent);
      } else if (top.hasOpenLi) {
        html += '</li>';
        top.hasOpenLi = false;
      }
    }

    const active = stack[stack.length - 1];
    html += `<li>${item.html}`;
    active.hasOpenLi = true;
  }

  while (stack.length > 0) {
    closeTopList();
  }

  return html;
}

export function markdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return '<p><br></p>';
  }

  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Bloque de código fenced
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Encabezados
    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const inner = renderInlineHtml(headingMatch[2]) || '<br>';
      blocks.push(`<h${level}>${inner}</h${level}>`);
      i++;
      continue;
    }

    // Regla horizontal
    if (/^\s*(\*\s*\*\s*\*|-{3,}|_{3,})\s*$/.test(line)) {
      blocks.push('<hr />');
      i++;
      continue;
    }

    // Cita (agrupar líneas consecutivas)
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        const body = lines[i].replace(/^>\s?/, '');
        quoteLines.push(renderInlineHtml(body));
        i++;
      }
      const joined = quoteLines.join('<br>') || '<br>';
      blocks.push(`<blockquote>${joined}</blockquote>`);
      continue;
    }

    // Task item / checklist
    const taskMatch = /^( *)[-*]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (taskMatch) {
      const indent = Math.min(3, Math.floor(taskMatch[1].length / 2));
      const checked = taskMatch[2].toLowerCase() === 'x';
      const inner = taskMatch[3] ? renderInlineHtml(taskMatch[3]) : '<br>';
      blocks.push(
        `<div data-type="task-item" data-checked="${checked ? 'true' : 'false'}" data-indent="${indent}"><input type="checkbox" contenteditable="false"${checked ? ' checked' : ''} /><span class="task-text">${inner}</span></div>`,
      );
      i++;
      continue;
    }

    // Listas desordenadas y ordenadas consecutivas
    if (/^( *)[-*]\s+/.test(line) || /^( *)\d+\.\s+/.test(line)) {
      const listItems: ParsedListItem[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (/^( *)[-*]\s+\[([ xX])\]\s?/.test(cur)) break;
        const ulMatch = /^( *)[-*]\s+(.*)$/.exec(cur);
        if (ulMatch) {
          listItems.push({
            indent: Math.min(3, Math.floor(ulMatch[1].length / 2)),
            ordered: false,
            html: renderInlineHtml(ulMatch[2]) || '<br>',
          });
          i++;
          continue;
        }
        const olMatch = /^( *)\d+\.\s+(.*)$/.exec(cur);
        if (olMatch) {
          listItems.push({
            indent: Math.min(3, Math.floor(olMatch[1].length / 2)),
            ordered: true,
            html: renderInlineHtml(olMatch[2]) || '<br>',
          });
          i++;
          continue;
        }
        break;
      }
      if (listItems.length > 0) {
        blocks.push(renderListGroup(listItems));
        continue;
      }
    }

    // Línea vacía
    if (!line.trim()) {
      blocks.push('<p><br></p>');
      i++;
      continue;
    }

    // Párrafo normal
    blocks.push(`<p>${renderInlineHtml(line)}</p>`);
    i++;
  }

  return blocks.join('');
}

function cleanText(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
}

function serializeInline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return cleanText(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return '';
  }

  const el = node as HTMLElement;
  const tag = el.tagName;

  if (tag === 'BR') {
    return '\n';
  }
  if (tag === 'INPUT') {
    return '';
  }

  const childNodes = Array.from(el.childNodes);
  let inner = '';
  for (let idx = 0; idx < childNodes.length; idx++) {
    const child = childNodes[idx];
    // Ignorar <br> centinela al final de una línea/bloque
    if (
      idx === childNodes.length - 1 &&
      child.nodeType === Node.ELEMENT_NODE &&
      (child as HTMLElement).tagName === 'BR'
    ) {
      continue;
    }
    inner += serializeInline(child);
  }

  if (tag === 'CODE') {
    const codeText = cleanText(el.textContent ?? '');
    return codeText ? `\`${codeText}\`` : '';
  }
  if (tag === 'STRONG' || tag === 'B') {
    return inner ? `**${inner}**` : '';
  }
  if (tag === 'EM' || tag === 'I') {
    return inner ? `*${inner}*` : '';
  }
  if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
    return inner ? `~~${inner}~~` : '';
  }
  if (tag === 'MARK') {
    return inner ? `==${inner}==` : '';
  }
  if (tag === 'A') {
    const href = el.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href)) {
      return `[${inner || href}](${href})`;
    }
    return inner;
  }

  if (tag === 'SPAN' || tag === 'FONT') {
    let wrapped = inner;
    if (!wrapped) return '';
    const weight = el.style.fontWeight;
    if (weight === 'bold' || weight === '700' || weight === '600') {
      wrapped = `**${wrapped}**`;
    }
    if (el.style.fontStyle === 'italic') {
      wrapped = `*${wrapped}*`;
    }
    const deco = el.style.textDecorationLine || el.style.textDecoration;
    if (deco.includes('line-through')) {
      wrapped = `~~${wrapped}~~`;
    }
    return wrapped;
  }

  return inner;
}

function serializeInlineContainer(el: HTMLElement): string {
  return serializeInline(el).replace(/\n+$/g, '');
}

function serializeList(
  listEl: HTMLElement,
  indentLevel: number,
  ordered: boolean,
  out: string[],
): void {
  let index = 1;
  const indent = '  '.repeat(indentLevel);

  for (const child of Array.from(listEl.children)) {
    const tag = child.tagName;
    if (tag === 'UL' || tag === 'OL') {
      serializeList(child as HTMLElement, indentLevel + 1, tag === 'OL', out);
      continue;
    }
    if (tag !== 'LI') continue;

    const nestedLists: { el: HTMLElement; ordered: boolean }[] = [];
    let inlineText = '';

    for (const liChild of Array.from(child.childNodes)) {
      if (liChild.nodeType === Node.ELEMENT_NODE) {
        const subTag = (liChild as HTMLElement).tagName;
        if (subTag === 'UL' || subTag === 'OL') {
          nestedLists.push({ el: liChild as HTMLElement, ordered: subTag === 'OL' });
          continue;
        }
        if (subTag === 'P' || subTag === 'DIV') {
          inlineText += serializeInlineContainer(liChild as HTMLElement);
          continue;
        }
      }
      if (
        liChild === child.lastChild &&
        liChild.nodeType === Node.ELEMENT_NODE &&
        (liChild as HTMLElement).tagName === 'BR'
      ) {
        continue;
      }
      inlineText += serializeInline(liChild);
    }

    const prefix = ordered ? `${index++}. ` : '- ';
    out.push(`${indent}${prefix}${inlineText.replace(/\n+$/g, '')}`);

    for (const nested of nestedLists) {
      serializeList(nested.el, indentLevel + 1, nested.ordered, out);
    }
  }
}

function serializeTaskItem(el: HTMLElement): string {
  const indentRaw = Number(el.getAttribute('data-indent') ?? '0');
  const indent = '  '.repeat(
    Number.isFinite(indentRaw) ? Math.max(0, Math.min(3, indentRaw)) : 0,
  );
  const checkbox = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
  const checked = checkbox ? checkbox.checked : el.getAttribute('data-checked') === 'true';

  const textSpan = el.querySelector('.task-text') as HTMLElement | null;
  let text = '';
  if (textSpan) {
    text = serializeInlineContainer(textSpan);
  } else {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE && (child as HTMLElement).tagName === 'INPUT') {
        continue;
      }
      text += serializeInline(child);
    }
    text = text.replace(/\n+$/g, '');
  }

  return `${indent}- [${checked ? 'x' : ' '}] ${text}`;
}

function hasBlockChildren(el: HTMLElement): boolean {
  return Array.from(el.children).some((child) =>
    ['P', 'DIV', 'H1', 'H2', 'H3', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'HR'].includes(child.tagName),
  );
}

function serializeBlockChildren(container: HTMLElement, out: string[]): void {
  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const txt = cleanText(node.textContent ?? '');
      if (txt) {
        out.push(...txt.split('\n'));
      }
      continue;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    const tag = el.tagName;

    if (tag === 'BR') {
      out.push('');
      continue;
    }
    if (tag === 'H1') {
      out.push(`# ${serializeInlineContainer(el)}`);
      continue;
    }
    if (tag === 'H2') {
      out.push(`## ${serializeInlineContainer(el)}`);
      continue;
    }
    if (tag === 'H3') {
      out.push(`### ${serializeInlineContainer(el)}`);
      continue;
    }
    if (tag === 'HR') {
      out.push('---');
      continue;
    }
    if (tag === 'PRE') {
      const codeEl = el.querySelector('code');
      const raw = cleanText((codeEl ?? el).textContent ?? '').replace(/\n+$/g, '');
      out.push(`\`\`\`\n${raw}\n\`\`\``);
      continue;
    }
    if (tag === 'BLOCKQUOTE') {
      if (hasBlockChildren(el)) {
        const innerLines: string[] = [];
        serializeBlockChildren(el, innerLines);
        for (const line of innerLines) {
          out.push(line ? `> ${line}` : '> ');
        }
      } else {
        const raw = serializeInline(el).replace(/\n+$/g, '');
        const quoteLines = raw ? raw.split('\n') : [''];
        for (const line of quoteLines) {
          out.push(line ? `> ${line}` : '> ');
        }
      }
      continue;
    }
    if (tag === 'DIV' && el.getAttribute('data-type') === 'task-item') {
      out.push(serializeTaskItem(el));
      continue;
    }
    if (tag === 'UL' || tag === 'OL') {
      serializeList(el, 0, tag === 'OL', out);
      continue;
    }
    if (tag === 'DIV' && hasBlockChildren(el)) {
      serializeBlockChildren(el, out);
      continue;
    }
    if (tag === 'P' || tag === 'DIV') {
      const line = serializeInlineContainer(el);
      out.push(line);
      continue;
    }

    const fallback = serializeInlineContainer(el);
    if (fallback) out.push(fallback);
  }
}

export function htmlToMarkdown(root: HTMLElement): string {
  const lines: string[] = [];
  serializeBlockChildren(root, lines);

  if (lines.length === 0 || lines.every((l) => l === '')) {
    return '';
  }

  return lines.join('\n');
}

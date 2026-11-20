import { Fragment, type ReactNode } from 'react';

export interface MarkdownPreviewProps {
  content: string;
  onToggleCheckbox: (lineIndex: number) => void;
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*)/g;

function renderInline(text: string): ReactNode {
  if (!text) return null;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded border border-[#232B3B] bg-[#0D111A] px-1 py-0.5 font-mono text-[11px] text-[#FFC20D]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-[#DCE4EC]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      parts.push(
        <del key={key++} className="text-[#8B9BB0] line-through">
          {token.slice(2, -2)}
        </del>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic text-[#DCE4EC]/90">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }

  return parts;
}

export function MarkdownPreview({ content, onToggleCheckbox }: MarkdownPreviewProps) {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return (
      <p className="text-xs italic text-[#8B9BB0]/60">
        Nota vacía. Cambia a Editar para escribir en Markdown.
      </p>
    );
  }

  const lines = normalized.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Bloque de código fenced
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      const startIdx = i;
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={`code-${startIdx}`}
          className="my-2 overflow-x-auto rounded-lg border border-[#232B3B] bg-[#0D111A] p-3 font-mono text-[11px] leading-relaxed text-[#DCE4EC]"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Encabezados
    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const body = headingMatch[2];
      if (level === 1) {
        blocks.push(
          <h1
            key={`h1-${i}`}
            className="mb-2 mt-2 border-b border-[#232B3B] pb-1 text-base font-bold text-[#DCE4EC] first:mt-0"
          >
            {renderInline(body)}
          </h1>,
        );
      } else if (level === 2) {
        blocks.push(
          <h2
            key={`h2-${i}`}
            className="mb-1.5 mt-3 text-sm font-semibold text-[#DCE4EC] first:mt-0"
          >
            {renderInline(body)}
          </h2>,
        );
      } else {
        blocks.push(
          <h3
            key={`h3-${i}`}
            className="mb-1 mt-2.5 text-xs font-semibold uppercase tracking-wide text-[#8B9BB0] first:mt-0"
          >
            {renderInline(body)}
          </h3>,
        );
      }
      i++;
      continue;
    }

    // Regla horizontal
    if (/^\s*(\*\s*\*\s*\*|-{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${i}`} className="my-3 border-[#232B3B]" />);
      i++;
      continue;
    }

    // Cita
    const quoteMatch = /^>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      blocks.push(
        <blockquote
          key={`q-${i}`}
          className="my-1 border-l-2 border-[#FFC20D]/50 pl-3 text-xs italic leading-relaxed text-[#8B9BB0]"
        >
          {renderInline(quoteMatch[1])}
        </blockquote>,
      );
      i++;
      continue;
    }

    // Checkbox interactivo
    const taskMatch = /^( *)[-*]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (taskMatch) {
      const lineIdx = i;
      const indentLevel = Math.min(3, Math.floor(taskMatch[1].length / 2));
      const checked = taskMatch[2].toLowerCase() === 'x';
      const label = taskMatch[3];
      blocks.push(
        <label
          key={`task-${lineIdx}`}
          style={{ paddingLeft: indentLevel * 16 }}
          className="my-1 flex cursor-pointer items-start gap-2 text-xs leading-relaxed"
        >
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onToggleCheckbox(lineIdx)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer appearance-none rounded border border-[#313D53] bg-[#182030] transition-all checked:border-[#FFC20D] checked:bg-[#FFC20D] checked:bg-[url('data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%20fill=%27none%27%20stroke=%27%230D111A%27%20stroke-width=%272.5%27%20stroke-linecap=%27round%27%20stroke-linejoin=%27round%27%3E%3Cpath%20d=%27M3.5%208.5l3%203%206-7%27/%3E%3C/svg%3E')] checked:bg-center checked:bg-no-repeat checked:bg-[length:10px_10px] hover:border-[#8B9BB0]"
          />
          <span
            className={`min-w-0 flex-1 break-words ${
              checked ? 'text-[#8B9BB0] line-through' : 'text-[#DCE4EC]'
            }`}
          >
            {label ? renderInline(label) : <span className="text-[#8B9BB0]/50">Tarea</span>}
          </span>
        </label>,
      );
      i++;
      continue;
    }

    // Lista desordenada
    const ulMatch = /^( *)[-*]\s+(.*)$/.exec(line);
    if (ulMatch) {
      const indentLevel = Math.min(3, Math.floor(ulMatch[1].length / 2));
      blocks.push(
        <div
          key={`ul-${i}`}
          style={{ paddingLeft: indentLevel * 16 }}
          className="my-0.5 flex items-start gap-2 text-xs leading-relaxed text-[#DCE4EC]"
        >
          <span className="mt-[2px] shrink-0 text-[#FFC20D]">•</span>
          <span className="min-w-0 flex-1 break-words">{renderInline(ulMatch[2])}</span>
        </div>,
      );
      i++;
      continue;
    }

    // Lista ordenada
    const olMatch = /^( *)(\d+\.)\s+(.*)$/.exec(line);
    if (olMatch) {
      const indentLevel = Math.min(3, Math.floor(olMatch[1].length / 2));
      blocks.push(
        <div
          key={`ol-${i}`}
          style={{ paddingLeft: indentLevel * 16 }}
          className="my-0.5 flex items-start gap-1.5 text-xs leading-relaxed text-[#DCE4EC]"
        >
          <span className="shrink-0 font-mono text-[11px] text-[#8B9BB0]">{olMatch[2]}</span>
          <span className="min-w-0 flex-1 break-words">{renderInline(olMatch[3])}</span>
        </div>,
      );
      i++;
      continue;
    }

    // Línea vacía
    if (!line.trim()) {
      blocks.push(<div key={`sp-${i}`} className="h-2" />);
      i++;
      continue;
    }

    // Párrafo normal
    blocks.push(
      <p key={`p-${i}`} className="my-1 text-xs leading-relaxed text-[#DCE4EC] break-words">
        {renderInline(line)}
      </p>,
    );
    i++;
  }

  return <div className="space-y-0.5">{blocks}</div>;
}

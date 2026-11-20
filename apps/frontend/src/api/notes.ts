import type {
  NoteFileDto,
  NoteContentDto,
  CreateNoteDto,
  UpdateNoteDto,
  DailyNoteDto,
} from '@widget-master/shared';
import { request } from './request';

const BASE = import.meta.env.PROD
  ? 'http://localhost:3001/api/v1/notes'
  : '/api/v1/notes';

/**
 * Lista todos los archivos de notas (.md / .txt) almacenados localmente.
 */
export async function fetchNotes(q?: string): Promise<NoteFileDto[]> {
  const trimmed = q?.trim();
  const query = trimmed ? `?q=${encodeURIComponent(trimmed)}` : '';
  return request<NoteFileDto[]>(`${BASE}${query}`);
}

/**
 * Obtiene o crea la nota diaria para `date` (`YYYY-MM-DD`).
 */
export async function getOrCreateDailyNote(date: string): Promise<NoteContentDto> {
  return request<NoteContentDto>(`${BASE}/daily`, {
    method: 'POST',
    body: JSON.stringify({ date } satisfies DailyNoteDto),
  });
}

/**
 * Obtiene la nota del día y agrega una línea en formato lista al final sin renombrarla.
 */
export async function appendToDailyNote(date: string, line: string): Promise<NoteContentDto> {
  const trimmed = line.trim();
  const note = await getOrCreateDailyNote(date);
  if (!trimmed) return note;
  const base = note.content.replace(/\r\n/g, '\n').trimEnd();
  const nextContent = base ? `${base}\n- ${trimmed}\n` : `- ${trimmed}\n`;
  return updateNote(note.filename, { content: nextContent });
}

/**
 * Obtiene el contenido completo de una nota específica según su nombre de archivo o ID.
 */
export async function fetchNoteContent(filename: string): Promise<NoteContentDto> {
  return request<NoteContentDto>(`${BASE}/${encodeURIComponent(filename)}`);
}

/**
 * Crea una nueva nota en el sistema de archivos local.
 */
export async function createNote(dto: CreateNoteDto): Promise<NoteContentDto> {
  return request<NoteContentDto>(BASE, {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

/**
 * Actualiza el título o contenido de una nota existente.
 */
export async function updateNote(
  filename: string,
  dto: UpdateNoteDto,
): Promise<NoteContentDto> {
  return request<NoteContentDto>(`${BASE}/${encodeURIComponent(filename)}`, {
    method: 'PATCH',
    body: JSON.stringify(dto),
  });
}

/**
 * Elimina una nota del sistema de archivos local.
 */
export async function deleteNote(filename: string): Promise<void> {
  return request<void>(`${BASE}/${encodeURIComponent(filename)}`, {
    method: 'DELETE',
  });
}

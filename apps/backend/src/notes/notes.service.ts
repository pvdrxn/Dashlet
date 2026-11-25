import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService, LOCAL_USER_ID } from '../prisma/prisma.service';
import {
  NoteFileDto,
  NoteContentDto,
  CreateNoteDto,
  UpdateNoteDto,
  DailyNoteDto,
  isIsoDate,
} from '@widget-master/shared';

export function resolveNotesDir(): string {
  if (process.env.NOTES_DIR) {
    fs.mkdirSync(process.env.NOTES_DIR, { recursive: true });
    return process.env.NOTES_DIR;
  }

  if (process.env.APPDATA) {
    const candidate = path.join(process.env.APPDATA, 'dashlet-desktop', 'notes');
    try {
      fs.mkdirSync(candidate, { recursive: true });
      // Probar si realmente se puede escribir en el directorio
      const testFile = path.join(candidate, `.probe-${Date.now()}`);
      fs.writeFileSync(testFile, '', 'utf8');
      fs.unlinkSync(testFile);
      return candidate;
    } catch {
      // Fallback a entorno de desarrollo local si no hay permisos sobre APPDATA
    }
  }

  const fallback = path.join(process.cwd(), 'dashlet-desktop', 'notes');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

@Injectable()
export class NotesService {
  private readonly notesDir: string;

  constructor(private readonly prisma: PrismaService) {
    this.notesDir = resolveNotesDir();
  }

  private resolveSafePath(filename: string): string {
    const clean = path.basename(filename.trim());
    if (!clean || clean === '.' || clean === '..') {
      throw new BadRequestException('Invalid filename');
    }
    const resolved = path.resolve(this.notesDir, clean);
    if (!resolved.startsWith(this.notesDir)) {
      throw new BadRequestException('Invalid file path');
    }
    return resolved;
  }

  private isNoteFile(name: string): boolean {
    const ext = path.extname(name).toLowerCase();
    return ext === '.md' || ext === '.txt';
  }

  private extractTitle(filename: string, content?: string): string {
    if (content) {
      const match = content.match(/^#\s+(.+)$/m);
      if (match && match[1].trim()) {
        return match[1].trim();
      }
    }
    return path.basename(filename, path.extname(filename));
  }

  listNotes(query?: string): NoteFileDto[] {
    const normalizedQuery = query?.trim().toLowerCase() ?? '';
    const entries = fs.readdirSync(this.notesDir, { withFileTypes: true });
    const notes: NoteFileDto[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !this.isNoteFile(entry.name)) continue;

      const filePath = path.join(this.notesDir, entry.name);
      try {
        const stats = fs.statSync(filePath);
        let sampleContent = '';
        let fullContent: string | null = null;

        if (normalizedQuery) {
          fullContent = fs.readFileSync(filePath, 'utf8');
          sampleContent = fullContent;
        } else {
          let fd: number | undefined;
          try {
            // Leer los primeros 512 bytes para extraer título si existe #
            fd = fs.openSync(filePath, 'r');
            const buffer = Buffer.alloc(512);
            const bytesRead = fs.readSync(fd, buffer, 0, 512, 0);
            sampleContent = buffer.toString('utf8', 0, bytesRead);
          } catch {
            // Fallback a nombre de archivo
          } finally {
            if (fd !== undefined) {
              try {
                fs.closeSync(fd);
              } catch {
                // ignore
              }
            }
          }
        }

        const title = this.extractTitle(entry.name, sampleContent);
        if (normalizedQuery) {
          const matchesTitle = title.toLowerCase().includes(normalizedQuery);
          const matchesBody = (fullContent ?? '').toLowerCase().includes(normalizedQuery);
          if (!matchesTitle && !matchesBody) continue;
        }

        notes.push({
          id: entry.name,
          filename: entry.name,
          title,
          updatedAt: stats.mtime.toISOString(),
          size: stats.size,
        });
      } catch {
        // Ignorar archivo si hay error de lectura
      }
    }

    return notes.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  }

  getNote(filename: string): NoteContentDto {
    const filePath = this.resolveSafePath(filename);
    if (!fs.existsSync(filePath)) {
      throw new NotFoundException(`Note "${filename}" not found`);
    }

    const content = fs.readFileSync(filePath, 'utf8');
    const stats = fs.statSync(filePath);

    return {
      id: path.basename(filePath),
      filename: path.basename(filePath),
      content,
      updatedAt: stats.mtime.toISOString(),
    };
  }

  getOrCreateDailyNote(dto: DailyNoteDto): NoteContentDto {
    const date = typeof dto?.date === 'string' ? dto.date.trim() : '';
    if (!isIsoDate(date)) {
      throw new BadRequestException('Invalid date, expected YYYY-MM-DD');
    }

    const filename = `${date}.md`;
    const filePath = this.resolveSafePath(filename);

    if (!fs.existsSync(filePath)) {
      try {
        fs.writeFileSync(filePath, '', { encoding: 'utf8', flag: 'wx' });
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
          throw err;
        }
      }
    }

    let content = fs.readFileSync(filePath, 'utf8');

    // Si la nota diaria solo contiene la plantilla antigua predeterminada, limpiarla a hoja en blanco
    const legacyTemplate = [
      `# ${date}`,
      '',
      '## Foco del día',
      '- [ ] ',
      '',
      '## Notas',
      '',
      '## Cierre',
      '',
    ].join('\n');

    if (content.trim() === legacyTemplate.trim()) {
      content = '';
      fs.writeFileSync(filePath, '', 'utf8');
    }

    const stats = fs.statSync(filePath);

    return {
      id: filename,
      filename,
      content,
      updatedAt: stats.mtime.toISOString(),
    };
  }

  createNote(dto: CreateNoteDto): NoteContentDto {
    const rawTitle = (dto.title || 'Nueva nota').trim();
    let sanitizedBase = rawTitle.replace(/[/\\?%*:|"<>]/g, '-').slice(0, 60).trim();
    if (!sanitizedBase) sanitizedBase = 'Nueva nota';

    let targetFilename = `${sanitizedBase}.md`;
    let targetPath = path.join(this.notesDir, targetFilename);
    let counter = 1;

    while (fs.existsSync(targetPath)) {
      targetFilename = `${sanitizedBase}-${counter}.md`;
      targetPath = path.join(this.notesDir, targetFilename);
      counter++;
    }

    const content = dto.content !== undefined ? dto.content : '';
    fs.writeFileSync(targetPath, content, 'utf8');

    const stats = fs.statSync(targetPath);
    return {
      id: targetFilename,
      filename: targetFilename,
      content,
      updatedAt: stats.mtime.toISOString(),
    };
  }

  updateNote(filename: string, dto: UpdateNoteDto): NoteContentDto {
    const currentPath = this.resolveSafePath(filename);
    if (!fs.existsSync(currentPath)) {
      throw new NotFoundException(`Note "${filename}" not found`);
    }

    let finalPath = currentPath;
    let finalFilename = path.basename(currentPath);

    // Renombrar si el título cambió y es diferente
    if (dto.title && dto.title.trim()) {
      const ext = path.extname(finalFilename) || '.md';
      const cleanTitle = dto.title.trim().replace(/[/\\?%*:|"<>]/g, '-').slice(0, 60).trim();
      const candidateName = `${cleanTitle}${ext}`;

      if (candidateName !== finalFilename) {
        const candidatePath = path.join(this.notesDir, candidateName);
        if (fs.existsSync(candidatePath)) {
          throw new ConflictException(`A note named "${candidateName}" already exists`);
        }
        fs.renameSync(currentPath, candidatePath);
        finalPath = candidatePath;
        finalFilename = candidateName;
      }
    }

    if (dto.content !== undefined) {
      fs.writeFileSync(finalPath, dto.content, 'utf8');
    }

    const content = fs.readFileSync(finalPath, 'utf8');
    const stats = fs.statSync(finalPath);

    return {
      id: finalFilename,
      filename: finalFilename,
      content,
      updatedAt: stats.mtime.toISOString(),
    };
  }

  restoreNoteFile(filename: string, content: string): { filename: string } {
    const clean = path.basename(filename.trim());
    if (!clean || clean === '.' || clean === '..') {
      throw new BadRequestException('Invalid filename');
    }

    const ext = path.extname(clean) || '.md';
    const base = path.basename(clean, ext);

    let targetFilename = clean;
    let targetPath = path.join(this.notesDir, targetFilename);

    if (fs.existsSync(targetPath)) {
      targetFilename = `${base} (restaurada)${ext}`;
      targetPath = path.join(this.notesDir, targetFilename);
    }

    let counter = 1;
    while (fs.existsSync(targetPath)) {
      targetFilename = `${base} (restaurada ${counter})${ext}`;
      targetPath = path.join(this.notesDir, targetFilename);
      counter++;
    }

    fs.writeFileSync(targetPath, content, 'utf8');
    return { filename: targetFilename };
  }

  async deleteNote(filename: string): Promise<void> {
    const filePath = this.resolveSafePath(filename);
    if (!fs.existsSync(filePath)) {
      throw new NotFoundException(`Note "${filename}" not found`);
    }

    const content = fs.readFileSync(filePath, 'utf8');
    const stats = fs.statSync(filePath);
    const title = this.extractTitle(filename, content);

    // Subtitle con los primeros ~90 caracteres de texto plano
    const plainText = content
      .replace(/^#+\s+/gm, '') // quitar markdown headers
      .replace(/[\r\n]+/g, ' ') // aplanar saltos de linea
      .trim();
    const subtitle = plainText ? plainText.slice(0, 90) : null;

    const payload = JSON.stringify({
      filename: path.basename(filePath),
      title,
      content,
      originalUpdatedAt: stats.mtime.toISOString(),
    });

    await this.prisma.trashItem.create({
      data: {
        userId: LOCAL_USER_ID,
        type: 'note',
        title,
        subtitle,
        payload,
      },
    });

    fs.unlinkSync(filePath);
  }
}

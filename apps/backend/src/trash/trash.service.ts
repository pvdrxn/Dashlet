import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService, LOCAL_USER_ID } from '../prisma/prisma.service';
import { NotesService } from '../notes/notes.service';
import {
  TrashItemType,
  TrashItemDto,
  CreateTrashItemDto,
  RestoreTrashResultDto,
} from '@widget-master/shared';

const TRASH_RETENTION_DAYS = 30;
const VALID_TRASH_TYPES: TrashItemType[] = [
  'todo_task',
  'todo_tab',
  'pomodoro_tab',
  'note',
  'habit',
];

@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notesService: NotesService,
  ) {}

  private parsePayload(payloadStr: string): Record<string, unknown> {
    try {
      const parsed = JSON.parse(payloadStr);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
      return {};
    } catch {
      return {};
    }
  }

  private toDto(item: {
    id: string;
    userId: string;
    type: string;
    title: string;
    subtitle: string | null;
    payload: string;
    deletedAt: Date;
  }): TrashItemDto {
    return {
      id: item.id,
      type: item.type as TrashItemType,
      title: item.title,
      subtitle: item.subtitle,
      payload: this.parsePayload(item.payload),
      deletedAt: item.deletedAt.toISOString(),
    };
  }

  async list(userId: string = LOCAL_USER_ID): Promise<TrashItemDto[]> {
    // 1. Auto-purga de registros con más de 30 días
    const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await this.prisma.trashItem.deleteMany({
      where: {
        userId,
        deletedAt: { lt: cutoff },
      },
    });

    // 2. Obtener items ordenados por deletedAt DESC
    const items = await this.prisma.trashItem.findMany({
      where: { userId },
      orderBy: { deletedAt: 'desc' },
    });

    return items.map((i) => this.toDto(i));
  }

  async create(
    dto: CreateTrashItemDto,
    userId: string = LOCAL_USER_ID,
  ): Promise<TrashItemDto> {
    if (!VALID_TRASH_TYPES.includes(dto.type)) {
      throw new BadRequestException(
        `Invalid trash type "${dto.type}". Expected one of: ${VALID_TRASH_TYPES.join(', ')}`,
      );
    }

    const title = (dto.title || '').trim();
    if (!title) {
      throw new BadRequestException('Title is required');
    }

    const payload = JSON.stringify(dto.payload || {});
    const item = await this.prisma.trashItem.create({
      data: {
        userId,
        type: dto.type,
        title,
        subtitle: dto.subtitle ?? null,
        payload,
      },
    });

    return this.toDto(item);
  }

  async createBatch(
    items: CreateTrashItemDto[],
    userId: string = LOCAL_USER_ID,
  ): Promise<TrashItemDto[]> {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Items must be an array');
    }

    const results: TrashItemDto[] = [];
    for (const dto of items) {
      results.push(await this.create(dto, userId));
    }
    return results;
  }

  async restore(id: string, userId: string = LOCAL_USER_ID): Promise<RestoreTrashResultDto> {
    const trash = await this.prisma.trashItem.findUnique({ where: { id } });
    if (!trash || trash.userId !== userId) {
      throw new NotFoundException(`Trash item "${id}" not found`);
    }

    const type = trash.type as TrashItemType;
    const payload = this.parsePayload(trash.payload);

    if (type === 'todo_task') {
      const widgetId = typeof payload.widgetId === 'string' ? payload.widgetId : undefined;
      const targetWidget = await this.findActiveWidget(userId, 'todo-list', widgetId);

      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(targetWidget.config);
      } catch {
        config = {};
      }

      const itemToRestore = (payload.item && typeof payload.item === 'object'
        ? { ...(payload.item as Record<string, unknown>) }
        : { id: `task-${Date.now()}`, text: trash.title, completed: false }) as Record<string, unknown>;

      // Si el widget usa tabs
      if (Array.isArray(config.tabs) && config.tabs.length > 0) {
        const tabs = config.tabs as Record<string, unknown>[];
        const payloadTabId = typeof payload.tabId === 'string' ? payload.tabId : undefined;
        let targetTab = tabs.find((t) => t && t.id === payloadTabId);

        if (!targetTab) {
          const activeTabId = typeof config.activeTabId === 'string' ? config.activeTabId : undefined;
          targetTab = tabs.find((t) => t && t.id === activeTabId) || tabs[0];
        }

        if (!Array.isArray(targetTab.items)) {
          targetTab.items = [];
        }

        const items = targetTab.items as Record<string, unknown>[];
        // Evitar colisión de id de tarea
        if (items.some((it) => it && it.id === itemToRestore.id)) {
          itemToRestore.id = `${itemToRestore.id || 'task'}-${Date.now()}`;
        }
        items.push(itemToRestore);

        // Si la tab restaurada es la activa, sincronizar config.items
        if (targetTab.id === config.activeTabId) {
          config.items = items;
        }
      } else {
        // Formato legado de config.items directo
        if (!Array.isArray(config.items)) {
          config.items = [];
        }
        const items = config.items as Record<string, unknown>[];
        if (items.some((it) => it && it.id === itemToRestore.id)) {
          itemToRestore.id = `${itemToRestore.id || 'task'}-${Date.now()}`;
        }
        items.push(itemToRestore);
      }

      await this.prisma.widget.update({
        where: { id: targetWidget.id },
        data: { config: JSON.stringify(config) },
      });

      await this.prisma.trashItem.delete({ where: { id } });
      return { id, type, widgetId: targetWidget.id };
    }

    if (type === 'todo_tab') {
      const widgetId = typeof payload.widgetId === 'string' ? payload.widgetId : undefined;
      const targetWidget = await this.findActiveWidget(userId, 'todo-list', widgetId);

      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(targetWidget.config);
      } catch {
        config = {};
      }

      if (!Array.isArray(config.tabs)) {
        config.tabs = [];
        if (Array.isArray(config.items) && config.items.length > 0) {
          (config.tabs as Record<string, unknown>[]).push({
            id: 'tab-default',
            name: typeof config.title === 'string' && config.title ? config.title : 'General',
            items: config.items,
          });
        }
      }

      const tabs = config.tabs as Record<string, unknown>[];
      const tabToRestore = (payload.tab && typeof payload.tab === 'object'
        ? { ...(payload.tab as Record<string, unknown>) }
        : {
            id: `tab-${Date.now()}`,
            name: trash.title,
            items: [],
          }) as Record<string, unknown>;

      let finalTabId = typeof tabToRestore.id === 'string' && tabToRestore.id ? tabToRestore.id : `tab-${Date.now()}`;
      if (tabs.some((t) => t && t.id === finalTabId)) {
        finalTabId = `${finalTabId}-restored-${Date.now()}`;
      }
      tabToRestore.id = finalTabId;

      tabs.push(tabToRestore);

      // Si no había pestaña activa, hacerla activa
      if (!config.activeTabId) {
        config.activeTabId = finalTabId;
        config.items = tabToRestore.items;
      }

      await this.prisma.widget.update({
        where: { id: targetWidget.id },
        data: { config: JSON.stringify(config) },
      });

      await this.prisma.trashItem.delete({ where: { id } });
      return { id, type, widgetId: targetWidget.id };
    }

    if (type === 'pomodoro_tab') {
      const widgetId = typeof payload.widgetId === 'string' ? payload.widgetId : undefined;
      const targetWidget = await this.findActiveWidget(userId, 'pomodoro', widgetId);

      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(targetWidget.config);
      } catch {
        config = {};
      }

      if (!Array.isArray(config.tabs)) {
        config.tabs = [];
        // Si había una configuración única preexistente sin tabs
        if (config.workMinutes || config.cycleCount || config.history) {
          (config.tabs as Record<string, unknown>[]).push({
            id: 'timer-default',
            name: 'Principal',
            workMinutes: config.workMinutes ?? 25,
            restMinutes: config.restMinutes ?? 5,
            longRestMinutes: config.longRestMinutes ?? 15,
            cycleCount: config.cycleCount ?? 0,
            technique: config.technique ?? 'pomodoro',
            state: 'idle',
            elapsedSeconds: 0,
            history: config.history ?? [],
            sessions: config.sessions ?? [],
          });
        }
      }

      const tabs = config.tabs as Record<string, unknown>[];
      const tabToRestore = (payload.tab && typeof payload.tab === 'object'
        ? { ...(payload.tab as Record<string, unknown>) }
        : {
            id: `timer-${Date.now()}`,
            name: trash.title,
            workMinutes: 25,
            restMinutes: 5,
            longRestMinutes: 15,
            cycleCount: 0,
          }) as Record<string, unknown>;

      let finalTabId = typeof tabToRestore.id === 'string' && tabToRestore.id ? tabToRestore.id : `timer-${Date.now()}`;
      if (tabs.some((t) => t && t.id === finalTabId)) {
        finalTabId = `${finalTabId}-restored-${Date.now()}`;
      }
      tabToRestore.id = finalTabId;
      // Forzar estado 'idle' al restaurar para evitar timer fantasma corriendo
      tabToRestore.state = 'idle';

      tabs.push(tabToRestore);

      if (!config.activeTabId) {
        config.activeTabId = finalTabId;
      }

      await this.prisma.widget.update({
        where: { id: targetWidget.id },
        data: { config: JSON.stringify(config) },
      });

      await this.prisma.trashItem.delete({ where: { id } });
      return { id, type, widgetId: targetWidget.id };
    }

    if (type === 'note') {
      const filename = typeof payload.filename === 'string' && payload.filename ? payload.filename : `${trash.title}.md`;
      const content = typeof payload.content === 'string' ? payload.content : '';

      const restored = this.notesService.restoreNoteFile(filename, content);
      await this.prisma.trashItem.delete({ where: { id } });
      return { id, type, filename: restored.filename };
    }

    if (type === 'habit') {
      const widgetId = typeof payload.widgetId === 'string' ? payload.widgetId : undefined;
      const targetWidget = await this.findActiveWidget(userId, 'habit-tracker', widgetId);

      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(targetWidget.config);
      } catch {
        config = {};
      }

      if (!Array.isArray(config.habits)) {
        config.habits = [];
      }

      const habits = config.habits as Record<string, unknown>[];
      const habitToRestore = (payload.habit && typeof payload.habit === 'object'
        ? { ...(payload.habit as Record<string, unknown>) }
        : {
            id: `habit-${Date.now()}`,
            name: trash.title,
            completedDates: [],
          }) as Record<string, unknown>;

      let finalHabitId =
        typeof habitToRestore.id === 'string' && habitToRestore.id
          ? habitToRestore.id
          : `habit-${Date.now()}`;
      if (habits.some((h) => h && h.id === finalHabitId)) {
        finalHabitId = `${finalHabitId}-restored-${Date.now()}`;
      }
      habitToRestore.id = finalHabitId;

      habits.push(habitToRestore);

      await this.prisma.widget.update({
        where: { id: targetWidget.id },
        data: { config: JSON.stringify(config) },
      });

      await this.prisma.trashItem.delete({ where: { id } });
      return { id, type, widgetId: targetWidget.id };
    }

    throw new BadRequestException(`Unsupported trash item type: ${type}`);
  }

  async remove(id: string, userId: string = LOCAL_USER_ID): Promise<void> {
    const trash = await this.prisma.trashItem.findUnique({ where: { id } });
    if (!trash || trash.userId !== userId) {
      throw new NotFoundException(`Trash item "${id}" not found`);
    }

    await this.prisma.trashItem.delete({ where: { id } });
  }

  async clearAll(userId: string = LOCAL_USER_ID): Promise<{ count: number }> {
    const res = await this.prisma.trashItem.deleteMany({ where: { userId } });
    return { count: res.count };
  }

  private async findActiveWidget(
    userId: string,
    type: string,
    widgetId?: string,
  ): Promise<{ id: string; config: string }> {
    if (widgetId) {
      const found = await this.prisma.widget.findFirst({
        where: { id: widgetId, userId, deletedAt: null },
      });
      if (found) return found;
    }

    const fallback = await this.prisma.widget.findFirst({
      where: { userId, type, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
    });

    if (!fallback) {
      throw new NotFoundException(
        `No active "${type}" widget found to restore the item into`,
      );
    }

    return fallback;
  }
}

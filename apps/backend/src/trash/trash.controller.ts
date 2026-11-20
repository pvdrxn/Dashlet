import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { TrashService } from './trash.service';
import {
  TrashItemDto,
  CreateTrashItemDto,
  RestoreTrashResultDto,
} from '@widget-master/shared';
import { LOCAL_USER_ID } from '../prisma/prisma.service';

@Controller('trash')
export class TrashController {
  constructor(private readonly trashService: TrashService) {}

  @Get()
  list(): Promise<TrashItemDto[]> {
    return this.trashService.list(LOCAL_USER_ID);
  }

  @Post()
  create(@Body() dto: CreateTrashItemDto): Promise<TrashItemDto> {
    return this.trashService.create(dto, LOCAL_USER_ID);
  }

  @Post('batch')
  createBatch(@Body() body: { items: CreateTrashItemDto[] } | CreateTrashItemDto[]): Promise<TrashItemDto[]> {
    const items = Array.isArray(body) ? body : body?.items || [];
    return this.trashService.createBatch(items, LOCAL_USER_ID);
  }

  @Post(':id/restore')
  restore(@Param('id') id: string): Promise<RestoreTrashResultDto> {
    return this.trashService.restore(id, LOCAL_USER_ID);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id') id: string): Promise<void> {
    return this.trashService.remove(id, LOCAL_USER_ID);
  }

  @Delete()
  clearAll(): Promise<{ count: number }> {
    return this.trashService.clearAll(LOCAL_USER_ID);
  }
}

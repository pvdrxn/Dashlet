import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { NotesService } from './notes.service';
import {
  NoteFileDto,
  NoteContentDto,
  CreateNoteDto,
  UpdateNoteDto,
  DailyNoteDto,
} from '@widget-master/shared';

@Controller('notes')
export class NotesController {
  constructor(private readonly notesService: NotesService) {}

  @Get()
  listNotes(@Query('q') q?: string): NoteFileDto[] {
    return this.notesService.listNotes(q);
  }

  @Get(':filename')
  getNote(@Param('filename') filename: string): NoteContentDto {
    return this.notesService.getNote(filename);
  }

  @Post('daily')
  getOrCreateDailyNote(@Body() dto: DailyNoteDto): NoteContentDto {
    return this.notesService.getOrCreateDailyNote(dto);
  }

  @Post()
  createNote(@Body() dto: CreateNoteDto): NoteContentDto {
    return this.notesService.createNote(dto);
  }

  @Patch(':filename')
  updateNote(
    @Param('filename') filename: string,
    @Body() dto: UpdateNoteDto,
  ): NoteContentDto {
    return this.notesService.updateNote(filename, dto);
  }

  @Delete(':filename')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteNote(@Param('filename') filename: string): Promise<void> {
    await this.notesService.deleteNote(filename);
  }
}

import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module';
import { WidgetsModule } from './widgets/widgets.module';
import { TabsModule } from './tabs/tabs.module';
import { CalendarModule } from './calendar/calendar.module';
import { TablesModule } from './tables/tables.module';
import { StatsModule } from './stats/stats.module';
import { NotesModule } from './notes/notes.module';
import { TrashModule } from './trash/trash.module';

@Module({
  imports: [
    PrismaModule,
    WidgetsModule,
    TabsModule,
    CalendarModule,
    TablesModule,
    StatsModule,
    NotesModule,
    TrashModule,
  ],
})
export class AppModule {}

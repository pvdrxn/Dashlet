/**
 * Ranura (slot) del dashboard, en unidades de celda y no de pixeles.
 *
 * `x` es la columna dentro del bloque (0..BLOCK_COLS-1) e `y` es la fila
 * absoluta del dashboard. El layout es una grilla de 2 columnas: cada bloque
 * de 2x2 son dos filas consecutivas de `y`.
 *
 * No hay ancho ni alto persistido: el tamaño lo impose la celda. Ver
 * `apps/frontend/src/widgets/grid-utils.ts`.
 */
/**
 * Posicion y tamano de un widget, en celdas de la grilla (no en pixeles).
 *
 * `x`/`y` son la celda donde arranca, y `w`/`h` cuantas celdas ocupa hacia
 * derecha y hacia abajo. GRID_COLS es el ancho de la grilla; ver
 * `apps/frontend/src/widgets/grid-utils.ts`.
 */
export interface Position {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TabDto {
  id: string;
  userId: string;
  name: string;
  order: number;
  widgetCount?: number;
  deletedAt: string | null;
}

export interface CreateTabDto {
  name?: string;
}

export interface UpdateTabDto {
  name?: string;
  order?: number;
}

export interface WidgetDto {
  id: string;
  userId: string;
  tabId: string | null;
  type: string;
  config: Record<string, unknown>;
  position: Position;
  zIndex: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWidgetDto {
  type: string;
  tabId?: string;
  config?: Record<string, unknown>;
  position?: Position;
}

export interface UpdateWidgetDto {
  config?: Record<string, unknown>;
  position?: Position;
  zIndex?: number;
  tabId?: string | null;
}

/* -------------------------------------------------------------------------- */
/* Calendario                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Un bloque del calendario: una tarea con hora dentro de un dia concreto.
 *
 * `date` es un string `YYYY-MM-DD` en hora LOCAL y no un `DateTime`. Es a
 * proposito: el dia es la unidad con la que el usuario piensa ("el martes 12"),
 * no un instante. Guardarlo como timestamp obliga a elegir zona horaria en cada
 * lectura y escritura, y en SQLite eso se traduce en el bug clasico del evento
 * que se corre un dia al cambiar el horario de verano. Un string nunca se corre.
 *
 * La hora va aparte y en MINUTOS desde la medianoche (`startMin`, 0..1439), no
 * como columna `time`: asi el dia completo es `date` a secas, sin la ambiguedad
 * de las 24:00, y el rango de la grilla de horas se calcula con una division.
 */
export interface CalendarEventDto {
  id: string;
  userId: string;
  /** `YYYY-MM-DD`, hora local. */
  date: string;
  /** Minutos desde la medianoche, 0..1439. */
  startMin: number;
  /** Duracion en minutos. */
  durationMin: number;
  title: string;
  /**
   * Etiqueta del bloque, o `null` si no tiene ninguna.
   *
   * UNA sola, no una lista: es la regla del producto. Por eso es una columna
   * nullable y no una tabla puente -- con una etiqueta por bloque, la union solo
   * agrega una indireccion y dos joins para guardar un id.
   *
   * Va como id y no anidada a proposito: la vista ya baja la lista completa de
   * etiquetas para la fila de filtro, asi que resolver nombre y color desde ahi
   * es una busqueda en un Map. Anidarla seria mandar el mismo dato dos veces por
   * la red.
   */
  tagId: string | null;
  /** Minutos antes del evento para recordatorio (0..1440), o `null` si desactivado. */
  reminderMinBefore?: number | null;
  /** ID opcional de tarea de `TodoListWidget` vinculada a este bloque. */
  linkedTodoId?: string | null;
  /** Nivel de importancia heredado de To-Do (1=baja, 2=media, 3=alta), o `null`. */
  urgency?: 1 | 2 | 3 | null;
  /** Si el bloque/evento fue completado. */
  completed: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCalendarEventDto {
  /** `YYYY-MM-DD`, hora local. */
  date: string;
  /** Minutos desde la medianoche, 0..1439. */
  startMin: number;
  /** Duracion en minutos. Si no viene, `DEFAULT_DURATION_MIN`. */
  durationMin?: number;
  title: string;
  /** Etiqueta a asignar. Si no viene, el bloque nace sin etiqueta. */
  tagId?: string | null;
  /** Minutos antes del evento para recordatorio (0..1440), o `null`. */
  reminderMinBefore?: number | null;
  /** ID opcional de tarea de `TodoListWidget` vinculada a este bloque. */
  linkedTodoId?: string | null;
  /** Nivel de importancia (1..3), o `null`. */
  urgency?: 1 | 2 | 3 | null;
  /** Estado completado inicial (por defecto false). */
  completed?: boolean;
}

export interface UpdateCalendarEventDto {
  date?: string;
  startMin?: number;
  durationMin?: number;
  title?: string;
  /**
   * Reemplaza la etiqueta del bloque, no la agrega. `null` la saca.
   *
   * Es lo que espera un editor: si cambias de etiqueta en la UI, la anterior
   * tiene que desaparecer. Un id que no exista se ignora en vez de romper el
   * guardado.
   */
  tagId?: string | null;
  reminderMinBefore?: number | null;
  linkedTodoId?: string | null;
  urgency?: 1 | 2 | 3 | null;
  completed?: boolean;
}

/** Duracion por defecto de un bloque: una hora. */
export const DEFAULT_DURATION_MIN = 60;

/** Presets de recordatorio en minutos antes del evento. */
export const REMINDER_PRESETS = [0, 5, 10, 15, 30, 60] as const;

export type ReminderPreset = (typeof REMINDER_PRESETS)[number];

/**
 * Ventana de dias alrededor de "hoy" que forman las pestañas de mes.
 *
 * Los meses son efimeros, no entidades: se derivan de la fecha actual en cada
 * arranque. El desfase pone el mes de hoy en el medio para que las flechas
 * sirvan hacia atras y hacia adelante sin tener que llegar al borde.
 */
export const MONTH_TABS_BEFORE = 6;
export const MONTH_TABS_AFTER = 6;

/* -------------------------------------------------------------------------- */
/* Etiquetas                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Una etiqueta: la crea el usuario, tiene vida propia y se puede renombrar o
 * borrar sin tocar los bloques que la usa.
 *
 * Por eso es entidad y no un `string[]` en el evento: renombrar tiene que ser
 * una operacion, y si el nombre viviera adentro de cada bloque habria que
 * reescribir todos.
 */
export interface TagDto {
  id: string;
  userId: string;
  /** Como la escribio el usuario: puede llevar mayusculas. */
  name: string;
  /** Uno de `TAG_COLORS`, o `null` cuando la paleta ya no tiene uno libre.
   *
   * Puede ser `null` y no un id raro: la paleta es chica a proposito, y cuando se
   * agota la etiqueta nueva se queda sin color en vez de repetir el de otra.
   */
  color: TagColorId | null;
  /** Cantidad de bloques que la usan. Viene del servidor, no se cuenta en el cliente. */
  eventCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTagDto {
  name: string;
  /** Si no viene, el servidor elige con `nextFreeTagColorId`. */
  color?: TagColorId;
}

export interface UpdateTagDto {
  name?: string;
  color?: TagColorId;
}

/**
 * Paleta de etiquetas -- DIEZ colores del arco frio.
 *
 * SOLO el arco frio. El sistema de la app ya ocupa la banda calida: `danger`
 * #d4605f (~0), `p3` #e2703f (~22) y `p2` #d9a441 (~40), donde p2 significa
 * "activo / corriendo / relevante". Si el ambar tambien fuera color de
 * etiqueta, una etiqueta pintada de ambar seria indistinguible de un bloque
 * activo, que es justo lo que el ambar ya dice en la hora ocupada y en el
 * contador del mes.
 *
 * Asi la regla es aprendible y no arbitraria: frio = categoria, calido = estado.
 *
 * Se ampliaron 4 colores más al arco original (blue, lime, teal, violet,
 * orchid, rose) para llegar a 10. Los nuevos son: cyan, indigo, slate y sky.
 * Todos pasaron contraste WCAG AA sobre #191919 y #121212 al momento de agregarse.
 *
 * `nextFreeTagColorId` devuelve siempre un color de los 10 (nunca `null`),
 * garantizando que ninguna categoría quede sin color o blanca por default.
 */
export const TAG_COLORS = [
  { id: 'blue', hex: '#4E8FD4' },
  { id: 'lime', hex: '#7FA83A' },
  { id: 'teal', hex: '#2E9E92' },
  { id: 'violet', hex: '#8E7BD6' },
  { id: 'orchid', hex: '#C268B8' },
  { id: 'rose', hex: '#D9698C' },
  { id: 'cyan', hex: '#06B7F5' },
  { id: 'indigo', hex: '#6366F1' },
  { id: 'slate', hex: '#64748B' },
  { id: 'sky', hex: '#0EA5E9' },
] as const;

export type TagColorId = (typeof TAG_COLORS)[number]['id'];

/** El hex de un color de la paleta, o `null` si la etiqueta no tiene color.
 *
 * `null` y vacio significan "sin color" y se ven neutrales. Un id que no esta en
 * la paleta --un dato viejo, como el `#4E8FD4` que era el default del schema-- cae
 * al primero: es un valor que ya estaba guardado y no hay forma de saber a cual
 * queria decir, asi que se le da el de la paleta y no se pierde el dato.
 */
export function tagColorHex(id: TagColorId | null | undefined): string | null {
  if (!id) return null;
  return TAG_COLORS.find((c) => c.id === id)?.hex ?? TAG_COLORS[0].hex;
}

export function isTagColorId(value: unknown): value is TagColorId {
  return TAG_COLORS.some((c) => c.id === value);
}

/** Devuelve el primer color de los 10 que NO este en el conjunto `used`.
 *
 * Siempre devuelve un `TagColorId` (nunca `null`), cumpliendo el requisito de
 * "bajo ninguna circunstancia una categoría será de color blanco default":
 * si los 10 colores ya los tienen otras categorias, devuelve el primero de la
 * paleta (duplicado permitido, pero al menos es un color real de la paleta).
 *
 * @param used Conjunto de IDs de colores ya asignados a otras categorias.
 * @returns Un color libre de la paleta de 10.
 */
export function nextFreeTagColorId(used: readonly TagColorId[] = []): TagColorId {
  const tomados = new Set(used);
  const libre = TAG_COLORS.find((c) => !tomados.has(c.id));
  if (libre) return libre.id;
  // Todos los 10 colores ya los tienen otras etiquetas.
  // Como las duplicaciones ahora están permitidas, devolvemos el primero
  // para cumplir el requisito de "nunca color blanco default".
  return TAG_COLORS[0].id;
}

/** Compatibilidad: alias de `nextFreeTagColorId` para código que use el nombre viejo. */
export function nextTagColorId(used: readonly TagColorId[] = []): TagColorId {
  return nextFreeTagColorId(used);
}

/**
 * Limpieza de una etiqueta escrita por el usuario: recorta, colapsa espacios
 * internos y corta al tope.
 *
 * Va en `shared` y no en el service porque las reglas tienen que ser las
 * mismas de los dos lados: si el frontendShown una cosa y el backend guarda
 * otra, el nombre "se corrige" solo despues de recargar.
 */
export function normalizeTagName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_NAME_LENGTH);
}

/**
 * Clave de comparacion, sin mayusculas.
 *
 * Es la columna `nameLower` y la que indexa el `@@unique`. SQLite no tiene
 * collation case-insensitive por defecto, asi que sin esto "Work" y "work"
 * coexistirian como dos etiquetas distintas.
 */
export function tagKey(name: string): string {
  return name.trim().toLowerCase();
}

export const MAX_TAG_NAME_LENGTH = 24;

export interface TodoListDto {
  id: string;
  userId: string;
  title: string;
  items: TodoItemDto[];
}

export interface TodoItemDto {
  id: string;
  listId: string;
  text: string;
  completed: boolean;
  order: number;
  urgency: 0 | 1 | 2 | 3;
}

export type WidgetType =
  | 'todo-list'
  | 'pomodoro'
  | 'notes'
  | 'calculator'
  | 'habit-tracker'
  | 'diary'
  | 'calendar';

export const WIDGET_TYPES: WidgetType[] = [
  'todo-list',
  'pomodoro',
  'notes',
  'calculator',
  'habit-tracker',
  'diary',
  'calendar',
];

/** `config` del widget `calendar`. */
export interface CalendarWidgetConfig {
  /** Vista por defecto dentro del widget. */
  viewMode?: 'day' | 'month';
  /** `YYYY-MM-DD`. */
  selectedDate?: string;
  collapsed?: boolean;
}

/**
 * Si el valor es una FECHA de solo dia en ISO: `AAAA-MM-DD`.
 *
 * Sin hora y sin zona a proposito. `AAAA-MM-DDTHH:mm:ssZ` es otra cosa --un
 * instante-- y meterlo en una columna de fechas mezcla dos preguntas: que dia es,
 * y a que hora. Aparte, un instante guardado como texto ordena mal contra otro
 * con la misma fecha en otra zona, y una fecha de solo dia ordena bien siempre.
 *
 * El formato es el que ordena por orden alfabetico, que es como se guarda, y el
 * que se puede comparar sin interpretarlo. Lo que se MUESTRA es otra cosa --ver
 * `formatDate` en la tabla--: guardar y mostrar no tienen por que ser lo mismo.
 *
 * El round-trip en UTC es lo que descarta las fechas que no existen: el parser de
 * ISO acepta `2026-02-30` y la convierte en el 2 de marzo, asi que sin comparar
 * con lo que se volvia a escribir, un 30 de febrero pasaria como fecha.
 */
export function isIsoDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const fecha = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === value;
}

/**
 * Lee una fecha este donde venga y la devuelve en el formato guardado, o `null`.
 *
 * Acepta las dos formas que se escriben: `AAAA-MM-DD` --como esta guardado-- y
 * `DD/MM/AAAA`, que es como se muestra y como se tipea. La segunda entra porque
 * si no, una columna de texto con las fechas escritas como las ve el usuario
 * perderia todo al pasarla a `date`, y el cartel de confirmar diria la verdad
 * tecnica --"no son fechas"-- sobre algo que el usuario escribe como fecha todos
 * los dias.
 *
 * Vive en `shared` y no duplicada en cliente y servidor: los dos tienen que
 * aceptar exactamente lo mismo, o el cliente deja pasar un valor que el servidor
 * tira con un 400.
 */
export function normalizeDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (isIsoDate(t)) return t;
  const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(t);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
}

/* -------------------------------------------------------------------------- */
/* Auth                                                                       */
/* -------------------------------------------------------------------------- */

export const SUPPORTED_LANGUAGES = ['es', 'en', 'fr', 'ru', 'it'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export interface UserDto {
  id: string;
  email: string;
  username: string | null;
  language: SupportedLanguage;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterDto {
  email: string;
  username: string;
  password: string;
}

export interface LoginDto {
  email: string;
  password: string;
}

export interface AuthResponseDto {
  user: UserDto;
  accessToken: string;
  refreshToken: string;
}

export interface SessionDto {
  id: string;
  userId: string;
  expiresAt: string;
  createdAt: string;
}

export interface ChangePasswordDto {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface ChangeEmailDto {
  currentPassword: string;
  newEmail: string;
}

export interface ChangeLanguageDto {
  language: SupportedLanguage;
}

/* -------------------------------------------------------------------------- */
/* Stats / Productivity Analytics                                            */
/* -------------------------------------------------------------------------- */

export interface StatsSummaryDto {
  totalFocusMinutes: number;
  tasksCompleted: number;
  tasksPending: number;
  completionRate: number; // 0-100
  activeHabitsCount: number;
  longestStreak: number;
}

export interface DailyFocusSessionDto {
  tabId?: string;
  tabName: string;
  minutes: number;
}

export interface DailyFocusDto {
  date: string; // YYYY-MM-DD
  minutes: number;
  breakdown?: DailyFocusSessionDto[];
}

export interface HabitHeatmapCellDto {
  date: string; // YYYY-MM-DD
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface TagTimeDistributionDto {
  tagId: string;
  tagName: string;
  color: string;
  totalMinutes: number;
  percentage: number;
}

export interface HabitStatDto {
  id: string;
  name: string;
  mode: 'binary' | 'quantitative';
  targetValue: number;
  unit?: string;
  completions: Record<string, number>;
  completedDates: string[];
}

export interface TaskTabStatDto {
  id: string;
  name: string;
  tasksCompleted: number;
  tasksPending: number;
  completionRate: number;
}

export interface TimerTabStatDto {
  id: string;
  name: string;
  totalMinutes: number;
}

export interface StatsOverviewResponseDto {
  tabId?: string;
  summary: StatsSummaryDto;
  dailyFocus: DailyFocusDto[];
  habitHeatmap: HabitHeatmapCellDto[];
  tagDistribution: TagTimeDistributionDto[];
  habits?: HabitStatDto[];
  taskTabs?: TaskTabStatDto[];
  timerTabs?: TimerTabStatDto[];
}

/* -------------------------------------------------------------------------- */
/* Local Notes (.md / .txt)                                                   */
/* -------------------------------------------------------------------------- */

export interface NoteFileDto {
  id: string;
  filename: string;
  title: string;
  updatedAt: string;
  size: number;
}

export interface NoteContentDto {
  id: string;
  filename: string;
  content: string;
  updatedAt: string;
}

export interface CreateNoteDto {
  title: string;
  content?: string;
}

export interface UpdateNoteDto {
  title?: string;
  content?: string;
}

export interface DailyNoteDto {
  /** Fecha en formato `YYYY-MM-DD`. */
  date: string;
}

/* -------------------------------------------------------------------------- */
/* Papelera Unificada (Trash)                                                 */
/* -------------------------------------------------------------------------- */

export type TrashItemType = 'todo_task' | 'todo_tab' | 'pomodoro_tab' | 'note' | 'habit';

export interface TrashItemDto {
  id: string;
  type: TrashItemType;
  title: string;
  subtitle: string | null;
  payload: Record<string, unknown>;
  deletedAt: string;
}

export interface CreateTrashItemDto {
  type: TrashItemType;
  title: string;
  subtitle?: string | null;
  payload: Record<string, unknown>;
}

export interface RestoreTrashResultDto {
  id: string;
  type: TrashItemType;
  widgetId?: string;
  filename?: string;
}


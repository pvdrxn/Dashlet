import type { ComponentType } from 'react';

/*
 * Registro de vistas de nivel superior.
 *
 * - dashboard: Vista unificada de herramientas y analíticas
 * - zen: Enfoque y temporizador sin distracciones
 * - habits: Constancia, rachas y planificación de hábitos
 * - notes: Notas locales y diario en Markdown
 * - calendar: Vista de agenda y bloques horarios
 * - stats: Métricas de productividad y hábitos
 */

export type ViewId = 'dashboard' | 'calendar' | 'stats' | 'zen' | 'habits' | 'notes' | 'widgets';

export interface ViewDefinition {
  id: ViewId;
  label: string;
  description: string;
  icon: ComponentType<{ size?: number }>;
}

const registry = new Map<ViewId, ViewDefinition>();

export function registerView(def: ViewDefinition) {
  registry.set(def.id, def);
}

export function getView(id: ViewId): ViewDefinition | undefined {
  if (id === 'widgets') return registry.get('dashboard');
  return registry.get(id);
}

export function getAllViews(): ViewDefinition[] {
  return Array.from(registry.values());
}

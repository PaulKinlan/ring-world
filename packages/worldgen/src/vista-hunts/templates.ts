// The six vista hunt templates, as data (design 57). Adding one is adding a row: the predicate
// (`predicate.ts`) and the search (`hunt.ts`) read only these fields.
import type { VistaTemplate } from './types.ts';

export const VISTA_TEMPLATES: readonly VistaTemplate[] = Object.freeze([
  {
    id: 'star-goes-dark',
    phase: 'falling',
    subject: 'star',
    search: { kinds: ['waterfall', 'shore', 'canyon'], first: 'sector' },
  },
  {
    id: 'arch-in-still-water',
    phase: 'dark',
    subject: 'arch',
    search: { kinds: ['shore', 'basin', 'waterfall'], first: 'walk' },
  },
  {
    id: 'first-light',
    phase: 'rising',
    subject: 'star',
    search: { kinds: ['canyon', 'basin', 'ridge'], first: 'walk' },
  },
  {
    id: 'noon-summit',
    phase: 'noon',
    subject: 'star',
    search: { kinds: ['peak', 'ridge', 'vista'], first: 'sector' },
  },
  {
    id: 'night-watch',
    phase: 'dark',
    subject: 'arch',
    search: { kinds: ['vista', 'peak', 'ridge'], first: 'sector' },
  },
  {
    id: 'last-light',
    phase: 'falling',
    subject: 'star',
    search: { kinds: ['ridge', 'vista', 'peak'], first: 'walk' },
  },
] as const satisfies readonly VistaTemplate[]);

/** The template that can always be solved: midday exists under any light, at any place. */
export const FALLBACK_TEMPLATE_ID = 'noon-summit' as const;

export function vistaTemplate(id: string): VistaTemplate | undefined {
  return VISTA_TEMPLATES.find((t) => t.id === id);
}

// Habitat row of the ring picker: the closed-cylinder worlds (design 36) next to the ring
// classes, switchable on a plain load with no flag. The cylinder controller loads on first use
// (it pulls in `@arcward/render`), so booting the page costs nothing extra.
import type { UiApi, UiHabitatChoice } from '@arcward/ui';
import type { App } from '../app.ts';
import { cylinderControllerOf } from './registry.ts';

/**
 * The open-physics habitats offered in the ring picker, `open` first. Names match
 * `ONEILL_CYLINDER_PRESETS` in `@arcward/render` (a test checks parity for listed choices),
 * kept here so the picker lists them without loading the renderer.
 */
export const HABITAT_CHOICES: readonly UiHabitatChoice[] = Object.freeze([
  { id: 'open', name: 'Open ring' },
  { id: 'island-three', name: 'Island Three' },
  { id: 'island-three-banded', name: 'Island Three (Banded)' },
  { id: 'topopolis', name: 'Topopolis' },
]);

/** Returns `{ habitats }` for the ring picker's Habitat row, wired to `app`'s cylinder controller. */
export function habitatUiApi(app: App): Pick<UiApi, 'habitats'> {
  return {
    habitats: {
      choices: HABITAT_CHOICES,
      current: () => cylinderControllerOf(app)?.selection ?? 'open',
      select(id) {
        if (!HABITAT_CHOICES.some((c) => c.id === id)) return;
        const live = cylinderControllerOf(app);
        if (live) {
          live.select(id as Parameters<typeof live.select>[0]);
          return;
        }
        if (id === 'open') return;
        void import('./boot.ts').then(({ attachOneillCylinder }) => {
          const controller =
            cylinderControllerOf(app) ??
            attachOneillCylinder(app, { headless: true, initialSelection: 'open' });
          controller.select(id as Parameters<typeof controller.select>[0]);
        });
      },
    },
  };
}

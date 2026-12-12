import { MACBOOK_RETINA_VIEWPORT } from '../presets.ts';

/** Canonical view IDs captured for visual PR diff galleries. */
export type PrGalleryViewId = 'bare-desktop' | 'arch-50km' | 'mobile-portrait' | 'dusk-night';

/** Configuration for a single canonical PR diff gallery screenshot view. */
export interface PrGalleryView {
  readonly id: PrGalleryViewId;
  readonly label: string;
  readonly description: string;
  readonly address: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly deviceScaleFactor: number;
  readonly isMobile: boolean;
  readonly hasTouch: boolean;
}

/**
 * The 4 canonical visual PR diff gallery views:
 * 1. `bare-desktop`: bare `/` serene entry frame at 1440x900
 * 2. `arch-50km`: 50 km high-altitude arch vista
 * 3. `mobile-portrait`: bare `/` touch-sized mobile portrait frame (390x844)
 * 4. `dusk-night`: dusk/night sky & horizon lighting pass
 */
export const PR_GALLERY_VIEWS: readonly PrGalleryView[] = [
  {
    id: 'bare-desktop',
    label: 'Bare Desktop /',
    description: 'Bare entry URL (/) at MacBook desktop resolution (1440x900, DPR 2).',
    address: '/?t=0.5',
    viewport: {
      width: MACBOOK_RETINA_VIEWPORT.width,
      height: MACBOOK_RETINA_VIEWPORT.height,
    },
    deviceScaleFactor: MACBOOK_RETINA_VIEWPORT.deviceScaleFactor ?? 2,
    isMobile: false,
    hasTouch: false,
  },
  {
    id: 'arch-50km',
    label: '50 km Arch Vista',
    description: '50 km altitude vista overlooking the sunlit ring arch and horizon curve.',
    address: '/r/amber-hollow?class=great&t=0.5&alt=50000&look=0,-15',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
  },
  {
    id: 'mobile-portrait',
    label: 'Mobile Portrait',
    description: 'Bare entry URL (/) in portrait mobile viewport (390x844, DPR 2, touch).',
    address: '/?t=0.5',
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  {
    id: 'dusk-night',
    label: 'Dusk / Night',
    description: 'Dusk shadow & lit arch horizon pass (t=0.78, looking toward horizon).',
    address: '/r/amber-hollow?class=great&t=0.78&look=180,18',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
  },
] as const;

const VIEW_BY_ID = new Map<string, PrGalleryView>(PR_GALLERY_VIEWS.map((v) => [v.id, v]));

/**
 * Resolves a requested comma-separated string or list of view IDs into canonical
 * `PrGalleryView` definitions, throwing a clear error on any unknown view name.
 */
export function selectPrGalleryViews(
  viewsParam?: string | readonly string[],
): readonly PrGalleryView[] {
  if (viewsParam === undefined) return PR_GALLERY_VIEWS;

  const tokens = (typeof viewsParam === 'string' ? viewsParam.split(',') : viewsParam)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (tokens.length === 0) return PR_GALLERY_VIEWS;

  const selected: PrGalleryView[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];

  for (const token of tokens) {
    const view = VIEW_BY_ID.get(token);
    if (!view) {
      unknown.push(token);
      continue;
    }
    if (!seen.has(view.id)) {
      seen.add(view.id);
      selected.push(view);
    }
  }

  if (unknown.length > 0) {
    const valid = PR_GALLERY_VIEWS.map((v) => v.id).join(', ');
    throw new Error(`Unknown PR gallery view(s): ${unknown.join(', ')}. Valid views: ${valid}`);
  }

  return selected;
}

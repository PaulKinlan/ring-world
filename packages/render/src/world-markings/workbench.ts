// Standalone workbench helpers for inspecting all 16 procedural Stamp & Stencil Kit motifs,
// 6 mineral pigments, weathering erosion, cliff/cave projection, and spore-ink glow in isolation.
import {
  MARKING_PIGMENT_IDS,
  MARKING_STAMP_IDS,
  type MarkingPigmentId,
  type MarkingStampId,
  type WorldMarkingRenderItem,
} from './types.ts';

export interface MarkingsWorkbenchOptions {
  /** Base surface normal (default vertical cliff facing `-s`: `[-1, 0, 0]`). */
  readonly normal?: readonly [number, number, number];
  /** Base tangent along `+u` (default `[0, 1, 0]`). */
  readonly tangent?: readonly [number, number, number];
  /** Uniform weathering in `[0, 1]` (default `0.15`). */
  readonly weathering?: number;
  /** Sheltered cave mode (darkens ambient light and activates `spore-ink` bioluminescence). */
  readonly sheltered?: boolean;
  /** Spacing between gallery stamps in metres (default `1.35`). */
  readonly spacingM?: number;
}

/**
 * Generates a deterministic 4x4 gallery of all 16 Stamp & Stencil motifs cycling across all 6
 * mineral pigments for visual workbench and hardware Metal 3 inspection.
 */
export function buildMarkingsGallery(
  opts: MarkingsWorkbenchOptions = {},
): readonly WorldMarkingRenderItem[] {
  const normal = opts.normal ?? ([-1, 0, 0] as const);
  const tangent = opts.tangent ?? ([0, 1, 0] as const);
  const weathering = opts.weathering ?? 0.15;
  const sheltered = opts.sheltered ?? false;
  const spacing = opts.spacingM ?? 1.35;

  const items: WorldMarkingRenderItem[] = [];
  for (let i = 0; i < MARKING_STAMP_IDS.length; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const stampId = MARKING_STAMP_IDS[i] as MarkingStampId;
    const pigment = MARKING_PIGMENT_IDS[i % MARKING_PIGMENT_IDS.length] as MarkingPigmentId;
    items.push({
      id: `wb-${stampId}`,
      pos: {
        ts0: 0,
        s: 6,
        u: (col - 1.5) * spacing,
        h: 1.5 + (1.5 - row) * spacing,
      },
      normal,
      tangent,
      radiusM: 0.55,
      stampId,
      pigment,
      weathering,
      sheltered,
    });
  }
  return items;
}

// TODO(#151): a local mirror of the parts of `contract-render-hifi` (PR #334) that the
// shadow code reads. Delete this file and import the same names from `@arcward/core`
// once #334 is on main. Every value here is copied from that pull request.
import type { Quality } from '@arcward/core';

/** PASS_ORDER.prepare and PASS_ORDER.shadows. */
export const PASS_ORDER_PREPARE = 20;
export const PASS_ORDER_SHADOWS = 50;

export type QualityLevel = 'laptop' | 'hero';

export const QUALITY_LEVEL_OF: Readonly<Record<Quality, QualityLevel>> = {
  low: 'laptop',
  high: 'hero',
};

/** The shadow fields of QUALITY_TIERS. */
export interface ShadowTierSettings {
  /** Cascades of the shadow map, on top of the height-field terrain shadow. */
  shadowCascades: number;
  /** Size in texels of one cascade, per side. */
  shadowMapSize: number;
  /** Screen-space contact shadows for small casters. */
  contactShadows: boolean;
}

export const SHADOW_TIERS: Readonly<Record<QualityLevel, Readonly<ShadowTierSettings>>> = {
  laptop: { shadowCascades: 2, shadowMapSize: 1024, contactShadows: false },
  hero: { shadowCascades: 4, shadowMapSize: 2048, contactShadows: true },
};

/** GPU_PASS_BUDGETS_MS[level].shadows, milliseconds. */
export const SHADOWS_GPU_BUDGET_MS: Readonly<Record<QualityLevel, number>> = {
  laptop: 0.6,
  hero: 1.2,
};

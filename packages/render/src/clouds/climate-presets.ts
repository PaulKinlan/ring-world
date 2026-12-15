// Clouds workbench ring presets for climate comparisons (#6533, follow-up to #6495).
// Adds a lamp-lit closed O'Neill cylinder next to the open-ring sky presets so the
// `source-cylinder` climate regime can be captured on hardware, and names the clock
// fractions where the great ring's shadow plates put the camera in penumbra and umbra.
import type { RingSpec } from '@arcward/core';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { SKY_PRESETS, type SkyPresetId, skyPresetById, withLightKind } from '../sky/presets.ts';

export type CloudsWorkbenchPresetId = SkyPresetId | 'island-three';

interface CloudsWorkbenchPreset {
  readonly id: CloudsWorkbenchPresetId;
  readonly label: string;
  readonly spec: RingSpec;
}

/**
 * Lamp-lit Island Three (`ends: 'caps'`, axis-line artificial light with its own sources), built
 * the same way as `cylinder-sources-night.browser.test.ts`.
 */
function islandThreeSpec(): RingSpec {
  const axisBase = withLightKind(skyPresetById('orbital').spec, 'artificial', {
    kind: 'axis-line',
    condition: 1,
  });
  return buildOneillCylinderRingSpec(axisBase, 'island-three');
}

export const CLOUDS_WORKBENCH_PRESETS: readonly CloudsWorkbenchPreset[] = [
  ...SKY_PRESETS.map((p) => ({ id: p.id, label: p.label, spec: p.spec })),
  { id: 'island-three', label: 'Island Three cylinder (lamp-lit)', spec: islandThreeSpec() },
];

/** Looks up a workbench preset by id, falling back to the tuned ring for unknown ids. */
export function cloudsWorkbenchPresetById(id: string | null | undefined): CloudsWorkbenchPreset {
  const found = CLOUDS_WORKBENCH_PRESETS.find((p) => p.id === id);
  if (found) return found;
  const tuned = CLOUDS_WORKBENCH_PRESETS.find((p) => p.id === 'tuned');
  if (!tuned) throw new Error('clouds workbench: tuned preset missing');
  return tuned;
}

/**
 * Workbench day fractions (`?t=`) on the `great` preset, as resolved by
 * `timeForDayFraction(spec, 0, t)`: half-lit plate edge and full plate shadow. Dawn/noon/dusk
 * (`0.27 / 0.5 / 0.73`) all stay fully lit there, so the plate-crossing regime needs these.
 */
export const GREAT_RING_PENUMBRA_T = 0.22;
export const GREAT_RING_UMBRA_T = 0.1;

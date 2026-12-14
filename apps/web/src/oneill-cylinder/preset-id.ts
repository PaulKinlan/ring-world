// Shared with address sync without loading the lazy cylinder HUD or renderer.
import type { OneillCylinderPresetId } from '@arcward/render';

const ONEILL_PRESET_ALIAS_MAP: Readonly<Record<string, OneillCylinderPresetId>> = {
  'closed-cylinder': 'closed-cylinder',
  'banded-cylinder': 'banded-cylinder',
  'deep-cylinder': 'deep-cylinder',
  topopolis: 'topopolis',
  'island-three': 'closed-cylinder',
  'island-three-banded': 'banded-cylinder',
  rama: 'deep-cylinder',
  'heavens-river': 'topopolis',
};

/** Resolves canonical or legacy O'Neill cylinder preset identifiers to the canonical preset ID. */
export function canonicalOneillPresetId(raw: unknown): OneillCylinderPresetId | undefined {
  if (typeof raw !== 'string') return undefined;
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(ONEILL_PRESET_ALIAS_MAP, key) ? ONEILL_PRESET_ALIAS_MAP[key] : undefined;
}

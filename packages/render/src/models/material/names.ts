// Per-model material names (decision 2026-12-09, Paul: "Per-model material names"). Each model
// lists its own material names in `ModelEntry.materials`; local id i in a vertex's mask is
// `materials[i]`. This file turns those names into the culture-palette roles the shader reads.
//
// The shader reads one u32 per model: 4 bits per local id holding (role XOR id), so a zero word
// is the identity map. A model that lists the eight base names in order, and any caller that
// has not set `ModelSurfaceInput.roles` yet, renders exactly as before.
import { obs } from '@arcward/obs';
import { MODEL_MATERIAL_SLOTS, MODEL_MAX_MATERIALS, type ModelMaterialSlot } from './palette.ts';

/** Other names asset authors use, and the base material each means. Lower case. */
const ALIASES: Readonly<Record<string, ModelMaterialSlot>> = {
  hull: 'primary',
  body: 'primary',
  shell: 'primary',
  paint: 'primary',
  wall: 'primary',
  underside: 'secondary',
  panel: 'secondary',
  band: 'secondary',
  highlight: 'accent',
  steel: 'metal',
  iron: 'metal',
  bronze: 'metal',
  brass: 'metal',
  copper: 'metal',
  alloy: 'metal',
  frame: 'metal',
  strut: 'metal',
  thruster: 'metal',
  engine: 'metal',
  nozzle: 'metal',
  pipe: 'metal',
  rubber: 'trim',
  seal: 'trim',
  grip: 'trim',
  tyre: 'trim',
  tire: 'trim',
  rock: 'stone',
  concrete: 'stone',
  masonry: 'stone',
  brick: 'stone',
  ceramic: 'stone',
  glyph: 'marking',
  decal: 'marking',
  stripe: 'marking',
  insignia: 'marking',
  lens: 'glass',
  window: 'glass',
  canopy: 'glass',
  visor: 'glass',
  screen: 'glass',
  crystal: 'glass',
};

export interface ResolvedMaterialName {
  role: ModelMaterialSlot;
  /** Index of `role` in MODEL_MATERIAL_SLOTS (the palette entry). */
  roleIndex: number;
  /** False when nothing matched and the name fell back to `primary`. */
  known: boolean;
}

const BASE_INDEX = new Map<string, number>(MODEL_MATERIAL_SLOTS.map((s, i) => [s, i]));
const reported = new Set<string>();

/**
 * The base material a name means: an exact base name, then an alias, then the first word of
 * the name (split on anything but letters and digits) that is either. Unknown: `primary`,
 * reported once per name through obs.
 */
export function resolveModelMaterialName(name: string): ResolvedMaterialName {
  const lower = name.trim().toLowerCase();
  const candidates = [lower, ...lower.split(/[^a-z0-9]+/).filter((w) => w.length > 0)];
  for (const c of candidates) {
    const base = BASE_INDEX.get(c);
    if (base !== undefined) return { role: c as ModelMaterialSlot, roleIndex: base, known: true };
    const alias = ALIASES[c];
    if (alias) return { role: alias, roleIndex: BASE_INDEX.get(alias) ?? 0, known: true };
  }
  if (!reported.has(lower)) {
    reported.add(lower);
    obs.event('models.unknown-material', { name: lower.slice(0, 64) });
  }
  return { role: 'primary', roleIndex: 0, known: false };
}

/** The shader's word for one model: nibble i = roleIndex(materials[i]) XOR i. */
export function modelMaterialRolesWord(materials: readonly string[]): number {
  let word = 0;
  const n = Math.min(materials.length, MODEL_MAX_MATERIALS);
  for (let i = 0; i < n; i++) {
    const role = resolveModelMaterialName(materials[i] ?? '').roleIndex;
    word |= ((role ^ i) & 0xf) << (i * 4);
  }
  return word >>> 0;
}

/** Writes one word per manifest model (by model index) into `out`, from `offset`. */
export function writeModelMaterialRoles(
  out: Uint32Array,
  models: readonly { readonly materials: readonly string[] }[],
  offset = 0,
): void {
  if (out.length < offset + models.length) {
    throw new RangeError('writeModelMaterialRoles: buffer too small');
  }
  for (let m = 0; m < models.length; m++) {
    out[offset + m] = modelMaterialRolesWord(models[m]?.materials ?? []);
  }
}

/** For tests: forget which unknown names were already reported. */
export function resetModelMaterialNameReports(): void {
  reported.clear();
}

import type { ContentIssue, JsonModules, Loaded } from '../load.ts';
import { assertSupported, checkSchema, type Schema } from '../schema-check.ts';
import plantSpeciesSchema from '../schemas/plant-species.json' with { type: 'json' };
import type { PlantSpecies, Range } from '../types.ts';

export const PLANT_SPECIES_SCHEMA: Schema = plantSpeciesSchema as Schema;
let plantSchemaChecked = false;

function ensurePlantSchemaSupported(): void {
  if (plantSchemaChecked) return;
  assertSupported(PLANT_SPECIES_SCHEMA);
  plantSchemaChecked = true;
}

export interface LoadedPlantSpecies {
  /** All plant species, sorted stably by ASCII id. */
  readonly species: readonly PlantSpecies[];
  /** Raw file entries in the same sorted order, for validation diagnostics. */
  readonly files: readonly Loaded<PlantSpecies>[];
  /** Precomputed ascending indices into `species`, keyed by province style id. */
  readonly byProvinceStyle: ReadonlyMap<string, readonly number[]>;
}

export interface PlantSpeciesRefs {
  readonly provinceStyles: readonly { readonly id: string }[];
  readonly materials: readonly { readonly key: string }[];
}

function unwrap(mod: unknown): unknown {
  if (typeof mod === 'object' && mod !== null && Object.hasOwn(mod, 'default')) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

function idOf(data: unknown): string {
  if (typeof data === 'object' && data !== null && Object.hasOwn(data, 'id')) {
    const id = (data as { id: unknown }).id;
    if (typeof id === 'string') return id;
  }
  return '';
}

function byAsciiId(a: Loaded<PlantSpecies>, b: Loaded<PlantSpecies>): number {
  const x = idOf(a.data);
  const y = idOf(b.data);
  if (x !== y) return x < y ? -1 : 1;
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  return 0;
}

function baseName(file: string): string {
  if (typeof file !== 'string') return '';
  return (file.split(/[/\\]/).pop() ?? file).replace(/\.json$/, '');
}

function rangeOk(r: Range | undefined): boolean {
  return r === undefined || r[0] <= r[1];
}

/**
 * Loads globbed plant-species JSON modules into a sorted, immutable collection
 * with a precomputed `provinceStyleId -> species indices` map. Does not validate.
 */
export function loadPlantSpecies(modules: JsonModules): LoadedPlantSpecies {
  const entries =
    modules && typeof modules === 'object' && !Array.isArray(modules)
      ? Object.entries(modules)
      : [];
  const files: Loaded<PlantSpecies>[] = entries
    .map(([file, mod]) => {
      const raw = unwrap(mod);
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { file, data: raw as PlantSpecies };
      }
      const { $schema: _ignored, ...data } = raw as Record<string, unknown>;
      return { file, data: data as unknown as PlantSpecies };
    })
    .sort(byAsciiId);

  const species = Object.freeze(files.map((entry) => entry.data));

  const buckets = new Map<string, number[]>();
  for (let i = 0; i < species.length; i++) {
    const sp = species[i];
    if (
      typeof sp !== 'object' ||
      sp === null ||
      Array.isArray(sp) ||
      !Array.isArray(sp.provinceStyles)
    ) {
      continue;
    }
    const seenForSpecies = new Set<string>();
    for (const styleId of sp.provinceStyles) {
      if (typeof styleId !== 'string' || seenForSpecies.has(styleId)) continue;
      seenForSpecies.add(styleId);
      let list = buckets.get(styleId);
      if (!list) {
        list = [];
        buckets.set(styleId, list);
      }
      list.push(i);
    }
  }

  const byProvinceStyle = new Map<string, readonly number[]>();
  for (const [styleId, indices] of buckets) {
    byProvinceStyle.set(styleId, Object.freeze(indices));
  }

  return {
    species,
    files: Object.freeze(files),
    byProvinceStyle,
  };
}

/**
 * Checks every plant species file against `schemas/plant-species.json` and cross-file
 * rules: unique ids, matching file names, shape presence for trees and absence for
 * ground cover, ordered ranges, valid material and province-style references, and
 * coverage of at least two trees and one ground cover per province style.
 */
export function validatePlantSpecies(
  loaded: LoadedPlantSpecies,
  refs: PlantSpeciesRefs,
): ContentIssue[] {
  const issues: ContentIssue[] = [];
  const add = (file: string, message: string) => issues.push({ file, message });
  if (
    !loaded ||
    typeof loaded !== 'object' ||
    Array.isArray(loaded) ||
    !Array.isArray(loaded.files)
  ) {
    add('life/', 'loaded plant species missing');
    return issues;
  }

  ensurePlantSchemaSupported();
  // 1. JSON Schema checks.
  for (const entry of loaded.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      add('life/', 'malformed loaded plant species entry');
      continue;
    }
    const file = typeof entry.file === 'string' ? entry.file : 'life/';
    for (const msg of checkSchema(entry.data, PLANT_SPECIES_SCHEMA)) add(file, msg);
  }
  if (issues.length > 0) return issues;

  // 2. Unique ids and matching file names.
  const seenIds = new Map<string, string>();
  for (const { file, data } of loaded.files) {
    const prev = seenIds.get(data.id);
    if (prev !== undefined) add(file, `id ${JSON.stringify(data.id)} is already used by ${prev}`);
    seenIds.set(data.id, file);
    if (baseName(file) !== data.id) {
      add(file, `file name must be "${data.id}.json" to match its id`);
    }
  }

  // 3. Semantic & cross-reference checks.
  const safeRefs = refs && typeof refs === 'object' && !Array.isArray(refs) ? refs : undefined;
  const refStyles =
    safeRefs && Object.hasOwn(safeRefs, 'provinceStyles') && Array.isArray(safeRefs.provinceStyles)
      ? safeRefs.provinceStyles
      : [];
  const refMaterials =
    safeRefs && Object.hasOwn(safeRefs, 'materials') && Array.isArray(safeRefs.materials)
      ? safeRefs.materials
      : [];
  const validStyles = new Set<string>();
  for (const p of refStyles) {
    if (typeof p === 'object' && p !== null && !Array.isArray(p) && typeof p.id === 'string') {
      validStyles.add(p.id);
    }
  }
  const validMaterials = new Set<string>();
  for (const m of refMaterials) {
    if (typeof m === 'object' && m !== null && !Array.isArray(m) && typeof m.key === 'string') {
      validMaterials.add(m.key);
    }
  }
  const treeCountByStyle = new Map<string, number>();
  const coverCountByStyle = new Map<string, number>();

  for (const { file, data } of loaded.files) {
    if (!rangeOk(data.altitudeM)) add(file, 'altitudeM is [min, max] but min > max');
    if (!rangeOk(data.heightM)) add(file, 'heightM is [min, max] but min > max');

    if (data.kind === 'tree') {
      if (!data.shape) {
        add(file, 'tree species requires a shape block');
      } else {
        if (!rangeOk(data.shape.branchAngleDeg)) {
          add(file, 'shape.branchAngleDeg is [min, max] but min > max');
        }
        if (!rangeOk(data.shape.branchesPerNode)) {
          add(file, 'shape.branchesPerNode is [min, max] but min > max');
        }
        if (data.shape.lengthRatio >= 1) {
          add(file, 'shape.lengthRatio must be less than 1');
        }
      }
    } else if (data.shape !== undefined) {
      add(file, 'groundcover species must not define shape');
    }

    const seenStyles = new Set<string>();
    for (const styleId of data.provinceStyles) {
      if (seenStyles.has(styleId)) {
        add(file, `provinceStyles: duplicate "${styleId}"`);
        continue;
      }
      seenStyles.add(styleId);
      if (!validStyles.has(styleId)) {
        add(file, `provinceStyles: unknown province style "${styleId}"`);
      } else if (data.kind === 'tree') {
        treeCountByStyle.set(styleId, (treeCountByStyle.get(styleId) ?? 0) + 1);
      } else {
        coverCountByStyle.set(styleId, (coverCountByStyle.get(styleId) ?? 0) + 1);
      }
    }

    const seenMats = new Set<string>();
    for (const mat of data.materials) {
      if (seenMats.has(mat)) {
        add(file, `materials: duplicate "${mat}"`);
        continue;
      }
      seenMats.add(mat);
      if (!validMaterials.has(mat)) {
        add(file, `materials: unknown material "${mat}"`);
      }
    }
  }

  // 4. Every province style needs at least two trees and one ground cover.
  for (const ps of refStyles) {
    if (typeof ps !== 'object' || ps === null || Array.isArray(ps) || typeof ps.id !== 'string') {
      continue;
    }
    const trees = treeCountByStyle.get(ps.id) ?? 0;
    const covers = coverCountByStyle.get(ps.id) ?? 0;
    if (trees < 2) {
      add(
        `province-styles/${ps.id}.json`,
        `province style "${ps.id}" needs at least 2 tree species, found ${trees}`,
      );
    }
    if (covers < 1) {
      add(
        `province-styles/${ps.id}.json`,
        `province style "${ps.id}" needs at least 1 groundcover species, found ${covers}`,
      );
    }
  }

  return issues;
}

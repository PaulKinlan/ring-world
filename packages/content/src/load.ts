import { CIRC_QUANTUM_M } from '@arcward/core';
import { AU_M, RIM_WALL_SCALE_HEIGHTS, SCALE_HEIGHT_1G_M, SUN_RADIUS_M } from './physics.ts';
import { assertSupported, checkSchema, type Schema } from './schema-check.ts';
import materialSchema from './schemas/material.schema.json' with { type: 'json' };
import provinceStyleSchema from './schemas/province-style.schema.json' with { type: 'json' };
import ringClassSchema from './schemas/ring-class.schema.json' with { type: 'json' };
import starClassSchema from './schemas/star-class.schema.json' with { type: 'json' };
import type {
  ContentSet,
  MaterialData,
  ProvinceStyleData,
  Range,
  RingClassData,
  StarClassData,
} from './types.ts';

/** What `import.meta.glob(..., { eager: true })` returns for JSON files. */
export type JsonModules = Record<string, unknown>;

/** The four folders, as globbed modules, keyed by file path. */
export interface ContentModules {
  ringClasses: JsonModules;
  starClasses: JsonModules;
  materials: JsonModules;
  provinceStyles: JsonModules;
}

/** A content file that failed a check. `file` is the path the glob gave. */
export interface ContentIssue {
  file: string;
  message: string;
}

export interface Loaded<T> {
  file: string;
  data: T;
}

export interface LoadedContent extends ContentSet {
  /** Where each record came from, for error messages. */
  files: {
    ringClasses: readonly Loaded<RingClassData>[];
    starClasses: readonly Loaded<StarClassData>[];
    materials: readonly Loaded<MaterialData>[];
    provinceStyles: readonly Loaded<ProvinceStyleData>[];
  };
}

export const SCHEMAS = {
  ringClasses: ringClassSchema as Schema,
  starClasses: starClassSchema as Schema,
  materials: materialSchema as Schema,
  provinceStyles: provinceStyleSchema as Schema,
} as const;

for (const s of Object.values(SCHEMAS)) assertSupported(s);

function unwrap(mod: unknown): unknown {
  if (typeof mod === 'object' && mod !== null && Object.hasOwn(mod, 'default')) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

function idOf(data: unknown): string | number {
  if (typeof data === 'object' && data !== null && Object.hasOwn(data, 'id')) {
    const id = (data as { id: unknown }).id;
    if (typeof id === 'string' || typeof id === 'number') return id;
  }
  return '';
}

function byId<T extends { id: string | number }>(a: Loaded<T>, b: Loaded<T>): number {
  const x = idOf(a.data);
  const y = idOf(b.data);
  const xFinNum = typeof x === 'number' && Number.isFinite(x);
  const yFinNum = typeof y === 'number' && Number.isFinite(y);
  if (xFinNum && yFinNum) {
    if (x !== y) return x < y ? -1 : 1;
  } else if (xFinNum !== yFinNum) {
    return xFinNum ? -1 : 1;
  } else {
    const sx = String(x);
    const sy = String(y);
    if (sx !== sy) return sx < sy ? -1 : 1;
  }
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

function loadFolder<T extends { id: string | number }>(
  modules: JsonModules | undefined,
): Loaded<T>[] {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return [];
  return Object.entries(modules)
    .map(([file, mod]) => {
      const raw = unwrap(mod);
      // Anything that is not an object is kept as is, so validation reports it with its file name.
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { file, data: raw as T };
      }
      const { $schema: _ignored, ...data } = raw as Record<string, unknown>;
      return { file, data: data as unknown as T };
    })
    .sort(byId);
}

/** Loads globbed folders into a ContentSet, every list sorted by id (determinism rule 4). Does not validate. */
export function loadContent(modules: ContentModules): LoadedContent {
  const safeMods =
    modules && typeof modules === 'object' && !Array.isArray(modules)
      ? modules
      : ({} as Partial<ContentModules>);
  const ownFolder = (key: keyof ContentModules): JsonModules | undefined =>
    Object.hasOwn(safeMods, key) ? safeMods[key] : undefined;
  const ringClasses = loadFolder<RingClassData>(ownFolder('ringClasses'));
  const starClasses = loadFolder<StarClassData>(ownFolder('starClasses'));
  const materials = loadFolder<MaterialData>(ownFolder('materials'));
  const provinceStyles = loadFolder<ProvinceStyleData>(ownFolder('provinceStyles'));
  const data = <T>(l: Loaded<T>[]) => l.map((x) => x.data);
  return {
    ringClasses: data(ringClasses),
    starClasses: data(starClasses),
    materials: data(materials),
    provinceStyles: data(provinceStyles),
    files: { ringClasses, starClasses, materials, provinceStyles },
  };
}

function baseName(file: string): string {
  if (typeof file !== 'string') return '';
  return (file.split(/[/\\]/).pop() ?? file).replace(/\.json$/, '');
}

function rel(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  if (b === 0) return a === 0 ? 0 : Number.POSITIVE_INFINITY;
  return Math.abs(a - b) / Math.abs(b);
}

function rangeOk(r: Range | undefined): boolean {
  return r === undefined || r[0] <= r[1];
}

function inRange(v: number, r: Range): boolean {
  return v >= r[0] && v <= r[1];
}

/**
 * Checks every file against its folder's schema and the cross-file rules: unique ids,
 * file names that match ids, ranges in order, rim walls tall enough to hold air, the
 * day and night rules from design section 02, and star figures that follow from their
 * luminosity. Returns an empty list when all is well.
 */
export function validateContent(content: LoadedContent): ContentIssue[] {
  const issues: ContentIssue[] = [];
  const add = (file: string, message: string) => issues.push({ file, message });
  if (
    !content ||
    typeof content !== 'object' ||
    Array.isArray(content) ||
    !content.files ||
    typeof content.files !== 'object' ||
    Array.isArray(content.files)
  ) {
    add('content/', 'loaded content is missing');
    return issues;
  }

  // 1. Schemas. Raw records still carry every property, so check those.
  const folders = ['ringClasses', 'starClasses', 'materials', 'provinceStyles'] as const;
  for (const folder of folders) {
    const entries = Object.hasOwn(content.files, folder) ? content.files[folder] : undefined;
    if (!Array.isArray(entries)) {
      add(folder, `missing loaded entries for ${folder}`);
      continue;
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        add(folder, `malformed loaded entry in ${folder}`);
        continue;
      }
      const file = typeof entry.file === 'string' ? entry.file : folder;
      for (const m of checkSchema(entry.data, SCHEMAS[folder])) add(file, m);
    }
  }
  if (issues.length > 0) return issues; // Later rules assume well-formed records.

  // 2. Unique ids, and names that match ids.
  for (const folder of folders) {
    const seen = new Map<string | number, string>();
    for (const { file, data } of content.files[folder]) {
      const prev = seen.get(data.id);
      if (prev !== undefined) add(file, `id ${JSON.stringify(data.id)} is already used by ${prev}`);
      seen.set(data.id, file);
      const hasKey = Object.hasOwn(data, 'key');
      const key = hasKey ? (data as { key: unknown }).key : data.id;
      if (baseName(file) !== String(key)) {
        add(file, `file name must be "${String(key)}.json" to match its ${hasKey ? 'key' : 'id'}`);
      }
    }
  }

  // 3. Ring classes.
  const materialKeys = new Set(content.files.materials.map((m) => m.data.key));
  const starClassIds = new Set(content.files.starClasses.map((s) => s.data.id));
  for (const { file, data: rc } of content.files.ringClasses) {
    for (const k of ['radiusM', 'widthM', 'gravityG', 'rimWallHeightM'] as const) {
      if (!rangeOk(rc[k])) add(file, `${k} is [min, max] but min > max`);
    }
    const ref = rc.reference;
    if (!inRange(ref.radiusM, rc.radiusM)) add(file, 'reference.radiusM is outside radiusM');
    if (!inRange(ref.widthM, rc.widthM)) add(file, 'reference.widthM is outside widthM');
    if (!inRange(ref.gravityG, rc.gravityG)) add(file, 'reference.gravityG is outside gravityG');
    if (rc.sectorSizeM % CIRC_QUANTUM_M !== 0) {
      add(
        file,
        `sectorSizeM ${rc.sectorSizeM} is not a whole multiple of CIRC_QUANTUM_M (${CIRC_QUANTUM_M})`,
      );
    }
    if (rc.tilePool.low > rc.tilePool.high) add(file, 'tilePool.low is larger than tilePool.high');
    const needWall = (RIM_WALL_SCALE_HEIGHTS * SCALE_HEIGHT_1G_M) / rc.gravityG[0];
    if (rc.rimWallHeightM[0] < needWall) {
      add(
        file,
        `rimWallHeightM min ${rc.rimWallHeightM[0]} m cannot hold air at ${rc.gravityG[0]} g: needs ${Math.ceil(needWall)} m (${RIM_WALL_SCALE_HEIGHTS} scale heights)`,
      );
    }
    if (rc.rimWallHeightM[1] >= rc.radiusM[0]) add(file, 'rim walls taller than the radius');

    const kinds = new Set<string>();
    for (const [i, opt] of rc.light.entries()) {
      const at = `light/${i} (${opt.kind})`;
      if (kinds.has(opt.kind)) add(file, `${at}: scheme listed twice`);
      kinds.add(opt.kind);
      for (const k of ['dayLengthS', 'plateCount', 'tiltRad'] as const) {
        if (!rangeOk(opt[k])) add(file, `${at}: ${k} is [min, max] but min > max`);
      }
      // 02: only a ring with its star inside can use shadow squares, and such a ring has no other way to have night.
      if (opt.kind === 'squares') {
        if (!rc.starInside)
          add(file, `${at}: shadow squares need the star inside the ring (starInside, 02)`);
        if (!opt.plateCount || !opt.dayLengthS)
          add(file, `${at}: squares need plateCount and dayLengthS`);
      }
      if (opt.kind === 'orbital') {
        if (rc.starInside)
          add(file, `${at}: the star is inside this ring, so it cannot orbit one (02)`);
        if (opt.dayLengthS)
          add(file, `${at}: orbital day length is the rotation period, do not set dayLengthS`);
        if (!opt.tiltRad) add(file, `${at}: orbital needs tiltRad`);
      }
      if (opt.kind === 'artificial') {
        if (rc.starInside)
          add(file, `${at}: a ring with its star inside uses shadow squares only (02)`);
        if (!opt.artificialKinds || !opt.dayLengthS)
          add(file, `${at}: artificial needs artificialKinds and dayLengthS`);
      }
      if (opt.kind !== 'squares' && opt.plateCount)
        add(file, `${at}: plateCount is for squares only`);
      if (opt.kind !== 'orbital' && opt.tiltRad) add(file, `${at}: tiltRad is for orbital only`);
    }

    const ap = rc.atmosphereProfile;
    if (ap) {
      if (ap.starClass !== undefined && !starClassIds.has(ap.starClass)) {
        add(file, `atmosphereProfile.starClass "${ap.starClass}" does not match any star class`);
      }
      for (const k of ['tintRGB', 'starTint', 'artificialStarTint'] as const) {
        const rgb = ap[k];
        if (rgb !== undefined && !(Math.max(rgb[0], rgb[1], rgb[2]) > 0)) {
          add(file, `atmosphereProfile.${k} must have at least one channel > 0`);
        }
      }
      if (!rangeOk(ap.density)) {
        add(file, 'atmosphereProfile.density is [min, max] but min > max');
      } else if (ap.density !== undefined && ap.density[0] <= 0) {
        add(file, 'atmosphereProfile.density min must be > 0');
      }
      if (!rangeOk(ap.haze)) {
        add(file, 'atmosphereProfile.haze is [min, max] but min > max');
      } else if (ap.haze !== undefined && (ap.haze[0] < 0 || ap.haze[1] > 1)) {
        add(file, 'atmosphereProfile.haze must stay within [0, 1]');
      }
    }
  }

  // A ring with its star inside has no other way to have night (02).
  for (const { file, data: rc } of content.files.ringClasses) {
    if (rc.starInside && !rc.light.some((l) => l.kind === 'squares')) {
      add(file, 'starInside rings need a squares light option (02)');
    }
  }

  // 4. Star classes: distance and disc follow from luminosity and radius.
  for (const { file, data: sc } of content.files.starClasses) {
    if (!rangeOk(sc.luminositySun)) add(file, 'luminositySun is [min, max] but min > max');
    if (!inRange(sc.typicalLuminositySun, sc.luminositySun)) {
      add(file, 'typicalLuminositySun is outside luminositySun');
    }
    const d = Math.sqrt(sc.typicalLuminositySun) * AU_M;
    if (rel(sc.typicalDistanceM, d) > 0.01) {
      add(file, `typicalDistanceM should be sqrt(L) AU = ${d.toExponential(4)} m`);
    }
    const a = (sc.radiusSun * SUN_RADIUS_M) / sc.typicalDistanceM;
    if (rel(sc.angularRadiusRad, a) > 0.01) {
      add(file, `angularRadiusRad should be radius / distance = ${a.toExponential(4)}`);
    }
    if (Math.max(...sc.colorRGB) !== 1) add(file, 'colorRGB brightest channel must be 1');
  }

  // 5. Province styles may only tint materials that exist.
  for (const { file, data: ps } of content.files.provinceStyles) {
    for (const k of Object.keys(ps.paletteOffsets)) {
      if (!materialKeys.has(k)) add(file, `paletteOffsets.${k}: no material with that key`);
    }
  }

  return issues;
}

/** Formats issues as one readable block, for thrown errors and CI logs. */
export function formatIssues(issues: readonly ContentIssue[]): string {
  if (!Array.isArray(issues)) return '';
  return issues
    .filter((i): i is ContentIssue =>
      Boolean(
        i &&
          typeof i === 'object' &&
          !Array.isArray(i) &&
          typeof i.file === 'string' &&
          typeof i.message === 'string',
      ),
    )
    .map((i) => `${i.file}: ${i.message}`)
    .join('\n');
}

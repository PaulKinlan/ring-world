// Manifest builder, validator, and model importer for `pnpm models import` and `pnpm models check`
// (task tools-model-import-cli, #1112).
// Once upstream #1089 (contract-models), #1129 (tools-model-glb), and #1130 (tools-model-lod) land
// on main, the local mirror types below swap directly to `@arcward/core`, `./glb/*`, and `./lod/*`.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export type ModelId = string;
export type ModelKind = 'prop' | 'ruin' | 'station' | 'craft';

export interface SourceMesh {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  materialIds: Uint8Array;
  indices: Uint32Array;
}

export interface ModelBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  radius: number;
}

export interface ModelLodRange {
  firstIndex: number;
  indexCount: number;
}

export interface ModelLod extends ModelLodRange {
  maxDistanceM: number;
}

export interface DecodedModel {
  positions: Float32Array;
  normalsOct: Int16Array;
  uvs: Uint16Array;
  masks: Uint8Array;
  indices: Uint32Array | Uint16Array;
  lods: readonly ModelLodRange[];
  boundsM: ModelBounds;
}

export const MODEL_MANIFEST_VERSION = 1;
export const MODEL_LOD_COUNT = 3;
export const MODEL_MASK_BYTES = 4;

export interface ModelEntry {
  id: ModelId;
  kind: ModelKind;
  file: string;
  bytes: number;
  vertexCount: number;
  lods: readonly ModelLod[];
  boundsM: ModelBounds;
  materials: readonly string[];
}

export interface ModelManifest {
  version: typeof MODEL_MANIFEST_VERSION;
  models: readonly ModelEntry[];
}

export interface ModelLimits {
  maxTrianglesPerLod: readonly [number, number, number];
  maxMaterials: number;
  maxFileBytes: number;
}

const MIB = 1024 * 1024;
export const MODEL_LIMITS: Readonly<Record<ModelKind, ModelLimits>> = {
  prop: { maxTrianglesPerLod: [4000, 1000, 250], maxMaterials: 8, maxFileBytes: MIB },
  ruin: { maxTrianglesPerLod: [12000, 3000, 600], maxMaterials: 8, maxFileBytes: MIB },
  station: { maxTrianglesPerLod: [20000, 5000, 1000], maxMaterials: 8, maxFileBytes: MIB },
  craft: { maxTrianglesPerLod: [15000, 4000, 800], maxMaterials: 8, maxFileBytes: MIB },
};

/** Default per-kind LOD switch distances (metres), finest first. */
export const DEFAULT_LOD_DISTANCES_M: Readonly<
  Record<ModelKind, readonly [number, number, number]>
> = {
  prop: [40, 120, 300],
  ruin: [80, 260, 800],
  station: [150, 500, 1600],
  craft: [60, 220, 700],
};

const VALID_KINDS = new Set<string>(Object.keys(MODEL_LIMITS));
const MODEL_ID_RE = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?$/;

export interface ModelPipelineOps {
  encodeModelGlb: (
    mesh: SourceMesh,
    masks: Uint8Array,
    opts?: { lods?: readonly ModelLodRange[] },
  ) => Uint8Array;
  decodeModelGlb: (bytes: Uint8Array) => DecodedModel;
  bakeMasks: (mesh: SourceMesh) => Uint8Array;
  buildLods: (mesh: SourceMesh, kind: ModelKind) => [SourceMesh, SourceMesh, SourceMesh];
}

export interface ImportModelOptions {
  /** Path to a generator `.ts`/`.mjs` module or existing `.glb` file. */
  sourcePath: string;
  /** Stable model id, e.g. `craft/flycycle` or `ruin/tower-0`. */
  id: ModelId;
  kind: ModelKind;
  licence: string;
  /** Optional explicit material names (default: generator-provided or `['default']`). */
  materials?: readonly string[];
  /** Target models root directory (default: `<repo>/assets/models`). */
  modelsDir: string;
  /** Exact CLI invocation recorded in `SOURCE.md` (AGENTS.md Rule 5). */
  command: string;
  /** Repo root used to store clean relative source paths in `SOURCE.md`. */
  repoRoot?: string;
  ops: ModelPipelineOps;
}

export interface ImportModelResult {
  entry: ModelEntry;
  glbPath: string;
  sourceMdPath: string;
  manifestPath: string;
}

export interface CheckModelsResult {
  manifest: ModelManifest;
  errors: string[];
}

export interface ParsedSourceMd {
  id: ModelId;
  kind: ModelKind;
  source: string;
  licence: string;
  command: string;
  materials: string[];
}

export function sha256Prefix8(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

export function isModelKind(v: string): v is ModelKind {
  return VALID_KINDS.has(v);
}

export function formatSourceMd(meta: ParsedSourceMd & { file: string }): string {
  return [
    `# ${meta.id}`,
    '',
    `- Id: ${meta.id}`,
    `- Kind: ${meta.kind}`,
    `- Source: ${meta.source}`,
    `- Licence: ${meta.licence}`,
    `- Materials: ${meta.materials.join(', ')}`,
    `- File: ${meta.file}`,
    `- Command: ${meta.command}`,
    '',
  ].join('\n');
}

export function parseSourceMd(
  text: string,
  label: string,
): { meta?: ParsedSourceMd; errors: string[] } {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*]\s*)?([A-Za-z][A-Za-z0-9 _-]*)\s*:\s*(.*)$/.exec(line);
    if (m?.[1]) {
      fields.set(m[1].trim().toLowerCase(), (m[2] ?? '').trim());
    }
  }
  const errors: string[] = [];
  const id = fields.get('id') ?? '';
  const kind = fields.get('kind') ?? '';
  const source = fields.get('source') ?? '';
  const licence = fields.get('licence') ?? fields.get('license') ?? '';
  const command = fields.get('command') ?? '';
  const rawMaterials = fields.get('materials') ?? '';

  if (!id || !MODEL_ID_RE.test(id)) {
    errors.push(`${label}: invalid or missing 'Id:' '${id}'`);
  }
  if (!isModelKind(kind)) {
    errors.push(
      `${label}: invalid or missing 'Kind:' '${kind}' (expected prop, ruin, station, or craft)`,
    );
  }
  if (!source) errors.push(`${label}: missing 'Source:' field (AGENTS.md Rule 5)`);
  if (!licence) errors.push(`${label}: missing 'Licence:' field (AGENTS.md Rule 5)`);
  if (!command) errors.push(`${label}: missing 'Command:' field (AGENTS.md Rule 5)`);

  if (errors.length > 0) return { errors };
  const materials = rawMaterials
    ? rawMaterials
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : ['default'];
  return {
    meta: { id, kind: kind as ModelKind, source, licence, command, materials },
    errors: [],
  };
}

function isSourceMesh(v: unknown): v is SourceMesh {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    r.positions instanceof Float32Array &&
    r.normals instanceof Float32Array &&
    r.uvs instanceof Float32Array &&
    r.materialIds instanceof Uint8Array &&
    r.indices instanceof Uint32Array
  );
}

/** Loads a SourceMesh from a TypeScript/ESM generator module. */
export async function loadGeneratorMesh(
  generatorPath: string,
): Promise<{ mesh: SourceMesh; materials?: readonly string[] }> {
  const mod = (await import(pathToFileURL(resolve(generatorPath)).href)) as Record<string, unknown>;
  let raw: unknown = mod.default ?? mod.generate ?? mod.build ?? mod.mesh;
  if (typeof raw === 'function') {
    raw = await (raw as () => unknown)();
  }
  if (isSourceMesh(raw)) {
    return { mesh: raw };
  }
  if (
    typeof raw === 'object' &&
    raw !== null &&
    isSourceMesh((raw as Record<string, unknown>).mesh)
  ) {
    const rec = raw as { mesh: SourceMesh; materials?: unknown };
    const mats = Array.isArray(rec.materials)
      ? rec.materials.filter((m): m is string => typeof m === 'string' && m.length > 0)
      : undefined;
    return mats && mats.length > 0 ? { mesh: rec.mesh, materials: mats } : { mesh: rec.mesh };
  }
  throw new Error(
    `${generatorPath}: generator must export a SourceMesh (or function returning SourceMesh / { mesh, materials })`,
  );
}

/** Combines three shared-vertex LOD meshes into one index buffer + 3 ModelLodRange slices. */
export function packSharedLods(lods: readonly [SourceMesh, SourceMesh, SourceMesh]): {
  combined: SourceMesh;
  ranges: [ModelLodRange, ModelLodRange, ModelLodRange];
} {
  const base = lods[0];
  let totalIndices = 0;
  for (const l of lods) totalIndices += l.indices.length;
  const indices = new Uint32Array(totalIndices);
  const ranges: ModelLodRange[] = [];
  let offset = 0;
  for (const l of lods) {
    indices.set(l.indices, offset);
    ranges.push({ firstIndex: offset, indexCount: l.indices.length });
    offset += l.indices.length;
  }
  return {
    combined: {
      positions: base.positions,
      normals: base.normals,
      uvs: base.uvs,
      materialIds: base.materialIds,
      indices,
    },
    ranges: ranges as [ModelLodRange, ModelLodRange, ModelLodRange],
  };
}

function validateMaterialCount(
  materialIds: Uint8Array,
  materials: readonly string[],
  kind: ModelKind,
  id: string,
): void {
  const limit = MODEL_LIMITS[kind].maxMaterials;
  if (materials.length > limit) {
    throw new Error(
      `${id}: ${materials.length} materials exceeds limit ${limit} for kind '${kind}'`,
    );
  }
  let maxMatId = 0;
  for (let i = 0; i < materialIds.length; i++) {
    const m = materialIds[i] ?? 0;
    if (m > maxMatId) maxMatId = m;
  }
  if (maxMatId >= limit) {
    throw new Error(
      `${id}: material id ${maxMatId} exceeds limit ${limit - 1} (maxMaterials=${limit}) for kind '${kind}'`,
    );
  }
}

function validateDecodedAgainstLimits(
  decoded: DecodedModel,
  bytesLen: number,
  materials: readonly string[],
  kind: ModelKind,
  label: string,
): string[] {
  const errors: string[] = [];
  const limits = MODEL_LIMITS[kind];
  if (bytesLen > limits.maxFileBytes) {
    errors.push(
      `${label}: file size ${bytesLen} bytes exceeds limit ${limits.maxFileBytes} bytes for kind '${kind}'`,
    );
  }
  if (materials.length > limits.maxMaterials) {
    errors.push(
      `${label}: ${materials.length} materials exceeds limit ${limits.maxMaterials} for kind '${kind}'`,
    );
  }
  if (decoded.lods.length !== MODEL_LOD_COUNT) {
    errors.push(`${label}: expected ${MODEL_LOD_COUNT} LODs, got ${decoded.lods.length}`);
  } else {
    for (let i = 0; i < MODEL_LOD_COUNT; i++) {
      const lod = decoded.lods[i];
      const tris = Math.floor((lod?.indexCount ?? 0) / 3);
      const maxTris = limits.maxTrianglesPerLod[i] as number;
      if (tris > maxTris) {
        errors.push(
          `${label}: LOD ${i} has ${tris} triangles, exceeding limit ${maxTris} for kind '${kind}'`,
        );
      }
    }
  }
  let maxMatId = 0;
  for (let i = 0; i < decoded.masks.length; i += MODEL_MASK_BYTES) {
    const matId = decoded.masks[i] ?? 0;
    if (matId > maxMatId) maxMatId = matId;
  }
  if (maxMatId >= limits.maxMaterials) {
    errors.push(
      `${label}: vertex material id ${maxMatId} exceeds limit ${limits.maxMaterials - 1} (maxMaterials=${limits.maxMaterials})`,
    );
  }
  return errors;
}

/** Imports a generator or runtime .glb into `modelsDir`, enforcing MODEL_LIMITS and updating manifest.json. */
export async function importModel(opts: ImportModelOptions): Promise<ImportModelResult> {
  if (!MODEL_ID_RE.test(opts.id)) {
    throw new Error(`invalid model id '${opts.id}': expected lowercase slug or '<kind>/<slug>'`);
  }
  if (!isModelKind(opts.kind)) {
    throw new Error(
      `invalid model kind '${String(opts.kind)}': expected prop, ruin, station, or craft`,
    );
  }
  if (!opts.licence.trim()) {
    throw new Error(`missing --licence for '${opts.id}' (AGENTS.md Rule 5)`);
  }

  let bytes: Uint8Array;
  let materials = opts.materials ? [...opts.materials] : undefined;

  if (opts.sourcePath.endsWith('.glb')) {
    bytes = new Uint8Array(readFileSync(resolve(opts.sourcePath)));
    const decoded = opts.ops.decodeModelGlb(bytes);
    materials = materials && materials.length > 0 ? materials : ['default'];
    const errs = validateDecodedAgainstLimits(
      decoded,
      bytes.byteLength,
      materials,
      opts.kind,
      opts.id,
    );
    if (errs.length > 0) throw new Error(errs.join('\n'));
  } else {
    const loaded = await loadGeneratorMesh(opts.sourcePath);
    materials =
      materials && materials.length > 0
        ? materials
        : loaded.materials
          ? [...loaded.materials]
          : ['default'];
    validateMaterialCount(loaded.mesh.materialIds, materials, opts.kind, opts.id);
    const lods = opts.ops.buildLods(loaded.mesh, opts.kind);
    const { combined, ranges } = packSharedLods(lods);
    const masks = opts.ops.bakeMasks(combined);
    bytes = opts.ops.encodeModelGlb(combined, masks, { lods: ranges });
    const decoded = opts.ops.decodeModelGlb(bytes);
    const errs = validateDecodedAgainstLimits(
      decoded,
      bytes.byteLength,
      materials,
      opts.kind,
      opts.id,
    );
    if (errs.length > 0) throw new Error(errs.join('\n'));
  }

  const hash8 = sha256Prefix8(bytes);
  const slug = opts.id.split('/').pop() ?? opts.id;
  const targetDir = join(opts.modelsDir, ...opts.id.split('/'));
  mkdirSync(targetDir, { recursive: true });

  // Remove stale hashed .glb versions for this model id so only the fresh build remains.
  for (const existing of readdirSync(targetDir)) {
    if (existing.endsWith('.glb')) {
      rmSync(join(targetDir, existing), { force: true });
    }
  }

  const glbFilename = `${slug}.${hash8}.glb`;
  const glbPath = join(targetDir, glbFilename);
  writeFileSync(glbPath, bytes);

  const relSource = opts.repoRoot
    ? relative(opts.repoRoot, resolve(opts.sourcePath)).split(sep).join('/')
    : basename(opts.sourcePath);
  const sourceMdPath = join(targetDir, 'SOURCE.md');
  writeFileSync(
    sourceMdPath,
    formatSourceMd({
      id: opts.id,
      kind: opts.kind,
      source: relSource,
      licence: opts.licence.trim(),
      materials,
      file: glbFilename,
      command: opts.command,
    }),
  );

  const built = buildManifestFromDir(opts.modelsDir, opts.ops.decodeModelGlb);
  if (built.errors.length > 0) {
    throw new Error(built.errors.join('\n'));
  }
  const manifestPath = join(opts.modelsDir, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(built.manifest, null, 2)}\n`);

  const entry = built.manifest.models.find((m) => m.id === opts.id);
  if (!entry) {
    throw new Error(`internal error: imported model '${opts.id}' missing from rebuilt manifest`);
  }
  return { entry, glbPath, sourceMdPath, manifestPath };
}

function walkGlbDirs(rootDir: string, curDir: string, out: string[]): void {
  if (!existsSync(curDir)) return;
  let hasGlb = false;
  for (const name of readdirSync(curDir).sort()) {
    const full = join(curDir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkGlbDirs(rootDir, full, out);
    } else if (name.endsWith('.glb')) {
      hasGlb = true;
    }
  }
  if (hasGlb && curDir !== rootDir) {
    out.push(curDir);
  }
}

/** Rebuilds the ModelManifest deterministically from all model folders under `modelsDir`. */
export function buildManifestFromDir(
  modelsDir: string,
  decodeModelGlb: (bytes: Uint8Array) => DecodedModel,
): CheckModelsResult {
  const dirs: string[] = [];
  walkGlbDirs(modelsDir, modelsDir, dirs);
  const errors: string[] = [];
  const entries: ModelEntry[] = [];
  const seenIds = new Set<string>();

  for (const dir of dirs) {
    const relDir = relative(modelsDir, dir).split(sep).join('/');
    const sourcePath = join(dir, 'SOURCE.md');
    if (!existsSync(sourcePath)) {
      errors.push(`${relDir}: missing SOURCE.md (AGENTS.md Rule 5)`);
      continue;
    }
    const parsed = parseSourceMd(readFileSync(sourcePath, 'utf8'), `${relDir}/SOURCE.md`);
    if (parsed.errors.length > 0 || !parsed.meta) {
      errors.push(...parsed.errors);
      continue;
    }
    const meta = parsed.meta;
    if (seenIds.has(meta.id)) {
      errors.push(`${relDir}: duplicate model id '${meta.id}'`);
      continue;
    }
    seenIds.add(meta.id);

    const glbs = readdirSync(dir)
      .filter((f) => f.endsWith('.glb'))
      .sort();
    if (glbs.length !== 1) {
      errors.push(`${relDir}: expected 1 runtime .glb file, found ${glbs.length}`);
      continue;
    }
    const glbName = glbs[0] as string;
    const glbPath = join(dir, glbName);
    const relFile = relative(modelsDir, glbPath).split(sep).join('/');
    const bytes = new Uint8Array(readFileSync(glbPath));
    const hash8 = sha256Prefix8(bytes);
    if (!glbName.includes(`.${hash8}.glb`)) {
      errors.push(`${relFile}: filename hash does not match SHA-256 prefix '${hash8}'`);
    }

    let decoded: DecodedModel;
    try {
      decoded = decodeModelGlb(bytes);
    } catch (err) {
      errors.push(
        `${relFile}: failed to decode runtime GLB: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    const limitErrs = validateDecodedAgainstLimits(
      decoded,
      bytes.byteLength,
      meta.materials,
      meta.kind,
      relFile,
    );
    if (limitErrs.length > 0) {
      errors.push(...limitErrs);
      continue;
    }

    const distances = DEFAULT_LOD_DISTANCES_M[meta.kind];
    const lods: ModelLod[] = decoded.lods.map((r, i) => ({
      firstIndex: r.firstIndex,
      indexCount: r.indexCount,
      maxDistanceM: distances[i] ?? distances[distances.length - 1] ?? 500,
    }));

    entries.push({
      id: meta.id,
      kind: meta.kind,
      file: relFile,
      bytes: bytes.byteLength,
      vertexCount: Math.floor(decoded.positions.length / 3),
      lods,
      boundsM: decoded.boundsM,
      materials: meta.materials,
    });
  }

  entries.sort((a, b) => a.id.localeCompare(b.id));
  return {
    manifest: { version: MODEL_MANIFEST_VERSION, models: entries },
    errors,
  };
}

/**
 * Verifies every model folder in `modelsDir` against MODEL_LIMITS and SOURCE.md, and checks that
 * `manifest.json` matches the rebuilt manifest byte-for-byte.
 */
export function checkModelsDir(
  modelsDir: string,
  decodeModelGlb: (bytes: Uint8Array) => DecodedModel,
  opts: { write?: boolean } = {},
): CheckModelsResult {
  const rebuilt = buildManifestFromDir(modelsDir, decodeModelGlb);
  const errors = [...rebuilt.errors];
  const manifestPath = join(modelsDir, 'manifest.json');
  const expectedJson = `${JSON.stringify(rebuilt.manifest, null, 2)}\n`;

  if (opts.write && errors.length === 0) {
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(manifestPath, expectedJson);
    return { manifest: rebuilt.manifest, errors: [] };
  }

  if (!existsSync(manifestPath)) {
    errors.push(`manifest.json: missing in ${modelsDir} (run \`pnpm models check --write\`)`);
  } else {
    const currentJson = readFileSync(manifestPath, 'utf8');
    if (currentJson !== expectedJson) {
      errors.push(
        `manifest.json: out of sync with model folders in ${modelsDir} (run \`pnpm models check --write\`)`,
      );
    }
  }

  return { manifest: rebuilt.manifest, errors };
}

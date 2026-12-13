// Repository check for assets/models/ (task tools-model-import-cli, #1112).
// Verifies every published runtime .glb model stays within MODEL_LIMITS, carries a valid
// SOURCE.md (AGENTS.md Rule 5), matches its content-hash filename, and matches manifest.json.
import { createHash } from 'node:crypto';
import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const MODEL_MANIFEST_VERSION = 1;
const MODEL_LOD_COUNT = 3;
const MIB = 1024 * 1024;

export type ModelKind = 'prop' | 'ruin' | 'station' | 'craft';

export const MODEL_CHECK_LIMITS: Readonly<
  Record<
    ModelKind,
    {
      maxTrianglesPerLod: readonly [number, number, number];
      maxMaterials: number;
      maxFileBytes: number;
    }
  >
> = {
  prop: { maxTrianglesPerLod: [4000, 1000, 250], maxMaterials: 8, maxFileBytes: MIB },
  ruin: { maxTrianglesPerLod: [12000, 3000, 600], maxMaterials: 8, maxFileBytes: MIB },
  station: { maxTrianglesPerLod: [20000, 5000, 1000], maxMaterials: 8, maxFileBytes: MIB },
  craft: { maxTrianglesPerLod: [15000, 4000, 800], maxMaterials: 8, maxFileBytes: MIB },
};

const VALID_KINDS = new Set<string>(Object.keys(MODEL_CHECK_LIMITS));
const VALID_FAUNA_PLANS = new Set<string>(['grazer', 'glider', 'shoaler', 'burrower', 'construct']);
const FAUNA_NORMAL_MAX_BYTES = 160_000;
const FAUNA_MR_MAX_BYTES = 90_000;
const FAUNA_PACK_MAX_BYTES = 2_500_000;
const KTX2_PREFIX = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb] as const;
const PNG_PREFIX = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

interface SourceMeta {
  id: string;
  kind: ModelKind;
  source: string;
  licence: string;
  command: string;
  materials: string[];
}

interface ParsedGlbSummary {
  vertexCount: number;
  lods: { firstIndex: number; indexCount: number }[];
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
  radius: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sha256Prefix8(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

function walkGlbDirs(baseDir: string, curDir: string, out: string[]): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(curDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  } catch {
    return;
  }
  let hasGlb = false;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = join(curDir, entry.name);
    if (entry.isDirectory()) {
      if (curDir !== baseDir || entry.name !== 'fauna') walkGlbDirs(baseDir, full, out);
    } else if (entry.isFile() && entry.name.endsWith('.glb')) {
      hasGlb = true;
    }
  }
  if (hasGlb && curDir !== baseDir) {
    out.push(curDir);
  }
}

export function parseSourceMd(
  text: string,
  relPath: string,
): { meta?: SourceMeta; errors: string[] } {
  const safeText = typeof text === 'string' ? text : '';
  const fields = new Map<string, string>();
  for (const line of safeText.split(/\r?\n/)) {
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

  if (!id) errors.push(`${relPath}: missing 'Id:' field`);
  if (!VALID_KINDS.has(kind)) {
    errors.push(
      `${relPath}: invalid or missing 'Kind:' '${kind}' (expected prop, ruin, station, or craft)`,
    );
  }
  if (!source) errors.push(`${relPath}: missing 'Source:' field (AGENTS.md Rule 5)`);
  if (!licence) errors.push(`${relPath}: missing 'Licence:' field (AGENTS.md Rule 5)`);
  if (!command) errors.push(`${relPath}: missing 'Command:' field (AGENTS.md Rule 5)`);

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

function inspectRuntimeGlb(
  bytes: Uint8Array,
  relPath: string,
): { summary?: ParsedGlbSummary; errors: string[] } {
  if (bytes.byteLength < 20)
    return { errors: [`${relPath}: GLB truncated (${bytes.byteLength} bytes)`] };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC) return { errors: [`${relPath}: invalid GLB magic`] };
  if (dv.getUint32(4, true) !== 2) return { errors: [`${relPath}: unsupported glTF version`] };
  const totalLen = dv.getUint32(8, true);
  if (totalLen !== bytes.byteLength) {
    return {
      errors: [
        `${relPath}: GLB header length ${totalLen} does not match ${bytes.byteLength} bytes`,
      ],
    };
  }
  const jsonLen = dv.getUint32(12, true);
  if (
    dv.getUint32(16, true) !== CHUNK_JSON ||
    jsonLen % 4 !== 0 ||
    20 + jsonLen > bytes.byteLength
  ) {
    return { errors: [`${relPath}: invalid GLB JSON chunk`] };
  }
  let gltf: unknown;
  try {
    gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
  } catch (err) {
    return {
      errors: [
        `${relPath}: malformed GLB JSON: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }
  if (!isRecord(gltf)) return { errors: [`${relPath}: GLB JSON must be an object`] };

  for (const forbidden of ['materials', 'textures', 'images', 'samplers']) {
    const val = Object.hasOwn(gltf, forbidden) ? gltf[forbidden] : undefined;
    if (Array.isArray(val) && val.length > 0) {
      return {
        errors: [`${relPath}: forbidden glTF section '${forbidden}' (models must be colour-free)`],
      };
    }
  }

  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const mesh0 = meshes[0];
  if (!isRecord(mesh0)) return { errors: [`${relPath}: missing meshes[0]`] };
  const prims = Array.isArray(mesh0.primitives) ? mesh0.primitives : [];
  const prim0 = prims[0];
  if (!isRecord(prim0) || !isRecord(prim0.attributes)) {
    return { errors: [`${relPath}: missing meshes[0].primitives[0].attributes`] };
  }
  const posIdx = Object.hasOwn(prim0.attributes, 'POSITION')
    ? prim0.attributes.POSITION
    : undefined;
  if (
    typeof posIdx !== 'number' ||
    !Number.isInteger(posIdx) ||
    posIdx < 0 ||
    posIdx >= accessors.length ||
    !isRecord(accessors[posIdx])
  ) {
    return { errors: [`${relPath}: missing POSITION accessor`] };
  }
  const posAcc = accessors[posIdx] as Record<string, unknown>;
  const vertexCount =
    typeof posAcc.count === 'number' && Number.isInteger(posAcc.count) && posAcc.count >= 0
      ? posAcc.count
      : 0;
  const toFiniteVec3 = (raw: unknown): [number, number, number] => {
    if (!Array.isArray(raw) || raw.length !== 3) return [0, 0, 0];
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const z = Number(raw[2]);
    return [Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0];
  };
  const minArr = toFiniteVec3(posAcc.min);
  const maxArr = toFiniteVec3(posAcc.max);

  const extras =
    isRecord(mesh0.extras) && isRecord(mesh0.extras.arcward) ? mesh0.extras.arcward : null;
  const rawLods = extras && Array.isArray(extras.lods) ? extras.lods : [];
  const lods: { firstIndex: number; indexCount: number }[] = [];
  for (const l of rawLods) {
    if (!isRecord(l)) continue;
    lods.push({ firstIndex: Number(l.firstIndex), indexCount: Number(l.indexCount) });
  }
  const indicesIdx = Object.hasOwn(prim0, 'indices') ? prim0.indices : undefined;
  if (
    lods.length === 0 &&
    typeof indicesIdx === 'number' &&
    Number.isInteger(indicesIdx) &&
    indicesIdx >= 0 &&
    indicesIdx < accessors.length &&
    isRecord(accessors[indicesIdx])
  ) {
    const idxAcc = accessors[indicesIdx] as Record<string, unknown>;
    lods.push({ firstIndex: 0, indexCount: Number(idxAcc.count ?? 0) });
  }
  const radius =
    extras && typeof extras.radius === 'number' && Number.isFinite(extras.radius)
      ? extras.radius
      : Math.hypot(
          Math.max(Math.abs(minArr[0] ?? 0), Math.abs(maxArr[0] ?? 0)),
          Math.max(Math.abs(minArr[1] ?? 0), Math.abs(maxArr[1] ?? 0)),
          Math.max(Math.abs(minArr[2] ?? 0), Math.abs(maxArr[2] ?? 0)),
        );

  return {
    summary: {
      vertexCount,
      lods,
      boundsMin: [minArr[0] ?? 0, minArr[1] ?? 0, minArr[2] ?? 0],
      boundsMax: [maxArr[0] ?? 0, maxArr[1] ?? 0, maxArr[2] ?? 0],
      radius,
    },
    errors: [],
  };
}

function validateLods(
  lods: readonly { firstIndex: number; indexCount: number }[],
  maxTrisPerLod: readonly [number, number, number],
  relGlb: string,
  kindLabel: string,
  errors: string[],
): void {
  if (lods.length !== MODEL_LOD_COUNT) {
    errors.push(`${relGlb}: expected ${MODEL_LOD_COUNT} LODs, found ${lods.length}`);
    return;
  }
  for (let i = 0; i < MODEL_LOD_COUNT; i++) {
    const lod = lods[i];
    const firstIdx = lod?.firstIndex ?? Number.NaN;
    const idxCount = lod?.indexCount ?? Number.NaN;
    if (
      !Number.isInteger(firstIdx) ||
      firstIdx < 0 ||
      firstIdx % 3 !== 0 ||
      !Number.isInteger(idxCount) ||
      idxCount <= 0 ||
      idxCount % 3 !== 0
    ) {
      errors.push(
        `${relGlb}: LOD ${i} has invalid index range (${String(firstIdx)} + ${String(idxCount)})`,
      );
      continue;
    }
    const tris = idxCount / 3;
    const maxTris = maxTrisPerLod[i] as number;
    if (tris > maxTris) {
      errors.push(
        `${relGlb}: LOD ${i} has ${tris} triangles, exceeding limit ${maxTris} for kind '${kindLabel}'`,
      );
    }
  }
}

/** Validates assets/models/ (empty folder with valid manifest.json passes cleanly). */
export function checkModels(root: string): string[] {
  const modelsDir = join(root, 'assets', 'models');
  if (!existsSync(modelsDir)) return [];

  const errors: string[] = [];
  const manifestPath = join(modelsDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return ['assets/models/manifest.json: missing manifest (run `pnpm models check`)'];
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return [
      `assets/models/manifest.json: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  if (
    !isRecord(manifest) ||
    manifest.version !== MODEL_MANIFEST_VERSION ||
    !Array.isArray(manifest.models)
  ) {
    return [
      `assets/models/manifest.json: expected { version: ${MODEL_MANIFEST_VERSION}, models: [...] }`,
    ];
  }

  const dirs: string[] = [];
  walkGlbDirs(modelsDir, modelsDir, dirs);

  const byId = new Map<
    string,
    { file: string; bytes: number; kind: ModelKind; vertexCount: number; lodCount: number }
  >();

  for (const dir of dirs) {
    const relDir = relative(root, dir).split(sep).join('/');
    const sourcePath = join(dir, 'SOURCE.md');
    if (!existsSync(sourcePath)) {
      errors.push(`${relDir}: missing SOURCE.md (AGENTS.md Rule 5)`);
      continue;
    }
    const parsedSource = parseSourceMd(readFileSync(sourcePath, 'utf8'), `${relDir}/SOURCE.md`);
    if (parsedSource.errors.length > 0 || !parsedSource.meta) {
      errors.push(...parsedSource.errors);
      continue;
    }
    const meta = parsedSource.meta;
    const limits = MODEL_CHECK_LIMITS[meta.kind];
    if (meta.materials.length > limits.maxMaterials) {
      errors.push(
        `${relDir}: ${meta.materials.length} materials exceeds limit ${limits.maxMaterials} for kind '${meta.kind}'`,
      );
    }

    const glbs = readdirSync(dir)
      .filter((f) => f.endsWith('.glb'))
      .sort();
    if (glbs.length !== 1) {
      errors.push(
        `${relDir}: expected 1 runtime .glb file, found ${glbs.length} (${glbs.join(', ')})`,
      );
      continue;
    }
    const glbName = glbs[0] as string;
    const glbPath = join(dir, glbName);
    const relGlbFromModels = relative(modelsDir, glbPath).split(sep).join('/');
    const relGlb = `${relDir}/${glbName}`;
    const bytes = readFileSync(glbPath);

    if (bytes.byteLength > limits.maxFileBytes) {
      errors.push(
        `${relGlb}: size ${bytes.byteLength} bytes exceeds limit ${limits.maxFileBytes} bytes for kind '${meta.kind}'`,
      );
    }

    const hash8 = sha256Prefix8(bytes);
    if (!glbName.endsWith(`.${hash8}.glb`)) {
      errors.push(
        `${relGlb}: filename hash does not match SHA-256 prefix '${hash8}' (re-run \`pnpm models import\`)`,
      );
    }

    const glbInfo = inspectRuntimeGlb(bytes, relGlb);
    if (glbInfo.errors.length > 0 || !glbInfo.summary) {
      errors.push(...glbInfo.errors);
      continue;
    }

    validateLods(glbInfo.summary.lods, limits.maxTrianglesPerLod, relGlb, meta.kind, errors);

    if (byId.has(meta.id)) {
      errors.push(`${relDir}: duplicate model id '${meta.id}'`);
      continue;
    }
    byId.set(meta.id, {
      file: relGlbFromModels,
      bytes: bytes.byteLength,
      kind: meta.kind,
      vertexCount: glbInfo.summary.vertexCount,
      lodCount: glbInfo.summary.lods.length,
    });
  }

  // Verify manifest.json matches discovered models exactly.
  const manifestEntries = manifest.models as unknown[];
  const seenManifestIds = new Set<string>();
  for (const rawEntry of manifestEntries) {
    if (!isRecord(rawEntry) || !Object.hasOwn(rawEntry, 'id') || typeof rawEntry.id !== 'string') {
      errors.push('assets/models/manifest.json: entry is missing string id');
      continue;
    }
    const id = rawEntry.id;
    if (seenManifestIds.has(id)) {
      errors.push(`assets/models/manifest.json: duplicate entry for model '${id}'`);
      continue;
    }
    seenManifestIds.add(id);
    const actual = byId.get(id);
    if (!actual) {
      errors.push(
        `assets/models/manifest.json: entry '${id}' has no matching model folder under assets/models/`,
      );
      continue;
    }
    const entryFile = Object.hasOwn(rawEntry, 'file') ? rawEntry.file : undefined;
    const entryBytes = Object.hasOwn(rawEntry, 'bytes') ? rawEntry.bytes : undefined;
    const entryKind = Object.hasOwn(rawEntry, 'kind') ? rawEntry.kind : undefined;
    const entryVertexCount = Object.hasOwn(rawEntry, 'vertexCount')
      ? rawEntry.vertexCount
      : undefined;
    if (entryFile !== actual.file) {
      errors.push(
        `assets/models/manifest.json: entry '${id}' file '${String(entryFile)}' does not match '${actual.file}'`,
      );
    }
    if (entryBytes !== actual.bytes) {
      errors.push(
        `assets/models/manifest.json: entry '${id}' bytes ${String(entryBytes)} does not match ${actual.bytes}`,
      );
    }
    if (entryKind !== actual.kind) {
      errors.push(
        `assets/models/manifest.json: entry '${id}' kind '${String(entryKind)}' does not match '${actual.kind}'`,
      );
    }
    if (entryVertexCount !== actual.vertexCount) {
      errors.push(
        `assets/models/manifest.json: entry '${id}' vertexCount ${String(entryVertexCount)} does not match ${actual.vertexCount}`,
      );
    }
  }
  for (const id of byId.keys()) {
    if (!seenManifestIds.has(id)) {
      errors.push(
        `assets/models/manifest.json: missing entry for discovered model '${id}' (run \`pnpm models check\`)`,
      );
    }
  }

  errors.push(...checkFaunaModels(root));
  return errors;
}

const hasMagic = (b: Uint8Array, pre: readonly number[]) =>
  b.byteLength >= pre.length && pre.every((v, i) => b[i] === v);
const isSafeRelPath = (rel: unknown): rel is string =>
  typeof rel === 'string' &&
  rel.length > 0 &&
  !rel.startsWith('/') &&
  !rel.includes('..') &&
  !rel.includes('\\');

const FAUNA_SKIN_CHECKS: readonly [string, number, readonly number[]][] = [
  ['normalBc', FAUNA_NORMAL_MAX_BYTES, KTX2_PREFIX],
  ['mrBc', FAUNA_MR_MAX_BYTES, KTX2_PREFIX],
  ['normalFallback', FAUNA_NORMAL_MAX_BYTES * 2, PNG_PREFIX],
  ['mrFallback', FAUNA_MR_MAX_BYTES * 2, PNG_PREFIX],
];

/** Validates `assets/models/fauna/` against `manifest.json`, Rule 5 provenance, and skin digests. */
export function checkFaunaModels(root: string): string[] {
  const faunaDir = join(root, 'assets', 'models', 'fauna');
  if (!existsSync(faunaDir)) return [];
  const pfx = 'assets/models/fauna';
  const mf = `${pfx}/manifest.json`;
  const manifestPath = join(faunaDir, 'manifest.json');
  if (!existsSync(manifestPath)) return [`${mf}: missing fauna manifest`];
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return [`${mf}: invalid JSON: ${String(err)}`];
  }
  if (
    !isRecord(manifest) ||
    manifest.version !== MODEL_MANIFEST_VERSION ||
    !Array.isArray(manifest.models)
  ) {
    return [`${mf}: expected { version: ${MODEL_MANIFEST_VERSION}, models: [...] }`];
  }
  const [errors, seenIds, listedGlbs] = [[] as string[], new Set<string>(), new Set<string>()];
  const limits = MODEL_CHECK_LIMITS.prop;
  let totalBytes = 0;

  for (const raw of manifest.models as unknown[]) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) {
      errors.push(`${mf}: entry missing string id`);
      continue;
    }
    const id = raw.id;
    if (seenIds.has(id)) {
      errors.push(`${mf}: duplicate entry '${id}'`);
      continue;
    }
    seenIds.add(id);
    if (typeof raw.plan !== 'string' || !VALID_FAUNA_PLANS.has(raw.plan)) {
      errors.push(`${mf}: '${id}' invalid plan '${String(raw.plan)}'`);
      continue;
    }
    if (!isSafeRelPath(raw.file) || !raw.file.endsWith('.glb')) {
      errors.push(`${mf}: '${id}' invalid file '${String(raw.file)}'`);
      continue;
    }
    listedGlbs.add(raw.file);
    const [glbPath, relGlb] = [join(faunaDir, raw.file), `${pfx}/${raw.file}`];
    if (!existsSync(glbPath)) {
      errors.push(`${relGlb}: missing GLB file referenced by manifest`);
      continue;
    }
    const glbBytes = readFileSync(glbPath);
    totalBytes += glbBytes.byteLength;
    if (raw.bytes !== glbBytes.byteLength) errors.push(`${relGlb}: bytes mismatch`);
    if (glbBytes.byteLength > limits.maxFileBytes) errors.push(`${relGlb}: size exceeds limit`);
    const hash8 = sha256Prefix8(glbBytes);
    if (!raw.file.endsWith(`.${hash8}.glb`)) errors.push(`${relGlb}: filename hash != '${hash8}'`);
    const info = inspectRuntimeGlb(glbBytes, relGlb);
    if (info.errors.length > 0 || !info.summary) errors.push(...info.errors);
    else {
      if (raw.vertexCount !== info.summary.vertexCount)
        errors.push(`${relGlb}: vertexCount mismatch`);
      validateLods(info.summary.lods, limits.maxTrianglesPerLod, relGlb, 'fauna', errors);
    }
    const [entryDir, relDir] = [
      join(glbPath, '..'),
      relative(root, join(glbPath, '..')).split(sep).join('/'),
    ];
    const [srcPath, promptPath] = [join(entryDir, 'SOURCE.md'), join(entryDir, 'prompt.json')];
    if (!existsSync(srcPath)) errors.push(`${relDir}: missing SOURCE.md (AGENTS.md Rule 5)`);
    else {
      const txt = readFileSync(srcPath, 'utf8');
      for (const req of ['Id:', 'Source:', 'Licence:', 'Command:'])
        if (!txt.includes(req)) errors.push(`${relDir}/SOURCE.md: missing '${req}' field`);
    }
    if (!existsSync(promptPath)) errors.push(`${relDir}: missing prompt.json (Rule 5 provenance)`);
    else {
      try {
        const doc = JSON.parse(readFileSync(promptPath, 'utf8'));
        if (
          !isRecord(doc) ||
          typeof doc.prompt !== 'string' ||
          typeof doc.sourceSha256 !== 'string'
        )
          errors.push(`${relDir}/prompt.json: missing required provenance fields`);
      } catch {
        errors.push(`${relDir}/prompt.json: invalid JSON`);
      }
    }
    if (isRecord(raw.skin)) {
      for (const [key, maxB, magic] of FAUNA_SKIN_CHECKS) {
        const ref = raw.skin[key];
        if (!isRecord(ref) || !isSafeRelPath(ref.file) || typeof ref.sha256 !== 'string') {
          errors.push(`${mf}: '${id}' invalid skin.${key}`);
          continue;
        }
        const fp = join(faunaDir, ref.file);
        const relS = `${pfx}/${ref.file}`;
        if (!existsSync(fp)) {
          errors.push(`${relS}: missing skin file`);
          continue;
        }
        const sb = readFileSync(fp);
        totalBytes += sb.byteLength;
        if (ref.bytes !== sb.byteLength) errors.push(`${relS}: bytes mismatch`);
        if (sb.byteLength > maxB) errors.push(`${relS}: size ${sb.byteLength} exceeds ${maxB} B`);
        if (!hasMagic(sb, magic)) errors.push(`${relS}: invalid header for ${key}`);
        if (createHash('sha256').update(sb).digest('hex') !== ref.sha256)
          errors.push(`${relS}: SHA-256 mismatch`);
      }
    }
  }
  const dirs: string[] = [];
  walkGlbDirs(faunaDir, faunaDir, dirs);
  for (const d of dirs) {
    for (const f of readdirSync(d).filter((n) => n.endsWith('.glb'))) {
      const rel = relative(faunaDir, join(d, f)).split(sep).join('/');
      if (!listedGlbs.has(rel)) errors.push(`${pfx}/${rel}: unlisted fauna GLB`);
    }
  }
  if (totalBytes > FAUNA_PACK_MAX_BYTES)
    errors.push(`${pfx}: total ${totalBytes} B exceeds ${FAUNA_PACK_MAX_BYTES} B`);
  return errors;
}

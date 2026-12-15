// Sculpted articulated Wave 44-B Arcward Explorer Suit recipe (`tools/models/src/recipes/explorer-suit.ts`).
// Authors a colour-free 3-LOD runtime `.glb` (`MODEL_VERTEX_LAYOUT`, bone IDs `0..11` in `MODEL_MASK.spare`)
// paired with Design 71 colour-free woven fabric + brushed alloy PBR relief maps.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { MODEL_LIMITS, MODEL_MASK, MODEL_MASK_BYTES, type SourceMesh } from '@arcward/core';
import { encodeModelGlb } from '../glb/glb.ts';
import { bakeMasks } from '../glb/masks.ts';
import { compressGlbWithMeshopt } from '../meshopt.ts';
import { projectUvs, simplifyQemFast } from '../sculpt/index.ts';
import {
  buildExplorerParts,
  EXPLORER_SUIT_BONE,
  type ExplorerSuitBoneId,
  type SuitPartSpec,
} from './explorer-suit-parts.ts';
import {
  EXPLORER_RELIEF_PROMPT,
  EXPLORER_RELIEF_ROUGHNESS,
  generateExplorerReliefPlate,
  type PackedExplorerRelief,
  packExplorerSuitRelief,
} from './explorer-suit-relief.ts';

export { EXPLORER_SUIT_BONE, type ExplorerSuitBoneId };

export const EXPLORER_SUIT_MODEL_ID = 'explorer/explorer-suit';
export const EXPLORER_SUIT_MATERIALS = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'marking',
  'glass',
] as const;

export interface ExplorerSuitBuildResult {
  readonly glb: Uint8Array;
  readonly meshoptGlb: Uint8Array;
  readonly mesh: SourceMesh;
  readonly masks: Uint8Array;
  readonly boneIds: Uint8Array;
  readonly lods: readonly [SourceMesh, SourceMesh, SourceMesh];
  readonly triangleCounts: readonly [number, number, number];
  readonly vertexCount: number;
  readonly boundsM: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
}

export interface PublishExplorerSuitOptions {
  readonly outDir: string;
  readonly runtimeBytesPath?: string;
  readonly plateRgb24?: Uint8Array;
  readonly plateSize?: number;
  readonly sourceSha256?: string;
  readonly generatorModel?: string;
  readonly generatedDate?: string;
  readonly command?: string;
}

export interface PublishExplorerSuitResult {
  readonly outDir: string;
  readonly glbPath: string;
  readonly glbFile: string;
  readonly glbSha256: string;
  readonly suit: ExplorerSuitBuildResult;
  readonly relief: PackedExplorerRelief;
  readonly totalBytes: number;
}

function mergePartLods(parts: readonly SuitPartSpec[]): {
  readonly combinedMesh: SourceMesh;
  readonly boneIds: Uint8Array;
  readonly lodIndices: readonly [Uint32Array, Uint32Array, Uint32Array];
} {
  let totalVerts = 0;
  for (const part of parts) totalVerts += Math.floor(part.mesh.positions.length / 3);

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const materialIds = new Uint8Array(totalVerts);
  const boneIds = new Uint8Array(totalVerts);
  const lodLists: [number[], number[], number[]] = [[], [], []];

  let vOffset = 0;
  for (const part of parts) {
    const vc = Math.floor(part.mesh.positions.length / 3);
    positions.set(part.mesh.positions, vOffset * 3);
    normals.set(part.mesh.normals, vOffset * 3);
    materialIds.set(part.mesh.materialIds, vOffset);
    boneIds.fill(part.boneId, vOffset, vOffset + vc);

    let prev = part.mesh;
    for (let lvl = 0; lvl < 3; lvl++) {
      const target = part.lodTargets[lvl] ?? 12;
      const qem = simplifyQemFast(prev, target);
      const dst = lodLists[lvl] as number[];
      for (let k = 0; k < qem.mesh.indices.length; k++) {
        dst.push((qem.mesh.indices[k] ?? 0) + vOffset);
      }
      prev = qem.mesh;
    }
    vOffset += vc;
  }

  let minY = Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < totalVerts; i++) {
    const x = positions[i * 3] ?? 0;
    const y = positions[i * 3 + 1] ?? 0;
    const z = positions[i * 3 + 2] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const shiftX = -0.5 * (minX + maxX);
  const shiftY = -minY;
  const shiftZ = -0.5 * (minZ + maxZ);
  for (let i = 0; i < totalVerts; i++) {
    positions[i * 3] = (positions[i * 3] ?? 0) + shiftX;
    positions[i * 3 + 1] = (positions[i * 3 + 1] ?? 0) + shiftY;
    positions[i * 3 + 2] = (positions[i * 3 + 2] ?? 0) + shiftZ;
  }

  const combinedMesh: SourceMesh = {
    positions,
    normals,
    uvs: projectUvs(positions, normals, 'cylindrical'),
    materialIds,
    indices: new Uint32Array(lodLists[0]),
  };
  return {
    combinedMesh,
    boneIds,
    lodIndices: [
      new Uint32Array(lodLists[0]),
      new Uint32Array(lodLists[1]),
      new Uint32Array(lodLists[2]),
    ],
  };
}

function compactUnusedVertices(
  mesh: SourceMesh,
  boneIds: Uint8Array,
  lods: readonly [Uint32Array, Uint32Array, Uint32Array],
): {
  readonly mesh: SourceMesh;
  readonly boneIds: Uint8Array;
  readonly lods: readonly [Uint32Array, Uint32Array, Uint32Array];
} {
  const oldCount = Math.floor(mesh.positions.length / 3);
  const remap = new Int32Array(oldCount);
  remap.fill(-1);
  let nextId = 0;
  for (const idxArr of lods) {
    for (let i = 0; i < idxArr.length; i++) {
      const v = idxArr[i] ?? 0;
      if (v < oldCount && remap[v] === -1) remap[v] = nextId++;
    }
  }
  const positions = new Float32Array(nextId * 3);
  const normals = new Float32Array(nextId * 3);
  const uvs = new Float32Array(nextId * 2);
  const materialIds = new Uint8Array(nextId);
  const outBones = new Uint8Array(nextId);
  for (let old = 0; old < oldCount; old++) {
    const nv = remap[old] ?? -1;
    if (nv < 0) continue;
    positions[nv * 3] = mesh.positions[old * 3] ?? 0;
    positions[nv * 3 + 1] = mesh.positions[old * 3 + 1] ?? 0;
    positions[nv * 3 + 2] = mesh.positions[old * 3 + 2] ?? 0;
    normals[nv * 3] = mesh.normals[old * 3] ?? 0;
    normals[nv * 3 + 1] = mesh.normals[old * 3 + 1] ?? 0;
    normals[nv * 3 + 2] = mesh.normals[old * 3 + 2] ?? 0;
    uvs[nv * 2] = mesh.uvs[old * 2] ?? 0;
    uvs[nv * 2 + 1] = mesh.uvs[old * 2 + 1] ?? 0;
    materialIds[nv] = mesh.materialIds[old] ?? 0;
    outBones[nv] = boneIds[old] ?? 0;
  }
  const remappedLods = lods.map((arr) => {
    const out = new Uint32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = remap[arr[i] ?? 0] ?? 0;
    return out;
  }) as [Uint32Array, Uint32Array, Uint32Array];
  return {
    mesh: { positions, normals, uvs, materialIds, indices: remappedLods[0] },
    boneIds: outBones,
    lods: remappedLods,
  };
}

/** Builds the colour-free 3-LOD sculpted Explorer Suit `.glb` and Meshopt runtime payload. */
export function buildExplorerSuitRecipe(): ExplorerSuitBuildResult {
  const parts = buildExplorerParts();
  const { combinedMesh, boneIds: rawBones, lodIndices } = mergePartLods(parts);

  const limits = MODEL_LIMITS.prop.maxTrianglesPerLod;
  const rawLodIndices: [Uint32Array, Uint32Array, Uint32Array] = [
    lodIndices[0],
    lodIndices[1],
    lodIndices[2],
  ];
  for (let lvl = 0; lvl < 3; lvl++) {
    const cap = limits[lvl] as number;
    if ((rawLodIndices[lvl]?.length ?? 0) / 3 > cap) {
      rawLodIndices[lvl] = simplifyQemFast(
        { ...combinedMesh, indices: rawLodIndices[lvl] as Uint32Array },
        cap,
      ).mesh.indices;
    }
  }

  const compacted = compactUnusedVertices(combinedMesh, rawBones, rawLodIndices);
  const finalMesh = compacted.mesh;
  const boneIds = compacted.boneIds;
  const vertCount = Math.floor(finalMesh.positions.length / 3);

  const masks = bakeMasks(finalMesh);
  for (let i = 0; i < vertCount; i++) {
    masks[i * MODEL_MASK_BYTES + MODEL_MASK.spare] = boneIds[i] ?? 0;
  }

  const finalLods: [SourceMesh, SourceMesh, SourceMesh] = [
    { ...finalMesh, indices: compacted.lods[0] },
    { ...finalMesh, indices: compacted.lods[1] },
    { ...finalMesh, indices: compacted.lods[2] },
  ];

  const n0 = finalLods[0].indices.length;
  const n1 = finalLods[1].indices.length;
  const n2 = finalLods[2].indices.length;
  const allIdx = new Uint32Array(n0 + n1 + n2);
  allIdx.set(finalLods[0].indices, 0);
  allIdx.set(finalLods[1].indices, n0);
  allIdx.set(finalLods[2].indices, n0 + n1);

  const glb = encodeModelGlb({ ...finalMesh, indices: allIdx }, masks, {
    lods: [
      { firstIndex: 0, indexCount: n0 },
      { firstIndex: n0, indexCount: n1 },
      { firstIndex: n0 + n1, indexCount: n2 },
    ],
  });
  const meshoptGlb = compressGlbWithMeshopt(glb).bytes;

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertCount; i++) {
    for (let a = 0; a < 3; a++) {
      const v = finalMesh.positions[i * 3 + a] ?? 0;
      if (v < (min[a] ?? 0)) min[a] = v;
      if (v > (max[a] ?? 0)) max[a] = v;
    }
  }

  return {
    glb,
    meshoptGlb,
    mesh: finalMesh,
    masks,
    boneIds,
    lods: finalLods,
    triangleCounts: [(n0 / 3) | 0, (n1 / 3) | 0, (n2 / 3) | 0],
    vertexCount: vertCount,
    boundsM: { min, max },
  };
}

/** Publishes `assets/models/explorer/**` and optional lazy runtime bytes module. */
export function publishExplorerSuitAssets(
  opts: PublishExplorerSuitOptions,
): PublishExplorerSuitResult {
  const outDir = resolve(opts.outDir);
  mkdirSync(outDir, { recursive: true });
  for (const existing of readdirSync(outDir)) {
    if (existing.endsWith('.glb')) unlinkSync(join(outDir, existing));
  }

  const suit = buildExplorerSuitRecipe();
  const glbSha256 = createHash('sha256').update(suit.meshoptGlb).digest('hex');
  const glbFile = `explorer-suit.${glbSha256.slice(0, 8)}.glb`;
  const glbPath = join(outDir, glbFile);
  writeFileSync(glbPath, suit.meshoptGlb);

  const plate =
    opts.plateRgb24 && opts.plateSize
      ? {
          rgb24: opts.plateRgb24,
          size: opts.plateSize,
          sourceSha256:
            opts.sourceSha256 ?? createHash('sha256').update(opts.plateRgb24).digest('hex'),
        }
      : generateExplorerReliefPlate();
  const relief = packExplorerSuitRelief(plate.rgb24, plate.size, {
    sourceSha256: plate.sourceSha256,
  });

  const skinFiles: readonly [string, Uint8Array][] = [
    ['explorer-suit.normal.ktx2', relief.normalKtx2],
    ['explorer-suit.mr.ktx2', relief.mrKtx2],
    ['explorer-suit.normal.png', relief.normalPng],
    ['explorer-suit.mr.png', relief.mrPng],
  ];
  for (const [name, bytes] of skinFiles) writeFileSync(join(outDir, name), bytes);

  const generatedDate = opts.generatedDate ?? '2026-12-13';
  const command =
    opts.command ?? 'node tools/models/src/recipes/explorer-suit.ts --out assets/models/explorer';
  const generatorModel = opts.generatorModel ?? 'nano-banana-3-offline-fallback';

  writeFileSync(
    join(outDir, 'prompt.json'),
    `${JSON.stringify(
      {
        id: EXPLORER_SUIT_MODEL_ID,
        kind: 'explorer-suit-relief',
        generatorModel,
        generatedDate,
        licence: 'CC0-1.0',
        prompt: EXPLORER_RELIEF_PROMPT,
        sourceSha256: relief.sourceSha256,
        resolution: [plate.size, plate.size],
        outputResolution: {
          bc5: [relief.size, relief.size],
          fallback: [relief.fallbackSize, relief.fallbackSize],
        },
        converter: {
          tool: 'tools/models/src/recipes/explorer-suit-relief.ts',
          normalStrength: 2.8,
          heightInvert: false,
          repairSeam: relief.repaired,
          roughnessProfile: EXPLORER_RELIEF_ROUGHNESS,
        },
        seamlessMetrics: {
          seamRatioH: relief.seamless.seamRatioH,
          seamRatioV: relief.seamless.seamRatioV,
          crossEnergyRatio: relief.seamless.crossEnergyRatio,
          tiltMagnitude: relief.seamless.tiltMagnitude,
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  writeFileSync(
    join(outDir, 'SOURCE.md'),
    [
      `# ${EXPLORER_SUIT_MODEL_ID}`,
      '',
      `- Id: ${EXPLORER_SUIT_MODEL_ID}`,
      '- Kind: prop',
      '- Source: Wave 44-A sculpted articulated rig + colour-free woven fabric & brushed alloy relief (see prompt.json)',
      '- Licence: CC0-1.0',
      `- Materials: ${EXPLORER_SUIT_MATERIALS.join(', ')}`,
      `- File: ${glbFile}`,
      `- SourceSha256: ${relief.sourceSha256}`,
      `- Lods: ${suit.triangleCounts.join(' / ')} triangles (${suit.vertexCount} vertices)`,
      `- SeamlessMetrics: seamRatioH=${relief.seamless.seamRatioH}, seamRatioV=${relief.seamless.seamRatioV}, crossEnergyRatio=${relief.seamless.crossEnergyRatio}, tiltMagnitude=${relief.seamless.tiltMagnitude}`,
      `- Command: ${command}`,
      '',
    ].join('\n'),
    'utf8',
  );

  const totalBytes =
    suit.meshoptGlb.byteLength + skinFiles.reduce((s, [, b]) => s + b.byteLength, 0);
  writeFileSync(
    join(outDir, 'README.md'),
    [
      '# Arcward Explorer Suit (Wave 44-B)',
      '',
      'Sculpted 3-LOD colour-free articulated Explorer Suit (`.glb`) and colour-free BC5 KTX2 / RGB8 PNG fabric + alloy relief textures.',
      `Total binary footprint: **${(totalBytes / 1024).toFixed(1)} KB** (Meshopt runtime GLB: **${(suit.meshoptGlb.byteLength / 1024).toFixed(1)} KB**).`,
      '',
      '| Asset | Purpose | Size |',
      '| --- | --- | --- |',
      `| \`${glbFile}\` | 3-LOD runtime GLB (${suit.triangleCounts.join(' / ')} tris, ${suit.vertexCount} verts) | ${(suit.meshoptGlb.byteLength / 1024).toFixed(1)} KB |`,
      `| \`explorer-suit.normal.ktx2\` | ${relief.size}px BC5 tangent normal relief | ${(relief.normalKtx2.byteLength / 1024).toFixed(1)} KB |`,
      `| \`explorer-suit.mr.ktx2\` | ${relief.size}px BC5 metallic/roughness relief | ${(relief.mrKtx2.byteLength / 1024).toFixed(1)} KB |`,
      `| \`explorer-suit.normal.png\` | ${relief.fallbackSize}px RGB8 PNG normal fallback | ${(relief.normalPng.byteLength / 1024).toFixed(1)} KB |`,
      `| \`explorer-suit.mr.png\` | ${relief.fallbackSize}px RGB8 PNG MR fallback | ${(relief.mrPng.byteLength / 1024).toFixed(1)} KB |`,
      '',
    ].join('\n'),
    'utf8',
  );

  if (opts.runtimeBytesPath) {
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
    writeFileSync(
      resolve(opts.runtimeBytesPath),
      [
        '// Generated by tools/models/src/recipes/explorer-suit.ts; do not edit by hand.',
        `export const EXPLORER_SUIT_GLB_MESHOPT_B64 = '${b64(suit.meshoptGlb)}';`,
        `export const EXPLORER_SUIT_NORMAL_KTX2_B64 = '${b64(relief.runtimeNormalKtx2)}';`,
        `export const EXPLORER_SUIT_MR_KTX2_B64 = '${b64(relief.runtimeMrKtx2)}';`,
        '',
      ].join('\n'),
      'utf8',
    );
  }

  return { outDir, glbPath, glbFile, glbSha256, suit, relief, totalBytes };
}

function runCliIfMain(): void {
  const args = process.argv.slice(2);
  let outDir = 'assets/models/explorer';
  let runtimeBytesPath: string | undefined;
  let platePath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) outDir = args[++i] as string;
    else if (args[i] === '--write-bytes' && args[i + 1]) runtimeBytesPath = args[++i] as string;
    else if (args[i] === '--plate' && args[i + 1]) platePath = args[++i] as string;
  }
  let plateRgb24: Uint8Array | undefined;
  let plateSize: number | undefined;
  if (platePath && existsSync(platePath)) {
    const raw = readFileSync(platePath);
    const side = Math.round(Math.sqrt(raw.byteLength / 3));
    if (side * side * 3 === raw.byteLength) {
      plateRgb24 = new Uint8Array(raw);
      plateSize = side;
    }
  }
  const res = publishExplorerSuitAssets({ outDir, runtimeBytesPath, plateRgb24, plateSize });
  process.stdout.write(
    `Published ${res.glbFile} (${res.suit.triangleCounts.join('/')} tris, ${(res.totalBytes / 1024).toFixed(1)} KB total)\n`,
  );
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isEntry) runCliIfMain();

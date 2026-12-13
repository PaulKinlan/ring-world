// Offline colour-free tintable UV fauna skin packer & Meshopt fauna pack builder
// (Design 71 §3.2 & §4, task models-fauna-nano-banana-skins; Node built-ins only).
import { execFileSync } from 'node:child_process';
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
import {
  buildFaunaGlb,
  FAUNA_BODY_PLANS,
  FAUNA_MODELS_MANIFEST_VERSION,
  type FaunaBodyPlan,
  type FaunaImportNodeInput,
  type FaunaModelEntry,
} from './fauna-import.ts';
import {
  addUpsampledGrad,
  type Bc4RdoConfig,
  boxDownsampleFloat,
  downsampleRgPlanes,
  encodeBc5Plane,
  FAUNA_EXACT_RDO,
  FAUNA_MR_RDO,
  FAUNA_NORMAL_RDO,
  type FaunaSkinSeamlessMetrics,
  measureSkinSeamless,
  repairSkinSeam,
  rgb24ToLinearLuma,
  round4,
  scharrGrad,
  toroidalGaussianBlur,
  writeBc5Ktx2,
  writeRgbPng,
} from './fauna-skin-codec.ts';
import { compressGlbWithMeshopt } from './meshopt.ts';

export type { FaunaSkinSeamlessMetrics } from './fauna-skin-codec.ts';

export const FAUNA_SKIN_BC5_SIZE = 512;
export const FAUNA_SKIN_FALLBACK_SIZE = 256;
export const FAUNA_SKIN_NORMAL_MAX_BYTES = 160_000;
export const FAUNA_SKIN_MR_MAX_BYTES = 90_000;
export const FAUNA_PACK_MAX_BYTES = 2_500_000;
export const FAUNA_SKIN_GLOBAL_SUFFIX =
  'Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.';

export interface FaunaRoughnessProfile {
  readonly baseRoughness: number;
  readonly cavityBoost: number;
  readonly slopeRoughen: number;
  readonly microDetailWeight: number;
  readonly minRoughness: number;
  readonly maxRoughness: number;
}

export interface FaunaSkinSpec {
  readonly plan: FaunaBodyPlan;
  readonly planIndex: number;
  readonly id: string;
  readonly grounded: boolean;
  readonly normalStrength: number;
  readonly repairSeam: boolean;
  readonly roughnessProfile: FaunaRoughnessProfile;
  readonly promptLead: string;
}

export interface FaunaSkinFileRef {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface FaunaSkinManifestRef {
  readonly width: number;
  readonly fallbackWidth: number;
  readonly normalBc: FaunaSkinFileRef;
  readonly mrBc: FaunaSkinFileRef;
  readonly normalFallback: FaunaSkinFileRef;
  readonly mrFallback: FaunaSkinFileRef;
}

export interface FaunaModelManifestEntryWithSkin extends FaunaModelEntry {
  readonly skin?: FaunaSkinManifestRef;
}

export interface PackFaunaSkinOptions {
  readonly normalStrength?: number;
  readonly repairSeam?: boolean;
  readonly allowSeamFailure?: boolean;
  readonly roughnessProfile?: FaunaRoughnessProfile;
}

export interface PackedFaunaSkin {
  readonly plan: FaunaBodyPlan;
  readonly size: number;
  readonly fallbackSize: number;
  readonly normalKtx2: Uint8Array;
  readonly mrKtx2: Uint8Array;
  readonly normalPng: Uint8Array;
  readonly mrPng: Uint8Array;
  readonly seamless: FaunaSkinSeamlessMetrics;
  readonly repaired: boolean;
  readonly normalPsnrDb: number;
  readonly mrPsnrDb: number;
  readonly meanNx: number;
  readonly meanNy: number;
}

export interface BuildMeshoptFaunaPackOptions {
  readonly outDir: string;
  readonly platesByPlan: Record<
    FaunaBodyPlan,
    { readonly rgb24: Uint8Array; readonly size: number; readonly sourceSha256: string }
  >;
  readonly meshesByPlan: Record<FaunaBodyPlan, readonly FaunaImportNodeInput[]>;
  readonly generatedDate?: string;
  readonly command?: string;
}

export interface BuildMeshoptFaunaPackResult {
  readonly outDir: string;
  readonly manifestPath: string;
  readonly totalBytes: number;
  readonly entries: readonly FaunaModelManifestEntryWithSkin[];
  readonly maxPositionErrorM: number;
  readonly skinsByPlan: Record<FaunaBodyPlan, PackedFaunaSkin>;
}

const makeRoughness = (
  baseRoughness: number,
  cavityBoost: number,
  slopeRoughen: number,
  microDetailWeight: number,
  minRoughness: number,
  maxRoughness: number,
): FaunaRoughnessProfile => ({
  baseRoughness,
  cavityBoost,
  slopeRoughen,
  microDetailWeight,
  minRoughness,
  maxRoughness,
});

export const FAUNA_SKIN_SPECS: Record<FaunaBodyPlan, FaunaSkinSpec> = {
  grazer: {
    plan: 'grazer',
    planIndex: 0,
    id: 'fauna/grazer',
    grounded: true,
    normalStrength: 3.0,
    repairSeam: true,
    roughnessProfile: makeRoughness(0.72, 0.16, 0.08, 0.05, 0.58, 0.88),
    promptLead:
      'Seamless animal-hide micro-relief texture of dense directional velvety fur tufts flowing horizontally left-to-right, subtle organic dappled shoulder-stripe ridge patterns transitioning into finer soft undercoat grain, crisp fine hair-clump micro-strands.',
  },
  glider: {
    plan: 'glider',
    planIndex: 1,
    id: 'fauna/glider',
    grounded: false,
    normalStrength: 2.8,
    repairSeam: false,
    roughnessProfile: makeRoughness(0.44, 0.14, 0.08, 0.05, 0.32, 0.62),
    promptLead:
      'Seamless avian-alien wing plumage relief texture of tightly overlapping aerodynamic covert feathers and elongated primary feather vanes with fine parallel barbule striations, prominent central rachis shafts, and delicate scalloped trailing edges.',
  },
  shoaler: {
    plan: 'shoaler',
    planIndex: 2,
    id: 'fauna/shoaler',
    grounded: false,
    normalStrength: 2.4,
    repairSeam: false,
    roughnessProfile: makeRoughness(0.21, 0.12, 0.06, 0.04, 0.14, 0.36),
    promptLead:
      'Seamless hydrodynamic aquatic skin relief texture of sleek overlapping diamond-shaped wet scales aligned left-to-right in tight imbricated rows, crisp raised glossy scale rims, subtle longitudinal lateral-line sensory ridge band, fine pearlescent micro-striations.',
  },
  burrower: {
    plan: 'burrower',
    planIndex: 3,
    id: 'fauna/burrower',
    grounded: true,
    normalStrength: 3.4,
    repairSeam: false,
    roughnessProfile: makeRoughness(0.3, 0.28, 0.12, 0.05, 0.2, 0.66),
    promptLead:
      'Seamless armored arthropod-like alien carapace relief texture of overlapping segmented chitinous armor plates with deep bevelled hinge seams, fine mineral-pitted surface micro-grain, directional burrowing abrasion scratches, and raised dorsal ridge beads.',
  },
  construct: {
    plan: 'construct',
    planIndex: 4,
    id: 'fauna/construct',
    grounded: false,
    normalStrength: 3.0,
    repairSeam: false,
    roughnessProfile: makeRoughness(0.26, 0.24, 0.1, 0.04, 0.18, 0.56),
    promptLead:
      'Seamless precision-engineered autonomous probe hull skin relief of fine horizontally brushed metallic ceramic-alloy plating, recessed geometric micro-seams, hexagonal access panels, tiny circular sensor ports, and crisp incised geometric non-linguistic telemetry glyphs.',
  },
};

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const sha256Hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Convert a colour-free fauna relief plate into BC5 KTX2 (512) + RGB8 PNG fallback (256) skins. */
export function packFaunaSkinPlanes(
  plan: FaunaBodyPlan,
  rgbPlate: Uint8Array,
  plateSize: number,
  opts: PackFaunaSkinOptions = {},
): PackedFaunaSkin {
  if (
    !Number.isSafeInteger(plateSize) ||
    plateSize < FAUNA_SKIN_FALLBACK_SIZE ||
    plateSize > 4096 ||
    (plateSize & (plateSize - 1)) !== 0
  ) {
    throw new RangeError(`packFaunaSkinPlanes: invalid plateSize ${plateSize}`);
  }
  if (!(rgbPlate instanceof Uint8Array) || rgbPlate.byteLength !== plateSize * plateSize * 3) {
    throw new RangeError(`packFaunaSkinPlanes: expected ${plateSize * plateSize * 3} RGB24 bytes`);
  }
  const spec = FAUNA_SKIN_SPECS[plan];
  const size = Math.min(plateSize, FAUNA_SKIN_BC5_SIZE);
  const fbSize = Math.min(size, FAUNA_SKIN_FALLBACK_SIZE);
  const luma = boxDownsampleFloat(rgb24ToLinearLuma(rgbPlate, plateSize), plateSize, size);
  const n = size * size;
  let sumL = 0;
  for (let i = 0; i < n; i++) sumL += luma[i] ?? 0;
  const meanL = sumL / n;
  const macro = toroidalGaussianBlur(luma, size, Math.max(1, size / 10));
  let h: Float32Array = Float32Array.from(
    { length: n },
    (_, i) => (luma[i] ?? 0) - ((macro[i] ?? meanL) - meanL),
  );
  let repaired = false;
  let seamless = measureSkinSeamless(h, size);
  if (opts.repairSeam ?? spec.repairSeam) {
    h = repairSkinSeam(h, size);
    repaired = true;
    seamless = measureSkinSeamless(h, size);
  }
  if (!seamless.passed && !opts.allowSeamFailure) {
    throw new Error(`fauna skin '${plan}' failed seamlessness gate: ${JSON.stringify(seamless)}`);
  }
  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(n * 0.02)] ?? 0;
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.98))] ?? 1;
  const invSpan = hi > lo + 1e-6 ? 1 / (hi - lo) : 1;
  for (let i = 0; i < n; i++) h[i] = clamp01(((h[i] ?? 0) - lo) * invSpan);

  const [gx0, gy0] = scharrGrad(h, size);
  const gx = gx0.map((v) => v * 0.5);
  const gy = gy0.map((v) => v * 0.5);
  const h1 = boxDownsampleFloat(h, size, size >> 1);
  const [gx1, gy1] = scharrGrad(h1, size >> 1);
  const [gx2, gy2] = scharrGrad(boxDownsampleFloat(h1, size >> 1, size >> 2), size >> 2);
  addUpsampledGrad(gx, gx1, size >> 1, size, 0.35);
  addUpsampledGrad(gy, gy1, size >> 1, size, 0.35);
  addUpsampledGrad(gx, gx2, size >> 2, size, 0.15);
  addUpsampledGrad(gy, gy2, size >> 2, size, 0.15);

  const str = opts.normalStrength ?? spec.normalStrength;
  const [normR, normG] = [new Uint8Array(n), new Uint8Array(n)];
  let [sumNx, sumNy] = [0, 0];
  for (let i = 0; i < n; i++) {
    let [nx, ny, nz] = [-(gx[i] ?? 0) * str, (gy[i] ?? 0) * str, 1];
    const inv = 1 / Math.hypot(nx, ny, nz);
    [nx, ny, nz] = [nx * inv, ny * inv, nz * inv];
    if (nz < 0.05) {
      const s = Math.sqrt(0.9975) / Math.max(1e-6, Math.hypot(nx, ny));
      [nx, ny] = [nx * s, ny * s];
    }
    [sumNx, sumNy] = [sumNx + nx, sumNy + ny];
    normR[i] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
    normG[i] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
  }

  const [hMeso, hBlur] = [
    toroidalGaussianBlur(h, size, Math.max(1, size / 240)),
    toroidalGaussianBlur(h, size, Math.max(2, size / 64)),
  ];
  const [mgx, mgy] = scharrGrad(hMeso, size);
  const rpCfg = opts.roughnessProfile ?? spec.roughnessProfile;
  const [mrR, mrG] = [new Uint8Array(n), new Uint8Array(n)];
  for (let i = 0; i < n; i++) {
    const hm = hMeso[i] ?? 0.5;
    const cav = clamp01(((hBlur[i] ?? hm) - hm) * 3);
    const gm = clamp01(Math.hypot(mgx[i] ?? 0, mgy[i] ?? 0) * 4);
    mrR[i] = Math.round(clamp01(0.5 + (hm - 0.5) * 1.35 - cav * 0.35) * 255);
    const rough =
      rpCfg.baseRoughness +
      cav * rpCfg.cavityBoost +
      gm * rpCfg.slopeRoughen +
      (0.5 - hm) * rpCfg.microDetailWeight;
    mrG[i] = Math.round(Math.max(rpCfg.minRoughness, Math.min(rpCfg.maxRoughness, rough)) * 255);
  }

  const buildChain = (r0: Uint8Array, g0: Uint8Array, isNormal: boolean, rdo: Bc4RdoConfig) => {
    const levels: Uint8Array[] = [];
    let [cR, cG, s, fbR, fbG, psnr0] = [r0, g0, size, r0, g0, 99];
    while (true) {
      const enc = encodeBc5Plane(cR, cG, s, s >= 32 ? rdo : FAUNA_EXACT_RDO);
      if (s === size) psnr0 = enc.psnrDb;
      if (s === fbSize) [fbR, fbG] = [cR, cG];
      levels.push(enc.bytes);
      if (s === 1) break;
      [cR, cG] = downsampleRgPlanes(cR, cG, s, isNormal);
      s >>= 1;
    }
    return {
      ktx2: writeBc5Ktx2(size, levels, isNormal ? 'fauna-normal' : 'fauna-mr'),
      fbR,
      fbG,
      psnr0,
    };
  };

  const nC = buildChain(normR, normG, true, FAUNA_NORMAL_RDO);
  const mC = buildChain(mrR, mrG, false, FAUNA_MR_RDO);
  if (nC.ktx2.byteLength > FAUNA_SKIN_NORMAL_MAX_BYTES) {
    throw new Error(
      `fauna skin '${plan}': normal.ktx2 (${nC.ktx2.byteLength} B) exceeds ${FAUNA_SKIN_NORMAL_MAX_BYTES} B`,
    );
  }
  if (mC.ktx2.byteLength > FAUNA_SKIN_MR_MAX_BYTES) {
    throw new Error(
      `fauna skin '${plan}': mr.ktx2 (${mC.ktx2.byteLength} B) exceeds ${FAUNA_SKIN_MR_MAX_BYTES} B`,
    );
  }

  const fbN = fbSize * fbSize;
  const nRgb = new Uint8Array(fbN * 3);
  const mRgb = new Uint8Array(fbN * 3);
  for (let i = 0; i < fbN; i++) {
    const rx = nC.fbR[i] ?? 128;
    const ry = nC.fbG[i] ?? 128;
    const nx = (rx / 255) * 2 - 1;
    const ny = (ry / 255) * 2 - 1;
    nRgb[i * 3] = rx;
    nRgb[i * 3 + 1] = ry;
    nRgb[i * 3 + 2] = Math.round(
      (Math.sqrt(Math.max(0.0025, 1 - nx * nx - ny * ny)) * 0.5 + 0.5) * 255,
    );
    mRgb[i * 3] = mC.fbR[i] ?? 0;
    mRgb[i * 3 + 1] = mC.fbG[i] ?? 128;
  }

  return {
    plan,
    size,
    fallbackSize: fbSize,
    normalKtx2: nC.ktx2,
    mrKtx2: mC.ktx2,
    normalPng: writeRgbPng(fbSize, nRgb),
    mrPng: writeRgbPng(fbSize, mRgb),
    seamless,
    repaired,
    normalPsnrDb: nC.psnr0,
    mrPsnrDb: mC.psnr0,
    meanNx: round4(sumNx / n),
    meanNy: round4(sumNy / n),
  };
}

/** Build the complete 5-archetype Meshopt GLB + colour-free BC5/PNG skin pack into `outDir`. */
export function buildMeshoptFaunaPack(
  opts: BuildMeshoptFaunaPackOptions,
): BuildMeshoptFaunaPackResult {
  const outDir = resolve(opts.outDir);
  mkdirSync(outDir, { recursive: true });
  const generatedDate = opts.generatedDate ?? '2026-12-13';
  const command = opts.command ?? 'node tools/models/src/fauna-skins.ts --out assets/models/fauna';
  const entries: FaunaModelManifestEntryWithSkin[] = [];
  const skinsByPlan = {} as Record<FaunaBodyPlan, PackedFaunaSkin>;
  let totalBytes = 0;
  let maxPosErr = 0;

  for (const plan of FAUNA_BODY_PLANS) {
    const spec = FAUNA_SKIN_SPECS[plan];
    const plate = opts.platesByPlan[plan];
    const mesh = opts.meshesByPlan[plan];
    const planDir = join(outDir, plan);
    mkdirSync(planDir, { recursive: true });
    for (const stale of readdirSync(planDir)) {
      if (stale.endsWith('.glb')) unlinkSync(join(planDir, stale));
    }
    const built = buildFaunaGlb(mesh, {
      plan,
      facing: 'fauna',
      grounded: spec.grounded,
      ensureOutwardWinding: true,
    });
    const comp = compressGlbWithMeshopt(built.bytes);
    if (comp.maxVertexErrorM > 1e-5) {
      throw new Error(`fauna '${plan}': Meshopt error ${comp.maxVertexErrorM} > 1e-5 m`);
    }
    maxPosErr = Math.max(maxPosErr, comp.maxVertexErrorM);
    const glbFile = `${plan}.${sha256Hex(comp.bytes).slice(0, 8)}.glb`;
    writeFileSync(join(planDir, glbFile), comp.bytes);

    const skin = packFaunaSkinPlanes(plan, plate.rgb24, plate.size, {
      repairSeam: spec.repairSeam,
    });
    skinsByPlan[plan] = skin;
    const skinFiles: readonly [string, Uint8Array][] = [
      [`${plan}.skin.normal.ktx2`, skin.normalKtx2],
      [`${plan}.skin.mr.ktx2`, skin.mrKtx2],
      [`${plan}.skin.normal.png`, skin.normalPng],
      [`${plan}.skin.mr.png`, skin.mrPng],
    ];
    for (const [f, b] of skinFiles) writeFileSync(join(planDir, f), b);
    const ref = (name: string, b: Uint8Array): FaunaSkinFileRef => ({
      file: `${plan}/${name}`,
      bytes: b.byteLength,
      sha256: sha256Hex(b),
    });
    writeFileSync(
      join(planDir, 'prompt.json'),
      `${JSON.stringify(
        {
          id: spec.id,
          kind: 'fauna-skin',
          plan,
          generatorModel: 'nano-banana-3',
          generatedDate,
          licence: 'CC0-1.0',
          prompt: `${spec.promptLead} ${FAUNA_SKIN_GLOBAL_SUFFIX}`,
          sourceSha256: plate.sourceSha256,
          resolution: [plate.size, plate.size],
          outputResolution: {
            bc5: [skin.size, skin.size],
            fallback: [skin.fallbackSize, skin.fallbackSize],
          },
          converter: {
            tool: 'tools/models/src/fauna-skins.ts',
            normalStrength: spec.normalStrength,
            heightInvert: false,
            repairSeam: skin.repaired,
            roughnessProfile: spec.roughnessProfile,
          },
          seamlessMetrics: {
            seamRatioH: skin.seamless.seamRatioH,
            seamRatioV: skin.seamless.seamRatioV,
            crossEnergyRatio: skin.seamless.crossEnergyRatio,
            tiltMagnitude: skin.seamless.tiltMagnitude,
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    writeFileSync(
      join(planDir, 'SOURCE.md'),
      [
        `# ${spec.id}`,
        '',
        `- Id: ${spec.id}`,
        `- Plan: ${plan}`,
        `- File: ${glbFile}`,
        '- Source: Arcward canonical procedural anatomy + Nano Banana 3 colour-free relief skin (see prompt.json)',
        '- Licence: CC0-1.0',
        `- SourceSha256: ${plate.sourceSha256}`,
        `- SeamlessMetrics: seamRatioH=${skin.seamless.seamRatioH}, seamRatioV=${skin.seamless.seamRatioV}, crossEnergyRatio=${skin.seamless.crossEnergyRatio}, tiltMagnitude=${skin.seamless.tiltMagnitude}, repaired=${skin.repaired}`,
        `- SkinFiles: ${skinFiles.map(([f, b]) => `${f} (${b.byteLength} B)`).join(', ')}`,
        `- Command: ${command}`,
        '',
      ].join('\n'),
      'utf8',
    );
    totalBytes += comp.bytes.byteLength + skinFiles.reduce((s, [, b]) => s + b.byteLength, 0);
    entries.push({
      id: spec.id,
      plan,
      file: `${plan}/${glbFile}`,
      bytes: comp.bytes.byteLength,
      vertexCount: Math.floor(built.decoded.positions.length / 3),
      lods: built.decoded.lods,
      boundsM: built.boundsM,
      materials: built.materials,
      skin: {
        width: skin.size,
        fallbackWidth: skin.fallbackSize,
        normalBc: ref(`${plan}.skin.normal.ktx2`, skin.normalKtx2),
        mrBc: ref(`${plan}.skin.mr.ktx2`, skin.mrKtx2),
        normalFallback: ref(`${plan}.skin.normal.png`, skin.normalPng),
        mrFallback: ref(`${plan}.skin.mr.png`, skin.mrPng),
      },
    });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  if (totalBytes > FAUNA_PACK_MAX_BYTES) {
    throw new Error(`fauna pack total (${totalBytes} B) exceeds ${FAUNA_PACK_MAX_BYTES} B`);
  }
  const manifestPath = join(outDir, 'manifest.json');
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ version: FAUNA_MODELS_MANIFEST_VERSION, models: entries }, null, 2)}\n`,
    'utf8',
  );
  const kb = (b: number) => `${(b / 1024).toFixed(1)} KB`;
  writeFileSync(
    join(outDir, 'README.md'),
    [
      '# Fauna Overrides & Tintable UV Skins',
      '',
      'Colour-free Meshopt-compressed fauna `.glb` overrides and BC5 KTX2 / RGB8 PNG UV micro-detail skins (`Design 71 §3.2`).',
      `Total packed binary footprint: **${kb(totalBytes)}** (budget: \`<= 2.50 MB\`).`,
      '',
      '| Plan | Meshopt GLB | BC5 KTX2 (normal / mr) | PNG Fallback (normal / mr) | Provenance |',
      '| --- | --- | --- | --- | --- |',
      ...entries.map((e) => {
        const s = e.skin as FaunaSkinManifestRef;
        return `| \`${e.plan}\` | \`${e.file}\` (${kb(e.bytes)}) | ${kb(s.normalBc.bytes)} / ${kb(s.mrBc.bytes)} | ${kb(s.normalFallback.bytes)} / ${kb(s.mrFallback.bytes)} | [SOURCE.md](${e.plan}/SOURCE.md), [prompt.json](${e.plan}/prompt.json) |`;
      }),
      '',
    ].join('\n'),
    'utf8',
  );
  return { outDir, manifestPath, totalBytes, entries, maxPositionErrorM: maxPosErr, skinsByPlan };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let [platesDir, outDir, meshJson, date] = ['', 'assets/models/fauna', '', '2026-12-13'];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--plates-dir') platesDir = args[++i] ?? '';
    else if (args[i] === '--out') outDir = args[++i] ?? outDir;
    else if (args[i] === '--mesh-json') meshJson = args[++i] ?? '';
    else if (args[i] === '--date') date = args[++i] ?? date;
  }
  if (!platesDir || !meshJson || !existsSync(meshJson)) {
    console.error(
      'Usage: node tools/models/src/fauna-skins.ts --plates-dir <dir> --mesh-json <file> [--out assets/models/fauna]',
    );
    process.exit(1);
  }
  const rawMeshes = JSON.parse(readFileSync(meshJson, 'utf8')) as Record<
    FaunaBodyPlan,
    Record<
      'positions' | 'normals' | 'uvs' | 'vertexPartIds' | 'vertexMaterialIds' | 'indices',
      number[]
    >
  >;
  const platesByPlan = {} as BuildMeshoptFaunaPackOptions['platesByPlan'];
  const meshesByPlan = {} as BuildMeshoptFaunaPackOptions['meshesByPlan'];
  const ffTail =
    `-vf scale=${FAUNA_SKIN_BC5_SIZE}:${FAUNA_SKIN_BC5_SIZE}:flags=area -f rawvideo -pix_fmt rgb24 -`.split(
      ' ',
    );
  for (const plan of FAUNA_BODY_PLANS) {
    const fp = join(platesDir, `${plan}.png`);
    const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', fp, ...ffTail], {
      maxBuffer: 64 * 1024 * 1024,
    });
    platesByPlan[plan] = {
      rgb24: new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength),
      size: FAUNA_SKIN_BC5_SIZE,
      sourceSha256: sha256Hex(new Uint8Array(readFileSync(fp))),
    };
    const m = rawMeshes[plan];
    meshesByPlan[plan] = [
      {
        name: plan,
        positions: new Float32Array(m.positions),
        normals: new Float32Array(m.normals),
        uvs: new Float32Array(m.uvs),
        vertexPartIds: new Uint8Array(m.vertexPartIds),
        vertexMaterialIds: new Uint8Array(m.vertexMaterialIds),
        indices: new Uint32Array(m.indices),
      },
    ];
  }
  const res = buildMeshoptFaunaPack({ outDir, platesByPlan, meshesByPlan, generatedDate: date });
  console.log(
    `Packed 5 fauna archetypes: ${(res.totalBytes / 1024).toFixed(1)} KB total, maxPosErr=${res.maxPositionErrorM.toExponential(2)} m`,
  );
  for (const e of res.entries) {
    const sk = res.skinsByPlan[e.plan];
    console.log(
      `  ${e.plan}: glb=${(e.bytes / 1024).toFixed(1)} KB, normal=${(sk.normalKtx2.byteLength / 1024).toFixed(1)} KB (${sk.normalPsnrDb} dB), mr=${(sk.mrKtx2.byteLength / 1024).toFixed(1)} KB (${sk.mrPsnrDb} dB), seam=(${sk.seamless.seamRatioH}, ${sk.seamless.seamRatioV}), tilt=${sk.seamless.tiltMagnitude}`,
    );
  }
}

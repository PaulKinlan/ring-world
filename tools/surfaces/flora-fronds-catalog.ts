// Catalogue, byte budgets, and Rule 5 provenance/manifest writers for colour-free alien flora
// frond alpha-relief cards (Design 71 §3.3 & Design 72 §4.3, Wave 40 Pillar 2B #5677).
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FROND_CARD_IDS = [
  'crimson-dome-frond',
  'orchid-spire-petal',
  'turquoise-frond-fan',
  'mirror-willow-ribbon',
] as const;

export type FrondCardId = (typeof FROND_CARD_IDS)[number];

/** Byte budgets from Design 72 §4.3 (<= 300 KB per card set, <= 1.20 MB across all 4 sets). */
export const FROND_NORMAL_KTX2_MAX_BYTES = 180_000;
export const FROND_AT_KTX2_MAX_BYTES = 120_000;
export const FROND_CARD_TOTAL_MAX_BYTES = 300_000;
export const FROND_LIBRARY_TOTAL_MAX_BYTES = 1_200_000;
export const FROND_BC5_SIZE = 512;
export const FROND_FALLBACK_SIZE = 256;

export const FROND_GLOBAL_SUFFIX =
  'Strictly top-down 90-degree orthographic macro botanical view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like tonal relief with zero painted colours isolated cleanly against a pure solid black background with generous clean margins on all four sides, ultra-crisp raised branching vein micro-detail, zero perspective distortion, zero text, zero watermarks.';

export interface FrondCardCatalogEntry {
  readonly id: FrondCardId;
  readonly targetSpecies: readonly string[];
  readonly normalStrength: number;
  readonly alphaThreshold: number;
  readonly sdfRadiusPx: number;
  readonly transmissionBase: number;
  readonly prompt: string;
}

export const FROND_CARD_CATALOG: readonly FrondCardCatalogEntry[] = Object.freeze([
  Object.freeze({
    id: 'crimson-dome-frond',
    targetSpecies: ['crimson-dome', 'sunburst-crown'],
    normalStrength: 3.6,
    alphaThreshold: 0.08,
    sdfRadiusPx: 14,
    transmissionBase: 0.72,
    prompt: `Broad ribbed alien umbrella-canopy leaf frond cluster with prominent bifurcating central veins and scalloped lobe margins against pure black background. ${FROND_GLOBAL_SUFFIX}`,
  }),
  Object.freeze({
    id: 'orchid-spire-petal',
    targetSpecies: ['orchid-spire', 'meadow-bloom'],
    normalStrength: 3.2,
    alphaThreshold: 0.08,
    sdfRadiusPx: 14,
    transmissionBase: 0.84,
    prompt: `Elongated translucent fluted alien spire-frond bracts arranged in a radial fan with fine parallel venation against pure black background. ${FROND_GLOBAL_SUFFIX}`,
  }),
  Object.freeze({
    id: 'turquoise-frond-fan',
    targetSpecies: ['turquoise-frond', 'scarlet-fern'],
    normalStrength: 3.8,
    alphaThreshold: 0.08,
    sdfRadiusPx: 12,
    transmissionBase: 0.76,
    prompt: `Pinnate alien fern-palm fan of crisp serrated sub-leaflets with raised rachis midribs against pure black background. ${FROND_GLOBAL_SUFFIX}`,
  }),
  Object.freeze({
    id: 'mirror-willow-ribbon',
    targetSpecies: ['mirror-willow', 'salt-sedge'],
    normalStrength: 3.0,
    alphaThreshold: 0.08,
    sdfRadiusPx: 12,
    transmissionBase: 0.8,
    prompt: `Pendulous narrow willow-like alien ribbon blades with subtle longitudinal keel ridges against pure black background. ${FROND_GLOBAL_SUFFIX}`,
  }),
]);

export interface PackedFrondCard {
  readonly id: FrondCardId;
  readonly size: number;
  readonly fallbackSize: number;
  readonly mipCount: number;
  readonly normalKtx2: Uint8Array;
  readonly atKtx2: Uint8Array;
  readonly normalPng: Uint8Array;
  readonly atPng: Uint8Array;
  readonly totalBytes: number;
  readonly normalPsnrDb: number;
  readonly atPsnrDb: number;
  readonly coverageFraction: number;
  readonly meanTransmission: number;
}

export interface FrondAssetFileInfo {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly mipCount: number;
  readonly bytes: number;
  readonly sha256: string;
}

export interface FrondManifestEntry {
  readonly id: FrondCardId;
  readonly targetSpecies: readonly string[];
  readonly coverageFraction: number;
  readonly meanTransmission: number;
  readonly bc: { readonly normal: FrondAssetFileInfo; readonly at: FrondAssetFileInfo };
  readonly fallback: { readonly normal: FrondAssetFileInfo; readonly at: FrondAssetFileInfo };
}

export interface FrondManifest {
  readonly version: 1;
  readonly normalConvention: 'opengl-plus-y';
  readonly totalBytes: number;
  readonly budgetMaxBytes: number;
  readonly cards: readonly FrondManifestEntry[];
}

export interface WriteFrondProvenance {
  readonly generatorModel: string;
  readonly generatedDate: string;
  readonly sourceSha256: string;
  readonly prompt: string;
  readonly targetSpecies: readonly string[];
  readonly normalStrength: number;
  readonly alphaThreshold: number;
  readonly sdfRadiusPx: number;
  readonly transmissionBase: number;
}

export function frondSha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function fileInfo(
  path: string,
  width: number,
  height: number,
  mipCount: number,
  bytes: Uint8Array,
): FrondAssetFileInfo {
  return { path, width, height, mipCount, bytes: bytes.byteLength, sha256: frondSha256Hex(bytes) };
}

/** Writes packed KTX2 + PNG fallback files plus `AGENTS.md` Rule 5 `prompt.json` and `SOURCE.md`. */
export function writeFrondCardArtifacts(
  rootDir: string,
  packed: PackedFrondCard,
  prov: WriteFrondProvenance,
): FrondManifestEntry {
  const cardDir = join(rootDir, packed.id);
  mkdirSync(cardDir, { recursive: true });
  const names = {
    nk: `${packed.id}.normal.ktx2`,
    ak: `${packed.id}.at.ktx2`,
    np: `${packed.id}.normal.png`,
    ap: `${packed.id}.at.png`,
  };
  writeFileSync(join(cardDir, names.nk), packed.normalKtx2);
  writeFileSync(join(cardDir, names.ak), packed.atKtx2);
  writeFileSync(join(cardDir, names.np), packed.normalPng);
  writeFileSync(join(cardDir, names.ap), packed.atPng);

  const promptJson = {
    id: packed.id,
    kind: 'flora-frond',
    generatorModel: prov.generatorModel,
    generatedDate: prov.generatedDate,
    licence: 'CC0-1.0',
    targetSpecies: [...prov.targetSpecies],
    prompt: prov.prompt,
    sourceSha256: prov.sourceSha256,
    resolution: [packed.size, packed.size],
    fallbackResolution: [packed.fallbackSize, packed.fallbackSize],
    converter: {
      tool: 'tools/surfaces/flora-fronds.ts',
      normalStrength: prov.normalStrength,
      alphaThreshold: prov.alphaThreshold,
      sdfRadiusPx: prov.sdfRadiusPx,
      transmissionBase: prov.transmissionBase,
    },
    metrics: {
      coverageFraction: packed.coverageFraction,
      meanTransmission: packed.meanTransmission,
      normalPsnrDb: packed.normalPsnrDb,
      atPsnrDb: packed.atPsnrDb,
      totalBytes: packed.totalBytes,
    },
  };
  writeFileSync(join(cardDir, 'prompt.json'), `${JSON.stringify(promptJson, null, 2)}\n`, 'utf8');

  const sourceMd = [
    `# ${packed.id}`,
    '',
    `- **Id:** \`${packed.id}\``,
    '- **Kind:** Colour-free alien flora frond alpha-relief card (Design 71 §3.3 / Design 72 §4.3)',
    `- **Target species:** ${prov.targetSpecies.map((s) => `\`${s}\``).join(', ')}`,
    `- **Source:** ${prov.generatorModel} (verbatim prompt in \`prompt.json\`)`,
    '- **Licence:** CC0-1.0',
    `- **SourceSha256:** \`${prov.sourceSha256}\``,
    `- **Metrics:** coverage=${packed.coverageFraction}, meanTransmission=${packed.meanTransmission}, normalPsnrDb=${packed.normalPsnrDb}, atPsnrDb=${packed.atPsnrDb}, totalBytes=${packed.totalBytes}`,
    `- **Command:** \`node tools/surfaces/flora-fronds.ts --out assets/flora/fronds --card ${packed.id}=<plate.png>\``,
    '',
  ].join('\n');
  writeFileSync(join(cardDir, 'SOURCE.md'), sourceMd, 'utf8');

  return {
    id: packed.id,
    targetSpecies: prov.targetSpecies,
    coverageFraction: packed.coverageFraction,
    meanTransmission: packed.meanTransmission,
    bc: {
      normal: fileInfo(
        `${packed.id}/${names.nk}`,
        packed.size,
        packed.size,
        packed.mipCount,
        packed.normalKtx2,
      ),
      at: fileInfo(
        `${packed.id}/${names.ak}`,
        packed.size,
        packed.size,
        packed.mipCount,
        packed.atKtx2,
      ),
    },
    fallback: {
      normal: fileInfo(
        `${packed.id}/${names.np}`,
        packed.fallbackSize,
        packed.fallbackSize,
        1,
        packed.normalPng,
      ),
      at: fileInfo(
        `${packed.id}/${names.ap}`,
        packed.fallbackSize,
        packed.fallbackSize,
        1,
        packed.atPng,
      ),
    },
  };
}

/** Writes `assets/flora/fronds/manifest.json` and enforces the combined `<= 1.20 MB` byte budget. */
export function writeFrondManifest(
  rootDir: string,
  entries: readonly FrondManifestEntry[],
): FrondManifest {
  const ordered = [...entries].sort(
    (a, b) => FROND_CARD_IDS.indexOf(a.id) - FROND_CARD_IDS.indexOf(b.id),
  );
  let totalBytes = 0;
  for (const e of ordered) {
    const cardTotal =
      e.bc.normal.bytes + e.bc.at.bytes + e.fallback.normal.bytes + e.fallback.at.bytes;
    if (cardTotal > FROND_CARD_TOTAL_MAX_BYTES) {
      throw new RangeError(
        `frond card '${e.id}' exceeded per-card budget (${cardTotal} > ${FROND_CARD_TOTAL_MAX_BYTES} B)`,
      );
    }
    totalBytes += cardTotal;
  }
  if (totalBytes > FROND_LIBRARY_TOTAL_MAX_BYTES) {
    throw new RangeError(
      `frond library exceeded combined budget (${totalBytes} > ${FROND_LIBRARY_TOTAL_MAX_BYTES} B)`,
    );
  }
  const manifest: FrondManifest = {
    version: 1,
    normalConvention: 'opengl-plus-y',
    totalBytes,
    budgetMaxBytes: FROND_LIBRARY_TOTAL_MAX_BYTES,
    cards: ordered,
  };
  mkdirSync(rootDir, { recursive: true });
  writeFileSync(join(rootDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

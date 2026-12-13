// Curated library of 13 scanned CC0 1.0 Public Domain surfaces for Arcward's hybrid
// surface system (decision 2026-12-08-hybrid-surface-textures; task assets-surface-library).
//
// Colour maps are deliberately excluded: colour always comes from province generation
// (docs/design/15-province-themes.md, 33-visual-target.md). Every source is CC0 1.0.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export type SurfaceProvider = 'Poly Haven' | 'ambientCG' | 'Arcward Nano Banana 3';

export interface RoughnessProfile {
  /** Baseline linear roughness on flat raised surfaces [0.08, 0.98]. */
  readonly baseRoughness: number;
  /** Additional roughness added inside concave cavities / recessed seams [-0.3, 0.6]. */
  readonly cavityBoost: number;
  /** Additional roughness along steep micro-slopes / fractured edges [0, 0.5]. */
  readonly slopeRoughen: number;
  /** Subtle high-frequency micro-roughness variation amplitude [0, 0.2]. */
  readonly microDetailWeight: number;
  /** Hard output clamp range [minRoughness, maxRoughness]. */
  readonly minRoughness: number;
  readonly maxRoughness: number;
}

export interface LocalHeightSource {
  readonly kind: 'local-height';
  /** Repo-relative path to raw or cached height/relief source plate (verified via SHA-256). */
  readonly sourcePath: string;
  readonly sourceSha256: string;
  /** Optional paired linear roughness plate path & SHA-256. */
  readonly roughnessPath?: string;
  readonly roughnessSha256?: string;
  /** Repo-relative path to Rule 5 prompt provenance JSON (`assets/surfaces/sources/<id>/prompt.json`). */
  readonly promptFile: string;
  readonly generatorModel: string;
  readonly normalStrength: number;
  readonly heightInvert?: boolean;
  readonly repairSeam?: boolean;
  readonly roughnessProfile: RoughnessProfile;
}

export interface PolyHavenSource {
  kind: 'polyhaven';
  heightUrl: string;
  heightMd5: string;
  normalUrl: string;
  normalMd5: string;
  roughnessUrl: string;
  roughnessMd5: string;
}

export interface AmbientCgSource {
  kind: 'ambientcg';
  zipUrl: string;
  zipSize: number;
  zipSha256: string;
  heightFile: string;
  heightSha256: string;
  normalFile: string;
  normalSha256: string;
  roughnessFile: string;
  roughnessSha256: string;
}

export interface SurfaceCatalogEntry {
  id: string;
  title: string;
  category: string;
  provider: SurfaceProvider;
  assetId: string;
  sourceName: string;
  authors: readonly string[];
  licence: 'CC0-1.0';
  licenceUrl: string;
  pageUrl: string;
  originalResolution: readonly [number, number];
  /** Representative tile repeat scale in metres for terrain/bark shaders. */
  defaultTileSizeM: number;
  provinces: readonly string[];
  whyChosen: string;
  source: PolyHavenSource | AmbientCgSource | LocalHeightSource;
}

const CC0_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';

export const SURFACE_CATALOG: readonly SurfaceCatalogEntry[] = [
  {
    id: 'rock-layered',
    title: 'Layered rock',
    category: 'rock',
    provider: 'Poly Haven',
    assetId: 'cliff_side',
    sourceName: 'Cliff Side',
    authors: ['James Ray Cock', 'Jenelle van Heerden', 'Dario Barresi'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/cliff_side',
    originalResolution: [16384, 16384],
    defaultTileSizeM: 4.0,
    provinces: ['Banded reach', 'Needle sea', 'Amber erg'],
    whyChosen:
      'Strong horizontal sedimentary strata and eroded cliff ledges that read crisply under triplanar cliff mapping.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/cliff_side/cliff_side_disp_2k.png',
      heightMd5: '028eb2fc1c6b47846becf4f66309c02f',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/cliff_side/cliff_side_nor_gl_2k.png',
      normalMd5: 'aa0ef88ce6aa5c31e0f32d3c2ae72675',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/cliff_side/cliff_side_rough_2k.png',
      roughnessMd5: '087a0df92c7f326c3d69ac1a2f5dc35e',
    },
  },
  {
    id: 'rock-broken',
    title: 'Broken rock',
    category: 'rock',
    provider: 'Poly Haven',
    assetId: 'rock_boulder_cracked',
    sourceName: 'Rock Boulder Cracked',
    authors: ['Dario Barresi', 'Dimitrios Savva'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/rock_boulder_cracked',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 3.0,
    provinces: ['Ember breach', 'Needle sea', 'High ridges'],
    whyChosen:
      'Deep angular fracture planes and fractured facets suited to cracked basalt, volcanic breaches, and craggy ridges.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_boulder_cracked/rock_boulder_cracked_disp_2k.png',
      heightMd5: '0c3c829a32f13eb6051a020536ad65d6',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_boulder_cracked/rock_boulder_cracked_nor_gl_2k.png',
      normalMd5: '39681886fbb02dd7a897f72f56aa2092',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_boulder_cracked/rock_boulder_cracked_rough_2k.png',
      roughnessMd5: '03ade5a48fa848ae422bbf6dfb5c649b',
    },
  },
  {
    id: 'rock-smooth',
    title: 'Smooth rock',
    category: 'rock',
    provider: 'Poly Haven',
    assetId: 'rock_01',
    sourceName: 'Rock 01',
    authors: ['Rob Tuytel'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/rock_01',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 3.0,
    provinces: ['Machine coast', 'Needle sea', 'Caves'],
    whyChosen:
      'Weathered, water-smoothed mineral faces with moderate specular response for worn bedrock, coasts, and builder masonry.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_01/rock_01_disp_2k.png',
      heightMd5: 'bfd81b1e0962ca2d147fc439084c0f2f',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_01/rock_01_nor_gl_2k.png',
      normalMd5: '54248364773ad198e43f6bab4c176371',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_01/rock_01_rough_2k.png',
      roughnessMd5: 'b7e29428c370165612cd532b9119fdb6',
    },
  },
  {
    id: 'scree',
    title: 'Scree',
    category: 'scree',
    provider: 'Poly Haven',
    assetId: 'rock_ground',
    sourceName: 'Rock Ground',
    authors: ['Rob Tuytel'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/rock_ground',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 2.5,
    provinces: ['Banded reach', 'Ember breach', 'Slope aprons'],
    whyChosen:
      'Loose angular talus fragments with strong height relief for height-blending scree slopes into bedrock and soil.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_ground/rock_ground_disp_2k.png',
      heightMd5: '71d4cff0cb2a2f50fffa8c3700cb7fd9',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_ground/rock_ground_nor_gl_2k.png',
      normalMd5: '6c6baed8cc86867e2995e73f9378245b',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/rock_ground/rock_ground_rough_2k.png',
      roughnessMd5: '618878183a00f82a688fb8debbd01ce5',
    },
  },
  {
    id: 'sand',
    title: 'Sand',
    category: 'sand',
    provider: 'Poly Haven',
    assetId: 'coast_sand_01',
    sourceName: 'Coast Sand 01',
    authors: ['Rob Tuytel'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/coast_sand_01',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 2.0,
    provinces: ['Amber erg', 'Needle sea', 'Beaches'],
    whyChosen:
      'Fine wind-sorted sand grains with subtle ripple relief that blends cleanly around poking rocks and dune crests.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/coast_sand_01/coast_sand_01_disp_2k.png',
      heightMd5: '1da9c48d5cb560a441a908646633b4b2',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/coast_sand_01/coast_sand_01_nor_gl_2k.png',
      normalMd5: 'df5b0f06eb2e965ea9b62848fbf424ff',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/coast_sand_01/coast_sand_01_rough_2k.png',
      roughnessMd5: '4c75bcde559e4a9d7f1d21b185ddf6c7',
    },
  },
  {
    id: 'dry-soil',
    title: 'Dry soil',
    category: 'soil',
    provider: 'Poly Haven',
    assetId: 'dirt',
    sourceName: 'Dirt',
    authors: ['Charlotte Baglioni'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/dirt',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 2.0,
    provinces: ['Bloom downs', 'Redwold', 'Plains'],
    whyChosen:
      'Matte compacted earth with natural crumb structure and fine grit for forest floors, downs, and dry basins.',
    source: {
      kind: 'polyhaven',
      heightUrl: 'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/dirt/dirt_disp_2k.png',
      heightMd5: '416e5cc676af47da6c1561d8f9bcf778',
      normalUrl: 'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/dirt/dirt_nor_gl_2k.png',
      normalMd5: '532cc425ffeef26eca43ef638ef4fb9c',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/dirt/dirt_rough_2k.png',
      roughnessMd5: 'f65936208f208392005031b131b86de1',
    },
  },
  {
    id: 'wet-mud',
    title: 'Wet mud',
    category: 'mud',
    provider: 'ambientCG',
    assetId: 'Ground094B',
    sourceName: 'Ground 094 B',
    authors: ['Lennart Demes (ambientCG)'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://ambientcg.com/view?id=Ground094B',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 2.0,
    provinces: ['Glow fen', 'Wet shores', 'Riverbanks'],
    whyChosen:
      'Genuinely damp silt with low roughness (mean ~0.43) so wet margins and Glow Fen marshes catch sky reflections.',
    source: {
      kind: 'ambientcg',
      zipUrl: 'https://ambientcg.com/get?file=Ground094B_2K-PNG.zip',
      zipSize: 58452456,
      zipSha256: 'e031a656e59508040cd87b99e3cf78b71e5974d74906d9fee5f58bf5afd6ac13',
      heightFile: 'Ground094B_2K-PNG_Displacement.png',
      heightSha256: 'a945c3d8610e243d00403be1d24cf18a1edff8ff4a53b508fb866fdbeb21600c',
      normalFile: 'Ground094B_2K-PNG_NormalGL.png',
      normalSha256: 'cbfff618db8d5aa14f54607f97335bb7e33c0410ede69b620fdb520c272eb3f5',
      roughnessFile: 'Ground094B_2K-PNG_Roughness.png',
      roughnessSha256: 'b1aa23bf0fa82916e36eb9a53999ae195c2aed85ad08f444874fab4688f18023',
    },
  },
  {
    id: 'moss',
    title: 'Moss',
    category: 'moss',
    provider: 'ambientCG',
    assetId: 'Moss002',
    sourceName: 'Moss 002',
    authors: ['Lennart Demes (ambientCG)'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://ambientcg.com/view?id=Moss002',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 1.5,
    provinces: ['Bloom downs', 'Redwold', 'Glow fen'],
    whyChosen:
      'Dense velvety cushion-moss micro-relief that tints cleanly into green, crimson, or bioluminescent violet growth.',
    source: {
      kind: 'ambientcg',
      zipUrl: 'https://ambientcg.com/get?file=Moss002_2K-PNG.zip',
      zipSize: 73874597,
      zipSha256: '1680a0ab21bc103ce2efa5b49787d65e64dbed68156d7bce5ae2b094b5f356c7',
      heightFile: 'Moss002_2K-PNG_Displacement.png',
      heightSha256: 'c0ddb99ff71acd5ef5ff3812f9a2051c0166617fcfe0d7ac43efa11e1d83f5c3',
      normalFile: 'Moss002_2K-PNG_NormalGL.png',
      normalSha256: '11926b7b8b5dc48473f42820b2e7d5571209161a4a4038ee2f8d1ed6365d9f6e',
      roughnessFile: 'Moss002_2K-PNG_Roughness.png',
      roughnessSha256: '6b9218297c457eea3f21c9d7b6bb7e29fd7f507a0ba66889d6f068039ca39519',
    },
  },
  {
    id: 'bark-furrowed',
    title: 'Furrowed bark',
    category: 'bark',
    provider: 'Poly Haven',
    assetId: 'bark_brown_01',
    sourceName: 'Bark Brown 01',
    authors: ['Rob Tuytel'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/bark_brown_01',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 1.5,
    provinces: ['Redwold', 'Forests'],
    whyChosen:
      'Deep vertical ridges and fibrous grooves for large mature trunks and dome-crowned forest giants.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/bark_brown_01/bark_brown_01_disp_2k.png',
      heightMd5: 'c394a8ddbc90d8f3a4f09831eeee8685',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/bark_brown_01/bark_brown_01_nor_gl_2k.png',
      normalMd5: 'a77b22b7c37a3a29b4da0973d994d920',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/bark_brown_01/bark_brown_01_rough_2k.png',
      roughnessMd5: 'bd1e67407e59f5c1c23687855ed077dd',
    },
  },
  {
    id: 'bark-smooth',
    title: 'Smooth flaking bark',
    category: 'bark',
    provider: 'Poly Haven',
    assetId: 'bark_platanus',
    sourceName: 'Bark Platanus',
    authors: ['Dimitrios Savva'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/bark_platanus',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 1.5,
    provinces: ['Bloom downs', 'Glow fen', 'Alien flora'],
    whyChosen:
      'Smooth exfoliating plates with subtle ridges contrasting against furrowed bark for varied tree species.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/bark_platanus/bark_platanus_disp_2k.png',
      heightMd5: '0c730d52dee4546297acb36440806676',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/bark_platanus/bark_platanus_nor_gl_2k.png',
      normalMd5: '04aff87a518192b48fbccd807ba4f363',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/bark_platanus/bark_platanus_rough_2k.png',
      roughnessMd5: '58a7c72673ddce6e755c693593c31366',
    },
  },
  {
    id: 'ice',
    title: 'Glacier ice',
    category: 'ice',
    provider: 'ambientCG',
    assetId: 'Ice003',
    sourceName: 'Ice 003',
    authors: ['Lennart Demes (ambientCG)'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://ambientcg.com/view?id=Ice003',
    originalResolution: [4096, 4096],
    defaultTileSizeM: 3.0,
    provinces: ['Blue shelf', 'Rim glaciers'],
    whyChosen:
      'Glossy fractured ice (mean roughness ~0.14) with crisp stress veins and frost pockets for Blue Shelf.',
    source: {
      kind: 'ambientcg',
      zipUrl: 'https://ambientcg.com/get?file=Ice003_2K-PNG.zip',
      zipSize: 48814916,
      zipSha256: 'a1ee6985a48bcf144eecabe2e638b043378c9e661d90ac4e47584ecd7b09406f',
      heightFile: 'Ice003_2K-PNG_Displacement.png',
      heightSha256: 'b495b747cfd090c11cb496949dd962be0c3fbbf1ce24a9f20e187b4c79894497',
      normalFile: 'Ice003_2K-PNG_NormalGL.png',
      normalSha256: 'f184a348e66a9d8a32a394d95c30552b7fbdf6e500742f5457330a577bd7dd95',
      roughnessFile: 'Ice003_2K-PNG_Roughness.png',
      roughnessSha256: '381c43af7d14d9d0958fd88276788232840870d2225eed0206b14d20a647c324',
    },
  },
  {
    id: 'salt-crust',
    title: 'Salt crust',
    category: 'salt',
    provider: 'Poly Haven',
    assetId: 'mud_cracked_dry_riverbed_002',
    sourceName: 'Mud Cracked Dry Riverbed 002',
    authors: ['Dario Barresi', 'Dimitrios Savva'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/mud_cracked_dry_riverbed_002',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 2.5,
    provinces: ['Stillwater pans', 'Salt flats'],
    whyChosen:
      'Polygonal desiccated crust plates with raised curled ridges that capture salt-pan geometry once colour-stripped.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/mud_cracked_dry_riverbed_002/mud_cracked_dry_riverbed_002_disp_2k.png',
      heightMd5: '9b2fc37fe88cb3728dd484185130be3b',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/mud_cracked_dry_riverbed_002/mud_cracked_dry_riverbed_002_nor_gl_2k.png',
      normalMd5: 'f3b3f4bf8ac8edcb656ba644d9ae8ef6',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/mud_cracked_dry_riverbed_002/mud_cracked_dry_riverbed_002_rough_2k.png',
      roughnessMd5: '40b8175a179b058d2e992a835c283b92',
    },
  },
  {
    id: 'pebbles',
    title: 'Pebbles',
    category: 'pebbles',
    provider: 'Poly Haven',
    assetId: 'clean_pebbles',
    sourceName: 'Clean Pebbles',
    authors: ['Dario Barresi', 'Charlotte Baglioni'],
    licence: 'CC0-1.0',
    licenceUrl: CC0_URL,
    pageUrl: 'https://polyhaven.com/a/clean_pebbles',
    originalResolution: [8192, 8192],
    defaultTileSizeM: 1.5,
    provinces: ['Needle sea', 'Machine coast', 'Stream beds'],
    whyChosen:
      'Rounded water-tumbled cobbles with deep interstitial gaps for crisp height-based blending with sand and mud.',
    source: {
      kind: 'polyhaven',
      heightUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/clean_pebbles/clean_pebbles_disp_2k.png',
      heightMd5: '6b8caf6adbac74c9ba443c74a7c16baf',
      normalUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/clean_pebbles/clean_pebbles_nor_gl_2k.png',
      normalMd5: '561efabb9363d0dfc04c355c9572384c',
      roughnessUrl:
        'https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/clean_pebbles/clean_pebbles_rough_2k.png',
      roughnessMd5: 'b1f990c469d85bc31a1998f9c3996fdc',
    },
  },
];

/**
 * Load the full surface catalog by composing the 13 terrestrial CC0 entries in
 * `SURFACE_CATALOG` with optional `tools/surfaces/alien-catalog.ts` (when present)
 * via runtime `pathToFileURL` resolution so TypeScript builds cleanly before Slice 2
 * adds `alien-catalog.ts`.
 */
export async function loadSurfaceCatalog(
  alienCatalogPath = join(import.meta.dirname, 'alien-catalog.ts'),
): Promise<readonly SurfaceCatalogEntry[]> {
  if (!existsSync(alienCatalogPath)) {
    return [...SURFACE_CATALOG];
  }
  const mod = (await import(pathToFileURL(alienCatalogPath).href)) as {
    readonly ALIEN_SURFACE_CATALOG?: unknown;
  };
  if (mod.ALIEN_SURFACE_CATALOG === undefined) {
    return [...SURFACE_CATALOG];
  }
  if (!Array.isArray(mod.ALIEN_SURFACE_CATALOG)) {
    throw new TypeError(
      `Expected ALIEN_SURFACE_CATALOG in ${alienCatalogPath} to be an array of SurfaceCatalogEntry`,
    );
  }
  const seen = new Set(SURFACE_CATALOG.map((e) => e.id));
  const extra: SurfaceCatalogEntry[] = [];
  for (const raw of mod.ALIEN_SURFACE_CATALOG) {
    if (!raw || typeof raw !== 'object' || typeof (raw as SurfaceCatalogEntry).id !== 'string') {
      throw new TypeError(`Invalid entry in ALIEN_SURFACE_CATALOG (${alienCatalogPath})`);
    }
    const entry = raw as SurfaceCatalogEntry;
    if (seen.has(entry.id)) {
      throw new Error(`Duplicate surface id "${entry.id}" in ${alienCatalogPath}`);
    }
    seen.add(entry.id);
    extra.push(entry);
  }
  return [...SURFACE_CATALOG, ...extra];
}

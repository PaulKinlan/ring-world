import { formatGalleryAddress } from './resolve.ts';
import type { GalleryWorldGeneratorId } from './types.ts';

export type IdentityPilotFamily = 'drowned' | 'garden';

export interface IdentityPilotViewpoint {
  readonly slot: 'A' | 'B';
  readonly label: string;
  readonly sector: string;
  readonly xKm: number;
  readonly yKm: number;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly altM: number;
  readonly groundHeightM: number;
  readonly url: string;
}

export interface IdentityPilotWorldSpec {
  readonly id: string;
  readonly family: IdentityPilotFamily | 'baseline';
  readonly ringName: string;
  readonly generator: GalleryWorldGeneratorId;
  readonly ringKey: string;
  readonly metrics: {
    readonly coldGenerationMs: number;
    readonly warmFactsMs: number;
    readonly floraSpecies: number;
    readonly faunaSpecies: number;
    readonly canopyLayers: number;
    readonly dryShare: number;
    readonly builtSites: number;
  };
  readonly views: readonly [IdentityPilotViewpoint, IdentityPilotViewpoint];
}

export interface BlindIdentitySlot {
  readonly blindWorldId: string;
  readonly slotLabel: string;
  readonly slot: 'A' | 'B';
  readonly view: IdentityPilotViewpoint;
  readonly world: IdentityPilotWorldSpec;
}

interface RawWorldSeed {
  readonly id: string;
  readonly family: IdentityPilotFamily | 'baseline';
  readonly ringName: string;
  readonly generator: GalleryWorldGeneratorId;
  readonly ringKey: string;
  readonly metrics: IdentityPilotWorldSpec['metrics'];
  readonly viewA: Omit<IdentityPilotViewpoint, 'slot' | 'label' | 'url'>;
  readonly viewB: Omit<IdentityPilotViewpoint, 'slot' | 'label' | 'url'>;
}

function buildView(
  seed: RawWorldSeed,
  slot: 'A' | 'B',
  v: Omit<IdentityPilotViewpoint, 'slot' | 'label' | 'url'>,
): IdentityPilotViewpoint {
  const label = slot === 'A' ? 'Arrival-sector lookout' : 'Second-sector lookout (0.37 C)';
  const url = formatGalleryAddress({
    ringName: seed.ringName,
    sector: v.sector,
    xKm: v.xKm,
    yKm: v.yKm,
    t: 0.36,
    lookDeg: [v.yawDeg, v.pitchDeg],
    altM: v.altM,
    overrides: seed.generator === 'ring-v1' ? {} : { generator: seed.generator },
  });
  return { slot, label, ...v, url };
}

function buildWorld(seed: RawWorldSeed): IdentityPilotWorldSpec {
  return {
    id: seed.id,
    family: seed.family,
    ringName: seed.ringName,
    generator: seed.generator,
    ringKey: seed.ringKey,
    metrics: seed.metrics,
    views: [buildView(seed, 'A', seed.viewA), buildView(seed, 'B', seed.viewB)],
  };
}

const RAW_PILOTS: readonly RawWorldSeed[] = [
  {
    id: 'drowned-1',
    family: 'drowned',
    ringName: 'amber-hollow',
    generator: 'archipelago-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:4e8a1b200330d2f6:ecdb3685e8c23b08',
    metrics: {
      coldGenerationMs: 10.88,
      warmFactsMs: 2.61,
      floraSpecies: 36,
      faunaSpecies: 2,
      canopyLayers: 2,
      dryShare: 0.054,
      builtSites: 2,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -523.546,
      yKm: 0.742,
      yawDeg: 45,
      pitchDeg: -8,
      altM: 56,
      groundHeightM: 38.23,
    },
    viewB: {
      sector: 'banbu-ben',
      xKm: -263.599,
      yKm: 1.167,
      yawDeg: 90,
      pitchDeg: -8,
      altM: 35,
      groundHeightM: 17.37,
    },
  },
  {
    id: 'drowned-2',
    family: 'drowned',
    ringName: 'glass-veil',
    generator: 'archipelago-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:d81e78bf27b3a6f4:9177170ac54e12ea',
    metrics: {
      coldGenerationMs: 3.88,
      warmFactsMs: 1.67,
      floraSpecies: 34,
      faunaSpecies: 12,
      canopyLayers: 3,
      dryShare: 0.06,
      builtSites: 0,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -4980.524,
      yKm: -0.212,
      yawDeg: 0,
      pitchDeg: -8,
      altM: 35,
      groundHeightM: 17.02,
    },
    viewB: {
      sector: 'delgul-bes',
      xKm: -1326.449,
      yKm: -5,
      yawDeg: 135,
      pitchDeg: -8,
      altM: 216,
      groundHeightM: 197.56,
    },
  },
  {
    id: 'drowned-3',
    family: 'drowned',
    ringName: 'cold-meridian',
    generator: 'archipelago-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:05a4740a5282a3cb:8e6ed474be2dc022',
    metrics: {
      coldGenerationMs: 2.37,
      warmFactsMs: 2.14,
      floraSpecies: 42,
      faunaSpecies: 4,
      canopyLayers: 2,
      dryShare: 0.071,
      builtSites: 0,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -523.333,
      yKm: 0.955,
      yawDeg: 0,
      pitchDeg: -8,
      altM: 22,
      groundHeightM: 4.23,
    },
    viewB: {
      sector: 'hel-bes',
      xKm: 196.608,
      yKm: 9,
      yawDeg: 0,
      pitchDeg: -8,
      altM: 48,
      groundHeightM: 29.65,
    },
  },
  {
    id: 'drowned-4',
    family: 'drowned',
    ringName: 'saltmarch',
    generator: 'archipelago-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:516de1fb22958378:fa17556c40ea31fa',
    metrics: {
      coldGenerationMs: 1.86,
      warmFactsMs: 1.12,
      floraSpecies: 36,
      faunaSpecies: 6,
      canopyLayers: 2,
      dryShare: 0.065,
      builtSites: 2,
    },
    viewA: {
      sector: 'benni-bal',
      xKm: 523.439,
      yKm: -0.849,
      yawDeg: 0,
      pitchDeg: -8,
      altM: 49,
      groundHeightM: 31.39,
    },
    viewB: {
      sector: 'bansus-ban',
      xKm: -188.956,
      yKm: -0.212,
      yawDeg: 0,
      pitchDeg: -8,
      altM: 51,
      groundHeightM: 33.39,
    },
  },
  {
    id: 'garden-1',
    family: 'garden',
    ringName: 'glass-veil',
    generator: 'cloud-forest-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:d81e78bf27b3a6f4:f0c2a463f8619343',
    metrics: {
      coldGenerationMs: 1.53,
      warmFactsMs: 0.88,
      floraSpecies: 34,
      faunaSpecies: 12,
      canopyLayers: 3,
      dryShare: 0.952,
      builtSites: 0,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -4980.736,
      yKm: 0,
      yawDeg: 40,
      pitchDeg: -8,
      altM: 284,
      groundHeightM: 266.44,
    },
    viewB: {
      sector: 'delgul-bes',
      xKm: -1326.449,
      yKm: 0,
      yawDeg: 40,
      pitchDeg: -8,
      altM: 222,
      groundHeightM: 204.43,
    },
  },
  {
    id: 'garden-2',
    family: 'garden',
    ringName: 'verdant-reach',
    generator: 'terraced-garden-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:674b01bb9790eb8b:0b3d1b2c24458c08',
    metrics: {
      coldGenerationMs: 1.68,
      warmFactsMs: 1.03,
      floraSpecies: 26,
      faunaSpecies: 18,
      canopyLayers: 2,
      dryShare: 0.899,
      builtSites: 4,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -524.288,
      yKm: 135.013,
      yawDeg: 18,
      pitchDeg: -8,
      altM: 83,
      groundHeightM: 65.28,
    },
    viewB: {
      sector: 'bonder-ban',
      xKm: 167.772,
      yKm: 135.013,
      yawDeg: 52,
      pitchDeg: -8,
      altM: 22,
      groundHeightM: 4.07,
    },
  },
  {
    id: 'garden-3',
    family: 'garden',
    ringName: 'mirelight',
    generator: 'redwood-calderas-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:9d1ea46fb8c0f9fc:bbe7870d8864a8f9',
    metrics: {
      coldGenerationMs: 1.55,
      warmFactsMs: 0.88,
      floraSpecies: 26,
      faunaSpecies: 16,
      canopyLayers: 2,
      dryShare: 0.988,
      builtSites: 13,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -4980.736,
      yKm: 0,
      yawDeg: 49,
      pitchDeg: -8,
      altM: 271,
      groundHeightM: 252.53,
    },
    viewB: {
      sector: 'gegu-bas',
      xKm: 1580.728,
      yKm: 0,
      yawDeg: 234,
      pitchDeg: -8,
      altM: 399,
      groundHeightM: 381.09,
    },
  },
  {
    id: 'garden-4',
    family: 'garden',
    ringName: 'willowmere',
    generator: 'cloud-forest-v1' as GalleryWorldGeneratorId,
    ringKey: '1-dev:c9bbf4f92c61e3df:08891d8db18e973c',
    metrics: {
      coldGenerationMs: 0.82,
      warmFactsMs: 0.54,
      floraSpecies: 24,
      faunaSpecies: 6,
      canopyLayers: 2,
      dryShare: 0.94,
      builtSites: 2,
    },
    viewA: {
      sector: 'ba-bil',
      xKm: -524.288,
      yKm: 0,
      yawDeg: 142,
      pitchDeg: -8,
      altM: 284,
      groundHeightM: 266.44,
    },
    viewB: {
      sector: 'si-bas',
      xKm: -144.179,
      yKm: 0,
      yawDeg: 70,
      pitchDeg: -8,
      altM: 58,
      groundHeightM: 40.26,
    },
  },
];

const RAW_BASELINE: RawWorldSeed = {
  id: 'baseline-ring-v1-glass-veil',
  family: 'baseline',
  ringName: 'glass-veil',
  generator: 'ring-v1',
  ringKey: '1-dev:d81e78bf27b3a6f4:5f0e2c3a11a14c70',
  metrics: {
    coldGenerationMs: 355.2,
    warmFactsMs: 310.4,
    floraSpecies: 34,
    faunaSpecies: 12,
    canopyLayers: 3,
    dryShare: 0.65,
    builtSites: 0,
  },
  viewA: {
    sector: 'ba-bil',
    xKm: -4980.736,
    yKm: 0,
    yawDeg: 20,
    pitchDeg: -8,
    altM: 926,
    groundHeightM: 908.4,
  },
  viewB: {
    sector: 'delgul-bes',
    xKm: -1326.449,
    yKm: 0,
    yawDeg: 140,
    pitchDeg: -8,
    altM: 224,
    groundHeightM: 206,
  },
};

/** Eight Stage-1 pilot rings (4 drowned + 4 garden) with two comparable dry lookout viewpoints each. */
export const IDENTITY_PILOT_WORLDS: readonly IdentityPilotWorldSpec[] = RAW_PILOTS.map(buildWorld);

/** Matched-settings default `ring-v1` baseline ring for zero-regression comparison. */
export const IDENTITY_BASELINE_WORLD: IdentityPilotWorldSpec = buildWorld(RAW_BASELINE);

/** Builds a deterministic blind slot permutation (`W01..W08`, slots `A` & `B`) that conceals family order. */
export function buildBlindIdentitySlots(
  worlds: readonly IdentityPilotWorldSpec[] = IDENTITY_PILOT_WORLDS,
  seed = 5980,
): readonly BlindIdentitySlot[] {
  const indexed = worlds.map((world, idx) => {
    const hash = Math.imul(seed ^ (idx + 1), 0x9e3779b1) >>> 0;
    return { world, hash };
  });
  indexed.sort((a, b) => a.hash - b.hash || a.world.id.localeCompare(b.world.id));
  const out: BlindIdentitySlot[] = [];
  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i];
    if (!item) continue;
    const blindWorldId = `W${String(i + 1).padStart(2, '0')}`;
    for (const view of item.world.views) {
      out.push({
        blindWorldId,
        slotLabel: `${blindWorldId}-${view.slot}`,
        slot: view.slot,
        view,
        world: item.world,
      });
    }
  }
  return out;
}

// Public contracts for deterministic ring identities (#5980, stage 1). An identity is a
// description of facts the generators already produce (water, terrain, life, history,
// infrastructure, light), weighted into five art-direction families. It never changes generated
// content, so released addresses, goldens and saves are untouched.

/** Bump when the facts sampled or the scoring change; part of every identity's seed domain. */
export const RING_IDENTITY_VERSION = 1;

/** The five working art directions from the audit (#5980). */
export const IDENTITY_FAMILIES = ['drowned', 'silent', 'garden', 'fractured', 'twilight'] as const;

export type IdentityFamily = (typeof IDENTITY_FAMILIES)[number];

/**
 * Families piloted in stage 1, with cues checked across several seeds each. The others are
 * scored and listed, but marked experimental until their own pilot.
 */
export const PILOT_IDENTITY_FAMILIES: readonly IdentityFamily[] = ['drowned', 'garden'];

/** How a player meets a cue. `visual` and `structural` work with the sound off. */
export type IdentityCueChannel = 'visual' | 'structural' | 'audio';

/** The independent system a cue is measured from. Cues from different sources reinforce. */
export type IdentityCueSource =
  | 'water'
  | 'terrain'
  | 'life'
  | 'history'
  | 'infrastructure'
  | 'light';

export interface IdentityCue {
  readonly id: string;
  readonly family: IdentityFamily;
  readonly channel: IdentityCueChannel;
  readonly source: IdentityCueSource;
  /** `[0, 1]`: how strongly the measured fact carries the cue. */
  readonly strength: number;
  /** The measured fact in plain words, e.g. `62% of sampled ground is under water`. */
  readonly evidence: string;
}

/** Facts measured once per ring on a fixed lattice. Pure numbers and ids; no positions. */
export interface RingFacts {
  readonly samples: number;
  readonly seaShare: number;
  readonly lakeShare: number;
  readonly riverShare: number;
  readonly dryShare: number;
  /** Share of sea and lake samples shallower than 3 m. */
  readonly shallowWaterShare: number;
  /** 90th minus 10th percentile of dry ground height (metres). */
  readonly reliefM: number;
  /** Metres from the ring origin to the nearest dry ground on a fixed spiral, or `-1` within 20 km. */
  readonly landingM: number;
  readonly generator: string;
  readonly condition: string;
  readonly historyKinds: readonly string[];
  /** The builders' style family (monolith, lattice, terraced, radial). */
  readonly builderStyle: string;
  readonly ageBillionsY: number;
  readonly floraSpecies: number;
  readonly faunaSpecies: number;
  readonly drifterSpecies: number;
  readonly pollinators: number;
  readonly herbivores: number;
  /** Height layers present among the flora: ground (< 1 m), shrub (1–4 m), canopy (> 4 m). */
  readonly canopyLayers: number;
  readonly strangeness: number;
  readonly aquaticFraction: number;
  /** Builder ruins and stations counted in the sampled level-6 tiles. */
  readonly builtSites: number;
  /** Of those, sites with sea or lake water within 30 m. */
  readonly builtSitesByWater: number;
  readonly sampledTiles: number;
  readonly lightKind: string;
  /** How life responds to dusk (`gradual` keeps activity into the dark). */
  readonly duskResponse: string;
  readonly starLuminosity: number;
  /** The most common province styles across the lattice, most common first. */
  readonly topStyles: readonly string[];
}

/** What makes this ring this ring and not another of its family. */
export interface IdentitySignature {
  readonly terrain: string;
  readonly ecology: string;
  readonly history: string;
}

export interface RingIdentity {
  readonly version: number;
  /** Always `true` in stage 1: the identity describes, it never changes content. */
  readonly descriptive: true;
  readonly facts: RingFacts;
  /** `[0, 1]` per family; tendencies, not labels. */
  readonly weights: Readonly<Record<IdentityFamily, number>>;
  readonly primary: IdentityFamily;
  /** The runner-up when it is close (within 0.15), else `null`. */
  readonly secondary: IdentityFamily | null;
  /** `primary` is a piloted family; otherwise the identity is experimental. */
  readonly piloted: boolean;
  /** Cues for the primary family, strongest first. */
  readonly cues: readonly IdentityCue[];
  readonly signature: IdentitySignature;
}

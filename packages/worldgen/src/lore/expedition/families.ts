// Story families for the three-site expedition (#5985). Each family is tied to history events
// it may speak of, the terrain it needs for its Consequence, and the words for every clue and
// connection. A family is offered only when the ring's history holds its event.
import type { RingSpec } from '@arcward/core';
import type { HistoryEvent, LoreConceptId } from '../types.ts';
import type { ExpeditionFamily, ExpeditionRole } from './types.ts';

/** Everything the words need, already in plain language. */
export interface FamilyText {
  readonly w: string;
  readonly e: string;
  readonly c: string;
  /** The Witness is a Builder structure (else a terrain feature). */
  readonly wBuilt: boolean;
  readonly cKind: string;
  readonly cBuilt: boolean;
  /** Witness height above the Consequence, whole metres (may be negative). */
  readonly dhM: number;
  /** Bearing word from the Witness toward the Consequence. */
  readonly wToC: string;
  readonly headline: string;
  readonly whenText: string;
}

export interface FamilySpec {
  readonly family: ExpeditionFamily;
  /** The event this family may tell, or `null` when the ring never had one. */
  pickEvent(events: readonly HistoryEvent[]): HistoryEvent | null;
  /** Terrain feature kinds that can be the Witness besides any Builder structure. */
  readonly witnessTerrainKinds: readonly string[];
  /** Terrain feature kinds that can be the Consequence. */
  readonly consequenceKinds: readonly string[];
  /** Whether a built site may be the Consequence. */
  readonly consequenceBuilt: boolean;
  /** Minimum Witness height above the Consequence (metres), or `null` for none. */
  readonly witnessAboveM: number | null;
  /** Maximum Witness height above the Consequence (metres), or `null` for none. */
  readonly witnessAboveMaxM: number | null;
  title(ev: HistoryEvent): string;
  witnessEvidence(t: FamilyText): string;
  consequenceEvidence(t: FamilyText, spec: RingSpec): string;
  /** `connections[at][known]`: how the site `at` reads once `known` has been found. */
  connections(t: FamilyText): Record<ExpeditionRole, Partial<Record<ExpeditionRole, string>>>;
  resolution(t: FamilyText): string;
  inference(t: FamilyText): string;
  /** Extra concept the record carries beside the event's own (for the reward). */
  readonly extraConcept: LoreConceptId;
}

function latest(events: readonly HistoryEvent[], kinds: readonly string[]): HistoryEvent | null {
  let best: HistoryEvent | null = null;
  for (const ev of events) {
    if (ev && kinds.includes(ev.kind) && (!best || ev.yearsAgoB < best.yearsAgoB)) best = ev;
  }
  return best;
}

/** `about 3.2 billion years ago` / `about 40 million years ago`. */
export function whenText(yearsAgoB: number): string {
  if (!Number.isFinite(yearsAgoB) || yearsAgoB <= 0) return 'long ago';
  if (yearsAgoB >= 1)
    return `about ${(Math.round(yearsAgoB * 10) / 10).toFixed(1)} billion years ago`;
  return `about ${Math.max(1, Math.round(yearsAgoB * 1000))} million years ago`;
}

const WATER_LOSS: FamilySpec = {
  family: 'water-loss',
  pickEvent: (events) => latest(events, ['sea-drainage', 'pump-failure']),
  witnessTerrainKinds: ['ridge', 'vista', 'peak'],
  consequenceKinds: ['shore', 'basin', 'waterfall', 'canyon'],
  consequenceBuilt: false,
  witnessAboveM: 8,
  // Shelf seas were shallow: a waterline far above the water it left would not be believable.
  witnessAboveMaxM: 80,
  extraConcept: 'fall',
  title: (ev) => (ev.kind === 'sea-drainage' ? 'The drained shelf' : 'The lift that failed'),
  witnessEvidence: (t) =>
    t.wBuilt
      ? `A level band of crusted mineral rings the ${t.w} at shoulder height, at the same height all the way round.`
      : `A level band of crusted mineral runs along the rock of this ${t.w}, dead flat, like a waterline.`,
  consequenceEvidence: (t) => {
    const below = `${t.dhM} m below the ${t.w}`;
    switch (t.cKind) {
      case 'shore':
        return `Water stands along this shore, ${below}.`;
      case 'waterfall':
        return `Water still falls over this edge, ${below}.`;
      case 'canyon':
        return `A channel worn by running water leads down through here, ${below}.`;
      default:
        return `The ground sinks into a closed hollow here, ${below}.`;
    }
  },
  connections: (t) => ({
    witness: {
      explanation: `The record at the ${t.e} logs a failure; this band is the waterline it left behind.`,
      consequence: `The ${t.c} below is where the water that once stood here went.`,
    },
    explanation: {
      witness: `The band at the ${t.w} is the old high-water mark this record describes.`,
      consequence: `The ${t.c} the record points to is the low ground the water drained to.`,
    },
    consequence: {
      witness: `The ${t.w} stands ${t.dhM} m higher; its band marks where this water once reached.`,
      explanation: `The record at the ${t.e} names this place: the failure sent the water down here.`,
    },
  }),
  resolution: (t) =>
    `${t.headline} The band on the ${t.w} is the old waterline, the record on the ${t.e} logs the failure, and the water now lies at the ${t.c}, ${t.dhM} m lower. It happened ${t.whenText}.`,
  inference: (t) =>
    `Water once stood as high as the band on the ${t.w}; the record on the ${t.e} logs a water-works failure and points to the ${t.c}; the ${t.c} is ${t.dhM} m lower. So the works failed and the water drained downhill.`,
};

const HULL_BREACH: FamilySpec = {
  family: 'hull-breach',
  pickEvent: (events) => latest(events, ['breach']),
  witnessTerrainKinds: ['ridge', 'vista'],
  consequenceKinds: ['canyon', 'ridge', 'basin'],
  consequenceBuilt: false,
  witnessAboveM: null,
  witnessAboveMaxM: null,
  extraConcept: 'foundation',
  title: () => 'The split foundation',
  witnessEvidence: (t) =>
    t.wBuilt
      ? `The ${t.w}'s footing is cracked straight through, and its slabs lean ${t.wToC}.`
      : `The rock of this ${t.w} is split by one straight fracture, and the loose slabs lean ${t.wToC}.`,
  consequenceEvidence: (t) => {
    switch (t.cKind) {
      case 'ridge':
        return 'The ground here is heaved up into a broken ridge.';
      case 'basin':
        return 'The ground here has slumped into a hollow.';
      default:
        return 'A deep cleft runs through the ground here.';
    }
  },
  connections: (t) => ({
    witness: {
      explanation: `The record at the ${t.e} speaks of a foundation fracture; this split is part of it.`,
      consequence: `The slabs lean toward the ${t.c}, where the ground itself gave way.`,
    },
    explanation: {
      witness: `The split ${t.wBuilt ? 'footing' : 'rock'} at the ${t.w} is damage this record logs.`,
      consequence: `The record points to the ${t.c}: the fracture's centre.`,
    },
    consequence: {
      witness: `The slabs at the ${t.w} lean this way, toward the break.`,
      explanation: `The record at the ${t.e} logs the impact that broke this ground.`,
    },
  }),
  resolution: (t) =>
    `${t.headline} The split ${t.wBuilt ? 'footing' : 'rock'} at the ${t.w} leans toward the ${t.c}, where the ground broke, and the record on the ${t.e} logs the impact. It happened ${t.whenText}.`,
  inference: (t) =>
    `The ${t.wBuilt ? 'footing' : 'rock'} at the ${t.w} is split and leans one way; the record on the ${t.e} logs a foundation impact and points to the ${t.c}; the ground there is broken. So an impact broke the ground and tilted what stood near it.`,
};

function skyPhrase(spec: RingSpec): string {
  switch (spec?.light?.kind) {
    case 'squares':
      return 'The shadow plates can be followed across the sky from here.';
    case 'orbital':
      return "The sun's path can be followed from one horizon to the other from here.";
    default:
      return 'The line of light along the sky can be followed overhead from here.';
  }
}

const LIGHT_FAULT: FamilySpec = {
  family: 'light-fault',
  pickEvent: (events) => latest(events, ['plate-stall', 'orbital-precession', 'rail-quench']),
  witnessTerrainKinds: ['peak', 'ridge'],
  consequenceKinds: ['vista', 'peak', 'ridge'],
  consequenceBuilt: false,
  witnessAboveM: null,
  witnessAboveMaxM: null,
  extraConcept: 'danger',
  title: (ev) =>
    ev.kind === 'plate-stall'
      ? 'The stalled shade'
      : ev.kind === 'orbital-precession'
        ? 'The drifting sun'
        : 'The dark segment',
  witnessEvidence: (t) =>
    `One face of the ${t.wBuilt ? t.w : `rock on this ${t.w}`} is worn smooth while the opposite face is still sharp-edged, as if light and heat struck it from one side for ages.`,
  consequenceEvidence: (_t, spec) => `The sky is open in every direction here. ${skyPhrase(spec)}`,
  connections: (t) => ({
    witness: {
      explanation: `The record at the ${t.e} logs the light failure that wore one face of this.`,
      consequence: `From the ${t.c} you can watch the sky that wore this face unevenly.`,
    },
    explanation: {
      witness: `The one-sided wear on the ${t.w} is what this record's failure left behind.`,
      consequence: `The record points to the ${t.c}, a place to watch the faulty sky.`,
    },
    consequence: {
      witness: `The sky above here is what wore the ${t.w} on one side.`,
      explanation: `The record at the ${t.e} names the fault you can watch from here.`,
    },
  }),
  resolution: (t) =>
    `${t.headline} The ${t.w} is worn on one side by uneven light, the record on the ${t.e} logs the failure, and from the ${t.c} the sky it left behind can still be watched. It happened ${t.whenText}.`,
  inference: (t) =>
    `The ${t.w} is worn on one face only; the record on the ${t.e} logs a light failure and points to the ${t.c}; the sky is visible from there. So the ring's light failed and fell unevenly for ages.`,
};

const QUIET_KEEPERS: FamilySpec = {
  family: 'quiet-keepers',
  pickEvent: (events) => latest(events, ['last-maintenance']),
  witnessTerrainKinds: [],
  consequenceKinds: ['vista', 'peak'],
  consequenceBuilt: true,
  witnessAboveM: null,
  witnessAboveMaxM: null,
  extraConcept: 'repair',
  title: () => 'The last patrol',
  witnessEvidence: (t) =>
    `The ${t.w}'s access hatch is sealed from outside, and the step before it is worn into a hollow by countless visits.`,
  consequenceEvidence: (t) =>
    t.cBuilt
      ? `The ${t.c} stands shut and quiet; nothing here has been opened since.`
      : 'From this high ground the whole patrol route can be seen.',
  connections: (t) => ({
    witness: {
      explanation: `The record at the ${t.e} is a patrol log; this worn step was one of its stops.`,
      consequence: `The ${t.c} was where the patrol ended its round.`,
    },
    explanation: {
      witness: `The worn step at the ${t.w} matches the stops this log lists.`,
      consequence: `The log's last entry points to the ${t.c}.`,
    },
    consequence: {
      witness: `The sealed ${t.w} was one stop on the same round.`,
      explanation: `The patrol log at the ${t.e} ends here.`,
    },
  }),
  resolution: (t) =>
    `${t.headline} Keepers walked a round from the ${t.w} to the ${t.c}, and the log on the ${t.e} records the last one. It happened ${t.whenText}.`,
  inference: (t) =>
    `The ${t.w} was visited often and then sealed; the record on the ${t.e} is a patrol log pointing to the ${t.c}. So keepers walked this round until, one day, they stopped.`,
};

/** Families in the order they are tried: the most dramatic true story first. */
export const EXPEDITION_FAMILIES: readonly FamilySpec[] = [
  WATER_LOSS,
  HULL_BREACH,
  LIGHT_FAULT,
  QUIET_KEEPERS,
];

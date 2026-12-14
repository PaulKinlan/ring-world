// Public contracts for the three-site archaeological expedition (#5985): a Witness /
// Explanation / Consequence mystery chosen from a ring's real history and real generated sites,
// solvable in any order. Pure data; no DOM, no clocks.
import type { RingPos } from '@arcward/core';
import type { HistoryEventKind, LoreConceptId, SiteInscription } from '../types.ts';

/** The three roles of a first-playable mystery, in their canonical order. */
export const EXPEDITION_ROLES = ['witness', 'explanation', 'consequence'] as const;

/** Witness: an anomalous detail. Explanation: an engineering record. Consequence: still visible. */
export type ExpeditionRole = (typeof EXPEDITION_ROLES)[number];

/**
 * Story families. Each is used only on a ring whose history holds the matching event, so no
 * ring is told of a flood, breach or light failure it never had.
 */
export type ExpeditionFamily = 'water-loss' | 'hull-breach' | 'light-fault' | 'quiet-keepers';

/** Distance (metres) within which standing counts as having reached an expedition site. */
export const EXPEDITION_ARRIVAL_M = 45;

/** Side (metres) of the square region an expedition is chosen for (one level-6 tile). */
export const EXPEDITION_REGION_M = 4_096;

/** Furthest a site may be from its region's centre (metres): the bounded search radius. */
export const EXPEDITION_SEARCH_RADIUS_M = 2_600;

/** One of the three places, with the evidence a player can observe there. */
export interface ExpeditionSite {
  readonly role: ExpeditionRole;
  /** Stable for a given ring: derived from the generator's own ids or seeds, never an index. */
  readonly siteId: string;
  /** Source kind: a model kind (`ruin`, `station`), a landmark kind, or a terrain feature kind. */
  readonly kind: string;
  /** Short plain name, e.g. `Builder waystation`. */
  readonly label: string;
  /** Grounded position on dry, gentle land. */
  readonly pos: RingPos;
  /** What can be seen here, standing alone. Never relies on sound or colour alone. */
  readonly evidence: string;
  /** The role this site points to, so the three form a loop. */
  readonly leadTo: ExpeditionRole;
  /** The lead in words: what to look for, which way and roughly how far. No coordinates. */
  readonly leadText: string;
  /** The glyph the lead is recognised by, if any (named only once the player can read it). */
  readonly leadGlyph: LoreConceptId | null;
  /** How this place reads once each other site is known, keyed by that site's role. */
  readonly connections: Readonly<Partial<Record<ExpeditionRole, string>>>;
}

/** A chosen mystery for one region of one ring. */
export interface ExpeditionPlan {
  readonly skipped: false;
  /** Stable incident id: one journal record and one reward per incident. */
  readonly incidentId: string;
  readonly regionKey: string;
  readonly family: ExpeditionFamily;
  /** The history event this mystery is about (`RingHistory.events[i].id`). */
  readonly eventId: string;
  readonly eventKind: HistoryEventKind;
  readonly title: string;
  /** Concepts the player learns on resolving it (the reward), all in the ring's glyph script. */
  readonly rewardConcepts: readonly LoreConceptId[];
  /** The engineering record carved at the Explanation site. */
  readonly record: SiteInscription;
  /** Witness, Explanation, Consequence, in that order. */
  readonly sites: readonly [ExpeditionSite, ExpeditionSite, ExpeditionSite];
  /** What a player can explain once all three are found. */
  readonly resolution: string;
  /** The intended inference, for reviewers and the log. */
  readonly inference: string;
  /** Work done to choose it: candidate sites considered and trios scored. */
  readonly cost: { readonly candidates: number; readonly trios: number };
}

/** Why a region has no mystery. A clean skip is a valid answer. */
export interface ExpeditionSkip {
  readonly skipped: true;
  readonly regionKey: string;
  readonly reason: 'invalid-input' | 'no-trio';
  /** Families tried, in order, before giving up. */
  readonly tried: readonly ExpeditionFamily[];
  readonly cost: { readonly candidates: number; readonly trios: number };
}

export type ExpeditionResult = ExpeditionPlan | ExpeditionSkip;

/** What a site says to a player who knows some of the other sites (and some glyphs). */
export interface ExpeditionReading {
  readonly role: ExpeditionRole;
  readonly label: string;
  readonly evidence: string;
  /** Explanation only: the record as far as the player can read it (`?` for unknown glyphs). */
  readonly recordText: string | null;
  readonly leadText: string;
  /** One line per other site already found: how this place reads in its light. */
  readonly connections: readonly string[];
  /** All three found: the explanation of what happened here. */
  readonly resolution: string | null;
}

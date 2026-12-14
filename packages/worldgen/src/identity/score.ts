// Family weights, cues and signature for a ring identity (#5980). Every number comes from
// `RingFacts`; every cue names the independent system it was measured from, so a family's cues
// can be checked for reinforcement (several sources) rather than repetition (one source).
import type { RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { ringKey } from '@arcward/ringspec';
import { measureRingFacts } from './facts.ts';
import {
  IDENTITY_FAMILIES,
  type IdentityCue,
  type IdentityFamily,
  type IdentitySignature,
  PILOT_IDENTITY_FAMILIES,
  RING_IDENTITY_VERSION,
  type RingFacts,
  type RingIdentity,
} from './types.ts';

const CONDITION_HEALTH: Readonly<Record<string, number>> = {
  pristine: 1,
  weathered: 0.7,
  failing: 0.2,
  wrecked: 0,
};

/** History events that are failures of the ring's works. */
const FAILURE_KINDS: ReadonlySet<string> = new Set([
  'plate-stall',
  'orbital-precession',
  'rail-quench',
  'pump-failure',
  'sea-drainage',
  'breach',
]);

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function r3(x: number): number {
  return Math.round(clamp(x, 0, 1) * 1000) / 1000;
}

/** `[0, 1]` tendency of the ring toward each family. */
function identityWeights(f: RingFacts): Record<IdentityFamily, number> {
  const water = f.seaShare + f.lakeShare;
  const landing = f.landingM >= 0 && f.landingM <= 1_500 ? 1 : 0;
  const health = CONDITION_HEALTH[f.condition] ?? 0.5;
  const decline = 1 - health;
  const hasBreach = f.historyKinds.includes('breach') ? 1 : 0;
  const life =
    0.35 * clamp(f.canopyLayers / 3, 0, 1) +
    0.25 * clamp(f.pollinators / 3, 0, 1) +
    0.2 * clamp(f.herbivores / 4, 0, 1);
  const twilightLight = f.lightKind === 'squares' ? 0.35 : f.lightKind === 'orbital' ? 0.2 : 0.1;
  return {
    drowned: r3(
      (0.45 * clamp((water - 0.3) / 0.5, 0, 1) +
        0.2 * clamp(f.shallowWaterShare / 0.12, 0, 1) +
        0.15 * clamp((200 - f.reliefM) / 200, 0, 1) +
        0.1 * f.aquaticFraction +
        0.1 * landing) *
        // Without a dry landing the ring is not "drowned", it is ocean.
        (landing ? 1 : 0.5),
    ),
    garden: r3(
      f.dryShare * life + 0.1 * health + 0.1 * clamp(1 - Math.abs(f.reliefM - 300) / 400, 0, 1),
    ),
    silent: r3(
      0.4 * clamp(1 - f.faunaSpecies / 8, 0, 1) +
        0.3 * clamp(f.builtSites / Math.max(1, f.sampledTiles * 1.5), 0, 1) +
        0.3 * decline,
    ),
    fractured: r3(0.45 * hasBreach + 0.25 * decline + 0.3 * clamp((f.reliefM - 400) / 600, 0, 1)),
    twilight: r3(
      twilightLight +
        0.3 * clamp((1 - f.starLuminosity) / 0.8, 0, 1) +
        (f.generator === 'bioluminescent-fjords-v1' ? 0.25 : 0) +
        (f.duskResponse === 'gradual' ? 0.1 : 0),
    ),
  };
}

/** Cues the facts support for `family`, strongest first. Weak cues (< 0.25) are left out. */
function identityCues(f: RingFacts, family: IdentityFamily): IdentityCue[] {
  const water = f.seaShare + f.lakeShare;
  const cues: IdentityCue[] = [];
  const add = (cue: Omit<IdentityCue, 'family'>): void => {
    if (cue.strength >= 0.25) cues.push({ ...cue, family, strength: r3(cue.strength) });
  };
  switch (family) {
    case 'drowned':
      add({
        id: 'open-water',
        channel: 'visual',
        source: 'water',
        strength: clamp((water - 0.3) / 0.5, 0, 1),
        evidence: `${pct(water)} of sampled ground lies under sea or lake`,
      });
      add({
        id: 'low-islands',
        channel: 'visual',
        source: 'terrain',
        strength: clamp((200 - f.reliefM) / 200, 0, 1),
        evidence: `dry land rises only ${f.reliefM} m from lowest to highest: low islands and flats`,
      });
      add({
        id: 'shallows',
        channel: 'visual',
        source: 'water',
        strength: clamp(f.shallowWaterShare / 0.12, 0, 1),
        evidence: `${pct(f.shallowWaterShare)} of the water is shallower than 3 m`,
      });
      add({
        id: 'water-life',
        channel: 'audio',
        source: 'life',
        strength: f.aquaticFraction,
        evidence: `${pct(f.aquaticFraction)} of the biosphere lives in water`,
      });
      add({
        id: 'dry-landing',
        channel: 'structural',
        source: 'terrain',
        strength: f.landingM >= 0 ? clamp(1 - f.landingM / 1_500, 0.3, 1) : 0,
        evidence:
          f.landingM === 0
            ? 'the arrival point is dry land'
            : `dry ground within ${f.landingM} m of the arrival point`,
      });
      break;
    case 'garden':
      add({
        id: 'layered-canopy',
        channel: 'visual',
        source: 'life',
        strength: (f.canopyLayers / 3) * f.dryShare,
        evidence: `${f.canopyLayers} plant height layers (ground, shrub, canopy) across ${pct(f.dryShare)} dry land`,
      });
      add({
        id: 'pollinators',
        channel: 'visual',
        source: 'life',
        strength: clamp(f.pollinators / 3, 0, 1),
        evidence: `${f.pollinators} pollinator species`,
      });
      add({
        id: 'grazing-herds',
        channel: 'visual',
        source: 'life',
        strength: clamp(f.herbivores / 4, 0, 1),
        evidence: `${f.herbivores} grazing or browsing species to follow along migration routes`,
      });
      add({
        id: 'unbroken-history',
        channel: 'structural',
        source: 'history',
        strength: f.historyKinds.some((k) => FAILURE_KINDS.has(k))
          ? 0
          : (CONDITION_HEALTH[f.condition] ?? 0.5),
        evidence: `a ${f.condition} ring whose history has no failure of its works`,
      });
      add({
        id: 'tended-relief',
        channel: 'visual',
        source: 'terrain',
        strength: clamp(1 - Math.abs(f.reliefM - 300) / 400, 0, 1),
        evidence: `rolling ground with ${f.reliefM} m of relief: terraces and valleys, not cliffs`,
      });
      break;
    case 'silent':
      add({
        id: 'sparse-fauna',
        channel: 'audio',
        source: 'life',
        strength: clamp(1 - f.faunaSpecies / 8, 0, 1),
        evidence: `only ${f.faunaSpecies} animal species`,
      });
      add({
        id: 'exposed-works',
        channel: 'visual',
        source: 'infrastructure',
        strength: clamp(f.builtSites / Math.max(1, f.sampledTiles * 1.5), 0, 1),
        evidence: `${f.builtSites} Builder ruins and stations in ${f.sampledTiles} sampled regions`,
      });
      add({
        id: 'declined-works',
        channel: 'structural',
        source: 'history',
        strength: 1 - (CONDITION_HEALTH[f.condition] ?? 0.5),
        evidence: `a ${f.condition} ring`,
      });
      break;
    case 'fractured':
      add({
        id: 'breach',
        channel: 'visual',
        source: 'history',
        strength: f.historyKinds.includes('breach') ? 1 : 0,
        evidence: 'its history records a hull breach',
      });
      add({
        id: 'broken-relief',
        channel: 'visual',
        source: 'terrain',
        strength: clamp((f.reliefM - 400) / 600, 0, 1),
        evidence: `${f.reliefM} m of relief across dry land`,
      });
      add({
        id: 'failing-works',
        channel: 'structural',
        source: 'infrastructure',
        strength: 1 - (CONDITION_HEALTH[f.condition] ?? 0.5),
        evidence: `a ${f.condition} ring`,
      });
      break;
    case 'twilight':
      add({
        id: 'long-shadows',
        channel: 'visual',
        source: 'light',
        strength: f.lightKind === 'squares' ? 0.8 : f.lightKind === 'orbital' ? 0.5 : 0.25,
        evidence: `${f.lightKind} light`,
      });
      add({
        id: 'dim-star',
        channel: 'visual',
        source: 'light',
        strength: clamp((1 - f.starLuminosity) / 0.8, 0, 1),
        evidence: `a star at ${f.starLuminosity.toFixed(2)} solar luminosity`,
      });
      add({
        id: 'night-life',
        channel: 'audio',
        source: 'life',
        strength: f.duskResponse === 'gradual' ? 0.6 : 0,
        evidence: 'life stays active into the dark',
      });
      break;
  }
  return cues.sort((a, b) => b.strength - a.strength || (a.id < b.id ? -1 : 1));
}

function reliefClass(m: number): string {
  return m < 60 ? 'flat' : m < 250 ? 'low' : m < 600 ? 'rolling' : 'rugged';
}

/** What separates this ring from others of its family: terrain, ecology and history. */
function identitySignature(f: RingFacts): IdentitySignature {
  return {
    terrain: `${f.generator} · ${reliefClass(f.reliefM)} · ${pct(f.seaShare + f.lakeShare)} water`,
    ecology: `${f.topStyles.join('/')} · ${f.floraSpecies} plants, ${f.faunaSpecies} animals, ${f.drifterSpecies} drifters · ${f.pollinators} pollinators`,
    history: `${f.condition}, ${f.ageBillionsY} billion years, ${f.builderStyle} builders: ${f.historyKinds.filter((k) => k !== 'construction').join(' > ')}`,
  };
}

const identityCache = new Map<string, RingIdentity>();
const CACHE_LIMIT = 32;

/**
 * The identity of `spec`: measured facts, family tendencies, the primary family's cues and a
 * signature. Descriptive only. Pure and cached per ring key.
 */
export function ringIdentityOf(spec: RingSpec): RingIdentity {
  const key = `${ringKey(spec)}|${spec.generator ?? ''}`;
  const hit = identityCache.get(key);
  if (hit) return hit;
  const facts = measureRingFacts(spec);
  const weights = identityWeights(facts);
  const ranked = [...IDENTITY_FAMILIES].sort(
    (a, b) =>
      weights[b] - weights[a] || IDENTITY_FAMILIES.indexOf(a) - IDENTITY_FAMILIES.indexOf(b),
  );
  const primary = ranked[0] ?? 'garden';
  const second = ranked[1] ?? null;
  const identity: RingIdentity = {
    version: RING_IDENTITY_VERSION,
    descriptive: true,
    facts,
    weights,
    primary,
    secondary: second && weights[primary] - weights[second] <= 0.15 ? second : null,
    piloted: PILOT_IDENTITY_FAMILIES.includes(primary),
    cues: identityCues(facts, primary),
    signature: identitySignature(facts),
  };
  if (identityCache.size >= CACHE_LIMIT) {
    const oldest = identityCache.keys().next().value;
    if (oldest !== undefined) identityCache.delete(oldest);
  }
  identityCache.set(key, identity);
  return identity;
}

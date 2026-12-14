// Chooses a three-site expedition for one region of a ring (#5985) and reads its clues.
// Deterministic: same ring, same region, same plan, whichever point of the region asked.
// Bounded: at most `MAX_PER_ROLE`^3 trios scored and `MAX_WALK_CHECKS` trios walk-checked.
import type { Feature, FeatureKind, RingPos } from '@arcward/core';
import type { RingContext } from '../../context/ring-context.ts';
import { decodeInscription, generateSiteInscription } from '../inscriptions.ts';
import type { HistoryEvent, LoreConceptId, RingHistory, SiteInscription } from '../types.ts';
import {
  deltaAbsS,
  type ExpeditionCandidate,
  type ExpeditionRegion,
  expeditionRegionAt,
  gatherExpeditionCandidates,
  groundDistM,
  isLegWalkable,
} from './candidates.ts';
import { EXPEDITION_FAMILIES, type FamilySpec, type FamilyText, whenText } from './families.ts';
import {
  EXPEDITION_ROLES,
  type ExpeditionFamily,
  type ExpeditionPlan,
  type ExpeditionReading,
  type ExpeditionResult,
  type ExpeditionRole,
  type ExpeditionSite,
} from './types.ts';

/** Sites closer than this (metres) are not separate journeys. */
const MIN_PAIR_M = 250;
/** Sites further apart than this (metres) are too far to lead to each other on foot. */
const MAX_PAIR_M = 4_500;
const IDEAL_PAIR_M = 1_000;
const MAX_PER_ROLE = 12;
const MAX_WALK_CHECKS = 8;
const CACHE_LIMIT = 32;

const FEATURE_KINDS: ReadonlySet<string> = new Set<FeatureKind>([
  'peak',
  'ridge',
  'canyon',
  'basin',
  'vista',
  'shore',
  'waterfall',
]);

const planCache = new WeakMap<RingContext, Map<string, ExpeditionResult>>();

function bearingWords(from: ExpeditionCandidate, to: ExpeditionCandidate, C: number): string {
  const ds = deltaAbsS(from.absS, to.absS, C);
  const du = to.pos.u - from.pos.u;
  const sWord = ds >= 0 ? 'spinward' : 'antispinward';
  const uWord = du >= 0 ? 'portward' : 'starboard';
  const as = Math.abs(ds);
  const au = Math.abs(du);
  if (as >= au) return au > as * 0.4 ? `${sWord} and a little ${uWord}` : sWord;
  return as > au * 0.4 ? `${uWord} and a little ${sWord}` : uWord;
}

function distText(m: number): string {
  if (m >= 1_000) return `about ${(m / 1_000).toFixed(1)} km`;
  return `about ${Math.max(50, Math.round(m / 20) * 20)} m`;
}

function heightText(dh: number): string {
  if (dh > 18) return ', higher up';
  if (dh < -18) return ', lower down';
  return '';
}

function conceptLabel(record: SiteInscription, c: LoreConceptId): string {
  return decodeInscription({ ...record, concepts: [c] }, new Set([c])).tokens[0]?.label ?? c;
}

function uniqueConcepts(list: readonly LoreConceptId[], history: RingHistory): LoreConceptId[] {
  const out: LoreConceptId[] = [];
  for (const c of list) {
    if (!out.includes(c) && Object.hasOwn(history.glyphs, c)) out.push(c);
  }
  return out;
}

interface Trio {
  readonly w: ExpeditionCandidate;
  readonly e: ExpeditionCandidate;
  readonly c: ExpeditionCandidate;
  readonly score: number;
  readonly key: string;
}

function scoreTrios(
  fam: FamilySpec,
  cands: readonly ExpeditionCandidate[],
  C: number,
): { trios: Trio[]; scored: number } {
  const ws = cands
    .filter((x) => x.built || fam.witnessTerrainKinds.includes(x.kind))
    .slice(0, MAX_PER_ROLE);
  const es = cands.filter((x) => x.carved).slice(0, MAX_PER_ROLE);
  const cs = cands
    .filter((x) => fam.consequenceKinds.includes(x.kind) || (fam.consequenceBuilt && x.built))
    .slice(0, MAX_PER_ROLE);
  const d = (a: ExpeditionCandidate, b: ExpeditionCandidate): number =>
    groundDistM(a.absS, a.pos.u, b.absS, b.pos.u, C);
  const ok = (m: number): boolean => m >= MIN_PAIR_M && m <= MAX_PAIR_M;
  const trios: Trio[] = [];
  let scored = 0;
  for (const w of ws) {
    for (const e of es) {
      if (e === w) continue;
      const dWE = d(w, e);
      if (!ok(dWE)) continue;
      for (const c of cs) {
        if (c === w || c === e) continue;
        const rise = w.pos.h - c.pos.h;
        if (fam.witnessAboveM !== null && rise < fam.witnessAboveM) continue;
        if (fam.witnessAboveMaxM !== null && rise > fam.witnessAboveMaxM) continue;
        const dEC = d(e, c);
        const dCW = d(c, w);
        if (!ok(dEC) || !ok(dCW)) continue;
        scored++;
        const score =
          Math.abs(dWE - IDEAL_PAIR_M) +
          Math.abs(dEC - IDEAL_PAIR_M) +
          Math.abs(dCW - IDEAL_PAIR_M) +
          0.25 * (w.centreDistM + e.centreDistM + c.centreDistM);
        trios.push({ w, e, c, score, key: `${w.siteId}|${e.siteId}|${c.siteId}` });
      }
    }
  }
  trios.sort((a, b) => a.score - b.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { trios, scored };
}

function buildPlan(
  ctx: RingContext,
  history: RingHistory,
  region: ExpeditionRegion,
  fam: FamilySpec,
  ev: HistoryEvent,
  trio: Trio,
  cost: { candidates: number; trios: number },
): ExpeditionPlan {
  const C = ctx.spec.circumferenceM;
  const { w, e, c } = trio;
  const landmark: Feature = {
    id: 1,
    kind: (FEATURE_KINDS.has(c.kind) ? c.kind : 'vista') as FeatureKind,
    pos: c.pos,
    score: 1,
    sizeM: 24,
    nameSeed: 0,
  };
  const ins = generateSiteInscription(ctx, history, e.siteId, e.pos, { landmarks: [landmark] });
  // The record names its target, its bearing, the incident and the family's mark; of the
  // engine's other words it keeps only those not about some other event, so it tells one story.
  const otherEvents = new Set(history.events.filter((x) => x.id !== ev.id).map((x) => x.concept));
  const rest = ins.concepts.slice(2).filter((k) => k === ev.concept || !otherEvents.has(k));
  const concepts = uniqueConcepts(
    [...ins.concepts.slice(0, 2), ev.concept, fam.extraConcept, ...rest],
    history,
  ).slice(0, 5);
  const record: SiteInscription = {
    ...ins,
    concepts,
    glyphs: concepts.map((k) => history.glyphs[k]),
    summaryKey: `${concepts.join('-')}:${ins.distanceKm}km:${ins.bearing}`,
  };
  const dist = (a: ExpeditionCandidate, b: ExpeditionCandidate): number =>
    groundDistM(a.absS, a.pos.u, b.absS, b.pos.u, C);
  const t: FamilyText = {
    w: w.label,
    e: e.label,
    c: c.label,
    wBuilt: w.built,
    cKind: c.kind,
    cBuilt: c.built,
    dhM: Math.round(w.pos.h - c.pos.h),
    wToC: bearingWords(w, c, C),
    headline: ev.headline,
    whenText: whenText(ev.yearsAgoB),
  };
  const conn = fam.connections(t);
  const glyphName = conceptLabel(record, ev.concept);
  const site = (
    role: ExpeditionRole,
    cand: ExpeditionCandidate,
    evidence: string,
    leadTo: ExpeditionRole,
    leadText: string,
    leadGlyph: LoreConceptId | null,
  ): ExpeditionSite => ({
    role,
    siteId: cand.siteId,
    kind: cand.kind,
    label: cand.label,
    pos: cand.pos,
    evidence,
    leadTo,
    leadText,
    leadGlyph,
    connections: conn[role],
  });
  const sites: [ExpeditionSite, ExpeditionSite, ExpeditionSite] = [
    site(
      'witness',
      w,
      fam.witnessEvidence(t),
      'explanation',
      `A carved glyph (${glyphName}) beside it repeats on a ${e.label} ${distText(dist(w, e))} ${bearingWords(w, e, C)}${heightText(e.pos.h - w.pos.h)}.`,
      ev.concept,
    ),
    site(
      'explanation',
      e,
      `A carved engineering record covers one face of the ${e.label}.`,
      'consequence',
      `The record's carved arrow points ${bearingWords(e, c, C)} to a ${c.label}, ${distText(dist(e, c))}${heightText(c.pos.h - e.pos.h)}.`,
      null,
    ),
    site(
      'consequence',
      c,
      fam.consequenceEvidence(t, ctx.spec),
      'witness',
      `Looking back ${bearingWords(c, w, C)}, the ${w.label} can be picked out ${distText(dist(c, w))}${heightText(w.pos.h - c.pos.h)}.`,
      null,
    ),
  ];
  return {
    skipped: false,
    incidentId: `exp:${region.key}:${fam.family}:${ev.id}`,
    regionKey: region.key,
    family: fam.family,
    eventId: ev.id,
    eventKind: ev.kind,
    title: fam.title(ev),
    rewardConcepts: uniqueConcepts([ev.concept, fam.extraConcept], history),
    record,
    sites,
    resolution: fam.resolution(t),
    inference: fam.inference(t),
    cost,
  };
}

function choose(
  ctx: RingContext,
  history: RingHistory,
  region: ExpeditionRegion,
): ExpeditionResult {
  const C = ctx.spec.circumferenceM;
  const cands = gatherExpeditionCandidates(ctx, region);
  const cost = { candidates: cands.length, trios: 0 };
  const tried: ExpeditionFamily[] = [];
  const events = Array.isArray(history.events) ? history.events : [];
  for (const fam of EXPEDITION_FAMILIES) {
    const ev = fam.pickEvent(events);
    if (!ev) continue;
    tried.push(fam.family);
    const { trios, scored } = scoreTrios(fam, cands, C);
    cost.trios += scored;
    const checks = Math.min(MAX_WALK_CHECKS, trios.length);
    for (let i = 0; i < checks; i++) {
      const trio = trios[i] as Trio;
      if (
        isLegWalkable(ctx, trio.w, trio.e) &&
        isLegWalkable(ctx, trio.e, trio.c) &&
        isLegWalkable(ctx, trio.c, trio.w)
      ) {
        return buildPlan(ctx, history, region, fam, ev, trio, cost);
      }
    }
  }
  return { skipped: true, regionKey: region.key, reason: 'no-trio', tried, cost };
}

/**
 * The expedition for the region holding `nearPos`: three distinct, reachable real sites and the
 * words for each, or a clean skip when no true story has a qualifying trio there. Cached per
 * ring context and region.
 */
export function planExpedition(
  ctx: RingContext,
  history: RingHistory,
  nearPos: RingPos,
): ExpeditionResult {
  const region = ctx && history ? expeditionRegionAt(ctx, nearPos) : null;
  if (!region || !history.glyphs) {
    return {
      skipped: true,
      regionKey: region?.key ?? '',
      reason: 'invalid-input',
      tried: [],
      cost: { candidates: 0, trios: 0 },
    };
  }
  let byRegion = planCache.get(ctx);
  if (!byRegion) {
    byRegion = new Map();
    planCache.set(ctx, byRegion);
  }
  const key = `${history.cultureSeed}:${region.key}`;
  const hit = byRegion.get(key);
  if (hit) return hit;
  const result = choose(ctx, history, region);
  if (byRegion.size >= CACHE_LIMIT) {
    const oldest = byRegion.keys().next().value;
    if (oldest !== undefined) byRegion.delete(oldest);
  }
  byRegion.set(key, result);
  return result;
}

/**
 * What the site with `role` says to a player who has found the sites in `known` and can read
 * the glyphs in `decoded`. The site itself counts as found. Every reading makes sense alone;
 * each other site found adds one connection; all three add the resolution.
 */
export function readExpeditionSite(
  plan: ExpeditionPlan,
  role: ExpeditionRole,
  known: Iterable<ExpeditionRole>,
  decoded?: ReadonlySet<LoreConceptId> | null,
): ExpeditionReading {
  const site = plan.sites[EXPEDITION_ROLES.indexOf(role)] ?? plan.sites[0];
  const found = new Set<ExpeditionRole>();
  for (const r of known) if (EXPEDITION_ROLES.includes(r)) found.add(r);
  found.add(site.role);
  const connections: string[] = [];
  for (const r of EXPEDITION_ROLES) {
    const line = r !== site.role && found.has(r) ? site.connections[r] : undefined;
    if (line) connections.push(line);
  }
  let leadText = site.leadText;
  if (site.leadGlyph && !decoded?.has(site.leadGlyph)) {
    leadText = leadText.replace(` (${conceptLabel(plan.record, site.leadGlyph)})`, '');
  }
  return {
    role: site.role,
    label: site.label,
    evidence: site.evidence,
    // Glyphs only: the lead already gives the way and distance in the player's own words.
    recordText:
      site.role === 'explanation'
        ? decodeInscription(plan.record, decoded ?? null)
            .tokens.map((tk) => tk.label)
            .join(' · ')
        : null,
    leadText,
    connections,
    resolution: found.size === EXPEDITION_ROLES.length ? plan.resolution : null,
  };
}

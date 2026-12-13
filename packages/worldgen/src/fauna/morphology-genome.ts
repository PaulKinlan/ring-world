// Design 72 §3.1. Catalog-time anatomy; never sample this stream during placement.
import type { Rgb, RingSpec } from '@arcward/core';
import { clamp, dsqrt, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  type Biosphere,
  gravityHeightScale,
  type Lineage,
  type Species,
} from '../life/tree-of-life/index.ts';
import type { FaunaBodyPlan, FaunaSpecies, FaunaSurface } from './types.ts';

export type TailTipKind = 'whip' | 'fluke' | 'plume' | 'club' | 'bifurcated';
export type LegStance = 'columnar' | 'digitigrade' | 'sprawled' | 'fin' | 'hover-strut';
export type WingOrFinKind =
  | 'none'
  | 'feathered-pinion'
  | 'membrane-sail'
  | 'double-vane'
  | 'pectoral-foil'
  | 'ring-thruster';
export type SkullShape = 'beaked' | 'snouted' | 'domed' | 'crested' | 'sensor-pod';
export type HeadCrestKind =
  | 'none'
  | 'frill'
  | 'antler'
  | 'horn-pair'
  | 'fin-ridge'
  | 'antenna-array';
export type DorsalOrnamentKind =
  | 'none'
  | 'spine-plates'
  | 'sail-fin'
  | 'shell-carapace'
  | 'plume-tufts'
  | 'sensor-mast';
export type FaunaPatternKind = 'dappled' | 'striped' | 'banded' | 'circuit' | 'spotted';

export interface MorphologySpineProfile {
  /** Head-neck, chest, waist, pelvis and tail as fractions of axial length. */
  readonly stationLengths: readonly [number, number, number, number, number];
  readonly dorsalArch: number;
  readonly chestDepth: number;
  readonly pelvisWidth: number;
  /** Tail length relative to the pre-tail body. */
  readonly tailRatio: number;
  readonly tailTipKind: TailTipKind;
  readonly ribSuperExp: number;
}

export interface MorphologyLimbTopology {
  readonly limbPairs: 0 | 1 | 2 | 3 | 4;
  readonly legStance: LegStance;
  /** Segment lengths in units of body length, not fractions of the leg. */
  readonly upperRatio: number;
  readonly lowerRatio: number;
  readonly footSpread: number;
  readonly limbThickness: number;
}

export interface MorphologyWingOrFin {
  readonly kind: WingOrFinKind;
  readonly spanRatio: number;
  readonly aspectRatio: number;
  readonly sweepDeg: number;
  readonly dihedralDeg: number;
}

export interface MorphologyHeadProfile {
  readonly skullShape: SkullShape;
  readonly neckRatio: number;
  readonly headScale: number;
  readonly eyeSize: number;
  readonly eyeCount: 2 | 4 | 6;
  readonly crestKind: HeadCrestKind;
  readonly crestScale: number;
}

export interface MorphologyDorsalOrnament {
  readonly kind: DorsalOrnamentKind;
  readonly segmentCount: number;
  readonly ridgeHeight: number;
}

export interface MorphologySurfaceMaterial {
  readonly surface: FaunaSurface;
  readonly biolumIntensity: number;
  readonly biolumRgb: Rgb;
  readonly patternKind: FaunaPatternKind;
  readonly patternScale: number;
}

export interface MorphologyGenome {
  readonly genomeHash: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly spineProfile: MorphologySpineProfile;
  readonly limbTopology: MorphologyLimbTopology;
  readonly wingOrFin: MorphologyWingOrFin;
  readonly headProfile: MorphologyHeadProfile;
  readonly dorsalOrnament: MorphologyDorsalOrnament;
  readonly surfaceMaterial: MorphologySurfaceMaterial;
}

export interface DeriveMorphologyInput {
  readonly spec: RingSpec;
  readonly biosphere: Biosphere;
  /** Ensured clades may borrow a lineage; constructs have neither ancestor. */
  readonly lineage: Lineage | undefined;
  readonly species: Species | undefined;
  readonly fauna: Pick<
    FaunaSpecies,
    'bodyPlan' | 'surface' | 'limbCount' | 'activityCycle' | 'nameSeed' | 'accentRgb'
  >;
}

function spine(
  plan: FaunaBodyPlan,
  height: number,
  exotic: boolean,
  rng: Pcg32,
): MorphologySpineProfile {
  const swimmer = plan === 'shoaler';
  const compact = plan === 'burrower' || plan === 'construct';
  const neck = rng.range(0.1, 0.2) * (plan === 'grazer' ? 1.5 : 1);
  const chest = rng.range(0.24, 0.36);
  const waist = rng.range(0.12, 0.24);
  const pelvis = rng.range(0.13, 0.22);
  const tail = rng.range(0.17, 0.32) * (swimmer ? 1.6 : compact ? 0.4 : 1);
  const trunk = neck + chest + waist + pelvis;
  const total = trunk + tail;
  const slenderness = dsqrt(height);
  let tailTipKind: TailTipKind = 'whip';
  if (exotic && rng.nextFloat() < 0.4) tailTipKind = 'bifurcated';
  else if (swimmer) tailTipKind = 'fluke';
  else if (compact) tailTipKind = 'club';
  else if (plan === 'glider') tailTipKind = 'plume';
  return {
    stationLengths: [neck / total, chest / total, waist / total, pelvis / total, tail / total],
    dorsalArch: rng.range(0.025, 0.12) * (compact ? 1.4 : 1),
    chestDepth: rng.range(0.22, 0.36) / slenderness,
    pelvisWidth: rng.range(0.14, 0.26) / slenderness,
    tailRatio: tail / trunk,
    tailTipKind,
    ribSuperExp: rng.range(1.7, 2.5) + (compact ? 1 : 0),
  };
}

function limbs(
  { fauna, lineage, spec }: DeriveMorphologyInput,
  height: number,
  rng: Pcg32,
): MorphologyLimbTopology {
  const plan = fauna.bodyPlan;
  let legStance: LegStance = 'digitigrade';
  if (plan === 'construct') legStance = 'hover-strut';
  else if (plan === 'shoaler') legStance = 'fin';
  else if (spec.gravityG >= 1.2) legStance = 'columnar';
  else if (spec.gravityG > 0.9 && (plan === 'burrower' || lineage?.gait === 'crawl'))
    legStance = 'sprawled';
  const reach = (plan === 'grazer' ? 0.3 : 0.17) * height;
  return {
    limbPairs: (fauna.limbCount / 2) as MorphologyLimbTopology['limbPairs'],
    legStance,
    upperRatio: reach * rng.range(0.75, 1.1),
    lowerRatio: reach * rng.range(0.85, 1.25),
    footSpread: rng.range(0.07, 0.14) / height,
    limbThickness: rng.range(0.035, 0.065) / height,
  };
}

function foil(
  { fauna, spec }: DeriveMorphologyInput,
  exotic: boolean,
  rng: Pcg32,
): MorphologyWingOrFin {
  const plan = fauna.bodyPlan;
  if (plan === 'construct')
    return { kind: 'ring-thruster', spanRatio: 1, aspectRatio: 1, sweepDeg: 0, dihedralDeg: 0 };
  if (plan !== 'glider' && plan !== 'shoaler')
    return { kind: 'none', spanRatio: 0, aspectRatio: 0, sweepDeg: 0, dihedralDeg: 0 };
  const density = spec.atmosphere?.density;
  const load = spec.gravityG / (Number.isFinite(density) ? clamp(density, 0.25, 3) : 1);
  // Saturating response keeps foils bounded even on extreme custom rings.
  const t = Number.isFinite(load) ? load / (1 + load) : 1;
  const fin = plan === 'shoaler';
  const vane = rng.nextFloat();
  return {
    kind: fin
      ? 'pectoral-foil'
      : t < 0.5
        ? 'feathered-pinion'
        : exotic && vane < 0.65
          ? 'double-vane'
          : 'membrane-sail',
    spanRatio: (fin ? lerp(0.45, 1.25, t) : lerp(1.4, 4.8, t)) * rng.range(0.9, 1.1),
    aspectRatio: (fin ? lerp(1.5, 5, t) : lerp(3, 13, t)) * rng.range(0.9, 1.1),
    sweepDeg: lerp(4, 39, t) + rng.range(-3, 3),
    dihedralDeg: lerp(16, 3, t) * (fin ? -1 : 1),
  };
}

function head(
  { fauna, species, lineage }: DeriveMorphologyInput,
  exotic: boolean,
  dusk: number,
  rng: Pcg32,
): MorphologyHeadProfile {
  const plan = fauna.bodyPlan;
  const symmetry = species?.symmetry ?? lineage?.symmetry ?? 'bilateral';
  const sensors = exotic && (symmetry !== 'bilateral' || rng.nextFloat() < 0.55);
  let crestKind: HeadCrestKind;
  if (plan === 'construct' || sensors) crestKind = 'antenna-array';
  else if (plan === 'shoaler') crestKind = 'fin-ridge';
  else if (plan === 'grazer') crestKind = rng.pick(['antler', 'horn-pair', 'none'] as const);
  else crestKind = rng.pick(['frill', 'none'] as const);
  let skullShape: SkullShape = 'domed';
  if (plan === 'construct') skullShape = 'sensor-pod';
  else if (plan === 'glider') skullShape = 'beaked';
  else if (sensors) skullShape = 'crested';
  else if (plan === 'grazer') skullShape = 'snouted';
  return {
    skullShape,
    neckRatio: rng.range(0.08, 0.17) * (plan === 'grazer' ? 1.6 : 1),
    headScale: rng.range(0.13, 0.24),
    eyeSize: rng.range(0.07, 0.13) + dusk * 0.12,
    eyeCount: sensors ? (symmetry === 'radial' || rng.nextFloat() < 0.35 ? 6 : 4) : 2,
    crestKind,
    crestScale: crestKind === 'none' ? 0 : rng.range(0.2, 0.55) + dusk * 0.3,
  };
}

function dorsal(
  { fauna }: DeriveMorphologyInput,
  exotic: boolean,
  rng: Pcg32,
): MorphologyDorsalOrnament {
  let kind: DorsalOrnamentKind;
  if (fauna.bodyPlan === 'construct') kind = 'sensor-mast';
  else if (exotic && (fauna.surface === 'chitin' || fauna.bodyPlan === 'burrower'))
    kind = 'shell-carapace';
  else if (exotic && rng.nextFloat() < 0.6) kind = 'sail-fin';
  else if (fauna.surface === 'feather') kind = 'plume-tufts';
  else kind = rng.nextFloat() < 0.5 ? 'none' : 'spine-plates';
  if (kind === 'none') return { kind, segmentCount: 0, ridgeHeight: 0 };
  return {
    kind,
    segmentCount: kind === 'sensor-mast' ? 1 : 2 + Math.floor(7 * rng.nextFloat()),
    ridgeHeight: rng.range(0.025, 0.07) * (exotic ? 3 : 1),
  };
}

function material(
  { fauna, spec, biosphere }: DeriveMorphologyInput,
  dusk: number,
  rng: Pcg32,
): MorphologySurfaceMaterial {
  // Use the actual spectrum, not open star-class strings. Emission contrasts with daylight.
  function channel(i: 0 | 1 | 2): number {
    const light = spec.star?.colorRGB?.[i] ?? 1;
    const contrast = 1 - (Number.isFinite(light) ? clamp(light, 0, 1) : 1);
    return clamp(fauna.accentRgb[i] + 0.35 * contrast, 0.02, 0.95);
  }
  return {
    surface: fauna.surface,
    biolumIntensity: rng.range(0.02, 0.15) + dusk + 0.17 * biosphere.strangeness,
    biolumRgb: [channel(0), channel(1), channel(2)],
    patternKind:
      fauna.surface === 'ceramic'
        ? 'circuit'
        : rng.pick(['dappled', 'striped', 'banded', 'spotted'] as const),
    patternScale: rng.range(1.5, 8),
  };
}

/** Ordered FNV lanes: enum characters and fixed-point millionths, never native-endian bytes. */
function fingerprint(
  plan: FaunaBodyPlan,
  s: MorphologySpineProfile,
  l: MorphologyLimbTopology,
  w: MorphologyWingOrFin,
  h: MorphologyHeadProfile,
  d: MorphologyDorsalOrnament,
  m: MorphologySurfaceMaterial,
): number {
  let hash = 0x811c9dc5;
  function word(n: number) {
    hash = Math.imul(hash ^ n, 0x01000193);
  }
  function value(n: number) {
    word(Math.round(n * 1_000_000));
  }
  function tag(text: string) {
    word(text.length);
    for (let i = 0; i < text.length; i++) word(text.charCodeAt(i));
  }
  tag(plan);
  for (const length of s.stationLengths) value(length);
  value(s.dorsalArch);
  value(s.chestDepth);
  value(s.pelvisWidth);
  value(s.tailRatio);
  tag(s.tailTipKind);
  value(s.ribSuperExp);
  word(l.limbPairs);
  tag(l.legStance);
  value(l.upperRatio);
  value(l.lowerRatio);
  value(l.footSpread);
  value(l.limbThickness);
  tag(w.kind);
  value(w.spanRatio);
  value(w.aspectRatio);
  value(w.sweepDeg);
  value(w.dihedralDeg);
  tag(h.skullShape);
  value(h.neckRatio);
  value(h.headScale);
  value(h.eyeSize);
  word(h.eyeCount);
  tag(h.crestKind);
  value(h.crestScale);
  tag(d.kind);
  word(d.segmentCount);
  value(d.ridgeHeight);
  tag(m.surface);
  value(m.biolumIntensity);
  for (const channel of m.biolumRgb) value(channel);
  tag(m.patternKind);
  value(m.patternScale);
  return hash >>> 0 || 1;
}

export function deriveMorphologyGenome(input: DeriveMorphologyInput): MorphologyGenome {
  const { fauna, species, biosphere, spec } = input;
  const { bodyPlan, activityCycle } = fauna;
  const rng = new Pcg32(
    deriveSeed(species?.seed ?? biosphere.seed, 'fauna-morphology', fauna.nameSeed),
  );
  const height = gravityHeightScale(spec.gravityG);
  const exotic = biosphere.strangeness >= 0.7;
  const dusk =
    (biosphere.duskResponse === 'sharp' ? 0.25 : 0) +
    (activityCycle === 'nocturnal' || activityCycle === 'crepuscular' ? 0.4 : 0);
  const spineProfile = spine(bodyPlan, height, exotic, rng);
  const limbTopology = limbs(input, height, rng);
  const wingOrFin = foil(input, exotic, rng);
  const headProfile = head(input, exotic, dusk, rng);
  const dorsalOrnament = dorsal(input, exotic, rng);
  const surfaceMaterial = material(input, dusk, rng);
  const genomeHash = fingerprint(
    bodyPlan,
    spineProfile,
    limbTopology,
    wingOrFin,
    headProfile,
    dorsalOrnament,
    surfaceMaterial,
  );
  return {
    genomeHash,
    bodyPlan,
    spineProfile,
    limbTopology,
    wingOrFin,
    headProfile,
    dorsalOrnament,
    surfaceMaterial,
  };
}

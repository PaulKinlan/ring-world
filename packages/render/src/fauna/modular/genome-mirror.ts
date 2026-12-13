// Isolated local mirror of `#5671` (`worldgen-fauna-morphology-genome`) matching
// `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` §3.1 and
// `docs/tasks/worldgen-fauna-morphology-genome.md`. Swap to `@arcward/worldgen` / `types.ts`
// imports once `#5671` merges into `main`.
import type { Rgb } from '@arcward/core';
import type { FaunaBodyPlan, FaunaSurface } from '../types.ts';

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
  /** Five normalized segment fractions summing to 1.0 (head-neck, chest, waist, pelvis, tail). */
  readonly stationLengths: readonly [number, number, number, number, number];
  readonly dorsalArch: number;
  readonly chestDepth: number;
  readonly pelvisWidth: number;
  readonly tailRatio: number;
  readonly tailTipKind: TailTipKind;
  readonly ribSuperExp: number;
}

export interface MorphologyLimbTopology {
  readonly limbPairs: 0 | 1 | 2 | 3 | 4;
  readonly legStance: LegStance;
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
  /** Deterministic non-zero 32-bit fingerprint keying compiled GPU mesh caches. */
  readonly genomeHash: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly spineProfile: MorphologySpineProfile;
  readonly limbTopology: MorphologyLimbTopology;
  readonly wingOrFin: MorphologyWingOrFin;
  readonly headProfile: MorphologyHeadProfile;
  readonly dorsalOrnament: MorphologyDorsalOrnament;
  readonly surfaceMaterial: MorphologySurfaceMaterial;
}

export const TAIL_TIP_KINDS: readonly TailTipKind[] = [
  'whip',
  'fluke',
  'plume',
  'club',
  'bifurcated',
];
export const LEG_STANCES: readonly LegStance[] = [
  'columnar',
  'digitigrade',
  'sprawled',
  'fin',
  'hover-strut',
];
export const WING_OR_FIN_KINDS: readonly WingOrFinKind[] = [
  'none',
  'feathered-pinion',
  'membrane-sail',
  'double-vane',
  'pectoral-foil',
  'ring-thruster',
];
export const SKULL_SHAPES: readonly SkullShape[] = [
  'beaked',
  'snouted',
  'domed',
  'crested',
  'sensor-pod',
];
export const HEAD_CREST_KINDS: readonly HeadCrestKind[] = [
  'none',
  'frill',
  'antler',
  'horn-pair',
  'fin-ridge',
  'antenna-array',
];
export const DORSAL_ORNAMENT_KINDS: readonly DorsalOrnamentKind[] = [
  'none',
  'spine-plates',
  'sail-fin',
  'shell-carapace',
  'plume-tufts',
  'sensor-mast',
];

function fnvMix(hash: number, value: number): number {
  let h = (hash ^ (value & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 8) & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 16) & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 24) & 0xff)) >>> 0;
  return Math.imul(h, 0x01000193) >>> 0;
}

function mixStr(hash: number, text: string): number {
  let h = hash;
  for (let i = 0; i < text.length; i++) {
    h = fnvMix(h, text.charCodeAt(i));
  }
  return h;
}

function q(v: number): number {
  return Math.round(v * 10000) | 0;
}

/** Computes a deterministic non-zero uint32 fingerprint over all fields of a `MorphologyGenome`. */
export function hashMorphologyGenome(g: Omit<MorphologyGenome, 'genomeHash'>): number {
  let h = 0x811c9dc5;
  h = mixStr(h, g.bodyPlan);
  const s = g.spineProfile;
  for (let i = 0; i < 5; i++) h = fnvMix(h, q(s.stationLengths[i] ?? 0));
  h = fnvMix(h, q(s.dorsalArch));
  h = fnvMix(h, q(s.chestDepth));
  h = fnvMix(h, q(s.pelvisWidth));
  h = fnvMix(h, q(s.tailRatio));
  h = mixStr(h, s.tailTipKind);
  h = fnvMix(h, q(s.ribSuperExp));

  const l = g.limbTopology;
  h = fnvMix(h, l.limbPairs);
  h = mixStr(h, l.legStance);
  h = fnvMix(h, q(l.upperRatio));
  h = fnvMix(h, q(l.lowerRatio));
  h = fnvMix(h, q(l.footSpread));
  h = fnvMix(h, q(l.limbThickness));

  const w = g.wingOrFin;
  h = mixStr(h, w.kind);
  h = fnvMix(h, q(w.spanRatio));
  h = fnvMix(h, q(w.aspectRatio));
  h = fnvMix(h, q(w.sweepDeg));
  h = fnvMix(h, q(w.dihedralDeg));

  const hd = g.headProfile;
  h = mixStr(h, hd.skullShape);
  h = fnvMix(h, q(hd.neckRatio));
  h = fnvMix(h, q(hd.headScale));
  h = fnvMix(h, q(hd.eyeSize));
  h = fnvMix(h, hd.eyeCount);
  h = mixStr(h, hd.crestKind);
  h = fnvMix(h, q(hd.crestScale));

  const d = g.dorsalOrnament;
  h = mixStr(h, d.kind);
  h = fnvMix(h, d.segmentCount | 0);
  h = fnvMix(h, q(d.ridgeHeight));

  const m = g.surfaceMaterial;
  h = mixStr(h, m.surface);
  h = fnvMix(h, q(m.biolumIntensity));
  h = fnvMix(h, q(m.biolumRgb[0]));
  h = fnvMix(h, q(m.biolumRgb[1]));
  h = fnvMix(h, q(m.biolumRgb[2]));
  h = mixStr(h, m.patternKind);
  h = fnvMix(h, q(m.patternScale));
  return h === 0 ? 1 : h >>> 0;
}

export interface SampleGenomePhysics {
  readonly gravityG?: number;
  readonly airDensity?: number;
  readonly strangeness?: number;
  readonly nocturnal?: boolean;
}

function nextUnit(state: { s: number }): number {
  state.s = (Math.imul(state.s, 1664525) + 1013904223) >>> 0;
  return state.s / 0x1_0000_0000;
}

function pick<T>(arr: readonly T[], state: { s: number }): T {
  return arr[Math.floor(nextUnit(state) * arr.length) % arr.length] as T;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

/**
 * Deterministic physics-coupled sample `MorphologyGenome` synthesizer used by tests and
 * workbench galleries while `#5671` (`worldgen-fauna-morphology-genome`) completes.
 */
export function createSampleMorphologyGenome(
  bodyPlan: FaunaBodyPlan,
  seed: number,
  physics: SampleGenomePhysics = {},
): MorphologyGenome {
  const rng = { s: (seed ^ 0x9e3779b9) >>> 0 || 1 };
  const g = clamp(physics.gravityG ?? 1.0, 0.25, 3.0);
  const rho = clamp(physics.airDensity ?? 1.0, 0.25, 3.0);
  const strange = clamp(physics.strangeness ?? 0.45, 0, 1);
  const wingLoading = clamp(g / rho, 0.2, 4.0);
  const nocturnal = physics.nocturnal ?? nextUnit(rng) > 0.65;

  const rawSegs = [
    0.14 + nextUnit(rng) * 0.08,
    0.22 + nextUnit(rng) * 0.08,
    0.18 + nextUnit(rng) * 0.08,
    0.18 + nextUnit(rng) * 0.07,
    0.18 + nextUnit(rng) * 0.12,
  ];
  const segSum = rawSegs.reduce((a, b) => a + b, 0);
  const stationLengths: readonly [number, number, number, number, number] = [
    (rawSegs[0] as number) / segSum,
    (rawSegs[1] as number) / segSum,
    (rawSegs[2] as number) / segSum,
    (rawSegs[3] as number) / segSum,
    (rawSegs[4] as number) / segSum,
  ];

  const isGround = bodyPlan === 'grazer' || bodyPlan === 'burrower';
  const limbPairs: 0 | 1 | 2 | 3 | 4 =
    bodyPlan === 'grazer'
      ? strange > 0.65
        ? 3
        : 2
      : bodyPlan === 'burrower'
        ? strange > 0.5
          ? 4
          : 3
        : bodyPlan === 'glider'
          ? 1
          : bodyPlan === 'construct'
            ? strange > 0.4
              ? 2
              : 0
            : 0;

  const legStance: LegStance =
    bodyPlan === 'shoaler'
      ? 'fin'
      : bodyPlan === 'construct'
        ? 'hover-strut'
        : bodyPlan === 'burrower'
          ? 'sprawled'
          : g >= 1.2
            ? 'columnar'
            : 'digitigrade';

  const wingKind: WingOrFinKind =
    bodyPlan === 'glider'
      ? wingLoading > 1.35
        ? strange > 0.65
          ? 'double-vane'
          : 'membrane-sail'
        : 'feathered-pinion'
      : bodyPlan === 'shoaler'
        ? 'pectoral-foil'
        : bodyPlan === 'construct'
          ? 'ring-thruster'
          : 'none';

  const tailTipKind: TailTipKind =
    bodyPlan === 'shoaler'
      ? strange > 0.72
        ? 'bifurcated'
        : 'fluke'
      : bodyPlan === 'glider'
        ? 'plume'
        : bodyPlan === 'construct'
          ? 'club'
          : pick(TAIL_TIP_KINDS, rng);

  const skullShape: SkullShape =
    bodyPlan === 'glider'
      ? 'beaked'
      : bodyPlan === 'construct'
        ? 'sensor-pod'
        : bodyPlan === 'shoaler'
          ? 'domed'
          : pick(SKULL_SHAPES, rng);

  const crestKind: HeadCrestKind =
    strange < 0.2 && nextUnit(rng) < 0.5
      ? 'none'
      : bodyPlan === 'construct'
        ? 'antenna-array'
        : pick(HEAD_CREST_KINDS, rng);

  const dorsalKind: DorsalOrnamentKind =
    bodyPlan === 'construct'
      ? 'sensor-mast'
      : bodyPlan === 'burrower'
        ? 'shell-carapace'
        : bodyPlan === 'shoaler'
          ? 'sail-fin'
          : pick(DORSAL_ORNAMENT_KINDS, rng);

  const eyeCount: 2 | 4 | 6 = strange <= 0.35 ? 2 : strange >= 0.72 ? 6 : 4;
  const surface: FaunaSurface =
    bodyPlan === 'glider'
      ? 'feather'
      : bodyPlan === 'shoaler'
        ? 'scale'
        : bodyPlan === 'burrower'
          ? 'chitin'
          : bodyPlan === 'construct'
            ? 'ceramic'
            : 'fur';

  const biolumIntensity = nocturnal || strange > 0.6 ? 0.35 + nextUnit(rng) * 0.65 : 0.08;
  const base: Omit<MorphologyGenome, 'genomeHash'> = {
    bodyPlan,
    spineProfile: {
      stationLengths,
      dorsalArch: (isGround ? 0.04 : 0.01) + (nextUnit(rng) - 0.35) * 0.14,
      chestDepth: clamp(0.11 + nextUnit(rng) * 0.09 * Math.sqrt(g), 0.08, 0.24),
      pelvisWidth: clamp(0.08 + nextUnit(rng) * 0.08 * Math.sqrt(g), 0.06, 0.2),
      tailRatio: clamp(0.24 + nextUnit(rng) * 0.28, 0.15, 0.6),
      tailTipKind,
      ribSuperExp: bodyPlan === 'construct' ? 0.62 : clamp(0.75 + nextUnit(rng) * 0.45, 0.6, 1.3),
    },
    limbTopology: {
      limbPairs,
      legStance,
      upperRatio: clamp(0.42 + nextUnit(rng) * 0.18, 0.32, 0.65),
      lowerRatio: clamp(0.38 + nextUnit(rng) * 0.22, 0.28, 0.65),
      footSpread: clamp(0.11 + nextUnit(rng) * 0.12, 0.06, 0.28),
      limbThickness: clamp((0.032 + nextUnit(rng) * 0.022) * Math.sqrt(g), 0.018, 0.08),
    },
    wingOrFin: {
      kind: wingKind,
      spanRatio: clamp((0.65 + nextUnit(rng) * 0.55) * Math.sqrt(wingLoading), 0.35, 1.85),
      aspectRatio: clamp((2.6 + nextUnit(rng) * 2.4) * Math.sqrt(wingLoading), 1.5, 7.0),
      sweepDeg: clamp(-5 + nextUnit(rng) * 32, -10, 42),
      dihedralDeg: clamp(-4 + nextUnit(rng) * 22, -12, 28),
    },
    headProfile: {
      skullShape,
      neckRatio: clamp(0.12 + nextUnit(rng) * 0.2, 0.05, 0.38),
      headScale: clamp(0.15 + nextUnit(rng) * 0.1, 0.1, 0.3),
      eyeSize: clamp((nocturnal ? 0.024 : 0.016) + nextUnit(rng) * 0.012, 0.01, 0.045),
      eyeCount,
      crestKind,
      crestScale: clamp(0.45 + nextUnit(rng) * 0.75, 0.2, 1.5),
    },
    dorsalOrnament: {
      kind: dorsalKind,
      segmentCount:
        dorsalKind === 'none' ? 0 : Math.max(2, Math.min(8, Math.round(3 + strange * 5))),
      ridgeHeight: clamp(0.035 + nextUnit(rng) * 0.075, 0.02, 0.14),
    },
    surfaceMaterial: {
      surface,
      biolumIntensity: clamp(biolumIntensity, 0, 1),
      biolumRgb: [
        clamp(0.12 + nextUnit(rng) * 0.8, 0.02, 0.95),
        clamp(0.25 + nextUnit(rng) * 0.68, 0.02, 0.95),
        clamp(0.35 + nextUnit(rng) * 0.58, 0.02, 0.95),
      ],
      patternKind: pick(['dappled', 'striped', 'banded', 'circuit', 'spotted'] as const, rng),
      patternScale: clamp(1.2 + nextUnit(rng) * 4.5, 0.5, 8.0),
    },
  };

  return { ...base, genomeHash: hashMorphologyGenome(base) };
}

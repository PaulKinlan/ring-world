// Reference ring presets derived directly from docs/design/01-physics-and-scale.md and
// packages/content/src/ring-classes/*.json, for sky tests, the workbench and GPU checks.
// SkyPass itself never switches on ringClass — it reads only physical RingSpec fields.
import { CIRC_QUANTUM_M, GEN_VERSION, type LightScheme, type RingSpec } from '@arcward/core';

const G0 = 9.80665;
const TWO_PI = 2 * Math.PI;

export type SkyPresetId = 'great' | 'orbital' | 'tuned' | 'small' | 'bishop';

export interface SkyPresetInfo {
  readonly id: SkyPresetId;
  readonly label: string;
  readonly summary: string;
  readonly defaultPitch: number;
  readonly defaultFovDeg: number;
  readonly spec: RingSpec;
}

function quantisedSpec(opts: {
  id: SkyPresetId;
  name: string;
  seed: bigint;
  targetRadiusM: number;
  widthM: number;
  rimWallHeightM: number;
  oceanFraction: number;
  haze: number;
  makeLight: (radiusM: number, rotationS: number) => LightScheme;
}): RingSpec {
  const C =
    Math.max(1, Math.round((TWO_PI * opts.targetRadiusM) / CIRC_QUANTUM_M)) * CIRC_QUANTUM_M;
  const radiusM = C / TWO_PI;
  const gravityG = 1;
  const spinMps = Math.sqrt(gravityG * G0 * radiusM);
  const rotationS = C / spinMps;
  return {
    gen: GEN_VERSION,
    name: opts.name,
    seed: opts.seed,
    ringClass: opts.id,
    radiusM,
    widthM: opts.widthM,
    circumferenceM: C,
    gravityG,
    spinMps,
    rotationS,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.882, 0.828],
      angularRadiusRad: 0.0046505,
    },
    light: opts.makeLight(radiusM, rotationS),
    oceanFraction: opts.oceanFraction,
    atmosphere: {
      density: 1,
      tintRGB: [0.175, 0.41, 1],
      haze: opts.haze,
    },
    condition: 'weathered',
    rimWallHeightM: opts.rimWallHeightM,
  };
}

export const SKY_PRESETS: readonly SkyPresetInfo[] = [
  {
    id: 'great',
    label: 'Great ring',
    summary:
      'Star-centred scale (r = 153M km, w = 1.6M km). Star at the centre, 20 shadow plates casting day and night dashes along the arch.',
    defaultPitch: 0.42,
    defaultFovDeg: 80,
    spec: quantisedSpec({
      id: 'great',
      name: 'great-reference',
      seed: 0x4152435741524401n,
      targetRadiusM: 1.53e11,
      widthM: 1.6e9,
      rimWallHeightM: 1.6e6,
      oceanFraction: 0.5,
      haze: 0.16,
      makeLight: (radiusM) => {
        const count = 20;
        const dayLengthS = 108_000; // 30-hour day
        return {
          kind: 'squares',
          plates: {
            count,
            plateRadiusM: 0.3 * radiusM,
            angularLength: (TWO_PI * 0.45) / count,
            periodS: dayLengthS * count,
            phase: 0,
          },
        };
      },
    }),
  },
  {
    id: 'orbital',
    label: 'Orbital',
    summary:
      'Banks scale (r = 1.86M km, w = 6,000 km). Tilted orbit gives a 24 h sunrise/sunset; hairline arch shines at night.',
    defaultPitch: 0.25,
    defaultFovDeg: 80,
    spec: quantisedSpec({
      id: 'orbital',
      name: 'orbital-reference',
      seed: 0x4152435741524402n,
      targetRadiusM: 1.86e9,
      widthM: 6.0e6,
      rimWallHeightM: 4.0e5,
      oceanFraction: 0.55,
      haze: 0.16,
      makeLight: (_radiusM, rotationS) => ({
        kind: 'orbital',
        orbit: { tiltRad: 0.21, dayLengthS: rotationS, phase: 0 },
      }),
    }),
  },
  {
    id: 'tuned',
    label: 'Tuned ring',
    summary:
      'Sized for the picture (r = 100,000 km, w = 20,000 km). Flat ground underfoot, nearly 6° arch overhead with readable seas and continents.',
    defaultPitch: 0.45,
    defaultFovDeg: 85,
    spec: quantisedSpec({
      id: 'tuned',
      name: 'tuned-reference',
      seed: 0x4152435741524403n,
      targetRadiusM: 1.0e8,
      widthM: 2.0e7,
      rimWallHeightM: 3.5e5,
      oceanFraction: 0.5,
      haze: 0.14,
      makeLight: (_radiusM, rotationS) => ({
        kind: 'orbital',
        orbit: { tiltRad: 0.24, dayLengthS: rotationS, phase: 0 },
      }),
    }),
  },
  {
    id: 'small',
    label: 'Small ring',
    summary:
      'Halo scale (r = 5,000 km, w = 320 km). Rising land and dramatic rim walls on both sides; 75 min rotation.',
    defaultPitch: 0.5,
    defaultFovDeg: 90,
    spec: quantisedSpec({
      id: 'small',
      name: 'small-reference',
      seed: 0x4152435741524404n,
      targetRadiusM: 5.0e6,
      widthM: 3.2e5,
      rimWallHeightM: 2.2e5,
      oceanFraction: 0.45,
      haze: 0.14,
      makeLight: (_radiusM, rotationS) => ({
        kind: 'orbital',
        orbit: { tiltRad: 0.26, dayLengthS: rotationS, phase: 0 },
      }),
    }),
  },
  {
    id: 'bishop',
    label: 'Bishop ring',
    summary:
      'Compact wide ring (r = 1,000 km, w = 500 km). Broad 14° arch sweeping overhead and 33.4 min rotation.',
    defaultPitch: 0.52,
    defaultFovDeg: 90,
    spec: quantisedSpec({
      id: 'bishop',
      name: 'bishop-reference',
      seed: 0x4152435741524405n,
      targetRadiusM: 1.0e6,
      widthM: 5.0e5,
      rimWallHeightM: 2.0e5,
      oceanFraction: 0.45,
      haze: 0.14,
      makeLight: (_radiusM, rotationS) => ({
        kind: 'orbital',
        orbit: { tiltRad: 0.3, dayLengthS: rotationS, phase: 0 },
      }),
    }),
  },
];

export function skyPresetById(id: SkyPresetId): SkyPresetInfo {
  const found = SKY_PRESETS.find((p) => p.id === id);
  if (!found) throw new Error(`unknown sky preset: ${id}`);
  return found;
}

export interface ArtificialLightOptions {
  readonly kind?: 'axis-line' | 'track-sun';
  readonly condition?: number;
}

/** Returns a clone of a preset spec using an alternative light scheme (for workbench switching). */
export function withLightKind(
  spec: RingSpec,
  kind: 'squares' | 'orbital' | 'artificial',
  artificialOpts?: ArtificialLightOptions,
): RingSpec {
  if (spec.light.kind === kind && (kind !== 'artificial' || !artificialOpts)) return spec;
  if (kind === 'squares') {
    const count = 20;
    const dayLengthS = 108_000;
    return {
      ...spec,
      light: {
        kind: 'squares',
        plates: {
          count,
          plateRadiusM: 0.3 * spec.radiusM,
          angularLength: (TWO_PI * 0.45) / count,
          periodS: dayLengthS * count,
          phase: 0,
        },
      },
    };
  }
  if (kind === 'orbital') {
    return {
      ...spec,
      light: {
        kind: 'orbital',
        orbit: { tiltRad: 0.24, dayLengthS: spec.rotationS, phase: 0 },
      },
    };
  }
  const prev = spec.light.kind === 'artificial' ? spec.light.artificial : null;
  const artKind = artificialOpts?.kind ?? prev?.kind ?? 'axis-line';
  const condRaw = artificialOpts?.condition ?? prev?.condition ?? 1;
  const condition = Math.min(1, Math.max(0, condRaw));
  return {
    ...spec,
    light: {
      kind: 'artificial',
      artificial: {
        kind: artKind,
        dayLengthS: prev?.dayLengthS ?? 86_400,
        phase: prev?.phase ?? 0,
        condition,
      },
    },
  };
}

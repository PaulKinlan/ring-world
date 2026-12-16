// M4 Ridge Discovery Review route, opt-in hardware capture spec, and evidence evaluator
// (#6503, docs/tasks/ridge-discovery-review.md; strict Stage-1/Stage-2 tool-bench module).
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHealthySceneReport } from '../src/runner.ts';
import type {
  BenchQuality,
  BenchScene,
  GpuCheckShot,
  GpuCheckSpec,
  SceneReport,
} from '../src/types.ts';

export const RIDGE_CLIMATE_CLOCKS = [
  { id: 'dawn', label: 'Dawn (ref-first-light)', t: 0.268 },
  { id: 'noon', label: 'Noon (ref-high-day)', t: 0.5 },
  { id: 'dusk', label: 'Dusk (ref-long-dusk)', t: 0.762 },
] as const;

export const SILL_WEIR_ARRIVAL_T = 0.35;
const RIDGE_OPT_IN_FLAGS = ['hero-landmarks', 'ring-repairs'] as const;
const RIDGE_CONTROL_FLAGS = ['hero-landmarks', 'no-ring-repairs'] as const;

interface SeededApproachSpec {
  readonly id: 'ridge-horizon' | 'channel-oblique' | 'doorway-threshold';
  readonly label: string;
  readonly path: string;
  readonly look: string;
  readonly altM: number;
  readonly pos: { ts0: number; s: number; u: number; h: number };
  readonly yawRad: number;
  readonly pitchRad: number;
}

// Deterministic Sill Weir (`small`, `terrainVersion=2`, `fon-bol`) approaches matching ls-8 (#6498/#6499).
export const RIDGE_APPROACHES: readonly [
  SeededApproachSpec,
  SeededApproachSpec,
  SeededApproachSpec,
] = [
  {
    id: 'ridge-horizon',
    label: 'Ridge Horizon (+895 m, Water House skyline + tower)',
    path: '/r/sill-weir/fon-bol/22.745,-29.768',
    look: '180,-0.6',
    altM: 1.7,
    pos: { ts0: 272_739, s: 20.33333333209157, u: -214_435.10914471757, h: 697.66 },
    yawRad: Math.PI,
    pitchRad: -0.01047,
  },
  {
    id: 'channel-oblique',
    label: 'Dry Channel Basin (+200 m oblique toward enclosure & race)',
    path: '/r/sill-weir/fon-bol/22.05,-29.768',
    look: '180,-0.6',
    altM: 1.7,
    pos: { ts0: 272_728, s: 29.33333333209157, u: -214_435.10914471757, h: 670.69 },
    yawRad: Math.PI,
    pitchRad: -0.01047,
  },
  {
    id: 'doorway-threshold',
    label: 'Doorway Apron (+4.6 m exterior +s threshold)',
    path: '/r/sill-weir/fon-bol/21.855,-29.768',
    look: '180,-0.6',
    altM: 1.7,
    pos: { ts0: 272_725, s: 25.933333333581686, u: -214_435.10914471757, h: 682.42 },
    yawRad: Math.PI,
    pitchRad: -0.01047,
  },
] as const;

export const RIDGE_GRAZER_BASIN_URL =
  '/r/sill-weir/fon-bol/21.97,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs';
export const RIDGE_WILDERNESS_URL =
  '/r/sill-weir/fon-bol/24.05,-29.768?t=0.5&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs';
export const RIDGE_CONTROL_URL =
  '/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,no-ring-repairs';

export function buildApproachUrl(
  approach: SeededApproachSpec,
  opts: {
    t: number;
    quality: BenchQuality;
    flags?: readonly string[];
  },
): string {
  const flags = opts.flags ?? RIDGE_OPT_IN_FLAGS;
  const params = new URLSearchParams({
    t: String(opts.t),
    look: approach.look,
    alt: String(approach.altM),
    class: 'small',
    terrainVersion: '2',
    q: opts.quality,
    flags: flags.join(','),
  });
  return `${approach.path}?${params.toString()}`;
}

interface RidgeCaptureMatrixEntry {
  readonly name: string;
  readonly kind: 'climate-grid' | 'control' | 'wilderness' | 'mobile';
  readonly address: string;
  readonly quality: BenchQuality;
  readonly clockT: number;
  readonly flags: readonly string[];
  readonly viewport: { width: number; height: number };
}

export function buildRidgeCaptureMatrix(): readonly RidgeCaptureMatrixEntry[] {
  const out: RidgeCaptureMatrixEntry[] = [];
  for (const approach of RIDGE_APPROACHES) {
    for (const clock of RIDGE_CLIMATE_CLOCKS) {
      for (const quality of ['low', 'high'] as const) {
        out.push({
          name: `${approach.id}-${clock.id}-${quality}`,
          kind: 'climate-grid',
          address: buildApproachUrl(approach, { t: clock.t, quality }),
          quality,
          clockT: clock.t,
          flags: RIDGE_OPT_IN_FLAGS,
          viewport: { width: 1920, height: 1080 },
        });
      }
    }
  }
  out.push({
    name: 'control-no-site-low',
    kind: 'control',
    address: RIDGE_CONTROL_URL,
    quality: 'low',
    clockT: SILL_WEIR_ARRIVAL_T,
    flags: RIDGE_CONTROL_FLAGS,
    viewport: { width: 1920, height: 1080 },
  });
  out.push({
    name: 'wilderness-open-low',
    kind: 'wilderness',
    address: RIDGE_WILDERNESS_URL,
    quality: 'low',
    clockT: 0.5,
    flags: RIDGE_OPT_IN_FLAGS,
    viewport: { width: 1920, height: 1080 },
  });
  out.push({
    name: 'mobile-portrait-threshold',
    kind: 'mobile',
    address: buildApproachUrl(RIDGE_APPROACHES[2], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' }),
    quality: 'low',
    clockT: SILL_WEIR_ARRIVAL_T,
    flags: RIDGE_OPT_IN_FLAGS,
    viewport: { width: 390, height: 844 },
  });
  return out;
}

export const RIDGE_BENCH_SCENES: readonly BenchScene[] = [
  {
    id: 'ridge-stand-low',
    description:
      'Sill Weir ridge horizon standing camera (Low, 1080p, flags=hero-landmarks,ring-repairs)',
    address: buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' }),
    quality: 'low',
    durationS: 3,
    flags: RIDGE_OPT_IN_FLAGS,
    viewport: { width: 1920, height: 1080 },
    keyframes: [
      { atS: 0, pos: RIDGE_APPROACHES[0].pos, look: [Math.PI, -0.01] },
      { atS: 3, pos: RIDGE_APPROACHES[0].pos, look: [Math.PI, -0.01] },
    ],
  },
  {
    id: 'ridge-walk-low',
    description: 'Sill Weir channel walk to exterior doorway apron (Low, 1080p)',
    address: buildApproachUrl(RIDGE_APPROACHES[1], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' }),
    quality: 'low',
    durationS: 4,
    flags: RIDGE_OPT_IN_FLAGS,
    viewport: { width: 1920, height: 1080 },
    keyframes: [
      { atS: 0, pos: RIDGE_APPROACHES[1].pos, look: [Math.PI, -0.01] },
      { atS: 4, pos: RIDGE_APPROACHES[2].pos, look: [Math.PI, -0.02] },
    ],
  },
  {
    id: 'ridge-fast-flight-high',
    description: 'Sill Weir fast flight 900 m ridge -> water house compound (High, 1080p)',
    address: buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'high' }),
    quality: 'high',
    durationS: 4,
    flags: RIDGE_OPT_IN_FLAGS,
    viewport: { width: 1920, height: 1080 },
    keyframes: [
      {
        atS: 0,
        pos: { ts0: 272_739, s: 25.33333333209157, u: -214_435.10914471757, h: 731.25 },
        look: [Math.PI, -0.08],
      },
      {
        atS: 4,
        pos: { ts0: 272_725, s: 41.33333333209157, u: -214_435.10914471757, h: 690.67 },
        look: [Math.PI, -0.14],
      },
    ],
  },
  {
    id: 'ridge-control-low',
    description: 'Sill Weir control without water-house encounter (no-ring-repairs, Low, 1080p)',
    address: RIDGE_CONTROL_URL,
    quality: 'low',
    durationS: 3,
    flags: RIDGE_CONTROL_FLAGS,
    viewport: { width: 1920, height: 1080 },
    keyframes: [
      { atS: 0, pos: RIDGE_APPROACHES[0].pos, look: [Math.PI, -0.01] },
      { atS: 3, pos: RIDGE_APPROACHES[0].pos, look: [Math.PI, -0.01] },
    ],
  },
  {
    id: 'ridge-mobile-low',
    description: 'Sill Weir doorway arrival at portrait mobile viewport (390x844, Low)',
    address: buildApproachUrl(RIDGE_APPROACHES[2], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' }),
    quality: 'low',
    durationS: 3,
    flags: RIDGE_OPT_IN_FLAGS,
    viewport: { width: 390, height: 844 },
    keyframes: [
      { atS: 0, pos: RIDGE_APPROACHES[2].pos, look: [Math.PI, -0.02] },
      { atS: 3, pos: RIDGE_APPROACHES[2].pos, look: [Math.PI, -0.02] },
    ],
  },
];

export interface RidgeEvidenceInput {
  readonly hardwareAdapter: boolean;
  readonly bareZeroWaterHouseRequests: boolean;
  readonly bareControlBytes: number | null;
  readonly bareCandidateBytes: number;
  readonly bareControlEagerRequests: number | null;
  readonly bareCandidateEagerRequests: number;
  readonly lowStandFrameP50Ms: number;
  readonly lowStandFrameP95Ms: number;
  readonly highFlightFrameP95Ms: number;
  readonly controlFrameP95Ms: number;
  readonly mobilePassed: boolean;
  readonly sequencePassed: boolean;
  readonly zeroErrors: boolean;
  readonly humanTrialsTotal: number;
  readonly humanRecognizedWithin10s: number;
  readonly humanUnderstoodChange: number;
}

type RidgeVerdict = 'ship' | 'revise' | 'hold';

interface RidgeEvidenceEvaluation {
  readonly verdict: RidgeVerdict;
  readonly technicalReady: boolean;
  readonly humanTrialsPending: boolean;
  readonly reasons: readonly string[];
  readonly pendingHumanRequirement: string;
}

export function evaluateRidgeDiscoveryEvidence(input: RidgeEvidenceInput): RidgeEvidenceEvaluation {
  const reasons: string[] = [];
  if (!input.hardwareAdapter) {
    reasons.push('non-hardware WebGPU adapter (requires real GPU for ship verdict)');
  }
  if (!input.bareZeroWaterHouseRequests) {
    reasons.push('bare `/` route requested encounter assets or rendered encounter HUD');
  }
  if (input.bareControlBytes !== null && input.bareCandidateBytes > input.bareControlBytes) {
    reasons.push(`bare startup grew by ${input.bareCandidateBytes - input.bareControlBytes} B`);
  }
  if (
    input.bareControlEagerRequests !== null &&
    input.bareCandidateEagerRequests > input.bareControlEagerRequests
  ) {
    reasons.push(
      `bare startup added ${input.bareCandidateEagerRequests - input.bareControlEagerRequests} eager requests`,
    );
  }
  if (!input.zeroErrors) reasons.push('console or runtime errors observed');
  if (!input.mobilePassed) reasons.push('mobile viewport layout/HUD clearance check failed');
  if (!input.sequencePassed)
    reasons.push('tower -> approach -> grazer -> entrance -> repair -> reload sequence failed');
  if (input.lowStandFrameP50Ms > 16.67 || input.lowStandFrameP95Ms > 25.0) {
    reasons.push(
      `low 1080p frame time exceeded budget (p50=${input.lowStandFrameP50Ms}ms, p95=${input.lowStandFrameP95Ms}ms)`,
    );
  }
  if (input.highFlightFrameP95Ms > 33.4) {
    reasons.push(`high fast-flight p95 exceeded budget (${input.highFlightFrameP95Ms}ms)`);
  }

  const technicalReady = reasons.length === 0;
  const humanTrialsPending = input.humanTrialsTotal < 5;
  const pendingHumanRequirement =
    'Recruit 5 first-time players on the replay script (>=4/5 10s destination recognition + post-repair understanding).';

  if (!technicalReady) {
    return {
      verdict: 'revise',
      technicalReady: false,
      humanTrialsPending,
      reasons,
      pendingHumanRequirement,
    };
  }
  if (humanTrialsPending) {
    return {
      verdict: 'hold',
      technicalReady: true,
      humanTrialsPending: true,
      reasons: ['technical gates pass; awaiting n=5 unaided first-time human discovery trials'],
      pendingHumanRequirement,
    };
  }
  const required = Math.ceil(input.humanTrialsTotal * 0.8);
  if (input.humanRecognizedWithin10s < required || input.humanUnderstoodChange < required) {
    return {
      verdict: 'revise',
      technicalReady: true,
      humanTrialsPending: false,
      reasons: [
        `human recognition/comprehension below 4/5 bar (10s=${input.humanRecognizedWithin10s}/${input.humanTrialsTotal}, understood=${input.humanUnderstoodChange}/${input.humanTrialsTotal})`,
      ],
      pendingHumanRequirement,
    };
  }
  return {
    verdict: 'ship',
    technicalReady: true,
    humanTrialsPending: false,
    reasons: ['all technical and human discovery gates met'],
    pendingHumanRequirement,
  };
}

export function formatHumanTrialReplayScript(baseOrigin = 'https://arcward.app'): string {
  const guidedHorizon = `${baseOrigin}${buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}`;
  const threshold = `${baseOrigin}${buildApproachUrl(RIDGE_APPROACHES[2], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}`;
  return [
    '# Ridge Discovery First-Time Player Trial Protocol (#6503)',
    '',
    'Target: n = 5 first-time players; bar >= 4/5 identify the destination within 10 s and explain what changed.',
    '',
    `1. Open horizon view and press \`H\` immediately for Clean View (prompts hidden): \`${guidedHorizon}\``,
    '   - Start a 10 s stopwatch. Ask: "What is ahead on the ridge, and where would you walk?" Record yes/no at <= 10 s.',
    '2. Press `H` again to reveal guidance / accessibility cues (`aria-live` status + distance):',
    '   - Walk/fly from ridge (900 m) -> dry channel (200 m) -> valley basin (120 m) to exterior +s doorway.',
    `3. Doorway & Repair (\`${threshold}\`):`,
    '   - Click `Scan inlet`, complete the 4 repair steps (`Isolate bus -> Replace emitter -> Rebalance rail -> Restore power`), reload page, ask "What changed here and in the sky/ring?"',
  ].join('\n');
}

const gpuCheck: GpuCheckSpec = {
  taskId: 'ridge-discovery-review',
  budgetsMs: {
    'render.frame': 16.67,
    'gpu.terrain': 4.0,
    'gpu.sky': 1.5,
  },
  scenes: RIDGE_BENCH_SCENES,
  screenshots: buildRidgeCaptureMatrix()
    .filter((entry) => entry.kind !== 'mobile')
    .slice(0, 8)
    .map(
      (entry): GpuCheckShot => ({
        name: entry.name,
        address: entry.address,
        quality: entry.quality,
        flags: entry.flags,
        viewport: entry.viewport,
        settleMs: 1200,
        caption: `${entry.kind}: ${entry.name}`,
      }),
    ),
  async validate(reports: readonly SceneReport[]): Promise<void> {
    for (const report of reports) {
      assertHealthySceneReport(report, { requireHardwareGpu: true, label: report.scene });
      const frame = report.threads['render.frame'];
      if (!frame || frame.count === 0) {
        throw new Error(`scene "${report.scene}" recorded zero render.frame samples`);
      }
      if (frame.p95 > 33.4) {
        throw new Error(
          `scene "${report.scene}" p95=${frame.p95.toFixed(2)}ms exceeded 33.4ms ceiling`,
        );
      }
    }
  },
};

export default gpuCheck;

const entryScript = process.argv[1];
const isMain =
  typeof entryScript === 'string' && resolve(entryScript) === fileURLToPath(import.meta.url);
if (isMain) {
  const { runRidgeDiscoveryReviewCli } = await import('./ridge-discovery/runner.ts');
  await runRidgeDiscoveryReviewCli(process.argv.slice(2));
}

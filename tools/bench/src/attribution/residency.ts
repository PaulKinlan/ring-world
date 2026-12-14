import { finiteOrNull, NEAR_ZERO_FLOOR_BY_UNIT, roundMetric } from './metrics.ts';
import type {
  MetricUnit,
  ResidencyClassification,
  ResidencyMetricAnalysis,
  ResidencyPointMetrics,
  ResidencySequenceAnalysis,
  ResidencyStepSample,
} from './types.ts';

interface ResidencyFieldDef {
  readonly key: keyof Omit<ResidencyPointMetrics, 'workerWasmMemoryMethod'>;
  readonly label: string;
  readonly unit: MetricUnit;
  readonly noiseFloor: number;
}

const RESIDENCY_FIELD_DEFS: readonly ResidencyFieldDef[] = [
  {
    key: 'workerWasmMemoryBytes',
    label: 'Worker + WASM / UA Memory',
    unit: 'bytes',
    noiseFloor: 256 * 1024,
  },
  {
    key: 'jsHeapUsedBytes',
    label: 'JS Heap Used (estimate)',
    unit: 'bytes',
    noiseFloor: 256 * 1024,
  },
  {
    key: 'gpuMemoryEstBytes',
    label: 'GPU VRAM (estimate)',
    unit: 'bytes',
    noiseFloor: 128 * 1024,
  },
  {
    key: 'gpuResourceCount',
    label: 'GPU Resource Count',
    unit: 'count',
    noiseFloor: 2,
  },
  {
    key: 'resourceCount',
    label: 'Network/Page Resource Entries',
    unit: 'count',
    noiseFloor: 2,
  },
];

export function analyzeResidencySequence(opts: {
  readonly feature: string;
  readonly quality: 'low' | 'high';
  readonly ringAAddress: string;
  readonly ringBAddress: string;
  readonly steps: readonly ResidencyStepSample[];
}): ResidencySequenceAnalysis {
  const safeSteps = Array.isArray(opts.steps) ? opts.steps : [];
  const onlyA = safeSteps.filter((s) => s.ok && s.ringLabel === 'A');
  const onlyB = safeSteps.filter((s) => s.ok && s.ringLabel === 'B');
  const firstMethod = safeSteps.find((s) => s.ok)?.metrics.workerWasmMemoryMethod ?? 'unavailable';

  const metricAnalyses: ResidencyMetricAnalysis[] = RESIDENCY_FIELD_DEFS.map((field) => {
    const aVals = onlyA.map((s) => finiteOrNull(s.metrics[field.key]));
    const bVals = onlyB.map((s) => finiteOrNull(s.metrics[field.key]));
    const finiteA = aVals.filter((v): v is number => v !== null);
    const finiteB = bVals.filter((v): v is number => v !== null);
    const initialA = finiteA[0] ?? null;
    const finalA = finiteA.length >= 2 ? (finiteA[finiteA.length - 1] ?? null) : null;
    const peakB = finiteB.length > 0 ? Math.max(...finiteB) : null;

    const stepDeltasA: (number | null)[] = [];
    for (let i = 1; i < aVals.length; i++) {
      const prev = aVals[i - 1];
      const cur = aVals[i];
      stepDeltasA.push(
        prev !== null && prev !== undefined && cur !== null && cur !== undefined
          ? roundMetric(cur - prev, field.unit)
          : null,
      );
    }

    const methodNote =
      field.key === 'workerWasmMemoryBytes'
        ? firstMethod
        : field.key === 'jsHeapUsedBytes' || field.key === 'gpuMemoryEstBytes'
          ? 'labelled-estimate'
          : 'measured';

    if (initialA === null || finalA === null || peakB === null) {
      return {
        metric: field.key,
        label: field.label,
        unit: field.unit,
        methodNote,
        aValues: aVals,
        bValues: bVals,
        initialA,
        peakB,
        finalA,
        highWaterDelta: null,
        retainedGrowth: null,
        retainedGrowthPct: null,
        stepDeltasA,
        classification: 'missing-data',
        reason: 'Missing A0, B, or settled return A sample',
      };
    }

    const highWaterDelta = roundMetric(peakB - initialA, field.unit);
    const retainedGrowth = roundMetric(finalA - initialA, field.unit);
    const nearZero = Math.abs(initialA) < NEAR_ZERO_FLOOR_BY_UNIT[field.unit];
    const retainedGrowthPct = nearZero
      ? null
      : roundMetric((retainedGrowth / Math.abs(initialA)) * 100, 'pct');

    let classification: ResidencyClassification;
    let reason: string;

    if (finiteA.length >= 3) {
      const laterStepDeltas = stepDeltasA.slice(1).filter((d): d is number => d !== null);
      const continuedIncrease = laterStepDeltas.some((d) => d > field.noiseFloor);
      const firstJump = stepDeltasA[0] ?? 0;
      if (retainedGrowth > field.noiseFloor && continuedIncrease) {
        classification = 'continued-growth';
        reason = `Sustained retained growth across visits (${stepDeltasA.map((d) => (d === null ? 'n/a' : String(d))).join(' -> ')})`;
      } else if (
        retainedGrowth > field.noiseFloor &&
        firstJump > field.noiseFloor &&
        !continuedIncrease
      ) {
        classification = 'high-water-plateau';
        reason = `One-time warm-cache retention on A1 (+${firstJump}), then settled flat across subsequent cycles`;
      } else if (
        highWaterDelta > field.noiseFloor &&
        Math.abs(retainedGrowth) <= field.noiseFloor
      ) {
        classification = 'high-water-mark';
        reason = `Peak B +${highWaterDelta} above A0, returned within ${field.noiseFloor} noise floor on return to A`;
      } else {
        classification = 'flat';
        reason = `No significant peak or retained shift across ${finiteA.length} A visits`;
      }
    } else if (retainedGrowth > field.noiseFloor) {
      classification = 'possible-retained-growth';
      reason = `Single A->B->A cycle retained +${retainedGrowth}; run >=2 cycles to separate warm-cache plateau from true leak`;
    } else if (highWaterDelta > field.noiseFloor) {
      classification = 'high-water-mark';
      reason = `Peak B +${highWaterDelta} settled back within ${field.noiseFloor} tolerance on return A`;
    } else {
      classification = 'flat';
      reason = 'Flat residency within tolerance';
    }

    return {
      metric: field.key,
      label: field.label,
      unit: field.unit,
      methodNote,
      aValues: aVals,
      bValues: bVals,
      initialA,
      peakB,
      finalA,
      highWaterDelta,
      retainedGrowth,
      retainedGrowthPct,
      stepDeltasA,
      classification,
      reason,
    };
  });

  const priority: readonly ResidencyClassification[] = [
    'continued-growth',
    'possible-retained-growth',
    'high-water-plateau',
    'high-water-mark',
    'flat',
    'missing-data',
  ];
  let overallClassification: ResidencyClassification = 'missing-data';
  for (const p of priority) {
    if (metricAnalyses.some((m) => m.classification === p)) {
      overallClassification = p;
      break;
    }
  }

  return {
    feature: opts.feature,
    quality: opts.quality,
    ringAAddress: opts.ringAAddress,
    ringBAddress: opts.ringBAddress,
    cycles: Math.max(1, onlyB.length),
    steps: safeSteps,
    metrics: metricAnalyses,
    overallClassification,
    detail:
      metricAnalyses.find((m) => m.classification === overallClassification)?.reason ??
      'Residency analysis incomplete',
  };
}

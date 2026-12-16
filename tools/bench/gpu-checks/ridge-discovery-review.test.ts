import { describe, expect, it } from 'vitest';
import {
  discoverGpuCheckFiles,
  loadGpuCheckSpec,
  readNeedsRealGpuSection,
} from '../src/discover.ts';
import gpuCheck, {
  buildApproachUrl,
  buildRidgeCaptureMatrix,
  evaluateRidgeDiscoveryEvidence,
  formatHumanTrialReplayScript,
  RIDGE_APPROACHES,
  RIDGE_BENCH_SCENES,
  RIDGE_CLIMATE_CLOCKS,
  RIDGE_CONTROL_URL,
  RIDGE_GRAZER_BASIN_URL,
  RIDGE_WILDERNESS_URL,
  type RidgeEvidenceInput,
} from './ridge-discovery-review.ts';

function healthyEvidence(overrides: Partial<RidgeEvidenceInput> = {}): RidgeEvidenceInput {
  return {
    hardwareAdapter: true,
    bareZeroWaterHouseRequests: true,
    bareControlBytes: 185_000,
    bareCandidateBytes: 185_000,
    bareControlEagerRequests: 12,
    bareCandidateEagerRequests: 12,
    lowStandFrameP50Ms: 2.1,
    lowStandFrameP95Ms: 4.5,
    highFlightFrameP95Ms: 8.2,
    controlFrameP95Ms: 4.4,
    mobilePassed: true,
    sequencePassed: true,
    zeroErrors: true,
    humanTrialsTotal: 0,
    humanRecognizedWithin10s: 0,
    humanUnderstoodChange: 0,
    ...overrides,
  };
}

describe('ridge-discovery-review (#6503)', () => {
  it('discovers only ridge-discovery-review cleanly without runner pollution or CLI side effects', async () => {
    const map = discoverGpuCheckFiles();
    expect(map.has('ridge-discovery-review')).toBe(true);
    expect(map.has('ridge-discovery-runner')).toBe(false);

    const loaded = await loadGpuCheckSpec('ridge-discovery-review');
    expect(loaded.kind).toBe('spec');
    if (loaded.kind === 'spec') {
      expect(loaded.spec.taskId).toBe('ridge-discovery-review');
      expect(loaded.spec.flags).toBeUndefined();
      expect(loaded.spec.scenes?.length).toBe(5);
    }

    const section = readNeedsRealGpuSection('ridge-discovery-review');
    expect(section).toContain('needs-gpu-check');
    expect(gpuCheck.screenshots?.length).toBe(8);
  });

  it('builds 3 seeded approaches x dawn/noon/dusk x Low/High plus control, wilderness, and mobile views', () => {
    const matrix = buildRidgeCaptureMatrix();
    const climateGrid = matrix.filter((e) => e.kind === 'climate-grid');
    expect(climateGrid).toHaveLength(3 * 3 * 2);

    for (const clock of RIDGE_CLIMATE_CLOCKS) {
      expect(climateGrid.some((e) => e.clockT === clock.t && e.quality === 'low')).toBe(true);
      expect(climateGrid.some((e) => e.clockT === clock.t && e.quality === 'high')).toBe(true);
    }
    expect(matrix.find((e) => e.kind === 'control')?.address).toBe(RIDGE_CONTROL_URL);
    expect(matrix.find((e) => e.kind === 'wilderness')?.address).toBe(RIDGE_WILDERNESS_URL);
    expect(matrix.find((e) => e.kind === 'mobile')?.viewport).toEqual({ width: 390, height: 844 });

    for (const scene of RIDGE_BENCH_SCENES) {
      expect(scene.keyframes.length).toBeGreaterThanOrEqual(2);
      expect(scene.keyframes[0]?.atS).toBe(0);
      expect(scene.keyframes.at(-1)?.atS).toBe(scene.durationS);
    }

    const guidedUrl = buildApproachUrl(RIDGE_APPROACHES[0], {
      t: 0.35,
      quality: 'low',
    });
    expect(guidedUrl).toContain('flags=hero-landmarks%2Cring-repairs');
    expect(RIDGE_GRAZER_BASIN_URL).toContain('/r/sill-weir/fon-bol/21.97,-29.768');
  });

  it('separates technical readiness from pending n=5 unaided human trials and catches regressions', () => {
    const pendingHuman = evaluateRidgeDiscoveryEvidence(healthyEvidence());
    expect(pendingHuman.technicalReady).toBe(true);
    expect(pendingHuman.humanTrialsPending).toBe(true);
    expect(pendingHuman.verdict).toBe('hold');

    const leakBare = evaluateRidgeDiscoveryEvidence(
      healthyEvidence({ bareZeroWaterHouseRequests: false }),
    );
    expect(leakBare.technicalReady).toBe(false);
    expect(leakBare.verdict).toBe('revise');

    const shipped = evaluateRidgeDiscoveryEvidence(
      healthyEvidence({
        humanTrialsTotal: 5,
        humanRecognizedWithin10s: 4,
        humanUnderstoodChange: 5,
      }),
    );
    expect(shipped.verdict).toBe('ship');
    expect(shipped.humanTrialsPending).toBe(false);

    const lowRecognized = evaluateRidgeDiscoveryEvidence(
      healthyEvidence({
        humanTrialsTotal: 5,
        humanRecognizedWithin10s: 3,
        humanUnderstoodChange: 5,
      }),
    );
    expect(lowRecognized.verdict).toBe('revise');

    const bareGrowth = evaluateRidgeDiscoveryEvidence(
      healthyEvidence({
        bareCandidateBytes: 186_000,
        bareCandidateEagerRequests: 13,
      }),
    );
    expect(bareGrowth.technicalReady).toBe(false);
    expect(bareGrowth.verdict).toBe('revise');
    expect(bareGrowth.reasons).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/bare startup grew/),
        expect.stringMatching(/eager requests/),
      ]),
    );
  });

  it('generates a reproducible human trial replay script with KeyH prompts-hidden 10s check', () => {
    const script = formatHumanTrialReplayScript('https://preview.example.workers.dev');
    expect(script).toContain('10 s stopwatch');
    expect(script).toContain('press `H`');
    expect(script).toContain('/r/sill-weir/fon-bol/22.745,-29.768');
    expect(script).toContain('/r/sill-weir/fon-bol/21.855,-29.768');
    expect(script).toContain('Scan inlet');
  });
});

// M4 Ridge Discovery Review route, opt-in hardware capture spec, and evidence evaluator
// (#6503, docs/tasks/ridge-discovery-review.md; strict Stage-1/Stage-2 tool-bench module).
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHealthySceneReport } from '../src/runner.ts';
import type { GpuCheckShot, GpuCheckSpec, SceneReport } from '../src/types.ts';
import { buildRidgeCaptureMatrix, RIDGE_BENCH_SCENES } from './ridge-discovery/spec.ts';

export {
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
  SILL_WEIR_ARRIVAL_T,
} from './ridge-discovery/spec.ts';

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

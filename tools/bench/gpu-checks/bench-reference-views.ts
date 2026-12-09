// Real-GPU check for task `bench-reference-views` (docs/tasks/bench-reference-views.md,
// "Needs a real GPU"; decision 2026-12-08-rr4-real-gpu-checks; issue #306).
// Discovered automatically by `pnpm bench --gpu-check bench-reference-views`.
//
// Captures full-resolution (1920x1080, high quality) screenshots of every discovered
// reference view (`tools/bench/scenes/ref-*.ts`) on a real hardware GPU and writes the
// results to `docs/log/gpu/YYYY-MM-DD-bench-reference-views.md`.
import type { GpuCheckSpec } from '../src/types.ts';
import { discoverReferenceScenes } from '../visual/runner.ts';

const referenceScenes = await discoverReferenceScenes();

const gpuCheck: GpuCheckSpec = {
  taskId: 'bench-reference-views',
  screenshots: referenceScenes.map((scene) => ({
    name: scene.id,
    address: scene.address,
    quality: 'high',
    ...(scene.flags ? { flags: scene.flags } : {}),
    viewport: { width: 1920, height: 1080 },
    settleMs: 3000,
    caption: scene.description,
  })),
};

export default gpuCheck;

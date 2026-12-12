import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  discoverGpuCheckFiles,
  discoverScenes,
  loadGpuCheckSpec,
  readNeedsRealGpuSection,
} from './discover.ts';

// Real budget: 3_000 ms to cold-import `bench-reference-views.ts` (Playwright/Vite + scene scan).
// Fail only at 10x under shared-VM CPU/disk contention (AGENTS.md rule 9, #5357).
const BENCH_REF_VIEWS_LOAD_BUDGET_MS = 3_000;
const BENCH_REF_VIEWS_LOAD_TIMEOUT_MS = BENCH_REF_VIEWS_LOAD_BUDGET_MS * 10;

describe('scene and gpu-check discovery', () => {
  it('discovers all four M1 scenes by folder scan with valid keyframes', async () => {
    const scenes = await discoverScenes();
    expect(scenes.map((s) => s.id)).toEqual(
      expect.arrayContaining([
        'great-dusk-climb',
        'great-noon-walk',
        'orbital-sunset-pan',
        'small-ring-arch',
      ]),
    );
    for (const s of scenes) {
      expect(s.address).toMatch(/^\/r\//);
      expect(s.keyframes.length).toBeGreaterThanOrEqual(2);
      expect(s.keyframes[0]?.atS).toBe(0);
      expect(s.keyframes[s.keyframes.length - 1]?.atS).toBe(s.durationS);
    }
  });

  it('reads the "Needs a real GPU" section from task files', () => {
    const sky = readNeedsRealGpuSection('render-sky');
    expect(sky).toContain('pnpm bench --gpu-check render-sky');
    expect(sky).toContain('1.5 ms');

    expect(() => readNeedsRealGpuSection('bench-harness')).toThrow(/no "## Needs a real GPU"/i);
    expect(() => readNeedsRealGpuSection('no-such-task')).toThrow(/not found/);
    expect(() => readNeedsRealGpuSection('../etc/passwd')).toThrow(/invalid task id/);
  });

  it('discovers and loads gpu-check specs from a folder without a registry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-gpu-checks-'));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'sample-pass.ts'),
        `export default { taskId: 'sample-pass', flags: ['sample-pass'], scenes: ['great-noon-walk'], budgetsMs: { 'gpu.sample': 1.5 } };\n`,
      );
      const map = discoverGpuCheckFiles(dir);
      expect([...map.keys()]).toEqual(['sample-pass']);
      const loaded = await loadGpuCheckSpec('sample-pass', dir);
      expect(loaded.kind).toBe('spec');
      if (loaded.kind === 'spec') {
        expect(loaded.spec.taskId).toBe('sample-pass');
        expect(loaded.spec.budgetsMs?.['gpu.sample']).toBe(1.5);
      }
      // Existing standalone script in tools/bench/gpu-checks/render-core.ts is discovered cleanly.
      const rc = await loadGpuCheckSpec('render-core');
      expect(rc.kind).toBe('script');
      await expect(loadGpuCheckSpec('missing', dir)).rejects.toThrow(/no GPU check spec/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it(
    'discovers and loads the bench-reference-views gpu-check spec with all core reference views',
    async () => {
      const startedAt = Date.now();
      const map = discoverGpuCheckFiles();
      expect(map.has('bench-reference-views')).toBe(true);

      const section = readNeedsRealGpuSection('bench-reference-views');
      expect(section).toContain('pnpm bench --gpu-check bench-reference-views');

      const loaded = await loadGpuCheckSpec('bench-reference-views');
      const elapsedMs = Date.now() - startedAt;
      console.info(
        `[bench/discover] loadGpuCheckSpec('bench-reference-views'): ${elapsedMs} ms (budget ${BENCH_REF_VIEWS_LOAD_BUDGET_MS} ms, 10x guard ${BENCH_REF_VIEWS_LOAD_TIMEOUT_MS} ms)`,
      );
      expect(loaded.kind).toBe('spec');
      if (loaded.kind !== 'spec') throw new Error('expected declarative spec');
      expect(loaded.spec.taskId).toBe('bench-reference-views');
      const shots = loaded.spec.screenshots ?? [];
      expect(shots.map((s) => s.name)).toEqual(
        expect.arrayContaining([
          'ref-first-light',
          'ref-from-the-ridge',
          'ref-high-day',
          'ref-into-the-ground',
          'ref-into-the-star',
          'ref-long-dusk',
          'ref-under-the-plate',
        ]),
      );
      for (const shot of shots) {
        expect(shot.address).toMatch(/^\/r\//);
        expect(shot.quality).toBe('high');
        expect(shot.viewport).toEqual({ width: 1920, height: 1080 });
      }
      const cloudShot = shots.find((s) => s.name === 'ref-high-day');
      expect(cloudShot?.flags).toContain('render-clouds');
      const digShot = shots.find((s) => s.name === 'ref-into-the-ground');
      expect(digShot?.flags).toContain('digging');
    },
    BENCH_REF_VIEWS_LOAD_TIMEOUT_MS,
  );

  it('guards non-string directories and task ids without coercing null', async () => {
    expect([...discoverGpuCheckFiles(null as never).keys()]).toEqual([]);
    expect(await discoverScenes(null as never)).toEqual([]);
    expect(() => readNeedsRealGpuSection(null as never)).toThrow(/invalid task id/);
    expect(() => readNeedsRealGpuSection('render-sky', null as never)).toThrow(/invalid repo root/);
    await expect(loadGpuCheckSpec(null as never)).rejects.toThrow(/invalid task id/);
  });
});

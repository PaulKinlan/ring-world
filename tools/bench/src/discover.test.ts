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
});

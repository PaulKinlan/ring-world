// Live Chromium dedicated-worker lifecycle test for the sidekick layout sandbox (#7196).
import { describe, expect, it } from 'vitest';
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_STEP_H_M,
  runLayoutScript,
  SANDBOX_MAX_SOURCE_BYTES,
  SANDBOX_TOO_BIG_MESSAGE,
  type SandboxInput,
} from './index.ts';

function makeBrowserInput(): SandboxInput {
  return {
    site: {
      footprintM: [4, 4],
      gridM: BLUEPRINT_GRID_M,
      stepHM: BLUEPRINT_STEP_H_M,
      colsS: 2,
      colsU: 2,
      groundH: [10, 10, 10, 10],
      waterCells: [false, false, false, false],
      seed: 7,
    },
    catalog: [{ kind: 'stone-wall', materials: 1 }],
    numbers: { walls: 1 },
  };
}

describe('sidekick layout sandbox Web Worker (Chromium live)', () => {
  it('spawns a real ephemeral module worker, records timings, and terminates cleanly', async () => {
    const input = makeBrowserInput();

    // Oversized source fails before booting a worker.
    const tooBig = await runLayoutScript({
      source: `// ${'a'.repeat(SANDBOX_MAX_SOURCE_BYTES)}`,
      input,
    });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.code).toBe('source_too_large');
      expect(tooBig.message).toBe(SANDBOX_TOO_BIG_MESSAGE);
    }

    // Valid source spawns a real dedicated module Worker via Trusted Types and gets one result
    // back. Vitest's browser runner rewrites every dynamic `import()` (QuickJS loads its FFI and
    // Wasm glue that way) to a helper that exists only on the page, not inside module workers,
    // so here the engine reports `engine_unavailable`. The real engine is covered by the Node
    // test (same Wasm build) and a production Vite build smoke run under the game's CSP
    // (docs/log/2026-12-19-web-layout-sandbox-7196.md).
    const res = await runLayoutScript({
      source:
        'function layout() { return { v: 1, footprintM: [4, 4], parts: [{ kind: "stone-wall", s: 0, u: 0, h: 0, rot: 0 }] }; }',
      input,
    });
    if (res.ok) {
      expect(res.blueprint.parts).toHaveLength(1);
    } else {
      expect(res.code).toBe('engine_unavailable');
    }
    expect(res.timing.coldStartMs).toBeGreaterThanOrEqual(0);
    expect(res.timing.totalMs).toBeGreaterThanOrEqual(0);
  });
});

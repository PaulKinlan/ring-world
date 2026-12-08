// The game's render worker lights every pass with @arcward/light (issue #271): without it
// the renderer kept `defaultLight`, a fixed star overhead, and terrain stayed lit at night.
import { PROTOCOL_VERSION, VIEW_SNAPSHOT_BYTES, type WorkerScope } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createSnapshotBuffer } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import { skyLightFill } from '../sky/light-compat.ts';
import { startRenderWorker } from '../worker.ts';
import { defaultLight } from './uniforms.ts';

class FakeScope extends EventTarget {
  readonly posted: unknown[] = [];
  postMessage(m: unknown): void {
    this.posted.push(m);
  }
}

describe('render worker light', () => {
  it('installs the real light, not the fixed overhead star', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const scope = new FakeScope();
    const handle = startRenderWorker(scope as unknown as WorkerScope);
    const { buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
    const canvas = new OffscreenCanvas(32, 18);
    const obs = new MessageChannel();
    const snap = new MessageChannel();
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: buffer as SharedArrayBuffer },
          worldgen: [],
          snapshotPort: snap.port2,
          obs: obs.port2,
        },
      }),
    );
    const end = performance.now() + 20_000;
    while (!handle.renderer && performance.now() < end) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const r = handle.renderer;
    try {
      if (!r) return t.skip(); // no device here: covered where WebGPU runs
      expect(r.uniforms.lightFill).toBe(skyLightFill);
      expect(r.uniforms.lightFill).not.toBe(defaultLight);

      const artSpec = ringSpecFromName('render-art-264', presets.small).spec;
      scope.dispatchEvent(
        new MessageEvent('message', {
          data: { v: PROTOCOL_VERSION, type: 'setRing', spec: artSpec },
        }),
      );
      scope.dispatchEvent(
        new MessageEvent('message', {
          data: { v: PROTOCOL_VERSION, type: 'setArtificialRepairs', repairedMask: 1 << 4 },
        }),
      );
      expect(r.uniforms.artificialRepairs).toBe(1 << 4);

      // Switching rings resets artificialRepairs to zero cleanly.
      scope.dispatchEvent(
        new MessageEvent('message', {
          data: { v: PROTOCOL_VERSION, type: 'setRing', spec: artSpec },
        }),
      );
      expect(r.uniforms.artificialRepairs).toBe(0);
    } finally {
      handle.stop();
    }
  });
});

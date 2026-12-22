import { readFileSync } from 'node:fs';
import { PROTOCOL_VERSION, type Quality } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from './debug/ring.ts';
import type { Renderer, SnapshotSource } from './frame/renderer.ts';
import { createWorkerBuildCapture } from './worker-build-capture.ts';

const createBuildCapture = vi.hoisted(() => vi.fn());
vi.mock('./sidekick-capture-build/index.ts', () => ({ createBuildCapture }));

describe('worker build capture', () => {
  it('keeps sidekick capture modules out of the render worker start-up graph', () => {
    for (const file of ['./worker-build-capture.ts', './worker.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+'\.\/sidekick-capture/m);
    }
  });

  it('denies a request whose ring changes while the capture module loads', async () => {
    const spec = debugRing();
    const posted: unknown[] = [];
    const host = {
      renderer: { ring: spec } as unknown as Renderer,
      view: {} as SnapshotSource,
      input: {} as SnapshotSource,
      canvas: { width: 2, height: 1 } as OffscreenCanvas,
      flags: new Set(['sidekick', 'sidekick-build']),
      quality: () => 'low' as Quality,
      preset: () => undefined,
      post: (message: unknown) => posted.push(message),
    };
    const capture = createWorkerBuildCapture(host);
    const setup = {
      v: PROTOCOL_VERSION as typeof PROTOCOL_VERSION,
      type: 'setRing' as const,
      spec,
      buildCaptureContext: { solo: true, pathname: '/' },
    };
    capture.setRing(setup);
    const pending = capture.handle({
      v: PROTOCOL_VERSION,
      type: 'captureSidekickBuild',
      id: 1,
      ringKey: ringKey(spec),
      job: { id: 'build', phase: 'checking', partsPlaced: 1 },
      parts: [],
    });
    // Same spec, new setRing: the pending request must not survive it.
    capture.setRing({ ...setup });
    await pending;
    expect(createBuildCapture).not.toHaveBeenCalled();
    expect(posted).toEqual([
      { type: 'sidekickBuildCapture', v: PROTOCOL_VERSION, id: 1, webps: null },
    ]);
  });
});

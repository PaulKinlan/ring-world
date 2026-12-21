import {
  emptyViewState,
  readView,
  type SidekickBuildCaptureRequest,
  TILE_BASE_M,
} from '@arcward/core';
import { expect, it, vi } from 'vitest';
import type { Renderer, SnapshotSource } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createBuildCapture } from './index.ts';

const job: SidekickBuildCaptureRequest['job'] = { id: 'bridge', phase: 'done', partsPlaced: 2 };
const parts = [
  { ts0: 9, s: TILE_BASE_M - 4, u: 8, h: 2, radius: 2 },
  { ts0: 0, s: 4, u: 12, h: 6, radius: 2 },
] as const satisfies SidekickBuildCaptureRequest['parts'];
function setup() {
  const view = new FakeView();
  view.set({ h: 100, yaw: 1 }, true);
  const input = new FakeView();
  let source: SnapshotSource | null = view;
  const cameras = [] as ReturnType<typeof emptyViewState>[];
  const snap = emptyViewState();
  const renderer = {
    view: emptyViewState(),
    setSnapshots: vi.fn((v: SnapshotSource | null, _i: SnapshotSource | null) => {
      source = v;
    }),
    captureOneShot: vi.fn<Renderer['captureOneShot']>(async (opts, guard) => {
      const restore = guard?.([]);
      try {
        source?.read(readView, snap);
        cameras.push({ ...snap });
        Object.assign(renderer.view, snap);
      } finally {
        restore?.();
      }
      return { width: opts?.maxDim ?? 0, height: 1, rgba: new Uint8Array(4) };
    }),
  };
  const flags = new Set(['sidekick', 'sidekick-build']);
  const host = {
    renderer,
    flags,
    quality: 'high' as const,
    preset: 'medium' as const,
    scene: () => ({
      get buildEnabled() {
        return flags.has('sidekick-build');
      },
      solo: true,
      pathname: '/',
      aspect: 0.5,
      circumferenceM: 10 * TILE_BASE_M,
      view,
      input,
    }),
    encodeWebp: vi.fn(async () => new TextEncoder().encode('RIFF0000WEBP').buffer),
  };
  return { host, capture: createBuildCapture(host), cameras, snap, view, input };
}

it('frames just the placed bounds across the ring seam from two angles and restores snapshots', async () => {
  const { capture, cameras, host, snap, view, input } = setup();
  const pair = await capture(job, parts);
  expect(pair.map((x) => x.metrics.width)).toEqual([384, 384]);
  expect(cameras).toHaveLength(2);
  expect(cameras[0]?.yaw).not.toBe(cameras[1]?.yaw);
  for (const c of cameras) {
    const range = (4 - c.h) / Math.sin(c.pitch);
    expect(range).toBeLessThan(50);
    expect(c.s + range * Math.cos(c.pitch) * Math.cos(c.yaw)).toBeCloseTo(TILE_BASE_M);
    expect(c.u + range * Math.cos(c.pitch) * Math.sin(c.yaw)).toBeCloseTo(10);
    expect(range * Math.sin(Math.atan(0.5 * Math.tan(c.fovRad / 2)))).toBeGreaterThan(
      Math.sqrt(24) + 2,
    );
    expect(c.prevS).toBe(c.s);
  }
  expect(host.renderer.setSnapshots).toHaveBeenLastCalledWith(view, input);
  expect(snap.h).toBe(100);
  expect(host.renderer.view).toEqual(emptyViewState());
});

it('fails closed before readback for shared routes, non-solo mode, missing flags or unfinished builds', async () => {
  const { host, capture } = setup();
  const scene = host.scene();
  host.scene = () => scene;
  scene.pathname = '/w/shared';
  await expect(capture(job, parts)).rejects.toThrow();
  scene.pathname = '/';
  scene.solo = false;
  await expect(capture(job, parts)).rejects.toThrow();
  scene.solo = true;
  await expect(capture({ ...job, phase: 'building' }, parts)).rejects.toThrow();
  await expect(capture(job, [])).rejects.toThrow();
  await expect(capture(job, [parts[0], { ...parts[1], h: NaN }])).rejects.toThrow();
  for (const flag of ['sidekick', 'sidekick-build']) {
    host.flags.delete(flag);
    await expect(capture(job, parts)).rejects.toThrow();
    host.flags.add(flag);
  }
  expect(host.renderer.captureOneShot).not.toHaveBeenCalled();
});

it('single-flights the pair and drops it if the world changes while encoding', async () => {
  const { host, capture } = setup();
  const scene = host.scene();
  host.scene = () => scene;
  host.encodeWebp.mockImplementationOnce(async () => {
    scene.pathname = '/w/other';
    return new TextEncoder().encode('RIFF0000WEBP').buffer;
  });
  const result = capture(job, parts);
  await expect(capture(job, parts)).rejects.toThrow();
  await expect(result).rejects.toThrow();
  expect(host.renderer.captureOneShot).toHaveBeenCalledTimes(1);
  scene.pathname = '/';
  expect(await capture(job, parts)).toHaveLength(2);
});

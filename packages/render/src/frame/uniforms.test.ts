import {
  ART_DIAL,
  ART_DIAL_DEFAULTS,
  emptyViewState,
  FRAME_UNIFORM_OFFSETS as O,
  type RingSpec,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { CanvasOutput } from './output.ts';
import { FrameUniformWriter } from './uniforms.ts';

const ring = {
  radiusM: 1e6,
  widthM: 5e4,
  circumferenceM: 2 * Math.PI * 1e6,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.9, 0.8], angularRadiusRad: 0.01 },
} as unknown as RingSpec;

describe('FrameUniformWriter', () => {
  it('fills the block from the view, ring and viewport', () => {
    const w = new FrameUniformWriter();
    const view = { ...emptyViewState(), ts0: 0, s: 32, u: 4, h: 1.7, timeS: 12 };
    const to = Float64Array.of(5, 6, 7);
    const d = w.write({
      view,
      ring,
      toCamera: to,
      width: 200,
      height: 100,
      frameIndex: 3,
      exposure: 2,
    });
    expect(
      [...d.subarray(O.originToCamera, O.originToCamera + 4)].map((x) => +x.toFixed(4)),
    ).toEqual([5, 6, 7, 1.7]);
    expect([...d.subarray(O.ring, O.ring + 4)]).toEqual([1e6, 5e4, 1000, 1]);
    expect(d[O.cameraRing + 3]).toBeCloseTo(32 / ring.circumferenceM, 9);
    expect([...d.subarray(O.viewport, O.viewport + 4)]).toEqual(
      [200, 100, 0.005, 0.01].map(Math.fround),
    );
    expect([...d.subarray(O.time, O.time + 4)]).toEqual([12, 0.5, 3, 2]);
    expect(d[O.sunColor + 3]).toBeCloseTo(0.01, 6);
    // invViewProj really is the inverse: their product's diagonal is 1.
    const a = d.subarray(O.viewProj, O.viewProj + 16);
    const b = d.subarray(O.invViewProj, O.invViewProj + 16);
    for (let i = 0; i < 4; i++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += (a[k * 4 + i] as number) * (b[i * 4 + k] as number);
      expect(s).toBeCloseTo(1, 4);
    }
  });

  it('works before a ring is set', () => {
    const w = new FrameUniformWriter();
    const d = w.write({
      view: emptyViewState(),
      ring: null,
      toCamera: new Float64Array(3),
      width: 1,
      height: 1,
      frameIndex: 0,
      exposure: 1,
    });
    expect(d.every((x) => Number.isFinite(x))).toBe(true);
  });

  it('exposes a reused CPU artDials tuple matching the packed FrameUniforms (#486)', () => {
    const w = new FrameUniformWriter();
    const initialRef = w.artDials;
    expect([...initialRef]).toEqual([...ART_DIAL_DEFAULTS]);

    const d0 = w.write({
      view: emptyViewState(),
      ring,
      toCamera: new Float64Array(3),
      width: 128,
      height: 72,
      frameIndex: 0,
      exposure: 1,
      artDials: [0.5, 1.5, 0, 0.25],
    });
    expect(w.artDials).toBe(initialRef);
    expect([...w.artDials]).toEqual([0.5, 1.5, 0, 0.25]);
    expect(w.artDials[ART_DIAL.bloom]).toBe(0);
    expect([...d0.subarray(O.artDials, O.artDials + 4)]).toEqual([0.5, 1.5, 0, 0.25]);

    const d1 = w.write({
      view: emptyViewState(),
      ring,
      toCamera: new Float64Array(3),
      width: 128,
      height: 72,
      frameIndex: 1,
      exposure: 1,
    });
    expect(w.artDials).toBe(initialRef);
    expect([...w.artDials]).toEqual([...ART_DIAL_DEFAULTS]);
    expect([...d1.subarray(O.artDials, O.artDials + 4)]).toEqual([...ART_DIAL_DEFAULTS]);
  });

  it('sanitizes non-finite UniformInputs and CanvasOutput.resize extents (#724)', () => {
    const w = new FrameUniformWriter();
    const bad = w.write({
      view: {
        ...emptyViewState(),
        ts0: Number.NaN,
        s: Number.POSITIVE_INFINITY,
        u: Number.NaN,
        h: Number.NaN,
        yaw: Number.NaN,
        pitch: Number.NEGATIVE_INFINITY,
        fovRad: Number.NaN,
      },
      ring,
      toCamera: Float64Array.of(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN),
      width: Number.NaN,
      height: Number.NaN,
      outputWidth: Number.NaN,
      outputHeight: Number.NEGATIVE_INFINITY,
      jitterX: Number.NaN,
      jitterY: Number.POSITIVE_INFINITY,
      frameIndex: Number.NaN,
      exposure: Number.NaN,
      exposureCompensationStops: Number.NaN,
      wind: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN],
      artDials: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN],
    });
    expect(bad.every((x) => Number.isFinite(x))).toBe(true);
    expect([...w.artDials]).toEqual([...ART_DIAL_DEFAULTS]);

    // Subsequent valid frame must also stay 100% finite (no poisoned #prev* state).
    const good = w.write({
      view: emptyViewState(),
      ring,
      toCamera: new Float64Array(3),
      width: 128,
      height: 72,
      frameIndex: 1,
      exposure: 1,
    });
    expect(good.every((x) => Number.isFinite(x))).toBe(true);

    // CanvasOutput.resize sanitizes non-finite and <= 0 extents to >= 1.
    const g = globalThis as Record<string, unknown>;
    g.GPUTextureUsage ??= { RENDER_ATTACHMENT: 16, COPY_SRC: 1 };
    const fakeCanvas = {
      width: 100,
      height: 100,
      getContext: () => ({ configure() {}, getCurrentTexture: () => ({}), unconfigure() {} }),
    };
    const out = new CanvasOutput(
      fakeCanvas as unknown as OffscreenCanvas,
      {} as GPUDevice,
      'bgra8unorm',
      false,
    );
    out.resize(0, -10);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
    out.resize(Number.NaN, Number.POSITIVE_INFINITY);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
    out.resize(320.9, 200.4);
    expect(out.width).toBe(320);
    expect(out.height).toBe(200);
  });
});

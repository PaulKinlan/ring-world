// Pure-Node unit tests for M1.5 render-hifi-integration frame plumbing (#152):
// - Every target in RENDER_TARGETS is allocated once with its exact declared format and usage.
// - Scale-0 targets (e.g. `ambient` on `laptop`) are omitted on that tier and freed when switching down.
// - `history` (count 2, basis `output`) swaps read/write cleanly and is NOT recreated across internal resizes.
// - Passes sort strictly in ascending docs/design/34 PASS_ORDER.
// - Dynamic internal resolution clamps safely to tier bounds and defaults to output without hooks.
// - Jitter modifies `viewProj` as `clip.xy += jitter.xy * clip.w` while `prevViewProj` stays unjittered
//   and folds exact float64 camera displacement across floating-origin rebases and seam wraps.
// - Teleport jumps (> TELEPORT_RESET_M) and ring switches reset `prevViewProj` and set `teleported = true`.
// - GpuTotalTracker aggregates new per-segment histogram samples without double-counting.
import {
  emptyViewState,
  FRAME_UNIFORM_OFFSETS as O,
  PASS_ORDER,
  RENDER_TARGET_NAMES,
  RENDER_TARGETS,
  type RenderTargetName,
  type RingSpec,
  renderTargetExtent,
} from '@arcward/core';
import { Hist } from '@arcward/obs';
import { describe, expect, it } from 'vitest';
import { applyJitter, buildPrevViewProj, mat4, transform, viewProjection } from './camera.ts';
import { GpuTotalTracker } from './gpu-total.ts';
import {
  clampInternalScale,
  resolveInternalSize,
  sortPassesInOrder,
  TELEPORT_RESET_M,
} from './hifi-hooks.ts';
import { computeRenderTargetsBytes, HifiTargets, type TextureCreator } from './hifi-targets.ts';
import { FrameUniformWriter } from './uniforms.ts';

interface FakeTextureRecord {
  id: number;
  label: string;
  width: number;
  height: number;
  format: GPUTextureFormat;
  usage: GPUTextureUsageFlags;
  destroyed: boolean;
}

function makeFakeDevice() {
  let nextId = 1;
  const records: FakeTextureRecord[] = [];
  const device: TextureCreator = {
    createTexture(desc: GPUTextureDescriptor): GPUTexture {
      const size = desc.size as GPUExtent3DDictStrict;
      const rec: FakeTextureRecord = {
        id: nextId++,
        label: desc.label ?? '',
        width: size.width,
        height: size.height ?? 1,
        format: desc.format,
        usage: desc.usage,
        destroyed: false,
      };
      records.push(rec);
      const tex = {
        label: rec.label,
        width: rec.width,
        height: rec.height,
        format: rec.format,
        usage: rec.usage,
        createView: (vd?: GPUTextureViewDescriptor) =>
          ({ label: vd?.label ?? rec.label, __texId: rec.id }) as unknown as GPUTextureView,
        destroy: () => {
          rec.destroyed = true;
        },
      };
      return tex as unknown as GPUTexture;
    },
  };
  return { device, records };
}

function makeRing(circumferenceM = 64 * 100_000): RingSpec {
  return {
    radiusM: circumferenceM / (2 * Math.PI),
    widthM: 50_000,
    circumferenceM,
    rimWallHeightM: 1000,
    gravityG: 1,
    star: { colorRGB: [1, 0.95, 0.9], angularRadiusRad: 0.005 },
  } as unknown as RingSpec;
}

describe('HifiTargets', () => {
  it('allocates every hero target once with its declared format and exact extent', () => {
    const { device, records } = makeFakeDevice();
    const targets = new HifiTargets();

    const created = targets.ensure(device, 'hero', 1920, 1080, 2560, 1440);
    // 6 single targets + 2 history textures = 8.
    expect(created).toBe(8);
    expect(records.length).toBe(8);

    for (const name of RENDER_TARGET_NAMES) {
      const spec = RENDER_TARGETS[name];
      const scale = spec.scale.hero;
      const bw = spec.basis === 'output' ? 2560 : 1920;
      const bh = spec.basis === 'output' ? 1440 : 1080;
      expect(targets.frame.views[name]).toBeDefined();
      expect(targets.extentOf(name)).toEqual({
        width: renderTargetExtent(bw, scale),
        height: renderTargetExtent(bh, scale),
      });
      const tex = targets.frame.textures[name];
      expect(tex?.format).toBe(spec.format);
      // rg16float and r8unorm must never request baseline-invalid STORAGE_BINDING (0x08).
      if (spec.format === 'rg16float' || spec.format === 'r8unorm') {
        expect((tex?.usage ?? 0) & 0x08).toBe(0);
      }
    }
    expect(targets.frame.historyWrite).toBeDefined();
    expect(targets.frame.historyWrite).not.toBe(targets.frame.views.history);

    // Repeating with the same extents allocates zero new textures.
    expect(targets.ensure(device, 'hero', 1920, 1080, 2560, 1440)).toBe(0);
    expect(records.length).toBe(8);
  });

  it('omits scale-0 targets on laptop and destroys them when stepping down from hero', () => {
    const { device, records } = makeFakeDevice();
    const targets = new HifiTargets();

    expect(targets.ensure(device, 'laptop', 1440, 810, 1920, 1080)).toBe(7);
    expect(targets.frame.views.ambient).toBeUndefined();
    expect(targets.extentOf('reflection')).toEqual({ width: 720, height: 405 });
    expect(targets.extentOf('history')).toEqual({ width: 1920, height: 1080 });

    // Upgrade to hero: allocates ambient + resizes reflection (history kept untouched!).
    const histBefore = targets.frame.textures.history;
    const histWriteBefore = targets.frame.historyWriteTexture;
    expect(targets.ensure(device, 'hero', 1440, 810, 1920, 1080)).toBe(2);
    expect(targets.frame.views.ambient).toBeDefined();
    expect(targets.extentOf('ambient')).toEqual({ width: 720, height: 405 });
    expect(targets.extentOf('reflection')).toEqual({ width: 1440, height: 810 });
    expect(targets.frame.textures.history).toBe(histBefore);
    expect(targets.frame.historyWriteTexture).toBe(histWriteBefore);

    // Step back down to laptop: ambient is destroyed and omitted; reflection resized back.
    const ambientRec = records.find((r) => r.label === 'hifi.ambient');
    expect(ambientRec?.destroyed).toBe(false);
    targets.ensure(device, 'laptop', 1440, 810, 1920, 1080);
    expect(ambientRec?.destroyed).toBe(true);
    expect(targets.frame.views.ambient).toBeUndefined();
    expect(targets.memoryBreakdown().byTarget).toEqual(
      computeRenderTargetsBytes('laptop', 1440, 810, 1920, 1080),
    );
  });

  it('resizes internal targets without reallocating output-basis history and swaps history cleanly', () => {
    const { device, records } = makeFakeDevice();
    const targets = new HifiTargets();
    targets.ensure(device, 'laptop', 1440, 810, 1920, 1080);

    const h0 = targets.frame.views.history;
    const h1 = targets.frame.historyWrite;
    targets.swapHistory();
    expect(targets.frame.views.history).toBe(h1);
    expect(targets.frame.historyWrite).toBe(h0);

    // Dynamic-resolution internal shrink recreates only the 5 active internal targets.
    const recreated = targets.ensure(device, 'laptop', 1152, 648, 1920, 1080);
    expect(recreated).toBe(5);
    expect(targets.frame.views.history).toBe(h1);
    expect(targets.frame.historyWrite).toBe(h0);
    expect(targets.frame.internalWidth).toBe(1152);
    expect(targets.frame.outputWidth).toBe(1920);

    // Output resize recreates only the 2 history textures.
    expect(targets.ensure(device, 'laptop', 1152, 648, 2560, 1440)).toBe(2);
    expect(targets.extentOf('history')).toEqual({ width: 2560, height: 1440 });

    // Opt-in depthCopy allocates on next ensure and cleans up on destroy.
    targets.frame.requestDepthCopy();
    expect(targets.ensure(device, 'laptop', 1152, 648, 2560, 1440)).toBe(1);
    expect(targets.frame.depthCopy).toBeDefined();
    expect(targets.memoryBreakdown().depthCopyBytes).toBe(1152 * 648 * 4);

    targets.destroy();
    expect(records.every((r) => r.destroyed)).toBe(true);
    for (const name of RENDER_TARGET_NAMES as readonly RenderTargetName[]) {
      expect(targets.frame.views[name]).toBeUndefined();
    }
  });
});

describe('M1.5 pass order and frame hooks', () => {
  it('sorts all docs/design/34 PASS_ORDER entries in strict ascending order', () => {
    const entries = Object.entries(PASS_ORDER).map(([name, order]) => ({ name, order }));
    const shuffled = entries.slice().reverse();
    sortPassesInOrder(shuffled);
    expect(shuffled.map((e) => e.name)).toEqual([
      'prepare',
      'shadows',
      'sky',
      'prepass',
      'ambient',
      'terrain',
      'trees',
      'groundcover',
      'sceneCopy',
      'reflections',
      'water',
      'atmosphere',
      'clouds',
      'resolve',
      'post',
      'debug',
    ]);
    for (let i = 1; i < shuffled.length; i++) {
      expect((shuffled[i]?.order ?? 0) > (shuffled[i - 1]?.order ?? 0)).toBe(true);
    }
  });

  it('clamps dynamic resolution to tier limits and stays at output size without hooks', () => {
    const out = new Int32Array(2);
    resolveInternalSize(1920, 1080, 'laptop', null, 16.67, 8192, out);
    expect([...out]).toEqual([1920, 1080]);

    expect(clampInternalScale('laptop', 0.2)).toBe(0.6);
    expect(clampInternalScale('laptop', 1.0)).toBe(0.75);
    expect(clampInternalScale('hero', 0.5)).toBe(0.75);
    expect(clampInternalScale('hero', 1.5)).toBe(1.0);
    expect(clampInternalScale('hero', Number.NaN)).toBe(1.0);

    resolveInternalSize(1920, 1080, 'laptop', { internalScale: () => 0.7 }, 16.67, 8192, out);
    expect([...out]).toEqual([1344, 756]);
  });

  it('applies jitter to viewProj while keeping prevViewProj unjittered with folded float64 motion', () => {
    const base = viewProjection(0.25, -0.1, 1.2, 16 / 9, mat4());
    const jittered = applyJitter(base, 0.002, -0.003, mat4());
    const c0 = transform(base, 12, 3, -1, 1, new Float64Array(4));
    const c1 = transform(jittered, 12, 3, -1, 1, new Float64Array(4));
    expect(
      (c1[0] as number) / (c1[3] as number) - (c0[0] as number) / (c0[3] as number),
    ).toBeCloseTo(0.002, 9);
    expect(
      (c1[1] as number) / (c1[3] as number) - (c0[1] as number) / (c0[3] as number),
    ).toBeCloseTo(-0.003, 9);

    const prevVp = buildPrevViewProj(base, 2, -1, 0.5, mat4());
    const moved = transform(prevVp, 10, 4, -1.5, 1, new Float64Array(4));
    for (let i = 0; i < 4; i++) expect(moved[i]).toBeCloseTo(c0[i] as number, 9);

    const ring = makeRing();
    const writer = new FrameUniformWriter();
    const to = Float64Array.of(0, 0, 0);
    const view = { ...emptyViewState(), ts0: 99_999, s: 63, u: 5, h: 10, yaw: 0, pitch: 0 };
    const f0 = writer.write({
      view,
      ring,
      toCamera: to,
      width: 1280,
      height: 720,
      outputWidth: 1920,
      outputHeight: 1080,
      jitterX: 0.001,
      jitterY: -0.002,
      frameIndex: 0,
      exposure: 1.5,
    });
    expect(writer.teleported).toBe(false);
    expect([...f0.subarray(O.internalSize, O.internalSize + 2)]).toEqual([1280, 720]);
    expect([...f0.subarray(O.outputSize, O.outputSize + 2)]).toEqual([1920, 1080]);
    expect([...f0.subarray(O.jitter, O.jitter + 4)].map((x) => +x.toFixed(4))).toEqual([
      0.001, -0.002, 0, 0,
    ]);

    // Step 2 m across the s = 0 ring seam (ts0 99_999 s 63 -> ts0 0 s 1) and check static point reprojection.
    const view1 = { ...view, ts0: 0, s: 1, u: 5, h: 10 };
    const f1 = writer.write({
      view: view1,
      ring,
      toCamera: to,
      width: 1280,
      height: 720,
      outputWidth: 1920,
      outputHeight: 1080,
      jitterX: -0.0005,
      jitterY: 0.0007,
      frameIndex: 1,
      exposure: 1.8,
    });
    expect(writer.teleported).toBe(false);
    expect([...f1.subarray(O.jitter, O.jitter + 4)].map((x) => +x.toFixed(4))).toEqual([
      -0.0005, 0.0007, 0.001, -0.002,
    ]);
    expect(f1[O.exposure]).toBeCloseTo(1.8, 5);
    expect(f1[O.exposure + 1]).toBeCloseTo(1.5, 5);
    // Point 20 m ahead on frame 0 is 18 m ahead on frame 1; prevViewProj maps (18, 0, 0) to frame 0's (20, 0, 0).
    const reproj = transform(writer.prevViewProj, 18, 0, 0, 1, new Float64Array(4));
    expect((reproj[0] as number) / (reproj[3] as number)).toBeCloseTo(0, 6);
    expect(reproj[3]).toBeCloseTo(20, 6);

    // Jump further than TELEPORT_RESET_M resets history and zeros relative motion.
    writer.write({
      view: { ...view1, s: 1 + TELEPORT_RESET_M + 10 },
      ring,
      toCamera: to,
      width: 1280,
      height: 720,
      frameIndex: 2,
      exposure: 1.8,
    });
    expect(writer.teleported).toBe(true);
    for (let i = 0; i < 16; i++) {
      expect(writer.prevViewProj[i]).toBeCloseTo(writer.unjitteredViewProj[i] as number, 9);
    }
  });
});

describe('GpuTotalTracker', () => {
  it('sums new segment histogram samples within bucket precision and ignores idle frames', () => {
    const hA = new Hist('gpu.a');
    const hB = new Hist('gpu.b');
    const map = new Map([
      ['a', hA],
      ['b', hB],
    ]);
    const tracker = new GpuTotalTracker();
    tracker.setSegments(['a', 'b'], (name) => map.get(name) ?? null);
    expect(tracker.poll()).toBe(-1);

    hA.add(1.5);
    hB.add(0);
    const s1 = tracker.poll();
    expect(s1).toBeGreaterThan(1.3);
    expect(s1).toBeLessThan(1.7);
    expect(tracker.poll()).toBe(-1);

    hA.add(2.0);
    hB.add(3.0);
    const s2 = tracker.poll();
    expect(s2).toBeGreaterThan(4.5);
    expect(s2).toBeLessThan(5.5);

    hA.reset();
    hB.reset();
    hA.add(4.0);
    hB.add(1.0);
    const s3 = tracker.poll();
    expect(s3).toBeGreaterThan(4.5);
    expect(s3).toBeLessThan(5.5);
  });
});

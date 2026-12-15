// Pure-Node unit tests for M1.5 render-hifi-integration frame plumbing (#152):
// - Every target in RENDER_TARGETS is allocated once with its exact declared format and usage.
// - Scale-0 targets (e.g. `ambient` on `laptop`) are omitted on that tier and freed when switching down.
// - `history` (count 2, basis `output`) swaps read/write cleanly and is NOT recreated across internal resizes.
// - Passes sort strictly in ascending docs/design/34 PASS_ORDER.
// - Dynamic internal resolution clamps safely to tier bounds and defaults to output without hooks.
// - Jitter modifies `viewProj` as `clip.xy += jitter.xy * clip.w` while `prevViewProj` stays unjittered
//   and folds exact float64 camera displacement across floating-origin rebases and seam wraps.
// - Teleport jumps (> TELEPORT_RESET_M) and ring switches reset `prevViewProj` and set `teleported = true`.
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
import { describe, expect, it, vi } from 'vitest';
import { MOBILE_INTERNAL_FLOOR_PX } from '../resolve/dynres.ts';
import { applyJitter, buildPrevViewProj, mat4, transform, viewProjection } from './camera.ts';
import {
  clampInternalScale,
  INTERNAL_SCALE_FLOOR,
  internalPixelBudget,
  pixelBudgetFactor,
  resolveInternalSize,
  sortPassesInOrder,
  TELEPORT_RESET_M,
} from './hifi-hooks.ts';
import { computeRenderTargetsBytes, HifiTargets, type TextureCreator } from './hifi-targets.ts';
import { TextureOutput } from './output.ts';
import { SceneTargets } from './targets.ts';
import { TONEMAP_WGSL, ToneMap } from './tonemap.ts';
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
    // 7 single targets + 2 history textures = 9.
    expect(created).toBe(9);
    expect(records.length).toBe(9);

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

    // Repeating with the same extents allocates zero new textures and restores cleared motion views.
    const motionView = targets.frame.views.motion;
    targets.frame.views.motion = undefined;
    expect(targets.ensure(device, 'hero', 1920, 1080, 2560, 1440)).toBe(0);
    expect(targets.frame.views.motion).toBe(motionView);
    expect(records.length).toBe(9);

    // Non-finite or sub-1 dimensions sanitize to 1x1 before computing target extents.
    expect(
      targets.ensure(device, 'laptop', Number.NaN, 0, -5, Number.POSITIVE_INFINITY),
    ).toBeGreaterThan(0);
    expect(targets.frame.internalWidth).toBe(1);
    expect(targets.frame.internalHeight).toBe(1);
    expect(targets.frame.outputWidth).toBe(1);
    expect(targets.frame.outputHeight).toBe(1);
    expect(targets.extentOf('history')).toEqual({ width: 1, height: 1 });
  });

  it('omits scale-0 targets on laptop and destroys them when stepping down from hero', () => {
    const { device, records } = makeFakeDevice();
    const targets = new HifiTargets();

    expect(targets.ensure(device, 'laptop', 1440, 810, 1920, 1080)).toBe(8);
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

    // Dynamic-resolution internal shrink recreates only the 6 active internal targets.
    const recreated = targets.ensure(device, 'laptop', 1152, 648, 1920, 1080);
    expect(recreated).toBe(6);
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

  it('cleans up partial allocations on OOM and keeps existing targets valid across resize (#884)', () => {
    const records: FakeTextureRecord[] = [];
    let nextId = 1;
    let failAtCreate = -1;
    let failAtView = -1;
    let failAtLabel = '';
    let createCalls = 0;
    let viewCalls = 0;
    const device = {
      createTexture(desc: GPUTextureDescriptor): GPUTexture {
        createCalls++;
        if (createCalls === failAtCreate || (failAtLabel && desc.label === failAtLabel)) {
          throw new Error('mock OOM createTexture');
        }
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
        return {
          label: rec.label,
          width: rec.width,
          height: rec.height,
          format: rec.format,
          usage: rec.usage,
          createView: (vd?: GPUTextureViewDescriptor) => {
            viewCalls++;
            if (viewCalls === failAtView) throw new Error('mock OOM createView');
            return { label: vd?.label ?? rec.label, __texId: rec.id } as unknown as GPUTextureView;
          },
          destroy: () => {
            rec.destroyed = true;
          },
        } as unknown as GPUTexture;
      },
    } as unknown as GPUDevice;

    // 1. HifiTargets: first-time OOM mid-double-target destroys partial textures and reports 0 for failed slot.
    const hifiCold = new HifiTargets();
    failAtLabel = 'hifi.history.1';
    expect(() => hifiCold.ensure(device, 'laptop', 1280, 720, 1920, 1080)).toThrow(
      'mock OOM createTexture',
    );
    failAtLabel = '';
    expect(records.find((r) => r.label === 'hifi.history.0')?.destroyed).toBe(true);
    expect(hifiCold.extentOf('history')).toEqual({ width: 0, height: 0 });
    expect(hifiCold.frame.views.history).toBeUndefined();
    hifiCold.destroy();
    expect(records.every((r) => r.destroyed)).toBe(true);

    // 2. HifiTargets: resize OOM on createView preserves previous valid targets & extents.
    const beforeWarm = records.length;
    const hifiWarm = new HifiTargets();
    hifiWarm.ensure(device, 'laptop', 1280, 720, 1920, 1080);
    const prevHistory = hifiWarm.frame.textures.history as GPUTexture & { __id?: number };
    const prevRecordCount = records.length;
    failAtView = viewCalls + 1;
    expect(() => hifiWarm.ensure(device, 'laptop', 1280, 720, 2560, 1440)).toThrow(
      'mock OOM createView',
    );
    failAtView = -1;
    // Newly created partial textures after prevRecordCount must all be destroyed.
    expect(records.slice(prevRecordCount).every((r) => r.destroyed)).toBe(true);
    // Previous valid history targets remain undestroyed and extents match actual allocation.
    expect(records.slice(beforeWarm, prevRecordCount).every((r) => !r.destroyed)).toBe(true);
    expect(hifiWarm.frame.textures.history).toBe(prevHistory);
    expect(hifiWarm.extentOf('history')).toEqual({ width: 1920, height: 1080 });

    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
    });
    try {
      // 3. SceneTargets: partial failure on depth texture cleans up color and does not wedge ensure().
      const scene = new SceneTargets();
      const beforeScene = records.length;
      failAtCreate = createCalls + 2; // color succeeds, depth throws
      expect(() => scene.ensure(device, 800, 600)).toThrow('mock OOM createTexture');
      failAtCreate = -1;
      expect(records.slice(beforeScene).every((r) => r.destroyed)).toBe(true);
      expect(scene.width).toBe(0);
      expect(scene.ensure(device, 800, 600)).toBe(true);
      expect(scene.depthView).not.toBeNull();
      expect(scene.colorView).not.toBeNull();
      scene.destroy();
      const clearColor = [...scene.clear.colorAttachments][0];
      expect(clearColor?.view).toBeUndefined();
      expect(scene.clear.depthStencilAttachment?.view).toBeUndefined();

      // 4. TextureOutput: resize OOM keeps existing live texture instead of returning destroyed handle.
      const beforeOut = records.length;
      const out = new TextureOutput(device, 320, 180);
      const live = out.current();
      out.resize(640, 360);
      failAtCreate = createCalls + 1;
      expect(() => out.current()).toThrow('mock OOM createTexture');
      failAtCreate = -1;
      out.resize(320, 180);
      const after = out.current();
      expect(after).toBe(live);
      expect(records.slice(beforeOut).find((r) => r.label === 'output')?.destroyed).toBe(false);
    } finally {
      vi.unstubAllGlobals();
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

  it('holds a tier to its internal pixel budget on big screens and leaves designed sizes alone (#4572)', () => {
    const out = new Int32Array(2);
    const px = (): number => (out[0] as number) * (out[1] as number);
    const top = { internalScale: (q: 'laptop' | 'hero') => (q === 'hero' ? 1 : 0.75) };
    const bottom = { internalScale: (q: 'laptop' | 'hero') => (q === 'hero' ? 0.75 : 0.6) };

    expect(internalPixelBudget('hero')).toBe(2560 * 1440);
    expect(internalPixelBudget('laptop')).toBe(1440 * 810);
    // The designed outputs, and anything smaller, are untouched.
    expect(pixelBudgetFactor('hero', 2560, 1440)).toBe(1);
    expect(pixelBudgetFactor('hero', 1920, 1080)).toBe(1);
    expect(pixelBudgetFactor('laptop', 1920, 1080)).toBe(1);
    expect(pixelBudgetFactor('hero', Number.NaN, 0)).toBe(1);
    resolveInternalSize(2560, 1440, 'hero', top, 16.67, 8192, out);
    expect([...out]).toEqual([2560, 1440]);

    // MacBook Air, High: 2880x1800 output, internal at most the hero budget (was 5.18 MP).
    resolveInternalSize(2880, 1800, 'hero', top, 16.67, 8192, out);
    expect(px()).toBeLessThanOrEqual(2560 * 1440 * 1.01);
    expect(px()).toBeGreaterThan(2560 * 1440 * 0.98);
    expect((out[0] as number) / (out[1] as number)).toBeCloseTo(1.6, 2);
    // Dynamic resolution keeps its range below the budget (was 2.92 MP at the floor).
    resolveInternalSize(2880, 1800, 'hero', bottom, 16.67, 8192, out);
    expect(px()).toBeLessThan(2560 * 1440 * 0.75 * 0.75 * 1.01);

    // MacBook Air, Low: 2160x1350 output.
    resolveInternalSize(2160, 1350, 'laptop', top, 16.67, 8192, out);
    expect(px()).toBeLessThanOrEqual(1440 * 810 * 1.01);

    // 5K, High: the budget asks for 0.5 per axis, which is also the floor at every scale.
    resolveInternalSize(5120, 2880, 'hero', top, 16.67, 8192, out);
    expect([...out]).toEqual([2560, 1440]);
    resolveInternalSize(5120, 2880, 'hero', bottom, 16.67, 8192, out);
    expect([...out]).toEqual([5120 * INTERNAL_SCALE_FLOOR, 2880 * INTERNAL_SCALE_FLOOR]);

    // Switched off: the tier's own limits only.
    resolveInternalSize(5120, 2880, 'hero', bottom, 16.67, 8192, out, false);
    expect([...out]).toEqual([3840, 2160]);

    // Mobile double-downscale floor (#6297): DPR-shrunk phone canvases do not stack a second
    // 0.60x internal scale down to 0.30x CSS; once at or below MOBILE_INTERNAL_FLOOR_PX internal
    // holds at 1:1 native backing while leaving >= 1280x720 desktop outputs untouched.
    expect(MOBILE_INTERNAL_FLOOR_PX).toBe(640 * 480);
    resolveInternalSize(195, 422, 'laptop', bottom, 16.67, 8192, out);
    expect([...out]).toEqual([195, 422]);
    resolveInternalSize(351, 760, 'laptop', bottom, 16.67, 8192, out);
    expect([...out]).toEqual([351, 760]);
    resolveInternalSize(585, 1266, 'laptop', bottom, 16.67, 8192, out);
    expect((out[0] as number) * (out[1] as number)).toBeGreaterThanOrEqual(
      MOBILE_INTERNAL_FLOOR_PX * 0.97,
    );
    resolveInternalSize(1280, 720, 'laptop', bottom, 16.67, 8192, out);
    expect([...out]).toEqual([Math.round(1280 * 0.6), Math.round(720 * 0.6)]);
    // Low-res software visual regression (320x180) and smoke (320x200) captures stay unlifted (#6312).
    resolveInternalSize(320, 180, 'laptop', top, 16.67, 8192, out);
    expect([...out]).toEqual([240, 135]);
    resolveInternalSize(320, 180, 'laptop', bottom, 16.67, 8192, out);
    expect([...out]).toEqual([192, 108]);
  });

  it('clears jitter on explicit renderer resets and resumes without stale offsets', () => {
    const writer = new FrameUniformWriter();
    const input = {
      view: emptyViewState(),
      ring: makeRing(),
      toCamera: Float64Array.of(0, 0, 0),
      width: 1280,
      height: 720,
      jitterX: 0.001,
      jitterY: -0.002,
      frameIndex: 0,
      exposure: 1,
    };
    writer.write(input);
    writer.resetHistory();
    const reset = writer.write({ ...input, frameIndex: 1, resetHistory: true });
    expect([...reset.subarray(O.jitter, O.jitter + 4)]).toEqual([0, 0, 0, 0]);
    expect(writer.viewProj).toEqual(writer.unjitteredViewProj);
    const next = writer.write({ ...input, frameIndex: 2 });
    expect(next[O.jitter]).toBeCloseTo(input.jitterX, 7);
    expect([...next.subarray(O.jitter + 2, O.jitter + 4)]).toEqual([0, 0]);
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

    const frame0VP = writer.unjitteredViewProj.slice();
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
    // Static cylinder point 20 m ahead along the ring on frame 0 is at ds = 18 m on frame 1 (h = 10 m).
    const th0 = 20 / ring.radiusM;
    const th1 = 18 / ring.radiusM;
    const rH = ring.radiusM - view.h;
    const expected = transform(
      frame0VP,
      rH * Math.sin(th0),
      0,
      rH * (1 - Math.cos(th0)),
      1,
      new Float64Array(4),
    );
    const reproj = transform(
      writer.prevViewProj,
      rH * Math.sin(th1),
      0,
      rH * (1 - Math.cos(th1)),
      1,
      new Float64Array(4),
    );
    expect((reproj[0] as number) / (reproj[3] as number)).toBeCloseTo(
      (expected[0] as number) / (expected[3] as number),
      9,
    );
    expect(reproj[3]).toBeCloseTo(expected[3] as number, 9);

    // Jump further than TELEPORT_RESET_M resets history, zeros relative motion, and strips Halton jitter.
    const f2 = writer.write({
      view: { ...view1, s: 1 + TELEPORT_RESET_M + 10 },
      ring,
      toCamera: to,
      width: 1280,
      height: 720,
      jitterX: 0.0015,
      jitterY: -0.0015,
      frameIndex: 2,
      exposure: 1.8,
    });
    expect(writer.teleported).toBe(true);
    expect([...f2.subarray(O.jitter, O.jitter + 4)]).toEqual([0, 0, 0, 0]);
    for (let i = 0; i < 16; i++) {
      expect(writer.viewProj[i]).toBeCloseTo(writer.unjitteredViewProj[i] as number, 9);
      expect(writer.prevViewProj[i]).toBeCloseTo(writer.unjitteredViewProj[i] as number, 9);
    }
  });

  it('reprojects static inner-cylinder points accurately under cylindrical tangent-frame rotation', () => {
    const cylPos = (
      ds: number,
      du: number,
      h: number,
      camH: number,
      R: number,
    ): [number, number, number] => {
      const th = ds / R;
      const half = 0.5 * th;
      const s1 = Math.abs(th) < 1e-4 ? 1 - th * th * (1 / 6 - (th * th) / 120) : Math.sin(th) / th;
      const s2 =
        Math.abs(half) < 1e-4
          ? 1 - half * half * (1 / 6 - (half * half) / 120)
          : Math.sin(half) / half;
      const sinT = th * s1;
      const sinH = half * s2;
      return [ds * s1 - h * sinT, du, h - camH + ds * s2 * sinH - 2 * h * sinH * sinH];
    };
    const id = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    for (const [R, dx, dy, prevH, curH] of [
      [1_000_000, 80, -12, 500, 520], // tight bishop ring (rotation shifts 50 km point by 4 m in Z)
      [9.6e11, 50, 7, 150, 152], // great ring (tests cancellation-free float64 precision)
    ] as const) {
      const m = buildPrevViewProj(id, dx, dy, curH - prevH, mat4(), R, curH);
      for (const [ptS, ptU, ptH] of [
        [25, 3, 12],
        [50_000, -400, 1_200],
      ] as const) {
        const cur = cylPos(ptS - dx, ptU - dy, ptH, curH, R);
        const expectedPrev = cylPos(ptS, ptU, ptH, prevH, R);
        const got = transform(m, cur[0], cur[1], cur[2], 1, new Float64Array(4));
        expect(got[0]).toBeCloseTo(expectedPrev[0], 7);
        expect(got[1]).toBeCloseTo(expectedPrev[1], 7);
        expect(got[2]).toBeCloseTo(expectedPrev[2], 7);
      }
    }
  });

  it('clamps ToneMap textureLoad, closes render pass in try/finally, and releases swapchain view (#1308)', () => {
    expect(TONEMAP_WGSL).toContain('textureDimensions(scene)');
    expect(TONEMAP_WGSL).toContain('clamp(vec2<i32>(pos.xy)');

    vi.stubGlobal('GPUShaderStage', { FRAGMENT: 2, VERTEX: 1, COMPUTE: 4 });
    try {
      const device = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
      } as unknown as GPUDevice;
      const tonemap = new ToneMap(device, 'bgra8unorm', {} as GPUBuffer);

      let lastDesc: GPURenderPassDescriptor | null = null;
      let ends = 0;
      let throwOnDraw = false;
      const encoder = {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          lastDesc = desc;
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {
              if (throwOnDraw) throw new Error('simulated tonemap draw error');
            },
            end() {
              ends++;
            },
          };
        },
      } as unknown as GPUCommandEncoder;
      const sceneView = {} as GPUTextureView;
      const canvasView = {} as GPUTextureView;

      tonemap.encode(encoder, sceneView, canvasView);
      expect(ends).toBe(1);
      const att = [...((lastDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [])][0];
      expect(att?.view).toBeUndefined();

      throwOnDraw = true;
      expect(() => tonemap.encode(encoder, sceneView, canvasView)).toThrow(
        'simulated tonemap draw error',
      );
      expect(ends).toBe(2);
      expect(att?.view).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resets HifiTargets.depthCopyRequested on destroy so subsequent ensure() omits depthCopy (#1392)', () => {
    const { device, records } = makeFakeDevice();
    const targets = new HifiTargets();

    targets.frame.requestDepthCopy();
    expect(targets.depthCopyRequested).toBe(true);
    targets.ensure(device, 'laptop', 640, 360, 640, 360);
    expect(targets.frame.depthCopyTexture).toBeDefined();
    expect(records.some((r) => r.label === 'hifi.depthCopy' && !r.destroyed)).toBe(true);

    targets.destroy();
    expect(targets.depthCopyRequested).toBe(false);
    expect(records.every((r) => r.destroyed)).toBe(true);

    const beforeReensure = records.length;
    targets.ensure(device, 'laptop', 640, 360, 640, 360);
    expect(targets.frame.depthCopyTexture).toBeUndefined();
    expect(records.slice(beforeReensure).some((r) => r.label === 'hifi.depthCopy')).toBe(false);
    targets.destroy();
  });

  it('recreates HifiTargets and SceneTargets when GPUDevice changes at identical dimensions and isolates destroy() throws (#1693)', () => {
    const dev1 = makeFakeDevice();
    const dev2 = makeFakeDevice();
    const targets = new HifiTargets();
    targets.frame.requestDepthCopy();
    expect(targets.ensure(dev1.device, 'hero', 1280, 720, 1920, 1080)).toBe(10);
    const oldNormal = targets.frame.textures.normalRoughness;
    const oldHistory = targets.frame.textures.history;
    const oldDepthCopy = targets.frame.depthCopyTexture;

    // Make the first texture on dev1 throw during destroy() to verify isolation.
    const firstTex = targets.frame.textures.normalRoughness;
    if (firstTex) {
      firstTex.destroy = () => {
        throw new Error('simulated lost-device destroy error');
      };
    }

    // Switching to dev2 at the exact same dimensions must recreate all 10 textures (including depthCopy).
    expect(targets.ensure(dev2.device, 'hero', 1280, 720, 1920, 1080)).toBe(10);
    expect(targets.frame.textures.normalRoughness).not.toBe(oldNormal);
    expect(targets.frame.textures.history).not.toBe(oldHistory);
    expect(targets.frame.depthCopyTexture).not.toBe(oldDepthCopy);
    // All remaining dev1 textures (except the throwing stub) were still destroyed cleanly.
    expect(
      dev1.records.filter((r) => r.label !== 'hifi.normalRoughness').every((r) => r.destroyed),
    ).toBe(true);
    expect(dev2.records).toHaveLength(10);
    expect(dev2.records.every((r) => !r.destroyed)).toBe(true);
    targets.destroy();
    expect(dev2.records.every((r) => r.destroyed)).toBe(true);

    // computeRenderTargetsBytes sanitizes non-finite/sub-1 dimensions cleanly.
    const bytes = computeRenderTargetsBytes('hero', Number.NaN, 0, -5, Number.POSITIVE_INFINITY);
    for (const v of Object.values(bytes)) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
    }

    // SceneTargets also recreates when GPUDevice changes at identical dimensions and isolates destroy() throws.
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
    });
    try {
      const sDev1 = makeFakeDevice();
      const sDev2 = makeFakeDevice();
      const scene = new SceneTargets();
      expect(scene.ensure(sDev1.device as unknown as GPUDevice, 800, 600)).toBe(true);
      const oldColor = scene.color;
      const oldDepth = scene.depth;
      if (oldColor) {
        oldColor.destroy = () => {
          throw new Error('simulated lost-device color destroy error');
        };
      }
      expect(scene.ensure(sDev2.device as unknown as GPUDevice, 800, 600)).toBe(true);
      expect(scene.color).not.toBe(oldColor);
      expect(scene.depth).not.toBe(oldDepth);
      expect(sDev1.records.find((r) => r.label === 'scene depth')?.destroyed).toBe(true);
      expect(sDev2.records).toHaveLength(2);
      scene.destroy();
      expect(sDev2.records.every((r) => r.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

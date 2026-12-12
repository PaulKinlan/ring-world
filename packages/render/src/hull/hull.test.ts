// Node tests for the hull walk view (#4953): no atmosphere or ground pass runs outside, going
// out and back in leaves nothing stale, the line-of-sight geometry (hull, rim wall, far ring,
// star only past the rim), the uniform block, and the pass with a stand-in device.
import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { PASS_METADATA } from '../frame/passes-lazy.ts';
import * as passModule from './pass.ts';
import createHullPass, { flag, HULL_SHADER_WGSL, type HullPass } from './pass.ts';
import {
  decodeHullPatchRelief,
  encodeHullPatchRelief,
  isValidHullSurfacePatch,
  packHullPatchTexelsInto,
} from './patch.ts';
import {
  HULL_OUTSIDE_ATMOSPHERE_PASSES,
  HullFrameGate,
  isPassSuppressedOutside,
} from './policy.ts';
import {
  buildHullUniformsInto,
  hullBasis,
  hullStarVisibility,
  resolveHullScene,
  traceHullRay,
} from './scene.ts';
import {
  HULL_HATCH_VEC4,
  HULL_LIGHT_STRIP_SAMPLES,
  HULL_MATERIAL_IDS,
  HULL_PASS_ORDER,
  HULL_PATCH_VEC4,
  HULL_STRIP_VEC4,
  HULL_UNIFORM_FLOATS,
  HULL_UNIFORM_VEC4S,
  HULL_WALK_FLAG,
  type HullSurfacePatch,
  type HullView,
} from './types.ts';

const great: RingSpec = ringSpecFromName('hull-great', presets.great).spec;
const small: RingSpec = ringSpecFromName('hull-small', presets.small).spec;

function eye(_ring: RingSpec, u = 0, clearance = 1.7, deckH = -120): HullView {
  return {
    active: true,
    pos: { ts0: 1000, s: 12.5, u, h: deckH - clearance },
    deckH,
    yaw: 0,
    pitch: 0,
    fovRad: 1.15,
  };
}

function norm(v: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

describe('hull pass registration', () => {
  it('runs only behind ?flags=hull-walk, late in the composite band at an order of its own', () => {
    expect(flag).toBe(HULL_WALK_FLAG);
    expect(HULL_WALK_FLAG).toBe('hull-walk');
    expect(PASS_METADATA.hull).toEqual({ flag: 'hull-walk' });
    expect(HULL_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(HULL_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    const entry: PassEntry = { id: 'hull', module: passModule };
    expect(enabledPasses([entry], new Set())).toHaveLength(0);
    expect(enabledPasses([entry], new Set(['hull-walk']))).toHaveLength(1);
    const pass = createHullPass();
    expect(pass.name).toBe('hull');
    expect(pass.order).toBe(HULL_PASS_ORDER);
  });

  it('declares a 48-vec4 uniform block, a fullscreen vs and an fs, and no reserved names', () => {
    expect(HULL_UNIFORM_VEC4S).toBe(48);
    expect(HULL_SHADER_WGSL).toContain(`array<vec4<f32>, ${HULL_UNIFORM_VEC4S}>`);
    expect(HULL_SHADER_WGSL).toMatch(/@vertex\s+fn vs\(/);
    expect(HULL_SHADER_WGSL).toMatch(/@fragment\s+fn fs\(/);
    expect(HULL_SHADER_WGSL).toContain('@group(0) @binding(0) var<uniform> hu');
    // `patch` is reserved in WGSL; pow() of a possibly negative base is undefined.
    expect(HULL_SHADER_WGSL).not.toMatch(/\bpatch\b/);
    expect(HULL_SHADER_WGSL).not.toMatch(/pow\(\(d - r\)/);
  });
});

describe('outside the ring no atmosphere, sky, cloud, water or ground pass runs', () => {
  const pass = (name: string, order: number): RenderPass =>
    ({
      name,
      order,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      destroy: () => {},
    }) as RenderPass;
  const inside: RenderPass[] = [
    pass('atmosphere-hifi', PASS_ORDER.prepare),
    pass('shadows', PASS_ORDER.shadows),
    pass('sky', PASS_ORDER.sky),
    pass('prepass', PASS_ORDER.prepass),
    pass('terrain', PASS_ORDER.terrain),
    pass('trees', PASS_ORDER.trees),
    pass('water', PASS_ORDER.water),
    pass('atmosphere', PASS_ORDER.atmosphere),
    pass('atmo-hifi-apply', PASS_ORDER.atmosphere),
    pass('clouds', PASS_ORDER.clouds),
    pass('system-space', PASS_ORDER.clouds + 25),
    pass('hull', HULL_PASS_ORDER),
    pass('resolve', PASS_ORDER.resolve),
    pass('post', PASS_ORDER.post),
    pass('debug', PASS_ORDER.debug),
  ];

  it('suppresses every pass from the shadow maps to the resolve, and named atmosphere work', () => {
    const kept = inside.filter((p) => !isPassSuppressedOutside(p)).map((p) => p.name);
    expect(kept).toEqual(['hull', 'resolve', 'post', 'debug']);
    for (const name of HULL_OUTSIDE_ATMOSPHERE_PASSES) {
      expect(isPassSuppressedOutside({ name, order: PASS_ORDER.prepare })).toBe(true);
    }
  });

  it('gates per frame without allocating a new list, and inside runs everything', () => {
    const gate = new HullFrameGate();
    const out: RenderPass[] = [];
    expect(gate.filterInto(inside, out)).toBe(out);
    expect(out).toHaveLength(inside.length);
    gate.setOutside(true, inside);
    gate.filterInto(inside, out);
    expect(out.map((p) => p.name)).toEqual(['hull', 'resolve', 'post', 'debug']);
    expect(out.some((p) => /atmo|sky|cloud|water|terrain/.test(p.name))).toBe(false);
  });

  it('resets temporal history once per change of side, so no target crosses over', () => {
    const resets: string[] = [];
    const taa = {
      ...pass('resolve', PASS_ORDER.resolve),
      resetHistory: () => resets.push('resolve'),
    };
    const clouds = {
      ...pass('clouds', PASS_ORDER.clouds),
      resetHistory: () => resets.push('clouds'),
    };
    const broken = {
      ...pass('broken', PASS_ORDER.water),
      resetHistory: () => {
        throw new Error('lost');
      },
    };
    const list = [taa, clouds, broken] as RenderPass[];
    const gate = new HullFrameGate();
    expect(gate.setOutside(false, list)).toBe(false);
    expect(resets).toEqual([]);
    expect(gate.setOutside(true, list)).toBe(true);
    expect(resets).toEqual(['resolve', 'clouds']);
    expect(gate.setOutside(true, list)).toBe(false);
    expect(gate.setOutside(false, list)).toBe(true);
    expect(resets).toEqual(['resolve', 'clouds', 'resolve', 'clouds']);
    expect(gate.transitions).toBe(2);
  });
});

describe('hull camera and line-of-sight geometry', () => {
  it('builds an orthonormal basis with "up" pointing out from the ring', () => {
    const b = hullBasis(0, 0);
    expect(b.forward[0]).toBeCloseTo(1, 12);
    expect(b.up[2]).toBeCloseTo(-1, 12);
    expect(b.right[1]).toBeCloseTo(-1, 12);
    for (const [yaw, pitch] of [
      [0.3, -0.7],
      [-2.1, 0.4],
      [1.0, 1.5],
    ]) {
      const { forward: f, right: r, up: u } = hullBasis(yaw as number, pitch as number);
      const dot = (a: readonly number[], c: readonly number[]) =>
        (a[0] as number) * (c[0] as number) +
        (a[1] as number) * (c[1] as number) +
        (a[2] as number) * (c[2] as number);
      expect(dot(f, f)).toBeCloseTo(1, 12);
      expect(dot(r, r)).toBeCloseTo(1, 12);
      expect(dot(u, u)).toBeCloseTo(1, 12);
      expect(dot(f, r)).toBeCloseTo(0, 12);
      expect(dot(f, u)).toBeCloseTo(0, 12);
      expect(dot(r, u)).toBeCloseTo(0, 12);
    }
    // Looking at the hull (pitch -90 deg) faces the axis (+h).
    expect(hullBasis(0, -Math.PI / 2).forward[2]).toBeGreaterThan(0.99);
  });

  it('meets the deck straight above the boots at the clearance, on small and great rings', () => {
    for (const ring of [small, great]) {
      const scene = resolveHullScene(ring, eye(ring, 0, 1.7), 0);
      expect(scene).not.toBeNull();
      const hit = traceHullRay(scene as NonNullable<typeof scene>, [0, 0, 1]);
      expect(hit.kind).toBe('hull');
      expect(hit.t).toBeCloseTo(1.7, 6);
      const slant = traceHullRay(scene as NonNullable<typeof scene>, norm([1, 0, 1]));
      expect(slant.kind).toBe('hull');
      expect(slant.t).toBeCloseTo(1.7 * Math.SQRT2, 3);
      // Out at the stars there is nothing.
      expect(traceHullRay(scene as NonNullable<typeof scene>, [0, 0, -1]).kind).toBe('space');
    }
  });

  it('curves away on a small ring: a gaze just above level misses the deck', () => {
    const scene = resolveHullScene(small, eye(small, 0, 1.7), 0);
    if (!scene) throw new Error('scene');
    // The deck's horizon from 1.7 m is at sqrt(2 R c) along s; a gaze level along s misses it.
    expect(traceHullRay(scene, [1, 0, 0]).kind).not.toBe('hull');
    const dip = Math.sqrt((2 * 1.7) / scene.hullRadiusM) * 1.5;
    expect(traceHullRay(scene, norm([1, 0, dip])).kind).toBe('hull');
  });

  it('hides the star under the band and shows it just past the rim wall tops', () => {
    const halfW = (great.widthM as number) / 2;
    const under = resolveHullScene(great, eye(great, 0), 0);
    if (!under) throw new Error('scene');
    expect(under.hasStar).toBe(true);
    expect(hullStarVisibility(under)).toBe(0);
    expect(traceHullRay(under, under.starDir).kind).toBe('hull');
    const near = resolveHullScene(great, eye(great, halfW + 100), 0);
    if (!near) throw new Error('scene');
    expect(hullStarVisibility(near)).toBe(0);
    const past = resolveHullScene(great, eye(great, halfW + 200_000), 0);
    if (!past) throw new Error('scene');
    expect(hullStarVisibility(past)).toBeGreaterThan(0.99);
    expect(traceHullRay(past, past.starDir).kind).toBe('star');
  });

  it('sees the lit far side of the ring past the band edge, and the rim wall beside it', () => {
    const halfW = (small.widthM as number) / 2;
    // Far enough past the edge that the line to the far floor clears the rim wall top.
    const past = ((small.rimWallHeightM + 200) * 1.2 * halfW) / small.radiusM + 2000;
    const scene = resolveHullScene(small, eye(small, halfW + past), 0);
    if (!scene) throw new Error('scene');
    const R = scene.radiusM;
    // Toward the far floor's centre line, two radii away through the axis.
    const far = traceHullRay(scene, norm([0, -scene.eyeU / (2 * R), 1]));
    expect(far.kind).toBe('far-ring');
    expect(Math.abs(far.u)).toBeLessThan(halfW);
    expect(far.t).toBeGreaterThan(1.9 * R);
    const expectS = (scene.eyeAbsS / scene.circumferenceM + 0.5) % 1;
    expect(Math.abs(far.sNorm - expectS)).toBeLessThan(1e-3);
    // Back toward the band, slightly inward: the outer face of the rim wall.
    const wallEye = resolveHullScene(small, eye(small, halfW + 10), 0);
    if (!wallEye) throw new Error('scene');
    const wall = traceHullRay(wallEye, norm([0, -1, 0.3]));
    expect(wall.kind).toBe('rim-wall');
    expect(wall.u).toBe(halfW);
  });
});

describe('hull uniform block', () => {
  it('packs nothing when inside, and a finite block when outside', () => {
    const out = new Float32Array(HULL_UNIFORM_FLOATS).fill(7);
    expect(buildHullUniformsInto(great, null, 640, 360, 0, out)).toBe(false);
    expect(buildHullUniformsInto(great, { ...eye(great), active: false }, 640, 360, 0, out)).toBe(
      false,
    );
    expect(out.every((v) => v === 7)).toBe(true);
    expect(buildHullUniformsInto(great, eye(great), 640, 360, 0, out)).toBe(true);
    expect(out.every((v) => Number.isFinite(v))).toBe(true);
    expect(out[2]).toBeCloseTo(1.7, 4); // clearance
    expect(Math.abs((out[3] as number) / (great.radiusM + 120) - 1)).toBeLessThan(1e-6); // hull radius
    expect(out[4]).toBeCloseTo(1, 6); // forward +s
    expect(out[27]).toBe(0); // star hidden under the band
    expect(out[11]).toBeCloseTo(640 / 360, 6);
  });

  it('carries the far ring light from the one light function: day and night round a squares ring', () => {
    const out = new Float32Array(HULL_UNIFORM_FLOATS);
    expect(buildHullUniformsInto(great, eye(great), 640, 360, 12_345, out)).toBe(true);
    const strip = out.subarray(HULL_STRIP_VEC4 * 4, HULL_STRIP_VEC4 * 4 + HULL_LIGHT_STRIP_SAMPLES);
    expect(Math.min(...strip)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...strip)).toBeLessThanOrEqual(1);
    expect(Math.max(...strip) - Math.min(...strip)).toBeGreaterThan(0.3);
  });

  it('keeps the four nearest hatches, nearest first, relative to the eye', () => {
    const out = new Float32Array(HULL_UNIFORM_FLOATS);
    const base = eye(small, 50);
    const hatch = (s: number, u: number, radiusM = 3) => ({ pos: { ts0: 1000, s, u }, radiusM });
    const view: HullView = {
      ...base,
      hatches: [
        hatch(500, 50),
        hatch(40, 52),
        hatch(5000, 0),
        hatch(200, 60),
        hatch(-90, 50),
        hatch(12.5, 50, 0),
      ],
    };
    expect(buildHullUniformsInto(small, view, 320, 240, 0, out)).toBe(true);
    expect(out[36]).toBe(4);
    const ds = [0, 1, 2, 3].map((k) => out[(HULL_HATCH_VEC4 + k) * 4] as number);
    const du = [0, 1, 2, 3].map((k) => out[(HULL_HATCH_VEC4 + k) * 4 + 1] as number);
    expect(ds[0]).toBeCloseTo(27.5, 3);
    expect(du[0]).toBeCloseTo(2, 6);
    const d = ds.map((x, k) => Math.hypot(x, du[k] as number));
    for (let k = 1; k < 4; k++) expect(d[k] as number).toBeGreaterThanOrEqual(d[k - 1] as number);
  });

  it('builds the block well inside a frame (asserted at 10x the real budget)', async () => {
    const out = new Float32Array(HULL_UNIFORM_FLOATS);
    const view = eye(great);
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 50; i++) buildHullUniformsInto(great, view, 1920, 1080, i * 10, out);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perFrameMs = m.normalisedMs / 50;
    console.info(
      `[hull] buildHullUniformsInto: ${((m.ms / 50) * 1000).toFixed(1)} us raw, ${(perFrameMs * 1000).toFixed(1)} us norm per frame`,
    );
    // Real target < 0.2 ms per frame; 10x ceiling for shared CI machines.
    expect(perFrameMs).toBeLessThan(2);
  });
});

function mockDevice() {
  const writes: number[] = [];
  const texWrites: number[] = [];
  const textures: Array<{ label: string; width: number; height: number }> = [];
  const destroyed: string[] = [];
  const device = {
    features: new Set<string>(),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createShaderModule: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async (d: { label?: string }) => ({ label: d.label })),
    createBuffer: vi.fn((d: { label?: string }) => ({
      label: d.label,
      destroy: () => destroyed.push(d.label ?? ''),
    })),
    createTexture: vi.fn((d: { label?: string; size?: { width?: number; height?: number } }) => {
      const label = d.label ?? '';
      textures.push({
        label,
        width: d.size?.width ?? 0,
        height: d.size?.height ?? 0,
      });
      return {
        label,
        createView: () => ({ label }),
        destroy: () => destroyed.push(label),
      };
    }),
    createBindGroup: vi.fn(() => ({})),
    queue: {
      writeBuffer: vi.fn((_b: unknown, _o: number, _d: ArrayBuffer, _off: number, size: number) => {
        writes.push(size);
      }),
      writeTexture: vi.fn(
        (
          _dst: unknown,
          _src: ArrayBufferView,
          layout: { bytesPerRow: number; rowsPerImage?: number },
          size: { width: number; height: number },
        ) => {
          texWrites.push(layout.bytesPerRow * (layout.rowsPerImage ?? size.height));
        },
      ),
    },
  };
  return { device: device as unknown as GPUDevice, writes, texWrites, textures, destroyed };
}

function frame(
  ring: RingSpec,
  opts: { shared?: boolean; hasDepth?: boolean; passes?: RenderPass[] } = {},
) {
  const rp = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const encoder = { beginRenderPass: vi.fn(() => rp) };
  const ctx = {
    encoder,
    colorView: {},
    depthView: {},
    frameUniforms: {},
    ring,
    timeS: 100,
    width: 640,
    height: 360,
    view: { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.15 },
    passes: opts.passes ?? [],
    ...(opts.shared ? { sharedColorPass: { encoder: rp, hasDepth: Boolean(opts.hasDepth) } } : {}),
  } as unknown as HifiFrameContext;
  return { ctx, rp, encoder };
}

describe('HullPass', () => {
  it('draws nothing and uploads nothing while the player is inside', async () => {
    const { device, writes } = mockDevice();
    const pass = createHullPass() as HullPass;
    await pass.init(device, small);
    const { ctx, rp, encoder } = frame(small);
    pass.encode(ctx);
    expect(rp.draw).not.toHaveBeenCalled();
    expect(encoder.beginRenderPass).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
    expect(pass.stats.lastActive).toBe(false);
  });

  it('draws one fullscreen triangle outside, and re-uploads only when the view changes', async () => {
    const { device, writes } = mockDevice();
    const pass = createHullPass() as HullPass;
    await pass.init(device, small);
    const view = { ...eye(small) };
    pass.setHullView(view);
    const f1 = frame(small);
    pass.encode(f1.ctx);
    expect(f1.rp.draw).toHaveBeenCalledWith(3);
    expect(f1.rp.end).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
    const f2 = frame(small);
    pass.encode(f2.ctx);
    expect(writes).toHaveLength(1); // identical frame: nothing to upload
    pass.setHullView({ ...view, yaw: 0.4 });
    pass.encode(frame(small).ctx);
    expect(writes).toHaveLength(2);
  });

  it('going in and back out leaves nothing stale: history reset, first frame out re-uploads', async () => {
    const { device, writes } = mockDevice();
    const pass = createHullPass() as HullPass;
    await pass.init(device, small);
    const resets: string[] = [];
    const taa = {
      name: 'resolve',
      order: PASS_ORDER.resolve,
      resetHistory: () => resets.push('taa'),
    } as unknown as RenderPass;
    const view = eye(small);
    pass.setHullView(view);
    pass.encode(frame(small, { passes: [taa] }).ctx);
    expect(resets).toEqual(['taa']);
    expect(pass.gate.outside).toBe(true);
    // Back inside: no draw, no upload, history reset once more.
    pass.setHullView(null);
    const inside = frame(small, { passes: [taa] });
    pass.encode(inside.ctx);
    expect(inside.rp.draw).not.toHaveBeenCalled();
    expect(resets).toEqual(['taa', 'taa']);
    const uploadsBefore = writes.length;
    // Out again with the very same view: uploaded afresh, never trusted from the last visit.
    pass.setHullView(view);
    pass.encode(frame(small, { passes: [taa] }).ctx);
    expect(writes.length).toBe(uploadsBefore + 1);
    expect(pass.stats.transitions).toBe(3);
    expect(resets).toHaveLength(3);
  });

  it('coalesces into the shared colour pass, with the depth-attached pipeline when needed', async () => {
    const { device } = mockDevice();
    const pass = createHullPass() as HullPass;
    await pass.init(device, small);
    pass.setHullView(eye(small));
    const a = frame(small, { shared: true, hasDepth: false });
    pass.encode(a.ctx);
    expect(a.encoder.beginRenderPass).not.toHaveBeenCalled();
    expect(a.rp.end).not.toHaveBeenCalled();
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(a.rp.setPipeline).toHaveBeenCalledWith({ label: 'hull' });
    const b = frame(small, { shared: true, hasDepth: true });
    pass.encode(b.ctx);
    expect(b.rp.setPipeline).toHaveBeenCalledWith({ label: 'hull (depth attached)' });
  });

  it('frees its resources on destroy and ignores frames afterwards', async () => {
    const { device, destroyed } = mockDevice();
    const pass = createHullPass() as HullPass;
    await pass.init(device, small);
    pass.setHullView(eye(small));
    pass.destroy();
    expect(destroyed).toEqual(['hull-uniforms', 'hull-patch-fallback']);
    const f = frame(small);
    pass.encode(f.ctx);
    expect(f.rp.draw).not.toHaveBeenCalled();
  });

  it('drops a stale init when destroyed mid-compile', async () => {
    const { device, destroyed } = mockDevice();
    const pass = createHullPass() as HullPass;
    const pending = pass.init(device, small);
    pass.destroy();
    await pending;
    pass.setHullView(eye(small));
    const f = frame(small);
    pass.encode(f.ctx);
    expect(f.rp.draw).not.toHaveBeenCalled();
    expect(destroyed).toEqual([]);
  });

  it('validates and packs near-field HullSurfacePatch grids cleanly and wraps patch delta across the ring seam (#5175)', () => {
    const size = 8;
    const n = size * size;
    const reliefM = new Float32Array(n);
    const materialId = new Uint8Array(n);
    const emissive = new Float32Array(n);
    const roughness = new Float32Array(n);
    reliefM[0] = -8;
    reliefM[1] = 0;
    reliefM[2] = 16;
    reliefM[3] = Number.NaN;
    materialId[0] = HULL_MATERIAL_IDS.scar;
    materialId[1] = HULL_MATERIAL_IDS.radiator;
    materialId[2] = HULL_MATERIAL_IDS['spill-pipe'];
    materialId[3] = 250; // out of range -> clamped to plate (0)
    emissive[1] = 0.75;
    roughness[2] = 0.25;

    const patch: HullSurfacePatch = {
      center: { ts0: 0, s: 12, u: -40 },
      spanM: 128,
      size,
      reliefM,
      materialId,
      emissive,
      roughness,
      revision: 1,
    };
    expect(isValidHullSurfacePatch(patch)).toBe(true);
    expect(isValidHullSurfacePatch({ ...patch, size: 2 })).toBe(false);
    expect(isValidHullSurfacePatch({ ...patch, spanM: 0 })).toBe(false);
    expect(isValidHullSurfacePatch({ ...patch, reliefM: new Float32Array(4) })).toBe(false);

    const rgba = new Uint8Array(n * 4);
    expect(packHullPatchTexelsInto(patch, rgba)).toBe(true);
    expect(rgba[0]).toBe(encodeHullPatchRelief(-8));
    expect(decodeHullPatchRelief(rgba[0] as number)).toBeCloseTo(-8, 4);
    expect(rgba[1]).toBe(HULL_MATERIAL_IDS.scar);
    expect(rgba[4]).toBe(encodeHullPatchRelief(0));
    expect(decodeHullPatchRelief(rgba[4] as number)).toBeCloseTo(0, 1);
    expect(rgba[5]).toBe(HULL_MATERIAL_IDS.radiator);
    expect(rgba[6]).toBe(Math.round(0.75 * 255));
    expect(rgba[8]).toBe(encodeHullPatchRelief(16));
    expect(rgba[9]).toBe(HULL_MATERIAL_IDS['spill-pipe']);
    expect(rgba[11]).toBe(Math.round(0.25 * 255));
    expect(rgba[13]).toBe(0); // out-of-range material clamped to plate

    // Uniform transform wraps cleanly across s = 0 seam on great ring.
    const out = new Float32Array(HULL_UNIFORM_FLOATS);
    const circ = great.circumferenceM;
    const eyeNearSeam: HullView = {
      ...eye(great),
      pos: { ts0: 0, s: circ - 20, u: 10, h: -120 - 1.7 },
    };
    expect(buildHullUniformsInto(great, eyeNearSeam, 640, 360, 0, out, patch)).toBe(true);
    const pBase = HULL_PATCH_VEC4 * 4;
    expect(out[187]).toBe(size);
    expect(out[pBase]).toBeCloseTo(32, 3); // (12 - (circ - 20)) wrapped = +32 m
    expect(out[pBase + 1]).toBeCloseTo(-50, 3); // -40 - 10 = -50 m
    expect(out[pBase + 2]).toBeCloseTo(1 / 128, 6);
    expect(out[pBase + 3]).toBeCloseTo(128 / size, 6);

    // Without a patch, patch lanes stay 0.
    expect(buildHullUniformsInto(great, eyeNearSeam, 640, 360, 0, out, null)).toBe(true);
    expect(out[187]).toBe(0);
    expect(out[pBase + 2]).toBe(0);
  });

  it('uploads HullSurfacePatch lazily outside, reuses same-size textures on revision bumps, and frees on clear/destroy (#5175)', async () => {
    const { device, texWrites, textures, destroyed } = mockDevice();
    const pass = createHullPass() as HullPass;
    await pass.init(device, small);

    const makePatch = (size: number, revision: number): HullSurfacePatch => ({
      center: { ts0: 40, s: 10, u: 0 },
      spanM: 256,
      size,
      reliefM: new Float32Array(size * size),
      materialId: new Uint8Array(size * size),
      revision,
    });

    const p16 = makePatch(16, 1);
    pass.setHullPatch(p16);
    // Inside: zero patch texture allocation or upload.
    pass.encode(frame(small).ctx);
    expect(texWrites).toHaveLength(0);
    expect(textures).toHaveLength(1); // only 1x1 fallback

    // Outside: allocates 16x16 texture and uploads once.
    pass.setHullView(eye(small));
    pass.encode(frame(small).ctx);
    expect(pass.stats.lastPatchActive).toBe(true);
    expect(pass.stats.lastPatchUploadedBytes).toBe(16 * 16 * 4);
    expect(texWrites).toEqual([16 * 16 * 4]);
    expect(textures).toHaveLength(2);

    // Identical revision on next frame: zero re-uploads.
    pass.setHullPatch(p16);
    pass.encode(frame(small).ctx);
    expect(pass.stats.lastPatchActive).toBe(true);
    expect(pass.stats.lastPatchUploadedBytes).toBe(0);
    expect(texWrites).toHaveLength(1);

    // Same-size new revision: reuses the existing 16x16 texture (no new createTexture).
    pass.setHullPatch(makePatch(16, 2));
    pass.encode(frame(small).ctx);
    expect(textures).toHaveLength(2);
    expect(texWrites).toHaveLength(2);

    // Different size: destroys old 16x16 texture and allocates 32x32.
    pass.setHullPatch(makePatch(32, 3));
    pass.encode(frame(small).ctx);
    expect(destroyed).toContain('hull-patch');
    expect(textures).toHaveLength(3);
    expect(texWrites[2]).toBe(32 * 32 * 4);

    // Clearing patch frees the 32x32 texture immediately and turns off patch sampling.
    const destroyedBeforeClear = destroyed.length;
    pass.setHullPatch(null);
    expect(destroyed.length).toBe(destroyedBeforeClear + 1);
    pass.encode(frame(small).ctx);
    expect(pass.stats.lastPatchActive).toBe(false);
    expect(pass.stats.lastPatchUploadedBytes).toBe(0);

    pass.destroy();
    expect(destroyed).toContain('hull-uniforms');
    expect(destroyed).toContain('hull-patch-fallback');
  });
});

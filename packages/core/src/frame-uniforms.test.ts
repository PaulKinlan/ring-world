import { describe, expect, it } from 'vitest';
import {
  ART_DIAL,
  ART_DIAL_DEFAULTS,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  LIGHT_BLOCK_FLOATS,
  writeFrameUniforms,
} from './frame-uniforms.ts';

/** Size and alignment of the WGSL types used in the struct (WGSL spec, uniform address space). */
function layoutOf(type: string): { size: number; align: number } {
  if (type === 'mat4x4<f32>') return { size: 64, align: 16 };
  if (type === 'vec4<f32>') return { size: 16, align: 16 };
  const arr = /^array<vec4<f32>,\s*(\d+)>$/.exec(type);
  if (arr) return { size: 16 * Number(arr[1]), align: 16 };
  throw new Error(`unknown type ${type}`);
}

describe('frame uniforms', () => {
  it('offsets match the WGSL struct layout rules', () => {
    const fields = [...FRAME_UNIFORMS_WGSL.matchAll(/^\s*(\w+):\s*(.+?),\s*(?:\/\/.*)?$/gm)].map(
      (m) => ({
        name: m[1] as string,
        type: (m[2] as string).trim(),
      }),
    );
    let offset = 0;
    for (const f of fields) {
      const { size, align } = layoutOf(f.type);
      offset = Math.ceil(offset / align) * align;
      expect(FRAME_UNIFORM_OFFSETS[f.name as keyof typeof FRAME_UNIFORM_OFFSETS] * 4, f.name).toBe(
        offset,
      );
      offset += size;
    }
    expect(fields).toHaveLength(Object.keys(FRAME_UNIFORM_OFFSETS).length);
    expect(Math.ceil(offset / 16) * 16).toBe(FRAME_UNIFORMS_BYTES);
  });

  it('writes every field to its offset', () => {
    const out = new Float32Array(FRAME_UNIFORM_FLOATS);
    const id = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
    writeFrameUniforms(
      {
        viewProj: id,
        invViewProj: id,
        originToCamera: [1, 2, 3, 4],
        ring: [5, 6, 7, 8],
        cameraRing: [9, 10, 11, 12],
        sunDir: [0, 0, 1, 1],
        sunColor: [1, 1, 1, 0.005],
        light: Array.from({ length: LIGHT_BLOCK_FLOATS }, (_, i) => 100 + i),
        viewport: [1920, 1080, 1 / 1920, 1 / 1080],
        time: [1, 0.5, 3, 1],
      },
      out,
    );
    expect(out[FRAME_UNIFORM_OFFSETS.ring]).toBe(5);
    expect(out[FRAME_UNIFORM_OFFSETS.light + 15]).toBe(115);
    expect(out[FRAME_UNIFORM_OFFSETS.time + 3]).toBe(1);
  });

  it('keeps every M1 field where M1 shaders expect it', () => {
    // These offsets are compiled into shaders already on main: additions go after `time`.
    expect(FRAME_UNIFORM_OFFSETS).toMatchObject({
      viewProj: 0,
      invViewProj: 16,
      originToCamera: 32,
      ring: 36,
      cameraRing: 40,
      sunDir: 44,
      sunColor: 48,
      light: 52,
      viewport: 68,
      time: 72,
    });
    const m1End = FRAME_UNIFORM_OFFSETS.time + 4;
    for (const name of [
      'prevViewProj',
      'cloudShadow',
      'jitter',
      'internalSize',
      'outputSize',
      'exposure',
      'wind',
      'artDials',
    ] as const) {
      expect(FRAME_UNIFORM_OFFSETS[name], name).toBeGreaterThanOrEqual(m1End);
    }
    expect(FRAME_UNIFORMS_BYTES % 16).toBe(0);
  });

  it('fills the M1.5 fields with neutral values when a writer leaves them out', () => {
    const O = FRAME_UNIFORM_OFFSETS;
    const out = new Float32Array(FRAME_UNIFORM_FLOATS).fill(-7);
    const viewProj = Array.from({ length: 16 }, (_, i) => i + 1);
    writeFrameUniforms(
      {
        viewProj,
        invViewProj: viewProj,
        originToCamera: [0, 0, 0, 0],
        ring: [0, 0, 0, 0],
        cameraRing: [0, 0, 0, 0],
        sunDir: [0, 0, 1, 1],
        sunColor: [1, 1, 1, 0],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [1280, 720, 1 / 1280, 1 / 720],
        time: [0, 0, 0, 2],
      },
      out,
    );
    const at = (o: number, n: number) => Array.from(out.subarray(o, o + n));
    expect(at(O.prevViewProj, 16)).toEqual(viewProj);
    expect(at(O.cloudShadow, 16)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(at(O.jitter, 4)).toEqual([0, 0, 0, 0]);
    expect(at(O.internalSize, 4)).toEqual(at(O.viewport, 4));
    expect(at(O.outputSize, 4)).toEqual(at(O.viewport, 4));
    expect(at(O.exposure, 4)).toEqual([2, 2, 0, 0]);
    expect(at(O.wind, 4)).toEqual([0, 0, 0, 0]);
    expect(at(O.artDials, 4)).toEqual([...ART_DIAL_DEFAULTS]);
    // Nothing of the buffer is left unwritten.
    expect(Array.from(out)).not.toContain(-7);
  });

  it('takes the jitter out of viewProj when prevViewProj is left out', () => {
    // A writer that jitters but gives no previous matrix means "nothing moved". The
    // previous matrix carries no jitter, so a still point must come out with no motion.
    const O = FRAME_UNIFORM_OFFSETS;
    const out = new Float32Array(FRAME_UNIFORM_FLOATS);
    // Column-major, with a perspective row so that clip.w varies with the point.
    const plain = [1.5, 0, 0, 0, 0, 2.5, 0, 0, 0.25, -0.5, 0, 1, 3, -2, 0.0625, 4];
    const jx = 0.25;
    const jy = -0.125;
    const jittered = plain.slice();
    for (let c = 0; c < 16; c += 4) {
      const w = plain[c + 3] as number;
      jittered[c] = (plain[c] as number) + jx * w;
      jittered[c + 1] = (plain[c + 1] as number) + jy * w;
    }
    writeFrameUniforms(
      {
        viewProj: jittered,
        invViewProj: jittered,
        originToCamera: [0, 0, 0, 0],
        ring: [0, 0, 0, 0],
        cameraRing: [0, 0, 0, 0],
        sunDir: [0, 0, 1, 1],
        sunColor: [1, 1, 1, 0],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [1280, 720, 1 / 1280, 1 / 720],
        time: [0, 0, 0, 1],
        jitter: [jx, jy, 0, 0],
      },
      out,
    );
    // Every value here is exact in float32, so the matrices compare exactly.
    expect(Array.from(out.subarray(O.viewProj, O.viewProj + 16))).toEqual(jittered);
    expect(Array.from(out.subarray(O.prevViewProj, O.prevViewProj + 16))).toEqual(plain);

    // The same thing as a shader sees it: project a point both ways, remove this frame's
    // jitter from the current position, and the two agree.
    const project = (at: number, p: readonly [number, number, number]) => {
      const row = (r: number) =>
        (out[at + r] as number) * p[0] +
        (out[at + 4 + r] as number) * p[1] +
        (out[at + 8 + r] as number) * p[2] +
        (out[at + 12 + r] as number);
      const w = row(3);
      return [row(0) / w, row(1) / w] as const;
    };
    const point = [2, -3, 5] as const;
    const now = project(O.viewProj, point);
    const before = project(O.prevViewProj, point);
    expect(now[0] - (out[O.jitter] as number)).toBeCloseTo(before[0], 6);
    expect(now[1] - (out[O.jitter + 1] as number)).toBeCloseTo(before[1], 6);
    expect(now[0]).not.toBeCloseTo(before[0], 3);
  });

  it('writes the M1.5 fields when they are given', () => {
    const O = FRAME_UNIFORM_OFFSETS;
    const out = new Float32Array(FRAME_UNIFORM_FLOATS);
    const id = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
    const prev = Array.from({ length: 16 }, (_, i) => 200 + i);
    const cloud = Array.from({ length: 16 }, (_, i) => 300 + i);
    writeFrameUniforms(
      {
        viewProj: id,
        invViewProj: id,
        originToCamera: [0, 0, 0, 0],
        ring: [0, 0, 0, 0],
        cameraRing: [0, 0, 0, 0],
        sunDir: [0, 0, 1, 1],
        sunColor: [1, 1, 1, 0],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [1280, 720, 1 / 1280, 1 / 720],
        time: [0, 0, 0, 1],
        prevViewProj: prev,
        cloudShadow: cloud,
        jitter: [0.25, -0.25, -0.125, 0.5],
        internalSize: [1280, 720, 1 / 1280, 1 / 720],
        outputSize: [1920, 1080, 1 / 1920, 1 / 1080],
        exposure: [1.5, 1.25, -1, 0],
        wind: [3, -4, 0.5, 12],
        artDials: [0.5, 2, 0, 0.25],
      },
      out,
    );
    const at = (o: number, n: number) => Array.from(out.subarray(o, o + n));
    expect(at(O.prevViewProj, 16)).toEqual(prev);
    expect(at(O.cloudShadow, 16)).toEqual(cloud);
    expect(at(O.jitter, 4)).toEqual([0.25, -0.25, -0.125, 0.5]);
    expect(out[O.outputSize]).toBe(1920);
    expect(at(O.exposure, 4)).toEqual([1.5, 1.25, -1, 0]);
    expect(at(O.wind, 4)).toEqual([3, -4, 0.5, 12]);
    expect(out[O.artDials + ART_DIAL.hazeScale]).toBe(0.5);
    expect(out[O.artDials + ART_DIAL.archBrightness]).toBe(2);
    expect(out[O.artDials + ART_DIAL.bloom]).toBe(0);
    expect(out[O.artDials + ART_DIAL.grain]).toBe(0.25);
  });
});

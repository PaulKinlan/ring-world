import { describe, expect, it } from 'vitest';
import {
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
});

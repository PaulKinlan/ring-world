import { describe, expect, it } from 'vitest';
import { ContactShadowPass } from './contact.ts';
import contactBodyWgsl from './contact.wgsl?raw';
import { ShadowResources } from './resources.ts';

const g = globalThis as unknown as {
  GPUBufferUsage?: Record<string, number>;
  GPUTextureUsage?: Record<string, number>;
  GPUShaderStage?: Record<string, number>;
};
if (!g.GPUBufferUsage) {
  g.GPUBufferUsage = { COPY_SRC: 0x04, COPY_DST: 0x08, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80 };
}
if (!g.GPUTextureUsage) {
  g.GPUTextureUsage = {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  };
}
if (!g.GPUShaderStage) {
  g.GPUShaderStage = { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 };
}

function createMockDevice() {
  return {
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer() {},
      writeTexture() {},
    },
    createTexture(desc: { size: { width: number; height: number } }) {
      return {
        width: desc.size.width,
        height: desc.size.height,
        createView() {
          return {} as GPUTextureView;
        },
        destroy() {},
      } as unknown as GPUTexture;
    },
    createBuffer() {
      return { destroy() {} } as unknown as GPUBuffer;
    },
    createSampler() {
      return {} as GPUSampler;
    },
    createBindGroupLayout() {
      return {} as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as GPUPipelineLayout;
    },
    createShaderModule() {
      return {} as GPUShaderModule;
    },
    createComputePipeline() {
      return {} as GPUComputePipeline;
    },
    createBindGroup() {
      return {} as GPUBindGroup;
    },
  } as unknown as GPUDevice;
}

describe('Shadow producers contracts & ContactShadowPass dispatch (#736)', () => {
  it('dispatches workgroups matching @compute @workgroup_size(16, 16) in contact.wgsl', () => {
    const wgMatch = /@compute\s+@workgroup_size\((\d+),\s*(\d+)\)/.exec(contactBodyWgsl);
    expect(wgMatch).not.toBeNull();
    const wgX = Number(wgMatch?.[1] ?? 0);
    const wgY = Number(wgMatch?.[2] ?? 0);
    expect([wgX, wgY]).toEqual([16, 16]);
    expect(wgX * wgY).toBeLessThanOrEqual(256);

    const device = createMockDevice();
    const resources = ShadowResources.acquire(device);
    const contact = new ContactShadowPass(device);
    const dispatches: Array<[number, number]> = [];
    const enc = {
      beginComputePass() {
        return {
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups(x: number, y = 1) {
            dispatches.push([x, y]);
          },
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;
    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;

    try {
      const sizes: Array<[number, number]> = [
        [1, 1],
        [15, 17],
        [16, 16],
        [17, 17],
        [1920, 1080],
        [2560, 1440],
      ];
      for (const [w, h] of sizes) {
        contact.encode(enc, resources, frameBuf, depthView, w, h, 'high');
      }
      expect(dispatches).toEqual(sizes.map(([w, h]) => [Math.ceil(w / wgX), Math.ceil(h / wgY)]));
    } finally {
      contact.destroy();
      resources.release();
    }
  });

  it('pins homogeneous UV scale/bias (s0/sd) and dist2 guard in contact.wgsl', () => {
    expect(contactBodyWgsl).toContain('let dist2 = dot(pos, pos);');
    expect(contactBodyWgsl).toContain('if (dist2 >= CONTACT_FADE_END_M * CONTACT_FADE_END_M)');
    expect(contactBodyWgsl).toContain('let s0 = vec4<f32>(');
    expect(contactBodyWgsl).toContain('let sd = vec4<f32>(');
    expect(contactBodyWgsl).toContain('let clip = s0 + sd * tFrac;');
    expect(contactBodyWgsl).toContain('let suv = clip.xy * invW;');

    // Algebraic check: screen-space homogeneous s0 + sd * t agrees with clip.xy / w * (0.5, -0.5) + 0.5.
    let seed = 91;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 4294967296) * 2 - 1;
    };
    let maxErr = 0;
    for (let k = 0; k < 2000; k++) {
      const c0x = rnd() * 5;
      const c0y = rnd() * 5;
      const c0z = rnd();
      const c0w = 0.5 + Math.abs(rnd()) * 10;
      const cdx = rnd() * 2;
      const cdy = rnd() * 2;
      const cdz = rnd() * 0.2;
      const cdw = rnd() * 0.4;
      const t = (k % 12) / 12 + 0.02;

      // Baseline clip -> suv
      const cx = Math.fround(c0x + cdx * t);
      const cy = Math.fround(c0y + cdy * t);
      const cw = Math.fround(c0w + cdw * t);
      const uRef = Math.fround(Math.fround(cx / cw) * 0.5 + 0.5);
      const vRef = Math.fround(Math.fround(cy / cw) * -0.5 + 0.5);

      // Folded s0/sd -> suv
      const s0x = Math.fround(Math.fround(c0x * 0.5) + Math.fround(0.5 * c0w));
      const s0y = Math.fround(Math.fround(c0y * -0.5) + Math.fround(0.5 * c0w));
      const sdx = Math.fround(Math.fround(cdx * 0.5) + Math.fround(0.5 * cdw));
      const sdy = Math.fround(Math.fround(cdy * -0.5) + Math.fround(0.5 * cdw));
      const sx = Math.fround(s0x + sdx * t);
      const sy = Math.fround(s0y + sdy * t);
      const invW = Math.fround(1 / cw);
      const uOpt = Math.fround(sx * invW);
      const vOpt = Math.fround(sy * invW);
      void c0z;
      void cdz;
      maxErr = Math.max(maxErr, Math.abs(uRef - uOpt), Math.abs(vRef - vOpt));
    }
    expect(maxErr).toBeLessThan(1e-5);
  });
});

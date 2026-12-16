import { expect, it } from 'vitest';
import shader from './fauna.wgsl?raw';

// Probe production vertex math without rasterization error, in body lengths.
it('plants diagonal feet through stance and closes the cycle across simulated phase wrap', async (t) => {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return t.skip();
  const device = await adapter.requestDevice();
  try {
    const steps = 120;
    const count = steps + 1;
    const size = count * 16;
    const output = device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const read = device.createBuffer({
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const functions = shader.slice(
      shader.indexOf('fn groundMotion('),
      shader.indexOf('fn animateLocalPos('),
    );
    for (const [plan, cycles, length] of [
      [0, 24, 2],
      [3, 48, 0.5],
    ] as const) {
      const stride = ((Math.max(0.8, length * 1.2) / (length * 0.45)) * Math.PI * 2) / cycles;
      const module = device.createShaderModule({
        code: `
        ${functions}
        @group(0) @binding(0) var<storage,read_write> poses: array<vec4f>;
        @compute @workgroup_size(1) fn probe(@builtin(global_invocation_id) id: vec3u) {
          let t = f32(id.x) / ${steps}.0;
          let phase = select((${cycles - 1}.0+t)*6.283185307/${cycles}.0, 0.0, t==1.0);
          let a = groundMotion(vec3f(0), 1, ${plan}, phase, 1.0, ${length}, 1.0, 910.0);
          let b = groundMotion(vec3f(0), 2, ${plan}, phase, 1.0, ${length}, 1.0, 0.0);
          let frozen = groundMotion(vec3f(0), 1, ${plan}, phase, 1.0, ${length}, 0.0, 0.0);
          let idle = groundMotion(vec3f(0), 1, ${plan}, phase, 0.0, ${length}, 1.0, 0.0);
          poses[id.x] = vec4f(a.x+t*${stride},a.z,b.z,length(frozen)+length(idle));
        }`,
      });
      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module },
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: output } }],
        }),
      );
      pass.dispatchWorkgroups(count);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, read, 0, size);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const poses = new Float32Array(read.getMappedRange());
      for (let i = 0; i <= steps; i++) {
        const x = poses[i * 4] as number;
        const z = poses[i * 4 + 1] as number;
        const other = poses[i * 4 + 2] as number;
        const still = poses[i * 4 + 3] as number;
        if (i <= steps * 0.56) {
          expect(x).toBeCloseTo(poses[0] as number, 4);
          expect(z).toBeCloseTo(0, 6);
        }
        expect(Math.min(z, other)).toBeCloseTo(0, 6);
        expect(still).toBe(0);
      }
      expect(poses[90 * 4 + 1]).toBeGreaterThan(0.03);
      expect((poses[steps * 4] as number) - stride).toBeCloseTo(poses[0] as number, 4);
      read.unmap();
    }
  } finally {
    device.destroy();
  }
});

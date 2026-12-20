import {
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  PROTOCOL_VERSION,
  type RenderToMain,
  type WorkerScope,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { WebGl2RenderReadyMessage } from './context/contract-mirror.ts';
import { compileProgram } from './context/program.ts';
import type { WebGl2Pass, WebGl2PassContext } from './frame/pass.ts';
import { FRAME_UNIFORMS_GLSL, FRAME_UNIFORMS_GLSL_FIELDS } from './frame/uniforms-glsl.ts';
import { startWebGl2RenderWorker } from './worker.ts';

const TEST_VERT = `#version 300 es
precision highp float;
${FRAME_UNIFORMS_GLSL}
out vec4 vColor;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
  // Reference FrameUniforms fields so the GLSL compiler keeps the full std140 block active.
  float check =
    viewProj[0][0] + invViewProj[0][0] + originToCamera.w + ring.x + cameraRing.x +
    sunDir.z + sunColor.r + light[0].x + light[3].w + viewport.x + time.w +
    prevViewProj[0][0] + cloudShadow[0][0] + jitter.x + internalSize.x + outputSize.x +
    exposure.x + wind.x + artDials.x + season.x + seasonExtra.z;
  vColor = vec4(0.2, 0.75, 0.4 + 0.0 * check, 1.0);
}
`;

const TEST_FRAG = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 fragColor;
void main() {
  fragColor = vColor;
}
`;

describe('WebGL2 OffscreenCanvas browser integration', () => {
  it('verifies GLSL ES 3.00 FrameUniforms std140 byte offsets, renders a frame with zero GL errors, and tears down cleanly', async () => {
    const offscreen = new OffscreenCanvas(64, 64);
    const posted: (RenderToMain | WebGl2RenderReadyMessage)[] = [];
    const listeners = new Set<(ev: MessageEvent) => void>();

    const scope: WorkerScope & {
      removeEventListener: WorkerScope['addEventListener'];
      cancelAnimationFrame: (id: number) => void;
    } = {
      crossOriginIsolated: false,
      postMessage(msg) {
        posted.push(msg as RenderToMain);
      },
      addEventListener(type: string, fn: (ev: never) => void) {
        if (type === 'message') listeners.add(fn as (ev: MessageEvent) => void);
      },
      removeEventListener(type: string, fn: (ev: never) => void) {
        if (type === 'message') listeners.delete(fn as (ev: MessageEvent) => void);
      },
      requestAnimationFrame(cb) {
        return window.requestAnimationFrame(cb);
      },
      cancelAnimationFrame(id) {
        window.cancelAnimationFrame(id);
      },
    };

    let program: WebGLProgram | null = null;
    let vao: WebGLVertexArrayObject | null = null;
    let verifiedBlockSize = -1;
    const verifiedOffsets: Record<string, number> = {};

    const probePass: WebGl2Pass = {
      name: 'probe',
      order: 0,
      init(ctx: WebGl2PassContext) {
        const gl = ctx.gl;
        program = compileProgram(gl, TEST_VERT, TEST_FRAG);
        expect(ctx.context.bindFrameUniformsBlock(program)).toBe(true);
        const blockIdx = gl.getUniformBlockIndex(program, 'FrameUniforms');
        verifiedBlockSize = gl.getActiveUniformBlockParameter(
          program,
          blockIdx,
          gl.UNIFORM_BLOCK_DATA_SIZE,
        ) as number;
        const names = FRAME_UNIFORMS_GLSL_FIELDS.map((f) =>
          f.name === 'light' ? 'light[0]' : f.name,
        );
        const indices = gl.getUniformIndices(program, names) ?? [];
        const offsets = gl.getActiveUniforms(program, indices, gl.UNIFORM_OFFSET) as number[];
        for (let i = 0; i < FRAME_UNIFORMS_GLSL_FIELDS.length; i++) {
          const field = FRAME_UNIFORMS_GLSL_FIELDS[i];
          if (field) verifiedOffsets[field.name] = offsets[i] ?? -1;
        }
        vao = gl.createVertexArray();
      },
      resize() {},
      setRing() {},
      draw(frame) {
        if (!program || !vao) return;
        const gl = frame.gl;
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        frame.context.recordDrawCall(1);
        gl.bindVertexArray(null);
      },
      onContextLost() {
        program = null;
        vao = null;
      },
      onContextRestored(ctx) {
        this.init(ctx);
      },
      destroy() {
        const gl = worker.renderer?.context.gl;
        if (gl && !gl.isContextLost()) {
          if (vao) gl.deleteVertexArray(vao);
          if (program) gl.deleteProgram(program);
        }
        vao = null;
        program = null;
      },
    };

    const worker = startWebGl2RenderWorker(scope, {
      fallbackReason: 'forced',
      createPasses: () => [probePass],
    });

    const obsChannel = new MessageChannel();
    const snapChannel = new MessageChannel();
    const send = (data: unknown) => {
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    };

    send({
      v: PROTOCOL_VERSION,
      type: 'init',
      canvas: offscreen,
      quality: 'low',
      flags: ['webgl2-fallback'],
      dpr: 1,
      snapshots: { input: null, view: null },
      worldgen: [],
      snapshotPort: snapChannel.port1,
      obs: obsChannel.port1,
    });

    const ready = posted.find((m) => m.type === 'ready') as WebGl2RenderReadyMessage | undefined;
    expect(ready).toBeDefined();
    expect(ready?.backend).toBe('webgl2');
    expect(ready?.fallbackReason).toBe('forced');

    // Exact hardware/driver GLSL ES 3.00 std140 parity with @arcward/core FrameUniforms.
    expect(verifiedBlockSize).toBe(FRAME_UNIFORMS_BYTES);
    for (const field of FRAME_UNIFORMS_GLSL_FIELDS) {
      expect(verifiedOffsets[field.name], `std140 offset of ${field.name}`).toBe(
        FRAME_UNIFORM_OFFSETS[field.name] * 4,
      );
    }

    // Wait for at least one frame to complete.
    const deadline = Date.now() + 3000;
    while (!posted.some((m) => m.type === 'firstFrame') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(posted.some((m) => m.type === 'firstFrame')).toBe(true);

    // One-shot readback confirms non-blank rendered pixel and zero GL errors.
    const renderer = worker.renderer;
    expect(renderer).toBeTruthy();
    if (!renderer) throw new Error('expected active WebGl2Renderer');
    const gl = renderer.context.gl;
    const capture = renderer.captureOneShot();
    expect(capture.width).toBe(64);
    expect(capture.height).toBe(64);
    expect(capture.rgba[0]).toBeGreaterThan(30);
    expect(capture.rgba[1]).toBeGreaterThan(150);
    expect(capture.rgba[2]).toBeGreaterThan(80);
    expect(capture.rgba[3]).toBe(255);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    await worker.stopAsync();
    obsChannel.port2.close();
    snapChannel.port2.close();
    expect(worker.renderer).toBeNull();
  });
});

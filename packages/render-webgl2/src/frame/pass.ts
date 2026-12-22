// Pass interface implemented by the 4 WebGL2 fallback passes (Sky, Terrain, Water, Props).
import type { RingSpec, ViewState } from '@arcward/core';
import type { WebGl2Context } from '../context/webgl2-context.ts';
import type { WebGl2Mat4 } from './camera.ts';

/** Context provided to passes during `init` and `onContextRestored`. */
export interface WebGl2PassContext {
  readonly gl: WebGL2RenderingContext;
  readonly context: WebGl2Context;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly uniformBlockBinding: number;
}

/** Per-frame read-only state handed to each pass in `draw`. */
export interface WebGl2FrameState {
  readonly gl: WebGL2RenderingContext;
  readonly context: WebGl2Context;
  readonly ring: RingSpec | null;
  readonly view: ViewState;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly frameIndex: number;
  readonly nowMs: number;
  readonly uniforms: Float32Array;
  readonly viewProj: WebGl2Mat4;
  readonly invViewProj: WebGl2Mat4;
}

/** Ordered pass contract for `@arcward/render-webgl2` (Waves 62–63). */
export interface WebGl2Pass {
  readonly name: string;
  readonly order: number;
  init(ctx: WebGl2PassContext): void;
  resize(width: number, height: number): void;
  setRing(spec: RingSpec): void;
  draw(frame: WebGl2FrameState): void;
  onContextLost(): void;
  onContextRestored(ctx: WebGl2PassContext): void;
  destroy(): void;
}

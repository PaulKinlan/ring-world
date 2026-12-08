// The pass interface that lets sky, terrain and atmosphere be built in parallel.
import type { Quality } from './ids.ts';
import type { ViewState } from './layouts/view-snapshot.ts';
import type { RingSpec } from './ring-spec.ts';

export interface FrameContext {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  /** HDR scene colour, rgba16float. */
  colorView: GPUTextureView;
  /** depth32float, reversed Z: clear to 0, compare 'greater'. */
  depthView: GPUTextureView;
  /** Bind with layout FRAME_UNIFORMS_WGSL at group 0, binding 0. */
  frameUniforms: GPUBuffer;
  /** Interpolated view for this frame, with render-side look prediction applied. */
  view: ViewState;
  /** Floating origin (21, precision rule 4): absolute s of the origin and its u, h. Float64. */
  origin: { absS: number; u: number; h: number };
  ring: RingSpec;
  timeS: number;
  quality: Quality;
  width: number;
  height: number;
}

/** Well-known pass orders. Passes run in ascending order. */
export const PASS_ORDER = {
  sky: 100,
  terrain: 200,
  trees: 220,
  groundcover: 240,
  atmosphere: 300,
  debug: 900,
} as const;

export interface RenderPass {
  readonly name: string;
  readonly order: number;
  init(device: GPUDevice, ring: RingSpec): Promise<void>;
  setRing(ring: RingSpec): void;
  encode(ctx: FrameContext): void;
  destroy(): void;
}

/** What each `src/<feature>/pass.ts` in @arcward/render default-exports. */
export type RenderPassFactory = () => RenderPass;

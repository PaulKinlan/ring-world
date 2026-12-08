// The pass interface that lets sky, terrain and atmosphere be built in parallel.
import type { Quality } from './ids.ts';
import type { ViewState } from './layouts/view-snapshot.ts';
import type { FrameTargets } from './render-targets.ts';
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
  /** Size in px of `colorView` and `depthView`: the internal resolution once the output is upscaled. */
  width: number;
  height: number;
  /**
   * The shared M1.5 targets by name, with the internal and output sizes (render-targets.ts).
   * Missing until the frame loop allocates them (task render-hifi-integration); a pass
   * that needs one checks for it.
   */
  targets?: FrameTargets;
}

/**
 * Well-known pass orders. Passes run in ascending order. The order is the frame of
 * docs/design/34-rendering-pipeline.md: lighting reads this frame's occlusion, so the
 * prepass and ambient occlusion come before the lit passes; water reads this frame's
 * reflections, so the scene copy and reflections come before water.
 */
export const PASS_ORDER = {
  /** Compute: look-up tables, scatter and culling, terrain and cloud shadow maps. */
  prepare: 20,
  /** Cascaded shadow maps. */
  shadows: 50,
  sky: 100,
  /** Depth, `normalRoughness`, `motion`, `waterDepth` and `waterSurface`; nothing is lit yet. */
  prepass: 150,
  /** Ambient occlusion from the prepass, into `ambient`. */
  ambient: 160,
  terrain: 200,
  trees: 220,
  groundcover: 240,
  /** Scene colour after opaque, into `sceneCopy`. */
  sceneCopy: 270,
  /** Reflections, into `reflection` (and added to wet opaque surfaces). */
  reflections: 275,
  water: 280,
  atmosphere: 300,
  clouds: 310,
  /** Temporal anti-aliasing and upscaling to the output size. */
  resolve: 800,
  /** Exposure, bloom, tone map, grade. */
  post: 850,
  debug: 900,
} as const;

/**
 * Which set of attachments a pass's `prepass` variant draws into.
 * - `opaque`: colour 0 is `normalRoughness`, colour 1 is `motion`; depth is written
 *   (depth32float, reversed Z, compare 'greater'). The lit pass then draws the same
 *   geometry with depth compare 'equal'.
 * - `waterSurface`: colour 0 is `waterDepth` (`r32float`, reversed-Z clip depth, cleared
 *   to 0) and colour 1 is `waterSurface` (`rgba8unorm`, octahedral normal, roughness/foam,
 *   water kind/flags, cleared to 0); depth is tested against the opaque depth ('greater',
 *   `depthReadOnly: true`) and not written, so the lit passes and refraction still see the
 *   bed (decision 2026-12-08-water-surface-depth-precision, #349).
 */
export type PrepassKind = 'opaque' | 'waterSurface';

export interface RenderPass {
  readonly name: string;
  readonly order: number;
  init(device: GPUDevice, ring: RingSpec): Promise<void>;
  setRing(ring: RingSpec): void;
  encode(ctx: FrameContext): void;
  /**
   * Optional. A variant of this pass that writes depth, normal and motion only, with no
   * lighting, drawn at PASS_ORDER.prepass by the prepass pass (34, "Why this order").
   * `pass` is already open on the attachments named by `prepassKind`, at the internal
   * resolution, and is shared with the other passes' variants: set your own pipeline and
   * bind groups, draw, and leave it open. A pass without this method is drawn only in
   * `encode`.
   */
  prepass?(ctx: FrameContext, pass: GPURenderPassEncoder): void;
  /** What `prepass` draws into. Left out: 'opaque'. */
  readonly prepassKind?: PrepassKind;
  destroy(): void;
}

/** What each `src/<feature>/pass.ts` in @arcward/render default-exports. */
export type RenderPassFactory = () => RenderPass;

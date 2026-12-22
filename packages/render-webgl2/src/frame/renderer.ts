// Core WebGL2 renderer: owns WebGl2Context, capped backing resolution, FrameUniforms UBO,
// ordered WebGl2Pass[] execution, draw-call/VRAM tracking, and one-shot captureFrame readback.
import {
  emptyViewState,
  NEUTRAL_SEASON_LOOK,
  type Quality,
  type QualityPreset,
  type RingSpec,
  readView,
  type SeasonLook,
  type ShaderDebugProbe,
  type SnapshotViews,
  sanitizeSeasonLook,
  type ViewState,
} from '@arcward/core';
import { clampBackingResolution } from '../context/limits.ts';
import {
  FRAME_UNIFORMS_UBO_BINDING,
  type WebGl2CanvasLike,
  WebGl2Context,
} from '../context/webgl2-context.ts';
import type { WebGl2FrameState, WebGl2Pass, WebGl2PassContext } from './pass.ts';
import { WebGl2UniformWriter } from './uniforms-glsl.ts';

export interface WebGl2SnapshotSource {
  read<S>(fn: (v: SnapshotViews, out: S) => boolean, out: S): boolean;
  sequence(): number;
}

export interface WebGl2RendererOptions {
  readonly canvas: WebGl2CanvasLike;
  readonly passes?: readonly WebGl2Pass[];
  readonly viewSource?: WebGl2SnapshotSource | null;
  readonly cssWidth?: number;
  readonly cssHeight?: number;
  readonly dpr?: number;
  readonly clearColor?: readonly [number, number, number, number];
  readonly onPasses?: (passes: readonly WebGl2Pass[], ring: RingSpec) => void;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
}

export interface WebGl2RendererStats {
  frames: number;
  drawCalls: number;
  vramBytes: number;
  lastCpuMs: number;
  internalWidth: number;
  internalHeight: number;
  outputWidth: number;
  outputHeight: number;
  effectiveDpr: number;
  contextLost: boolean;
  recoveries: number;
}

export interface WebGl2CaptureResult {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array<ArrayBuffer>;
}

const DEFAULT_CLEAR_COLOR: readonly [number, number, number, number] = [0.06, 0.1, 0.16, 1];

export class WebGl2Renderer {
  readonly context: WebGl2Context;
  readonly uniforms = new WebGl2UniformWriter();
  readonly view: ViewState = emptyViewState();
  readonly stats: WebGl2RendererStats = {
    frames: 0,
    drawCalls: 0,
    vramBytes: 0,
    lastCpuMs: 0,
    internalWidth: 1,
    internalHeight: 1,
    outputWidth: 1,
    outputHeight: 1,
    effectiveDpr: 1,
    contextLost: false,
    recoveries: 0,
  };

  private readonly passes: WebGl2Pass[];
  private readonly viewSource: WebGl2SnapshotSource | null;
  private readonly onPassesHook:
    | ((passes: readonly WebGl2Pass[], ring: RingSpec) => void)
    | undefined;
  private readonly onContextLostHook: (() => void) | undefined;
  private readonly onContextRestoredHook: (() => void) | undefined;
  private readonly clearColor: readonly [number, number, number, number];
  private ring: RingSpec | null = null;
  private repairedMask = 0;
  private season: SeasonLook = { ...NEUTRAL_SEASON_LOOK };
  private cssWidth: number;
  private cssHeight: number;
  private requestedDpr: number;
  private _firstFrameMs = -1;
  private _destroyed = false;
  private readonly createdAtMs = performance.now();

  constructor(options: WebGl2RendererOptions) {
    this.viewSource = options.viewSource ?? null;
    this.onPassesHook = options.onPasses;
    this.onContextLostHook = options.onContextLost;
    this.onContextRestoredHook = options.onContextRestored;
    this.clearColor = options.clearColor ?? DEFAULT_CLEAR_COLOR;
    this.cssWidth = options.cssWidth ?? Math.max(1, options.canvas.width || 300);
    this.cssHeight = options.cssHeight ?? Math.max(1, options.canvas.height || 150);
    this.requestedDpr = options.dpr ?? 1;
    this.passes = [...(options.passes ?? [])].sort((a, b) => a.order - b.order);

    this.context = new WebGl2Context(options.canvas, {
      onContextLost: () => this.handleContextLost(),
      onContextRestored: () => this.handleContextRestored(),
    });

    this.applyResize(this.cssWidth, this.cssHeight, this.requestedDpr);

    const passCtx = this.makePassContext();
    for (let i = 0; i < this.passes.length; i++) {
      this.passes[i]?.init(passCtx);
    }
    this.stats.vramBytes = this.context.vramBytes;
  }

  get firstFrameMs(): number {
    return this._firstFrameMs;
  }

  get destroyed(): boolean {
    return this._destroyed;
  }

  get activePasses(): readonly WebGl2Pass[] {
    return this.passes;
  }

  get activeRing(): RingSpec | null {
    return this.ring;
  }

  /** Clamps backing resolution to mobile WebGL2 budgets (`dpr <= 1.25`, `pixels <= 518_400`). */
  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    if (this._destroyed) return;
    this.applyResize(cssWidth, cssHeight, dpr);
    for (let i = 0; i < this.passes.length; i++) {
      this.passes[i]?.resize(this.stats.internalWidth, this.stats.internalHeight);
    }
  }

  setRing(spec: RingSpec): void {
    if (this._destroyed) return;
    this.ring = spec;
    for (let i = 0; i < this.passes.length; i++) {
      this.passes[i]?.setRing(spec);
    }
    this.onPassesHook?.(this.passes, spec);
  }

  /** Quality is locked to the WebGL2 mobile tier (design 78 §3.5); accepts messages as no-op. */
  setQuality(_quality: Quality, _preset?: QualityPreset): void {
    // Locked to WebGL2 mobile tier.
  }

  setArtificialRepairs(repairedMask: number): void {
    this.repairedMask = Number.isFinite(repairedMask) ? repairedMask | 0 : 0;
  }

  setSeasonLook(look: Partial<SeasonLook> | null | undefined): void {
    sanitizeSeasonLook(look ?? undefined, this.season);
  }

  /** Unsupported debug/sidekick captures return `null` cleanly without hanging callers. */
  probeShaderDebug(_normX: number, _normY: number): ShaderDebugProbe | null {
    return null;
  }

  captureForSidekick(): null {
    return null;
  }

  captureSidekickBuild(): null {
    return null;
  }

  /** Executes one WebGL2 frame: reads snapshot, updates UBO, clears, and runs ordered passes. */
  frame(nowMs: number = performance.now()): boolean {
    if (this._destroyed || this.context.lost) {
      this.stats.contextLost = this.context.lost;
      return false;
    }
    const startMs = performance.now();
    this.viewSource?.read(readView, this.view);

    const gl = this.context.gl;
    const w = this.stats.internalWidth;
    const h = this.stats.internalHeight;

    const uniformData = this.uniforms.write(
      this.view,
      this.ring,
      w,
      h,
      this.stats.outputWidth,
      this.stats.outputHeight,
      this.stats.frames,
      this.repairedMask,
      this.season,
    );
    this.context.uploadFrameUniforms(uniformData);
    this.context.resetDrawCalls();
    this.context.applyDefaultState();

    gl.viewport(0, 0, w, h);
    gl.clearColor(this.clearColor[0], this.clearColor[1], this.clearColor[2], this.clearColor[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const frameState: WebGl2FrameState = {
      gl,
      context: this.context,
      ring: this.ring,
      view: this.view,
      width: w,
      height: h,
      dpr: this.stats.effectiveDpr,
      frameIndex: this.stats.frames,
      nowMs,
      uniforms: uniformData,
      viewProj: this.uniforms.viewProj,
      invViewProj: this.uniforms.invViewProj,
    };
    for (let i = 0; i < this.passes.length; i++) {
      this.passes[i]?.draw(frameState);
    }

    this.stats.frames += 1;
    this.stats.drawCalls = this.context.drawCalls;
    this.stats.vramBytes = this.context.vramBytes;
    this.stats.contextLost = false;
    this.stats.lastCpuMs = Math.max(0, performance.now() - startMs);
    if (this._firstFrameMs < 0) {
      this._firstFrameMs = Math.max(0, performance.now() - this.createdAtMs);
    }
    return true;
  }

  /**
   * One-shot RGBA8 readback (`gl.readPixels`), flipped vertically from WebGL's bottom-left
   * origin to standard top-left image row order for postcard export (`captureFrame`).
   */
  captureOneShot(): WebGl2CaptureResult {
    if (this._destroyed || this.context.lost) {
      throw new Error('Cannot capture frame while WebGL2 renderer is destroyed or context is lost');
    }
    this.frame();
    const gl = this.context.gl;
    const width = this.stats.internalWidth;
    const height = this.stats.internalHeight;
    const rowBytes = width * 4;
    const raw = new Uint8Array(new ArrayBuffer(rowBytes * height));
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);

    const flipped = new Uint8Array(new ArrayBuffer(rowBytes * height));
    for (let y = 0; y < height; y++) {
      const srcOffset = (height - 1 - y) * rowBytes;
      flipped.set(raw.subarray(srcOffset, srcOffset + rowBytes), y * rowBytes);
    }
    return { width, height, rgba: flipped };
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    for (let i = this.passes.length - 1; i >= 0; i--) {
      try {
        this.passes[i]?.destroy();
      } catch {
        // Isolate pass teardown errors.
      }
    }
    this.context.destroy();
    this.stats.vramBytes = 0;
  }

  private applyResize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : this.cssWidth;
    this.cssHeight = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : this.cssHeight;
    this.requestedDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : this.requestedDpr;

    const clamped = clampBackingResolution(
      this.cssWidth,
      this.cssHeight,
      this.requestedDpr,
      this.context.maxTextureSize,
    );
    if (this.context.canvas.width !== clamped.width) {
      this.context.canvas.width = clamped.width;
    }
    if (this.context.canvas.height !== clamped.height) {
      this.context.canvas.height = clamped.height;
    }
    this.stats.internalWidth = clamped.width;
    this.stats.internalHeight = clamped.height;
    this.stats.outputWidth = clamped.width;
    this.stats.outputHeight = clamped.height;
    this.stats.effectiveDpr = clamped.effectiveDpr;
  }

  private makePassContext(): WebGl2PassContext {
    return {
      gl: this.context.gl,
      context: this.context,
      width: this.stats.internalWidth,
      height: this.stats.internalHeight,
      dpr: this.stats.effectiveDpr,
      uniformBlockBinding: FRAME_UNIFORMS_UBO_BINDING,
    };
  }

  private handleContextLost(): void {
    this.stats.contextLost = true;
    for (let i = 0; i < this.passes.length; i++) {
      try {
        this.passes[i]?.onContextLost();
      } catch {
        // Isolate pass context-loss errors.
      }
    }
    this.onContextLostHook?.();
  }

  private handleContextRestored(): void {
    this.stats.contextLost = false;
    this.stats.recoveries = this.context.recoveries;
    const passCtx = this.makePassContext();
    for (let i = 0; i < this.passes.length; i++) {
      try {
        this.passes[i]?.onContextRestored(passCtx);
        if (this.ring) this.passes[i]?.setRing(this.ring);
      } catch {
        // Isolate pass restore errors.
      }
    }
    this.stats.vramBytes = this.context.vramBytes;
    this.onContextRestoredHook?.();
  }
}

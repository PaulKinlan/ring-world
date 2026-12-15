// Where the tone map writes: a canvas (the game), or a plain texture (tests, benches and
// headless runs where a canvas cannot be presented).
//
// A canvas can be `standard` (today's 8-bit canvas) or `extended` (16-bit float, Display
// P3, extended tone mapping: docs/design/42-hdr-sky.md). The texture output is always
// standard, so tests, benches and captures never change.
import type { OutputRange } from '@arcward/core';
import { obs } from '@arcward/obs';
import { canvasConfiguration, keptExtended, OUTPUT_RANGE_METRIC } from '../hdr/canvas-config.ts';

export interface Output {
  readonly format: GPUTextureFormat;
  readonly width: number;
  readonly height: number;
  /** What the output can show right now. Only a canvas is ever `extended`. */
  readonly effectiveRange: OutputRange;
  /** The texture to draw this frame into. */
  current(): GPUTexture;
  /**
   * Acquires the texture to draw this frame into, or returns null when no valid
   * drawable texture is available (destroyed, unconfigured, zero extent, or invalid).
   */
  acquireCurrent?(): GPUTexture | null;
  /**
   * Closes the transient swapchain validation guard that `acquireCurrent()` may open for
   * post-resize/reconfigure transition frames. Call right after the frame's queue submit.
   */
  endFrameGuard?(): void;
  /** Sets the size in device pixels. */
  resize(width: number, height: number): void;
  destroy(): void;
}

export class CanvasOutput implements Output {
  readonly #canvas: OffscreenCanvas | HTMLCanvasElement;
  readonly #context: GPUCanvasContext;
  readonly #device: GPUDevice;
  readonly #standardFormat: GPUTextureFormat;
  readonly #usage: GPUTextureUsageFlags;
  #format: GPUTextureFormat;
  #requested: OutputRange = 'standard';
  #effective: OutputRange = 'standard';
  #configured = false;
  #destroyed = false;
  /** Extended was tried on this context and not kept: do not reconfigure for it again. */
  #extendedRefused = false;
  /** Frames after init/range-switch/resize where transient invalid swapchain handles are guarded. */
  #resizeGuardFrames = 0;
  /** Consecutive swapchain recoveries without a clean guarded frame; bounded to prevent suppression. */
  #consecutiveRecoveries = 0;
  /** A `validation` error scope pushed by `acquireCurrent()` is waiting for `endFrameGuard()`. */
  #guardOpen = false;

  constructor(
    canvas: OffscreenCanvas | HTMLCanvasElement,
    device: GPUDevice,
    format: GPUTextureFormat,
    readable: boolean,
    outputRange: OutputRange = 'standard',
  ) {
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) throw new Error('canvas has no webgpu context');
    this.#canvas = canvas;
    this.#context = context;
    this.#device = device;
    this.#standardFormat = format;
    this.#format = format;
    const texRenderAttachment =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
    const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
    this.#usage = texRenderAttachment | (readable ? texCopySrc : 0);
    this.#requested = outputRange === 'extended' ? 'extended' : 'standard';
    if (this.#requested === 'extended') {
      if (!this.#tryExtended()) this.#configureStandard();
    } else {
      this.#configureStandard();
    }
  }

  /** The format of `current()`. Changes when the range does: read it each frame. */
  get format(): GPUTextureFormat {
    return this.#format;
  }

  /** The format of the standard canvas, which is also what captures use. */
  get standardFormat(): GPUTextureFormat {
    return this.#standardFormat;
  }

  /** What was last asked for. */
  get requestedRange(): OutputRange {
    return this.#requested;
  }

  /** What the canvas is: `extended` only if the browser kept that configuration. */
  get effectiveRange(): OutputRange {
    return this.#effective;
  }

  /**
   * Asks for a range. Call between frames: configuring replaces the drawing buffer, so the
   * texture from `current()` must be fetched again afterwards. Returns true if `format`
   * changed, which is when the caller's final pipeline has to match the new format.
   */
  setOutputRange(range: OutputRange): boolean {
    if (this.#destroyed) return false;
    const want: OutputRange = range === 'extended' ? 'extended' : 'standard';
    this.#requested = want;
    if (want === this.#effective) return false;
    const before = this.#format;
    if (want === 'extended') {
      if (this.#extendedRefused) return false;
      if (!this.#tryExtended()) this.#configureStandard();
    } else {
      this.#configureStandard();
    }
    return this.#format !== before;
  }

  #configureStandard(): void {
    this.#context.configure(
      canvasConfiguration(this.#device, 'standard', this.#standardFormat, this.#usage),
    );
    this.#configured = true;
    this.#format = this.#standardFormat;
    this.#effective = 'standard';
    this.#resizeGuardFrames = Math.max(this.#resizeGuardFrames, 2);
    reportRange('standard');
  }

  /** Configures for extended range and reads it back. False (and nothing claimed) if it did not hold. */
  #tryExtended(): boolean {
    const config = canvasConfiguration(this.#device, 'extended', this.#standardFormat, this.#usage);
    try {
      this.#context.configure(config);
    } catch {
      this.#extendedRefused = true;
      return false;
    }
    if (!keptExtended(this.#context)) {
      this.#extendedRefused = true;
      return false;
    }
    this.#configured = true;
    this.#format = config.format;
    this.#effective = 'extended';
    this.#resizeGuardFrames = Math.max(this.#resizeGuardFrames, 2);
    reportRange('extended');
    return true;
  }

  #applyConfiguredRange(): boolean {
    if (this.#destroyed) return false;
    try {
      if (this.#requested === 'extended' && !this.#extendedRefused) {
        if (this.#tryExtended()) return true;
      }
      this.#configureStandard();
      return true;
    } catch {
      this.#configured = false;
      return false;
    }
  }

  #ensureConfigured(): boolean {
    if (this.#destroyed) return false;
    const getConfig = (this.#context as { getConfiguration?: () => unknown }).getConfiguration;
    if (typeof getConfig !== 'function') return this.#configured;
    let currentConfig: unknown;
    try {
      currentConfig = getConfig.call(this.#context);
    } catch {
      return false;
    }
    if (currentConfig) {
      this.#configured = true;
      return true;
    }
    return this.#applyConfiguredRange();
  }

  get width(): number {
    return this.#canvas.width;
  }

  get height(): number {
    return this.#canvas.height;
  }

  current(): GPUTexture {
    return this.#context.getCurrentTexture();
  }

  acquireCurrent(): GPUTexture | null {
    // A guard left open by a frame that bailed out before submit is closed here first.
    this.endFrameGuard();
    if (this.#destroyed) return null;
    const w = this.#canvas.width;
    const h = this.#canvas.height;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return null;
    }
    if (!this.#ensureConfigured()) return null;
    let tex: GPUTexture | null | undefined;
    try {
      tex = this.#context.getCurrentTexture();
    } catch {
      return null;
    }
    if (!tex) return null;
    const tw = (tex as { width?: number }).width;
    const th = (tex as { height?: number }).height;
    if (
      (typeof tw === 'number' && (tw <= 0 || tw !== w)) ||
      (typeof th === 'number' && (th <= 0 || th !== h))
    ) {
      // Stale or zero-sized swapchain texture across a DPR/viewport resize: resync and skip frame.
      this.#applyConfiguredRange();
      this.#resizeGuardFrames = Math.max(this.#resizeGuardFrames, 3);
      return null;
    }
    this.#openFrameGuard();
    return tex;
  }

  /**
   * During a post-resize/reconfigure transition window, pushes a `validation` error scope so a
   * transient invalid swapchain texture is captured instead of reaching `uncapturederror`
   * (#6193, #6516). Outside the window this costs nothing.
   */
  #openFrameGuard(): void {
    if (this.#guardOpen || this.#resizeGuardFrames <= 0) return;
    this.#resizeGuardFrames--;
    const device = this.#device;
    if (typeof device.pushErrorScope !== 'function' || typeof device.popErrorScope !== 'function') {
      return;
    }
    try {
      device.pushErrorScope('validation');
      this.#guardOpen = true;
    } catch {
      // Device already destroyed.
    }
  }

  /**
   * Re-synchronizes the swapchain after a guarded validation error while consecutive recoveries
   * remain within `MAX_CONSECUTIVE_SWAPCHAIN_RECOVERIES`. Returns false once exhausted.
   */
  #recoverFromSwapchainError(): boolean {
    if (this.#consecutiveRecoveries >= MAX_CONSECUTIVE_SWAPCHAIN_RECOVERIES) {
      this.#resizeGuardFrames = 0;
      return false;
    }
    this.#consecutiveRecoveries++;
    this.#resizeGuardFrames = Math.max(this.#resizeGuardFrames, 2);
    this.#applyConfiguredRange();
    return true;
  }

  endFrameGuard(): void {
    if (!this.#guardOpen) return;
    this.#guardOpen = false;
    try {
      void this.#device
        .popErrorScope()
        .then((err) => {
          if (this.#destroyed) return;
          if (!err) {
            this.#consecutiveRecoveries = 0;
            return;
          }
          if (SWAPCHAIN_VALIDATION_RE.test(err.message) && this.#recoverFromSwapchainError()) {
            try {
              obs.count('render.swapchain.recover', 1);
            } catch {
              // obs may be uninitialized in headless tests
            }
            return;
          }
          try {
            obs.error(new Error(err.message), {
              kind: 'gpu.validation',
              source: 'swapchain-guard',
            });
          } catch {
            // obs may be uninitialized in headless tests
          }
        })
        .catch(() => {
          // Device already destroyed or lost while popping error scope.
        });
    } catch {
      // Device already destroyed.
    }
  }

  resize(width: number, height: number): void {
    if (this.#destroyed) return;
    const w = sanitizeExtent(width);
    const h = sanitizeExtent(height);
    let changed = false;
    if (this.#canvas.width !== w) {
      this.#canvas.width = w;
      changed = true;
    }
    if (this.#canvas.height !== h) {
      this.#canvas.height = h;
      changed = true;
    }
    if (changed) {
      this.#consecutiveRecoveries = 0;
      this.#resizeGuardFrames = Math.max(this.#resizeGuardFrames, 3);
      this.#applyConfiguredRange();
    } else {
      this.#ensureConfigured();
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.endFrameGuard();
    this.#destroyed = true;
    this.#configured = false;
    this.#resizeGuardFrames = 0;
    this.#consecutiveRecoveries = 0;
    try {
      this.#context.unconfigure();
    } catch {
      // gone with the device
    }
  }
}

const MAX_CONSECUTIVE_SWAPCHAIN_RECOVERIES = 2;

const SWAPCHAIN_VALIDATION_RE =
  /invalid texture|createview|post\.tonemap|invalid commandbuffer|swap\s*chain|canvas/i;

function reportRange(range: OutputRange): void {
  try {
    obs.gauge(OUTPUT_RANGE_METRIC, range === 'extended' ? 1 : 0);
  } catch {
    // obs is not started in some tests and tools; the canvas still works.
  }
}

function sanitizeExtent(n: number): number {
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export class TextureOutput implements Output {
  readonly format: GPUTextureFormat;
  readonly effectiveRange: OutputRange = 'standard';
  width: number;
  height: number;
  readonly #device: GPUDevice;
  #texture: GPUTexture | null = null;
  #destroyed = false;

  constructor(
    device: GPUDevice,
    width: number,
    height: number,
    format: GPUTextureFormat = 'rgba8unorm',
  ) {
    this.#device = device;
    this.width = sanitizeExtent(width);
    this.height = sanitizeExtent(height);
    this.format = format;
  }

  current(): GPUTexture {
    const w = sanitizeExtent(this.width);
    const h = sanitizeExtent(this.height);
    this.width = w;
    this.height = h;
    const t = this.#texture;
    if (t && t.width === w && t.height === h) return t;
    const texRenderAttachment =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
    const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
    const next = this.#device.createTexture({
      label: 'output',
      size: { width: w, height: h },
      format: this.format,
      usage: texRenderAttachment | texCopySrc,
    });
    try {
      t?.destroy();
    } catch {
      // gone with the device
    }
    this.#texture = next;
    return next;
  }

  acquireCurrent(): GPUTexture | null {
    return this.#destroyed ? null : this.current();
  }

  resize(width: number, height: number): void {
    if (this.#destroyed) return;
    this.width = sanitizeExtent(width);
    this.height = sanitizeExtent(height);
  }

  destroy(): void {
    this.#destroyed = true;
    try {
      this.#texture?.destroy();
    } catch {
      // gone with the device
    }
    this.#texture = null;
  }
}

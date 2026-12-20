// WebGL2 context acquisition, FrameUniforms UBO ownership, draw-call & VRAM tracking,
// and context-lost/restored lifecycle (design `78-non-webgpu-mobile-fallback.md` §3.3, §3.7).
import { FRAME_UNIFORMS_BYTES } from '@arcward/core';
import { WebGl2Budgets } from './contract-mirror.ts';
import { classifyGlVendorGroup, type GlVendorGroup } from './limits.ts';

/** Required WebGL2 context creation attributes (pure GLES 3.00 core, low-power mobile profile). */
export const WEBGL2_CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  antialias: false,
  alpha: false,
  depth: true,
  stencil: false,
  powerPreference: 'low-power',
  preserveDrawingBuffer: false,
};

/** Fixed UBO binding point shared by every WebGL2 pass for `FrameUniforms`. */
export const FRAME_UNIFORMS_UBO_BINDING = 0;

/** Canvas surface accepted by `WebGl2Context` (`OffscreenCanvas` in workers, `HTMLCanvasElement` in tests). */
export interface WebGl2CanvasLike {
  width: number;
  height: number;
  getContext(contextId: 'webgl2', options?: WebGLContextAttributes): WebGL2RenderingContext | null;
  addEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface WebGl2ContextOptions {
  readonly onContextLost?: () => void;
  readonly onContextRestored?: (ctx: WebGl2Context) => void;
}

/** Error raised when a canvas cannot create a WebGL2 context (triggers `#7282` fallback card). */
export class NoWebGl2Error extends Error {
  readonly reason = 'webgl2-unavailable' as const;
  constructor(message = 'WebGL2 rendering context is unavailable on this device') {
    super(message);
    this.name = 'NoWebGl2Error';
  }
}

export class WebGl2Context {
  readonly canvas: WebGl2CanvasLike;
  readonly gl: WebGL2RenderingContext;
  readonly vendorGroup: GlVendorGroup;
  readonly maxTextureSize: number;
  readonly maxVramBytes = WebGl2Budgets.maxVramMb * 1024 * 1024;
  readonly maxDrawCalls = WebGl2Budgets.maxDrawCalls;

  private frameUniformsBuffer: WebGLBuffer | null = null;
  private _lost = false;
  private _destroyed = false;
  private _drawCalls = 0;
  private _vramBytes = 0;
  private _recoveries = 0;
  private readonly onLostCb: (() => void) | undefined;
  private readonly onRestoredCb: ((ctx: WebGl2Context) => void) | undefined;

  private readonly handleContextLost = (ev: Event): void => {
    ev.preventDefault();
    if (this._destroyed || this._lost) return;
    this._lost = true;
    this.frameUniformsBuffer = null;
    this._vramBytes = 0;
    this.onLostCb?.();
  };

  private readonly handleContextRestored = (): void => {
    if (this._destroyed) return;
    this._lost = false;
    this._recoveries += 1;
    this.initCoreResources();
    this.onRestoredCb?.(this);
  };

  constructor(canvas: WebGl2CanvasLike, options: WebGl2ContextOptions = {}) {
    this.canvas = canvas;
    this.onLostCb = options.onContextLost;
    this.onRestoredCb = options.onContextRestored;

    const gl = canvas.getContext('webgl2', WEBGL2_CONTEXT_ATTRIBUTES);
    if (!gl) {
      throw new NoWebGl2Error();
    }
    this.gl = gl;
    this.vendorGroup = classifyGlVendorGroup(gl);
    const rawMaxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.maxTextureSize =
      typeof rawMaxTex === 'number' && Number.isFinite(rawMaxTex) && rawMaxTex >= 256
        ? Math.floor(rawMaxTex)
        : 2048;

    canvas.addEventListener?.('webglcontextlost', this.handleContextLost);
    canvas.addEventListener?.('webglcontextrestored', this.handleContextRestored);
    this.initCoreResources();
  }

  get lost(): boolean {
    return this._lost || this.gl.isContextLost();
  }

  get destroyed(): boolean {
    return this._destroyed;
  }

  get drawCalls(): number {
    return this._drawCalls;
  }

  get vramBytes(): number {
    return this._vramBytes;
  }

  get vramMb(): number {
    return this._vramBytes / (1024 * 1024);
  }

  get recoveries(): number {
    return this._recoveries;
  }

  get uniformBuffer(): WebGLBuffer | null {
    return this.frameUniformsBuffer;
  }

  /** Applies Arcward's standard-Z WebGL2 baseline state (clockwise front face, `LEQUAL` depth). */
  applyDefaultState(): void {
    if (this.lost || this._destroyed) return;
    const gl = this.gl;
    gl.frontFace(gl.CW);
    gl.cullFace(gl.BACK);
    gl.enable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.clearDepth(1.0);
    gl.disable(gl.BLEND);
  }

  /** Uploads the 560-byte `FrameUniforms` buffer to binding point `0`. Allocates nothing. */
  uploadFrameUniforms(data: Float32Array): void {
    if (this.lost || this._destroyed || !this.frameUniformsBuffer) return;
    if (data.byteLength < FRAME_UNIFORMS_BYTES) {
      throw new RangeError(
        `FrameUniforms Float32Array too small: expected >= ${FRAME_UNIFORMS_BYTES} bytes, got ${data.byteLength}`,
      );
    }
    const gl = this.gl;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUniformsBuffer);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data, 0, FRAME_UNIFORMS_BYTES / 4);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, FRAME_UNIFORMS_UBO_BINDING, this.frameUniformsBuffer);
  }

  /** Binds a compiled program's `FrameUniforms` uniform block to binding point `0`. */
  bindFrameUniformsBlock(program: WebGLProgram, blockName = 'FrameUniforms'): boolean {
    if (this.lost || this._destroyed) return false;
    const gl = this.gl;
    const index = gl.getUniformBlockIndex(program, blockName);
    if (index === gl.INVALID_INDEX) return false;
    gl.uniformBlockBinding(program, index, FRAME_UNIFORMS_UBO_BINDING);
    return true;
  }

  resetDrawCalls(): void {
    this._drawCalls = 0;
  }

  recordDrawCall(count = 1): void {
    if (Number.isFinite(count) && count > 0) {
      this._drawCalls += Math.floor(count);
    }
  }

  trackVram(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) {
      this._vramBytes += Math.floor(bytes);
    }
  }

  releaseVram(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) {
      this._vramBytes = Math.max(0, this._vramBytes - Math.floor(bytes));
    }
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this.canvas.removeEventListener?.('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener?.('webglcontextrestored', this.handleContextRestored);
    if (this.frameUniformsBuffer && !this.gl.isContextLost()) {
      this.gl.deleteBuffer(this.frameUniformsBuffer);
    }
    this.frameUniformsBuffer = null;
    this._vramBytes = 0;
  }

  private initCoreResources(): void {
    const gl = this.gl;
    const buf = gl.createBuffer();
    if (!buf) {
      throw new Error('Failed to create WebGL2 FrameUniforms UBO');
    }
    gl.bindBuffer(gl.UNIFORM_BUFFER, buf);
    gl.bufferData(gl.UNIFORM_BUFFER, FRAME_UNIFORMS_BYTES, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, FRAME_UNIFORMS_UBO_BINDING, buf);
    this.frameUniformsBuffer = buf;
    this.trackVram(FRAME_UNIFORMS_BYTES);
    this.applyDefaultState();
  }
}

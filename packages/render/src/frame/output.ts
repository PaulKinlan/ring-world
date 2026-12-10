// Where the tone map writes: a canvas (the game), or a plain texture (tests, benches and
// headless runs where a canvas cannot be presented).

export interface Output {
  readonly format: GPUTextureFormat;
  readonly width: number;
  readonly height: number;
  /** The texture to draw this frame into. */
  current(): GPUTexture;
  /** Sets the size in device pixels. */
  resize(width: number, height: number): void;
  destroy(): void;
}

export class CanvasOutput implements Output {
  readonly format: GPUTextureFormat;
  readonly #canvas: OffscreenCanvas | HTMLCanvasElement;
  readonly #context: GPUCanvasContext;

  constructor(
    canvas: OffscreenCanvas | HTMLCanvasElement,
    device: GPUDevice,
    format: GPUTextureFormat,
    readable: boolean,
  ) {
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) throw new Error('canvas has no webgpu context');
    this.#canvas = canvas;
    this.#context = context;
    this.format = format;
    const texRenderAttachment =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
    const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
    context.configure({
      device,
      format,
      alphaMode: 'opaque',
      usage: texRenderAttachment | (readable ? texCopySrc : 0),
    });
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

  resize(width: number, height: number): void {
    this.#canvas.width = sanitizeExtent(width);
    this.#canvas.height = sanitizeExtent(height);
  }

  destroy(): void {
    try {
      this.#context.unconfigure();
    } catch {
      // gone with the device
    }
  }
}

function sanitizeExtent(n: number): number {
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export class TextureOutput implements Output {
  readonly format: GPUTextureFormat;
  width: number;
  height: number;
  readonly #device: GPUDevice;
  #texture: GPUTexture | null = null;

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

  resize(width: number, height: number): void {
    this.width = sanitizeExtent(width);
    this.height = sanitizeExtent(height);
  }

  destroy(): void {
    try {
      this.#texture?.destroy();
    } catch {
      // gone with the device
    }
    this.#texture = null;
  }
}

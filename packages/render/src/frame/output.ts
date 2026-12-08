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
    context.configure({
      device,
      format,
      alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | (readable ? GPUTextureUsage.COPY_SRC : 0),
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
    this.#canvas.width = width;
    this.#canvas.height = height;
  }

  destroy(): void {
    try {
      this.#context.unconfigure();
    } catch {
      // gone with the device
    }
  }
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
    this.width = width;
    this.height = height;
    this.format = format;
  }

  current(): GPUTexture {
    const t = this.#texture;
    if (t && t.width === this.width && t.height === this.height) return t;
    t?.destroy();
    this.#texture = this.#device.createTexture({
      label: 'output',
      size: { width: this.width, height: this.height },
      format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    return this.#texture;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  destroy(): void {
    this.#texture?.destroy();
    this.#texture = null;
  }
}

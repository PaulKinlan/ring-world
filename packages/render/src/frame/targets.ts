// The scene targets every pass draws into (plan section 8): HDR colour and reversed-Z
// depth, recreated only when the size changes.

export const SCENE_COLOR_FORMAT: GPUTextureFormat = 'rgba16float';
export const SCENE_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

export class SceneTargets {
  width = 0;
  height = 0;
  color: GPUTexture | null = null;
  depth: GPUTexture | null = null;
  colorView: GPUTextureView | null = null;
  depthView: GPUTextureView | null = null;
  /** Clears colour to black and depth to 0 (far, reversed Z). Reused every frame. */
  readonly clear: GPURenderPassDescriptor;
  readonly #colorAttachment: GPURenderPassColorAttachment;
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment;

  constructor() {
    this.#colorAttachment = {
      view: undefined as unknown as GPUTextureView,
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
      loadOp: 'clear',
      storeOp: 'store',
    };
    this.#depthAttachment = {
      view: undefined as unknown as GPUTextureView,
      depthClearValue: 0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    };
    this.clear = {
      label: 'scene clear',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** (Re)creates the targets if the size changed. Returns true if it did. */
  ensure(device: GPUDevice, width: number, height: number): boolean {
    if (this.color && width === this.width && height === this.height) return false;
    this.destroy();
    this.width = width;
    this.height = height;
    this.color = device.createTexture({
      label: 'scene colour',
      size: { width, height },
      format: SCENE_COLOR_FORMAT,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this.depth = device.createTexture({
      label: 'scene depth',
      size: { width, height },
      format: SCENE_DEPTH_FORMAT,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this.colorView = this.color.createView();
    this.depthView = this.depth.createView();
    this.#colorAttachment.view = this.colorView;
    this.#depthAttachment.view = this.depthView;
    return true;
  }

  destroy(): void {
    this.color?.destroy();
    this.depth?.destroy();
    this.color = null;
    this.depth = null;
    this.colorView = null;
    this.depthView = null;
  }
}

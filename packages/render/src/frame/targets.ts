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
  #device: GPUDevice | null = null;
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
    const w = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 1;
    const h = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 1;
    if (
      this.#device === device &&
      this.color &&
      this.depth &&
      this.colorView &&
      this.depthView &&
      w === this.width &&
      h === this.height
    ) {
      return false;
    }
    let nextColor: GPUTexture | null = null;
    let nextDepth: GPUTexture | null = null;
    let nextColorView: GPUTextureView;
    let nextDepthView: GPUTextureView;
    const texRenderAttachment =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
    const texBinding =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
    const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
    const sceneUsage = texRenderAttachment | texBinding | texCopySrc;
    try {
      nextColor = device.createTexture({
        label: 'scene colour',
        size: { width: w, height: h },
        format: SCENE_COLOR_FORMAT,
        usage: sceneUsage,
      });
      nextDepth = device.createTexture({
        label: 'scene depth',
        size: { width: w, height: h },
        format: SCENE_DEPTH_FORMAT,
        usage: sceneUsage,
      });
      nextColorView = nextColor.createView();
      nextDepthView = nextDepth.createView();
    } catch (err) {
      try {
        nextColor?.destroy();
      } catch {}
      try {
        nextDepth?.destroy();
      } catch {}
      throw err;
    }
    this.destroy();
    this.#device = device;
    this.width = w;
    this.height = h;
    this.color = nextColor;
    this.depth = nextDepth;
    this.colorView = nextColorView;
    this.depthView = nextDepthView;
    this.#colorAttachment.view = nextColorView;
    this.#depthAttachment.view = nextDepthView;
    return true;
  }

  destroy(): void {
    try {
      this.color?.destroy();
    } catch {}
    try {
      this.depth?.destroy();
    } catch {}
    this.#device = null;
    this.color = null;
    this.depth = null;
    this.colorView = null;
    this.depthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.width = 0;
    this.height = 0;
  }
}

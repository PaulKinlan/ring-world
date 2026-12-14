// Mip-chain rebuild helper for WorldScreensPass (`#4898`, `#6150`).
// Runs off-pass on a dedicated command encoder only when a screen's source texture or version
// changes so per-frame coalesced drawing stays allocation-free.
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import {
  type WorldScreenInput,
  worldScreenMipLevels,
  worldScreenTextureIsDirect,
} from './screens.ts';

const TEXTURE_USAGE_TEXTURE_BINDING = 0x04;
const TEXTURE_USAGE_RENDER_ATTACHMENT = 0x10;

/** Format of the pass-owned picture copies (filtered in linear light). */
export const WORLD_SCREEN_MIP_FORMAT: GPUTextureFormat = 'rgba8unorm-srgb';

export interface WorldScreenMipSlot {
  source: GPUTexture | null;
  version: number | undefined;
  hasVersion: boolean;
  mip: GPUTexture | null;
  view: GPUTextureView | null;
  mipW: number;
  mipH: number;
}

interface WorldScreenMipPipelines {
  readonly mipLayout: GPUBindGroupLayout | null;
  readonly blitSampler: GPUSampler | null;
  readonly mipCopyLinear: GPURenderPipeline | null;
  readonly mipCopyDecode: GPURenderPipeline | null;
  readonly mipDown: GPURenderPipeline | null;
}

export function safeDestroyScreenGpuResource(t: { destroy(): void } | null | undefined): void {
  try {
    t?.destroy();
  } catch {
    // Ignore lost-device destroy errors.
  }
}

function buildWorldScreenMips(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  src: GPUTexture,
  mip: GPUTexture,
  pipes: WorldScreenMipPipelines,
): void {
  const { mipLayout, blitSampler, mipCopyLinear, mipCopyDecode, mipDown } = pipes;
  const copyPipe = src.format.endsWith('-srgb') ? mipCopyLinear : mipCopyDecode;
  if (!mipLayout || !blitSampler || !copyPipe || !mipDown) return;
  const levels = mip.mipLevelCount;
  let srcView = src.createView({ baseMipLevel: 0, mipLevelCount: 1 });
  for (let level = 0; level < levels; level++) {
    const dst = mip.createView({ baseMipLevel: level, mipLevelCount: 1 });
    const bg = device.createBindGroup({
      label: 'world-screens mip',
      layout: mipLayout,
      entries: [
        { binding: 0, resource: srcView },
        { binding: 1, resource: blitSampler },
      ],
    });
    const rp = encoder.beginRenderPass({
      label: 'world-screens mip',
      colorAttachments: [{ view: dst, loadOp: 'clear', storeOp: 'store' }],
    });
    // Whole mip level: the viewport is the level's own size, not the scene's.
    applySharedColorViewport(rp, Math.max(1, mip.width >> level), Math.max(1, mip.height >> level));
    rp.setPipeline(level === 0 ? copyPipe : mipDown);
    rp.setBindGroup(0, bg);
    rp.draw(3);
    rp.end();
    srcView = dst;
  }
}

export function refreshWorldScreenPictures(
  device: GPUDevice,
  count: number,
  stamp: number,
  slotGpu: readonly ((WorldScreenMipSlot & { builtAt: number }) | null)[],
  screens: readonly WorldScreenInput[],
  slotInput: Int32Array | Uint16Array | readonly number[],
  pipes: WorldScreenMipPipelines,
): number {
  let rebuilds = 0;
  let encoder: GPUCommandEncoder | null = null;
  for (let k = 0; k < count; k++) {
    const g = slotGpu[k];
    const s = screens[slotInput[k] as number];
    if (!g || !s) continue;
    const tex = s.texture;
    const hasVersion = typeof s.version === 'number' && Number.isFinite(s.version);
    if (worldScreenTextureIsDirect(tex)) {
      if (g.source !== tex || !g.view) {
        safeDestroyScreenGpuResource(g.mip);
        g.mip = null;
        g.view = tex.createView();
        g.source = tex;
      }
      continue;
    }
    const sizeChanged = g.mipW !== tex.width || g.mipH !== tex.height || !g.mip;
    const needs =
      sizeChanged || g.source !== tex || !hasVersion || !g.hasVersion || g.version !== s.version;
    if (!needs || g.builtAt === stamp) continue;
    if (sizeChanged) {
      safeDestroyScreenGpuResource(g.mip);
      g.mip = device.createTexture({
        label: `world-screen ${s.id}`,
        size: { width: tex.width, height: tex.height },
        format: WORLD_SCREEN_MIP_FORMAT,
        mipLevelCount: worldScreenMipLevels(tex.width, tex.height),
        usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_RENDER_ATTACHMENT,
      });
      g.view = g.mip.createView();
      g.mipW = tex.width;
      g.mipH = tex.height;
    }
    encoder ??= device.createCommandEncoder({ label: 'world-screens mips' });
    buildWorldScreenMips(device, encoder, tex, g.mip as GPUTexture, pipes);
    g.source = tex;
    g.version = s.version;
    g.hasVersion = hasVersion;
    g.builtAt = stamp;
    rebuilds++;
  }
  if (encoder) device.queue.submit([encoder.finish()]);
  return rebuilds;
}

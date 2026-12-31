import { buildAlbedoMipLevels } from '../sky/overview.ts';

/** Upload levels above the streamed base and retain their CPU copies for sparse edits. */
export function uploadOverviewMips(
  queue: GPUQueue,
  texture: GPUTexture,
  shadow: Uint8Array,
  width: number,
  height: number,
) {
  const mips = buildAlbedoMipLevels(shadow, width, height);
  for (const [level, mip] of mips.entries()) {
    queue.writeTexture(
      { texture, mipLevel: level + 1 },
      mip.data as Uint8Array<ArrayBuffer>,
      { bytesPerRow: mip.width * 4, rowsPerImage: mip.height },
      { width: mip.width, height: mip.height },
    );
  }
  return mips;
}

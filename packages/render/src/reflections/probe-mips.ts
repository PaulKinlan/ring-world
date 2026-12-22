import type { HdrRgbStorageFormat } from '../device/capabilities.ts';
import { featureLevelOf } from '../device/device.ts';

/** Compatibility dispatches cannot bind two different views of one texture. Alternate
 * textures so each filter reads exactly the preceding level. The odd levels are copied
 * into the sampled chain once the compute pass ends. */
export function allocateProbeMips(
  device: GPUDevice,
  format: HdrRgbStorageFormat,
  size: number,
  levels: number,
) {
  const compat = featureLevelOf(device) === 'compatibility';
  const usage =
    typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
      : 0x04 | 0x08;
  const tex = device.createTexture({
    label: 'reflections.probe',
    size: { width: size, height: size },
    mipLevelCount: levels,
    format,
    usage: usage | (compat ? GPUTextureUsage.COPY_DST : 0),
  });
  let oddMips: GPUTexture | null = null;
  try {
    if (compat) {
      oddMips = device.createTexture({
        label: 'reflections.probe.odd',
        size: [size >> 1, size >> 1],
        mipLevelCount: levels - 1,
        format,
        usage: usage | GPUTextureUsage.COPY_SRC,
      });
    }
    const allView = tex.createView({
      label: 'reflections.probe.all',
      baseMipLevel: 0,
      mipLevelCount: levels,
    });
    const mipViews: GPUTextureView[] = [];
    for (let m = 0; m < levels; m++) {
      const odd = m % 2 === 1 ? oddMips : null;
      mipViews.push(
        (odd ?? tex).createView({
          label: `reflections.probe.mip${m}`,
          baseMipLevel: odd ? m - 1 : m,
          mipLevelCount: 1,
        }),
      );
    }
    return { tex, allView, mipViews, oddMips };
  } catch (err) {
    oddMips?.destroy();
    tex.destroy();
    throw err;
  }
}

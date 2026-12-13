import fs from 'node:fs';
import { join } from 'node:path';

// Mirror testkit's detectLinuxHardwareRenderDevice without a cross-package import
// in the standalone bench CLI. Virtio and software DRM nodes aren't hardware GPUs.
function detectLinuxHardwareRenderDevice(): boolean {
  try {
    if (fs.existsSync('/dev/nvidiactl')) return true;
    if (!fs.existsSync('/dev/dri')) return false;
    for (const entry of fs.readdirSync('/dev/dri')) {
      if (!entry.startsWith('renderD')) continue;
      const path = join('/sys/class/drm', entry, 'device/vendor');
      if (!fs.existsSync(path)) continue;
      const vendor = fs.readFileSync(path, 'utf8').trim().toLowerCase();
      if (vendor && vendor !== '0x0000' && vendor !== '0x1af4') return true;
    }
  } catch {
    // Device nodes may be inaccessible in containers.
  }
  return false;
}

/**
 * Headless Chromium WebGPU flags per host OS (matching `@arcward/testkit` `webgpuLaunchArgs`):
 * - Linux uses ANGLE on Vulkan (SwiftShader when no hardware GPU exists, issue #24/#259);
 *   passing `--use-vulkan=swiftshader --use-webgpu-adapter=swiftshader` drops the adapter on
 *   newer Linux Chromium builds (`chromium-1243`, issue #259).
 * - macOS and other non-Linux hosts use their native backend (`--enable-unsafe-webgpu` only,
 *   issue #141).
 */
export function headlessGpuArgs(
  platform: string = process.platform,
  extraArgs: readonly string[] = [],
): string[] {
  if (platform === 'linux') {
    const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'];
    // Chromium 1255 can submit frames but capture solid black when Dawn and
    // the compositor use different Vulkan drivers (#5616).
    if (
      !extraArgs.some((arg) => arg === '--use-vulkan' || arg.startsWith('--use-vulkan=')) &&
      !process.env.VK_DRIVER_FILES?.trim() &&
      !process.env.VK_ICD_FILENAMES?.trim() &&
      !detectLinuxHardwareRenderDevice()
    ) {
      args.push('--use-vulkan=swiftshader');
    }
    return args;
  }
  return ['--enable-unsafe-webgpu'];
}

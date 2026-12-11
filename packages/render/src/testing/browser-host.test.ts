import { describe, expect, it } from 'vitest';
import {
  detectLinuxHardwareRenderDevice,
  resolveRenderBrowserParallelism,
} from './browser-host.ts';

describe('testing/browser-host (#5060)', () => {
  it('preserves parallel workers on macOS/desktop hardware while throttling Linux software hosts', () => {
    // macOS Metal 3 keeps full 4-worker parallelism.
    expect(
      resolveRenderBrowserParallelism({
        platform: 'darwin',
        env: {},
        defaultMaxWorkers: 4,
        hasHardwareRenderDevice: () => false,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'hardware' });

    // Linux cloud container without hardware DRM render node throttles to sequential SwiftShader.
    expect(
      resolveRenderBrowserParallelism({
        platform: 'linux',
        env: {},
        defaultMaxWorkers: 4,
        hasHardwareRenderDevice: () => false,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'linux-headless-no-gpu' });

    // Linux workstation with real hardware DRM/NVIDIA GPU preserves parallel workers.
    expect(
      resolveRenderBrowserParallelism({
        platform: 'linux',
        env: {},
        defaultMaxWorkers: 4,
        hasHardwareRenderDevice: () => true,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'hardware' });

    // Software Vulkan ICD / LIBGL override on Linux throttles even if hardware device exists.
    expect(
      resolveRenderBrowserParallelism({
        platform: 'linux',
        env: { VK_ICD_FILENAMES: '/usr/share/vulkan/icd.d/lvp_icd.x86_64.json' },
        defaultMaxWorkers: 4,
        hasHardwareRenderDevice: () => true,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'linux-software-icd' });

    // Explicit env overrides work across all platforms.
    expect(
      resolveRenderBrowserParallelism({
        platform: 'darwin',
        env: { ARCWARD_WEBGPU_SOFTWARE: '1' },
        defaultMaxWorkers: 4,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'env:ARCWARD_WEBGPU_SOFTWARE' });

    expect(
      resolveRenderBrowserParallelism({
        platform: 'linux',
        env: { ARCWARD_RENDER_BROWSER_WORKERS: '2', ARCWARD_WEBGPU_SOFTWARE: '1' },
        defaultMaxWorkers: 4,
      }),
    ).toEqual({
      maxWorkers: 2,
      fileParallelism: true,
      reason: 'env:ARCWARD_RENDER_BROWSER_WORKERS',
    });

    // Invalid explicit override falls back cleanly.
    expect(
      resolveRenderBrowserParallelism({
        platform: 'darwin',
        env: { ARCWARD_RENDER_BROWSER_WORKERS: '0', CI: 'true' },
        defaultMaxWorkers: 4,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'ci' });
  });

  it('distinguishes Linux hardware PCI DRM devices from virtual/missing render nodes', () => {
    expect(
      detectLinuxHardwareRenderDevice({
        exists: (p) => p === '/dev/nvidiactl',
      }),
    ).toBe(true);

    expect(
      detectLinuxHardwareRenderDevice({
        exists: () => false,
      }),
    ).toBe(false);

    // Virtual / vgem renderD128 without real vendor or virtio-gpu (0x1af4) returns false.
    expect(
      detectLinuxHardwareRenderDevice({
        exists: (p) => p === '/dev/dri' || p === '/sys/class/drm/renderD128/device/vendor',
        readdir: () => ['card0', 'renderD128'],
        readText: () => '0x1af4\n',
      }),
    ).toBe(false);

    // Real AMD/Intel/NVIDIA render node returns true.
    expect(
      detectLinuxHardwareRenderDevice({
        exists: (p) => p === '/dev/dri' || p === '/sys/class/drm/renderD128/device/vendor',
        readdir: () => ['card0', 'renderD128'],
        readText: () => '0x1002\n',
      }),
    ).toBe(true);
  });
});

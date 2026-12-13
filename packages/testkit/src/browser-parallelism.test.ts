import { describe, expect, it } from 'vitest';
import {
  BROWSER_MAX_WORKERS,
  BROWSER_WORKERS_ENV,
  detectLinuxHardwareRenderDevice,
  resolveBrowserParallelism,
} from './index.ts';

const noGpu = () => false;
const gpu = () => true;

describe('testkit/browser-parallelism (#5172)', () => {
  it('preserves desktop/hardware parallelism while throttling software-GPU & CI hosts', () => {
    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: {},
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
        hasHardwareRenderDevice: noGpu,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: {},
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
        hasHardwareRenderDevice: gpu,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: {},
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
        hasHardwareRenderDevice: noGpu,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'linux-headless-no-gpu' });

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: { VK_ICD_FILENAMES: '/usr/share/vulkan/icd.d/lvp_icd.x86_64.json' },
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
        hasHardwareRenderDevice: gpu,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'linux-software-icd' });

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: { VK_DRIVER_FILES: '/usr/share/vulkan/icd.d/radeon_icd.json' },
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
        hasHardwareRenderDevice: gpu,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: { LIBGL_ALWAYS_SOFTWARE: '1' },
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
        hasHardwareRenderDevice: gpu,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'linux-software-icd' });

    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: { ARCWARD_WEBGPU_SOFTWARE: '1' },
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'env:ARCWARD_WEBGPU_SOFTWARE' });

    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: { CI: 'true' },
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'ci' });

    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: { CI: 'false', ARCWARD_WEBGPU_SOFTWARE: '0' },
        defaultMaxWorkers: BROWSER_MAX_WORKERS,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });

    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: {},
        defaultMaxWorkers: 1,
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'default' });
  });

  it('honors ARCWARD_BROWSER_WORKERS override and ignores invalid or inherited values', () => {
    expect(BROWSER_WORKERS_ENV).toBe('ARCWARD_BROWSER_WORKERS');

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: { [BROWSER_WORKERS_ENV]: '2', ARCWARD_WEBGPU_SOFTWARE: '1' },
        hasHardwareRenderDevice: noGpu,
      }),
    ).toEqual({ maxWorkers: 2, fileParallelism: true, reason: 'env:ARCWARD_BROWSER_WORKERS' });

    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: { [BROWSER_WORKERS_ENV]: '1' },
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'env:ARCWARD_BROWSER_WORKERS' });

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: { [BROWSER_WORKERS_ENV]: '0', CI: 'true' },
        hasHardwareRenderDevice: noGpu,
      }).reason,
    ).toBe('ci');

    expect(
      resolveBrowserParallelism({
        platform: 'linux',
        env: { [BROWSER_WORKERS_ENV]: 'abc' },
        hasHardwareRenderDevice: noGpu,
      }).reason,
    ).toBe('linux-headless-no-gpu');

    expect(
      resolveBrowserParallelism({
        platform: 'darwin',
        env: Object.create({ [BROWSER_WORKERS_ENV]: '1', CI: 'true' }) as Record<
          string,
          string | undefined
        >,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });
  });

  it('detects Linux hardware GPU nodes while rejecting virtual/missing DRM nodes', () => {
    const fsFrom = (files: Record<string, string>, dirs: Record<string, string[]>) => ({
      exists: (p: string) => Object.hasOwn(files, p) || Object.hasOwn(dirs, p),
      readdir: (p: string): string[] => (Object.hasOwn(dirs, p) ? (dirs[p] ?? []) : []),
      readText: (p: string): string => (Object.hasOwn(files, p) ? (files[p] ?? '') : ''),
    });

    expect(detectLinuxHardwareRenderDevice(fsFrom({ '/dev/nvidiactl': '' }, {}))).toBe(true);
    expect(detectLinuxHardwareRenderDevice(fsFrom({}, {}))).toBe(false);
    expect(
      detectLinuxHardwareRenderDevice(
        fsFrom(
          { '/sys/class/drm/renderD128/device/vendor': '0x1002\n' },
          { '/dev/dri': ['card0', 'renderD128'] },
        ),
      ),
    ).toBe(true);
    expect(
      detectLinuxHardwareRenderDevice(
        fsFrom(
          { '/sys/class/drm/renderD128/device/vendor': '0x1af4\n' },
          { '/dev/dri': ['renderD128', 'renderD129'] },
        ),
      ),
    ).toBe(false);
    expect(
      detectLinuxHardwareRenderDevice(
        fsFrom(
          { '/sys/class/drm/renderD128/device/vendor': '0x0000\n' },
          { '/dev/dri': ['renderD128'] },
        ),
      ),
    ).toBe(false);
    expect(
      detectLinuxHardwareRenderDevice({
        exists: (p: string) => p === '/dev/dri',
        readdir: () => {
          throw new Error('EACCES');
        },
      }),
    ).toBe(false);
  });
});

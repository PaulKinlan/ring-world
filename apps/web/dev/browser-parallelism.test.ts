import { describe, expect, it } from 'vitest';
import {
  detectLinuxHardwareRenderDevice,
  resolveWebBrowserParallelism,
  throttleBrowserProjects,
} from './browser-parallelism.ts';

const noGpu = () => false;
const gpu = () => true;

describe('apps/web browser-test parallelism (#5131)', () => {
  it('keeps full parallelism on macOS and on Linux hosts with a real GPU', () => {
    expect(
      resolveWebBrowserParallelism({ defaultMaxWorkers: 4, platform: 'darwin', env: {} }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });
    expect(
      resolveWebBrowserParallelism({
        defaultMaxWorkers: 4,
        platform: 'linux',
        env: {},
        hasHardwareRenderDevice: gpu,
      }),
    ).toEqual({ maxWorkers: 4, fileParallelism: true, reason: 'default' });
  });

  it('runs serially on headless Linux without a GPU, software Vulkan ICDs, CI and the software flag', () => {
    const linux = (env: Record<string, string>, hw = noGpu) =>
      resolveWebBrowserParallelism({
        defaultMaxWorkers: 4,
        platform: 'linux',
        env,
        hasHardwareRenderDevice: hw,
      });
    expect(linux({})).toEqual({
      maxWorkers: 1,
      fileParallelism: false,
      reason: 'linux-headless-no-gpu',
    });
    expect(
      linux({ VK_ICD_FILENAMES: '/usr/share/vulkan/icd.d/lvp_icd.x86_64.json' }, gpu).reason,
    ).toBe('linux-software-icd');
    expect(linux({ LIBGL_ALWAYS_SOFTWARE: '1' }, gpu).reason).toBe('linux-software-icd');
    expect(
      resolveWebBrowserParallelism({
        defaultMaxWorkers: 4,
        platform: 'darwin',
        env: { CI: 'true' },
      }).reason,
    ).toBe('ci');
    expect(
      resolveWebBrowserParallelism({
        defaultMaxWorkers: 4,
        platform: 'darwin',
        env: { ARCWARD_WEBGPU_SOFTWARE: '1' },
      }),
    ).toEqual({ maxWorkers: 1, fileParallelism: false, reason: 'env:ARCWARD_WEBGPU_SOFTWARE' });
    // `CI=false` / `CI=0` do not count as CI.
    expect(
      resolveWebBrowserParallelism({
        defaultMaxWorkers: 4,
        platform: 'darwin',
        env: { CI: 'false' },
      }).reason,
    ).toBe('default');
  });

  it('honours ARCWARD_WEB_BROWSER_WORKERS in both directions and ignores junk values', () => {
    const r = (v: string, platform = 'linux') =>
      resolveWebBrowserParallelism({
        defaultMaxWorkers: 4,
        platform,
        env: { ARCWARD_WEB_BROWSER_WORKERS: v },
        hasHardwareRenderDevice: noGpu,
      });
    expect(r('3')).toEqual({
      maxWorkers: 3,
      fileParallelism: true,
      reason: 'env:ARCWARD_WEB_BROWSER_WORKERS',
    });
    expect(r('1', 'darwin')).toEqual({
      maxWorkers: 1,
      fileParallelism: false,
      reason: 'env:ARCWARD_WEB_BROWSER_WORKERS',
    });
    expect(r('0').reason).toBe('linux-headless-no-gpu');
    expect(r('lots').reason).toBe('linux-headless-no-gpu');
  });

  it('detects real GPUs from /dev/nvidiactl or a PCI-backed render node, not virtio or vgem', () => {
    const fs = (files: Record<string, string>, dirs: Record<string, string[]>) => ({
      exists: (p: string) => p in files || p in dirs,
      readdir: (p: string) => dirs[p] ?? [],
      readText: (p: string) => files[p] ?? '',
    });
    expect(detectLinuxHardwareRenderDevice(fs({ '/dev/nvidiactl': '' }, {}))).toBe(true);
    expect(detectLinuxHardwareRenderDevice(fs({}, {}))).toBe(false);
    expect(
      detectLinuxHardwareRenderDevice(
        fs(
          { '/sys/class/drm/renderD128/device/vendor': '0x8086\n' },
          { '/dev/dri': ['card0', 'renderD128'] },
        ),
      ),
    ).toBe(true);
    expect(
      detectLinuxHardwareRenderDevice(
        fs(
          { '/sys/class/drm/renderD128/device/vendor': '0x1af4\n' },
          { '/dev/dri': ['renderD128', 'renderD129'] },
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

  it('throttles only the Chromium projects of a browserTest() config', () => {
    const projects = [
      { extends: true, test: { name: 'node', include: ['a'] } },
      { extends: true, test: { name: 'chromium-isolated', maxWorkers: 4, include: ['b'] } },
    ];
    const out = throttleBrowserProjects(projects) ?? [];
    expect(out[0]).toBe(projects[0]);
    const chromium = out[1] as unknown as {
      test: { maxWorkers: number; fileParallelism: boolean };
    };
    const expected = resolveWebBrowserParallelism({ defaultMaxWorkers: 4 });
    expect(chromium.test.maxWorkers).toBe(expected.maxWorkers);
    expect(chromium.test.fileParallelism).toBe(expected.fileParallelism);
    expect(throttleBrowserProjects(undefined)).toBeUndefined();
  });
});

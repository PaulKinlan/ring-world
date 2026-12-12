import { describe, expect, it } from 'vitest';
import {
  classifyRenderFatal,
  GPU_HELP_TITLE,
  gpuHelpDetails,
  gpuHelpPlatform,
  gpuHelpText,
  LINUX_FLATPAK_COMMAND,
  needsGpuHelp,
} from './text.ts';

const LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';

describe('classifyRenderFatal', () => {
  it('sorts the render worker reasons', () => {
    expect(classifyRenderFatal('no WebGPU adapter')).toBe('no-adapter');
    expect(classifyRenderFatal('WebGPU is not available in this worker')).toBe('no-adapter');
    expect(classifyRenderFatal('no WebGPU device')).toBe('device-create');
    expect(
      classifyRenderFatal("Failed to execute 'requestDevice' on 'GPUAdapter': out of memory"),
    ).toBe('device-create');
    expect(classifyRenderFatal('GPU device lost 4 times; last: unknown x')).toBe('device-lost');
    expect(classifyRenderFatal('GPU device could not be recreated: no WebGPU adapter')).toBe(
      'device-lost',
    );
    expect(
      classifyRenderFatal(
        'GPU device could not be recreated after device loss (unknown: DXGI_ERROR_DEVICE_HUNG): graphics adapter unavailable',
      ),
    ).toBe('device-lost');
    expect(classifyRenderFatal('DXGI_ERROR_DEVICE_REMOVED')).toBe('device-lost');
    expect(classifyRenderFatal('GPU device could not be recreated: boom')).toBe('device-lost');
    expect(classifyRenderFatal('shader failed to compile')).toBe('other');
    expect(classifyRenderFatal(undefined)).toBe('other');
  });

  it('offers help only for adapter and device trouble', () => {
    expect(needsGpuHelp('no-adapter')).toBe(true);
    expect(needsGpuHelp('device-create')).toBe(true);
    expect(needsGpuHelp('device-lost')).toBe(false);
    expect(needsGpuHelp('other')).toBe(false);
  });
});

describe('gpuHelpPlatform', () => {
  it('reads the platform from the user agent', () => {
    expect(gpuHelpPlatform(LINUX_UA)).toBe('linux');
    expect(gpuHelpPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/147')).toBe('windows');
    expect(gpuHelpPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/147')).toBe(
      'mac',
    );
    expect(gpuHelpPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/147 Mobile')).toBe(
      'android',
    );
    expect(gpuHelpPlatform('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/147')).toBe('chromeos');
    expect(gpuHelpPlatform(null)).toBe('other');
  });
});

describe('gpuHelpText', () => {
  it('gives Linux the hybrid GPU command and everyone the common steps', () => {
    const linux = gpuHelpText('no-adapter', 'linux');
    expect(linux.title).toBe(GPU_HELP_TITLE);
    expect(linux.command).toBe(LINUX_FLATPAK_COMMAND);
    expect(linux.command).toContain('DRI_PRIME');
    expect(linux.platformNote).toContain('Intel and NVIDIA');
    expect(linux.steps.join(' ')).toContain('chrome://gpu');
    const mac = gpuHelpText('device-create', 'mac');
    expect(mac.command).toBeUndefined();
    expect(mac.steps).toEqual(linux.steps);
    expect(gpuHelpText('no-adapter', 'windows').platformNote).toContain('High performance');
    const lost = gpuHelpText('device-lost', 'windows');
    expect(lost.title).toContain('graphics card');
    expect(lost.steps.join(' ')).toContain('reload');
    expect(lost.steps.join(' ')).not.toContain('chrome://gpu');
  });

  it('copies only the error and the browser', () => {
    const text = gpuHelpDetails('no WebGPU adapter', 'no-adapter', LINUX_UA);
    expect(text).toContain('no WebGPU adapter');
    expect(text).toContain(LINUX_UA);
    expect(text).not.toMatch(/https?:/);
  });
});

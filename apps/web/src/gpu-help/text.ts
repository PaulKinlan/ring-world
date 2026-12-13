// What to tell a player when the browser has WebGPU but would not give the game a graphics
// adapter or device (issue #4834). Pure text and classification: no DOM here, so it is easy
// to test. Paul (2026-12-11): a warning that says how to fix it is enough, no code workaround.

import {
  classifyRenderFatal,
  GPU_HELP_NOTE,
  GPU_HELP_PAGE,
  GPU_HELP_TITLE,
  type GpuHelpPlatform,
  gpuHelpPlatform,
  needsGpuHelp,
  type RenderFatalCategory,
} from './classify.ts';

export {
  classifyRenderFatal,
  GPU_HELP_NOTE,
  GPU_HELP_PAGE,
  GPU_HELP_TITLE,
  type GpuHelpPlatform,
  gpuHelpPlatform,
  needsGpuHelp,
  type RenderFatalCategory,
};

export const WEBGPU_SAMPLE_URL = 'https://webgpu.github.io/webgpu-samples/?sample=helloTriangle';

/**
 * Starts Flatpak Chrome pinned to the Intel chip of an Intel + NVIDIA laptop. This is the
 * command that worked for the player who reported #4834 (Kubuntu, Wayland).
 */
export const LINUX_FLATPAK_COMMAND = [
  'flatpak run \\',
  '  --env=DRI_PRIME=pci-0000_00_02_0 \\',
  "  --env='VK_LOADER_DRIVERS_SELECT=*intel*' \\",
  '  com.google.Chrome --ozone-platform=wayland',
].join('\n');

/** The same for Chrome installed as a normal package. */
export const LINUX_CHROME_COMMAND =
  "DRI_PRIME=pci-0000_00_02_0 VK_LOADER_DRIVERS_SELECT='*intel*' google-chrome --ozone-platform=wayland";

export interface GpuHelpText {
  readonly title: string;
  readonly body: string;
  /** Steps for everyone, in the order to try them. */
  readonly steps: readonly string[];
  /** An extra note for this platform, with an optional command to copy. */
  readonly platformNote?: string;
  readonly command?: string;
}

export function gpuHelpText(category: RenderFatalCategory, platform: GpuHelpPlatform): GpuHelpText {
  if (category === 'device-lost') {
    return {
      title: 'Your graphics card reset or stopped working',
      body: 'Arcward draws its world with WebGPU, and the graphics driver reset or dropped the connection while rendering. Reloading the page usually restores the graphics session.',
      steps: [
        'Close heavy tabs or graphics-intensive apps, then reload this page.',
        'If it keeps happening, update your graphics drivers and browser.',
      ],
    };
  }
  const body =
    category === 'no-adapter'
      ? 'Arcward draws its world with WebGPU. This browser has WebGPU, but it would not give Arcward a graphics card to draw with. This is usually a browser or driver setting, and it can often be fixed.'
      : 'Arcward draws its world with WebGPU. This browser found a graphics card but could not start it for Arcward. This is usually a browser or driver problem, and it can often be fixed.';
  const steps = [
    'Open chrome://gpu in a new tab and find the line that starts "WebGPU". It should say "Hardware accelerated".',
    'In the browser\'s Settings, under System, turn on "Use graphics acceleration when available", then restart the browser.',
    'Update the browser and your graphics drivers, then restart the computer.',
    'Try the WebGPU test triangle (link below). If it does not draw either, the problem is in the browser or driver, not in Arcward.',
  ];
  if (platform === 'linux') {
    return {
      title: GPU_HELP_TITLE,
      body,
      steps,
      platformNote:
        'On Linux, laptops with two graphics chips (Intel and NVIDIA) can leave Chrome on a chip it cannot use. Starting Chrome pinned to the Intel chip fixed this for another player. For Flatpak Chrome:',
      command: LINUX_FLATPAK_COMMAND,
    };
  }
  if (platform === 'windows') {
    return {
      title: GPU_HELP_TITLE,
      body,
      steps,
      platformNote:
        'On a Windows laptop with two graphics chips, open Settings, System, Display, Graphics, add your browser and choose "High performance".',
    };
  }
  return { title: GPU_HELP_TITLE, body, steps };
}

/** What "Copy details" puts on the clipboard, for a bug report. No address, no ring name. */
export function gpuHelpDetails(
  reason: string,
  category: RenderFatalCategory,
  userAgent: string,
): string {
  return [
    'Arcward could not start its renderer.',
    `Problem: ${category}`,
    `Message: ${reason}`,
    `Browser: ${userAgent}`,
  ].join('\n');
}

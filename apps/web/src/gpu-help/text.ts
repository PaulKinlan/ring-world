// What to tell a player when the browser has WebGPU but would not give the game a graphics
// adapter or device (issue #4834). Pure text and classification: no DOM here, so it is easy
// to test. Paul (2026-12-11): a warning that says how to fix it is enough, no code workaround.

/** Why the renderer could not run, as `render.fatal` reports it in its `category` field. */
export type RenderFatalCategory = 'no-adapter' | 'device-create' | 'device-lost' | 'other';

export type GpuHelpPlatform =
  | 'linux'
  | 'windows'
  | 'mac'
  | 'chromeos'
  | 'android'
  | 'ios'
  | 'other';

export const GPU_HELP_PAGE = '/help/webgpu.html';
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

/**
 * Sorts the render worker's `fatal` reason. Only failures we recognise count as adapter or
 * device trouble: anything else (a bug of ours, say) stays `other` and keeps the plain error.
 * `adapter.requestDevice` rejects with the browser's own words, which name the call.
 */
export function classifyRenderFatal(reason: unknown): RenderFatalCategory {
  const text = typeof reason === 'string' ? reason : '';
  // Check device-loss before adapter/device-create errors so a post-loss failure
  // ("GPU device could not be recreated: no WebGPU adapter") is never misattributed
  // to missing initial hardware/flags (#5315).
  if (/device lost|could not be recreated|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i.test(text)) {
    return 'device-lost';
  }
  if (/no WebGPU adapter|WebGPU is not available/i.test(text)) return 'no-adapter';
  if (/no WebGPU device|requestDevice/i.test(text)) return 'device-create';
  return 'other';
}

/** True for the failures the troubleshooting panel is for. */
export function needsGpuHelp(category: RenderFatalCategory): boolean {
  return category === 'no-adapter' || category === 'device-create';
}

export function gpuHelpPlatform(userAgent: unknown): GpuHelpPlatform {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'mac';
  if (/Linux|X11/i.test(ua)) return 'linux';
  return 'other';
}

export interface GpuHelpText {
  readonly title: string;
  readonly body: string;
  /** Steps for everyone, in the order to try them. */
  readonly steps: readonly string[];
  /** An extra note for this platform, with an optional command to copy. */
  readonly platformNote?: string;
  readonly command?: string;
}

export const GPU_HELP_TITLE = "Your browser can't use the graphics card right now";
/** The short note in the boot message, shown at once and kept if the panel cannot load. */
export const GPU_HELP_NOTE = `${GPU_HELP_TITLE}. See ${GPU_HELP_PAGE} for how to fix it.`;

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

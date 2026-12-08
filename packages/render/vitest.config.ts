import { browserTest } from '@arcward/testkit';
import { playwright } from '@vitest/browser-playwright';

// Node tests (*.test.ts) and Chromium tests (*.browser.test.ts, software WebGPU when there is no GPU).
const config = browserTest();

// TODO(PR 104): remove once testkit launches Chromium with --use-angle=vulkan. Without it,
// headless Chromium loses the WebGPU device the first time a frame is presented to a canvas.
const executablePath = process.env.ARCWARD_CHROMIUM;
for (const p of config.test?.projects ?? []) {
  const browser = typeof p === 'object' && 'test' in p ? p.test?.browser : undefined;
  if (browser?.enabled) {
    browser.provider = playwright({
      launchOptions: {
        ...(executablePath ? { executablePath } : {}),
        args: [
          '--enable-unsafe-webgpu',
          '--enable-features=Vulkan',
          '--use-angle=vulkan',
          '--use-vulkan=swiftshader',
          '--use-webgpu-adapter=swiftshader',
        ],
      },
    });
  }
}

export default config;

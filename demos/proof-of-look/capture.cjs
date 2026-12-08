// Headless capture of a reference view with software WebGPU (SwiftShader).
// Usage: serve this folder on http://localhost:8123, then
//   node capture.cjs "http://localhost:8123/index.html?still=4&w=640&h=360&q=laptop&offscreen&clean&preset=first-light" out.png
// Needs Playwright with Chromium. Frame times from software rendering are not performance numbers.
const { chromium } = require('playwright');
const [, , url, out, timeoutS = '1800'] = process.argv;
(async () => {
  const browser = await chromium.launch({
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--use-webgpu-adapter=swiftshader', '--disable-vulkan-surface'],
  });
  const u = new URL(url);
  const page = await browser.newPage({ viewport: { width: +u.searchParams.get('w') || 1280, height: +u.searchParams.get('h') || 720 } });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: +timeoutS * 1000, polling: 2000 });
  await page.screenshot({ path: out });
  console.log(await page.evaluate(() => document.getElementById('hud').textContent));
  await browser.close();
})();

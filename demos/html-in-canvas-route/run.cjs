// Runs one probe folder in Chromium and prints what it found (window.R) as JSON.
// node run.cjs <folder> [extra chrome flags] [query string] [screenshot.png]
//   HEADED=1      real GPU, visible window (the only way to check presenting; see README)
//   CHROME=<path> use this Chrome binary instead of Playwright's
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.resolve(__dirname, process.argv[2] ?? '');
const flags = (process.argv[3] ?? '').split(' ').filter(Boolean);
const query = process.argv[4] ?? '';
const shot = process.argv[5];
const HEADLESS_GPU = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader',
];

const srv = http
  .createServer((req, res) => {
    const file = path.join(dir, path.basename(req.url.split('?')[0]));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(fs.readFileSync(file));
  })
  .listen(8123);

(async () => {
  const headed = process.env.HEADED === '1';
  const browser = await chromium.launch({
    headless: !headed,
    executablePath: process.env.CHROME || undefined,
    args: [...(headed ? ['--enable-unsafe-webgpu'] : HEADLESS_GPU), ...flags],
  });
  const page = await browser.newPage();
  page.on('console', (m) => console.log('console:', m.text()));
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  await page.goto(`http://localhost:8123/page.html${query}`);
  await page.waitForFunction(() => window.R?.done, null, { timeout: 30000 }).catch(() => {});
  console.log(browser.version());
  console.log(JSON.stringify(await page.evaluate(() => window.R), null, 1));
  if (shot) await page.screenshot({ path: shot });
  await browser.close();
  srv.close();
})();

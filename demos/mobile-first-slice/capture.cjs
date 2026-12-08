// Screenshots for demos/mobile-first-slice: a phone (844x390, dpr 3, touch) opens <url>,
// waits, taps Tap to start, then opens Menu. Run: node capture.cjs <url> <out-dir>
const { chromium } = require('playwright');
(async () => {
  const url = process.argv[2];
  const out = process.argv[3];
  const b = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
  const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36' });
  const p = await ctx.newPage();
  const logs = [];
  p.on('console', (m) => logs.push(m.type() + ': ' + m.text().slice(0, 200)));
  await p.goto(url, { waitUntil: 'load' });
  console.log('coarse', await p.evaluate(() => matchMedia('(pointer: coarse)').matches));
  await p.waitForSelector('.aw-mobile-start', { timeout: 30000 });
  await p.waitForTimeout(6000);
  await p.screenshot({ path: out + '/phone-1-tap-to-start.png', scale: 'css' });
  await p.tap('.aw-mobile-start');
  await p.waitForSelector('.aw-menu-btn', { timeout: 30000 });
  await p.waitForTimeout(8000);
  await p.screenshot({ path: out + '/phone-2-playing.png', scale: 'css' });
  const full = await p.evaluate(() => { const f = document.querySelector('.aw-mobile-full'); return f && !f.hidden ? JSON.stringify(f.getBoundingClientRect()) : 'hidden'; });
  console.log('full button', full);
  console.log('unsupported', await p.evaluate(() => document.getElementById('quality-unsupported')?.dataset.reason ?? 'none'));
  await p.tap('.aw-menu-btn');
  await p.waitForSelector('dialog.aw-sheet[open]');
  await p.waitForTimeout(800);
  await p.screenshot({ path: out + '/phone-3-menu.png', scale: 'css' });
  console.log(logs.filter((l) => /error/i.test(l)).slice(0, 8).join('\n'));
  await b.close();
})();

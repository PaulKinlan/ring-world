const { chromium } = require('playwright');
const out = process.argv[2]; const extra = process.argv[3] || '';
(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] });
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.type() + ': ' + m.text()));
  await page.goto('http://localhost:5173/r/mobile-test?flags=no-render-terrain,no-render-atmosphere,debug-grid' + extra, { waitUntil: 'load' });
  await page.waitForTimeout(6000);
  const s0 = await page.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches, shell: !!document.getElementById('aw-mobile-shell'),
    btn: !!document.querySelector('.aw-mobile-start'), vp: document.querySelector('meta[name=viewport]').content,
    canvas: [getComputedStyle(document.getElementById('game')).width, getComputedStyle(document.getElementById('game')).height] }));
  console.log('before tap', JSON.stringify(s0));
  
  // Long tasks on rotation
  await page.evaluate(() => { window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask' }); });
  if (await page.$('.aw-mobile-start')) await page.tap('.aw-mobile-start');
  await page.waitForTimeout(1500);
  const s1 = await page.evaluate(() => ({ fs: !!document.fullscreenElement, btn: !!document.querySelector('.aw-mobile-start') }));
  console.log('after tap', JSON.stringify(s1));
  
  const cdp = await ctx.newCDPSession(page);
  const state = () => page.evaluate(() => ({ scrollY: scrollY, scale: visualViewport.scale, sel: String(getSelection()) }));
  // swipe up on canvas
  const tp = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  await tp('touchStart', [{ x: 400, y: 300 }]);
  for (let i = 1; i <= 10; i++) await tp('touchMove', [{ x: 400, y: 300 - i * 25 }]);
  await tp('touchEnd', []);
  console.log('after swipe', JSON.stringify(await state()));
  // pinch out
  await tp('touchStart', [{ x: 400, y: 200, id: 1 }, { x: 440, y: 200, id: 2 }]);
  for (let i = 1; i <= 10; i++) await tp('touchMove', [{ x: 400 - i * 20, y: 200, id: 1 }, { x: 440 + i * 20, y: 200, id: 2 }]);
  await tp('touchEnd', []);
  await page.waitForTimeout(300);
  console.log('after pinch', JSON.stringify(await state()));
  // CDP synthesized pinch too
  await cdp.send('Input.synthesizePinchGesture', { x: 420, y: 200, scaleFactor: 2.5, gestureSourceType: 'touch' });
  await page.waitForTimeout(300);
  console.log('after synth pinch', JSON.stringify(await state()));
  // double tap
  await cdp.send('Input.synthesizeTapGesture', { x: 420, y: 200, tapCount: 2, gestureSourceType: 'touch' });
  await page.waitForTimeout(500);
  console.log('after double tap', JSON.stringify(await state()));
  // long press
  await cdp.send('Input.synthesizeTapGesture', { x: 420, y: 200, duration: 1200, gestureSourceType: 'touch' });
  await page.waitForTimeout(300);
  console.log('after long press', JSON.stringify(await state()));
  console.log('fs now', await page.evaluate(() => !!document.fullscreenElement));
  await page.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  await page.waitForTimeout(800);
  // rotate to portrait
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1500);
  const s2 = await page.evaluate(() => ({ canvas: [getComputedStyle(document.getElementById('game')).width, getComputedStyle(document.getElementById('game')).height],
    hint: !document.querySelector('.aw-mobile-hint').hidden, lt: window.__lt }));
  console.log('portrait', JSON.stringify(s2));
  await page.screenshot({ path: out + '/portrait.png' });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(1500);
  console.log('back to landscape', JSON.stringify(await page.evaluate(() => ({ canvas: [getComputedStyle(document.getElementById('game')).width, getComputedStyle(document.getElementById('game')).height], hint: !document.querySelector('.aw-mobile-hint').hidden, lt: window.__lt }))));
  console.log(logs.filter((l) => /mobile|error/i.test(l)).slice(0, 15).join('\n'));
  await browser.close();
})();

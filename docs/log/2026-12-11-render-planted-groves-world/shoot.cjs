const { chromium } = require('playwright');
const [base, out, plantS, plantU, viewQ] = process.argv.slice(2);
const ring = '/r/amber-hollow/basne-gen';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  let page = await ctx.newPage();
  const start = async (addr, waitMs) => {
    await page.close().catch(() => {});
    await sleep(3000);
    page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('pageerror', e.message));
    await page.goto(base + ring + '/' + addr, { waitUntil: 'load', timeout: 120000 });
    await sleep(5000);
    await page.mouse.click(640, 360);
    await sleep(waitMs);
    await page.keyboard.press('Escape').catch(() => {});
  };
  const panel = async () => {
    const open = await page.$eval('.aw-seed-carrying details', (d) => d.open).catch(() => null);
    if (open === false) await page.$eval('.aw-seed-carrying summary', (e) => e.click());
    await sleep(300);
  };
  const status = () => page.$eval('.aw-seed-carrying [role=status]', (e) => e.textContent).catch(() => '?');
  const clickSel = async (sel) => {
    const el = await page.$(sel);
    if (!el) return false;
    await el.evaluate((e) => e.click());
    await sleep(300);
    return true;
  };
  const shot = async (name) => {
    await page.addStyleTag({ content: 'body *:not(canvas){visibility:hidden !important}' }).catch(() => {});
    await page.screenshot({ path: `${out}/${name}.png`, timeout: 180000 });
    await page.evaluate(() => document.querySelectorAll('style').forEach((s) => { if (s.textContent.startsWith('body *:not(canvas)')) s.remove(); }));
  };
  await start('-14.277,435.747?q=low&flags=seed-carrying', 25000);
  await panel();
  await clickSel('.aw-seed-carrying button[data-action=gather]:not([hidden])');
  console.log('gather:', await status());
  await start(`${plantS},${plantU}?q=low&flags=seed-carrying`, 20000);
  await panel();
  if (!(await clickSel('.aw-seed-carrying button[data-action=plant]'))) {
    console.log('no plant:', await page.$eval('.aw-seed-carrying [data-note=plant]', (e) => e.textContent).catch(() => '?'));
  }
  console.log('plant:', await status());
  await start(`${viewQ}&flags=seed-carrying`.replace('&flags', viewQ.includes('?') ? '&flags' : '?flags'), 40000);
  await panel();
  for (const [days, name] of [[0, 'a-now'], [7, 'b-week'], [30, 'c-month'], [90, 'd-season']]) {
    await page.$eval('.aw-seed-carrying select[data-action=look-ahead]', (e, d) => { e.value = d; e.dispatchEvent(new Event('change', { bubbles: true })); }, String(days));
    await sleep(days === 0 ? 5000 : 35000);
    await shot(`grove-${name}`);
    console.log('shot', name, (await page.$eval('.aw-seed-carrying [data-list=groves]', (e) => e.textContent).catch(() => '?')).slice(0, 120));
  }
  await clickSel('.aw-seed-carrying button[data-action=remove]');
  console.log('remove:', await status());
  await sleep(35000);
  await shot('grove-e-removed');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

// Headless Chromium verifier for `packages/light/workbench/index.html`.
// Switches across all 5 ring classes, exercises shadow-square phase + Eclipse jump,
// artificial lamp axis-line/track-sun toggles + segment repairs, and asserts zero
// pageerror / console.error. Run from `packages/light`:
//   node workbench/verify.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({
  root: process.cwd(),
  server: { port: 5199, strictPort: false },
  logLevel: 'error',
});
await server.listen();
const addr = server.httpServer?.address();
const port = typeof addr === 'object' && addr ? addr.port : 5199;

const executablePath = process.env.ARCWARD_CHROMIUM;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto(`http://localhost:${port}/workbench/index.html`, { waitUntil: 'load' });
  await page.waitForSelector('#preset-bar button[data-preset]');

  // 1. Cycle through all 5 ring classes
  const expectedPresets = ['small', 'bishop', 'tuned', 'orbital', 'great'];
  for (const id of expectedPresets) {
    await page.locator(`#preset-bar button[data-preset="${id}"]`).click();
    await page.waitForTimeout(25);
    const pressed = await page
      .locator(`#preset-bar button[data-preset="${id}"]`)
      .getAttribute('aria-pressed');
    assert.equal(pressed, 'true', `expected preset button ${id} pressed`);
    const statsText = await page.locator('#stats').textContent();
    assert.ok(statsText?.includes(`(${id})`), `expected stats to show ${id}, got: ${statsText}`);
  }

  // 2. Shadow-square phase scrub + Eclipse jump on `great`
  await page.locator('#preset-bar button[data-preset="great"]').click();
  await page.locator('#btn-jump-eclipse').click();
  await page.locator('input[name="squaresPhaseDeg"]').fill('45');
  await page.locator('input[name="squaresPhaseDeg"]').dispatchEvent('input');
  await page.waitForTimeout(25);
  const statsGreat = await page.locator('#stats').textContent();
  assert.ok(statsGreat?.includes('plates:'), 'expected plates telemetry on great');
  const archCard = await page.locator('[data-card="arch"] .irr-v').textContent();
  assert.ok(archCard?.includes('W/m²'), `expected W/m² in arch bounce card, got: ${archCard}`);

  // 3. Artificial lamp controls & segment repairs on `small`
  await page.locator('#preset-bar button[data-preset="small"]').click();
  await page.locator('#btn-lamp-track').click();
  await page.locator('input[name="artCond"]').fill('0.5');
  await page.locator('input[name="artCond"]').dispatchEvent('input');
  await page.locator('.seg-btn[data-seg="0"]').click();
  await page.locator('#btn-lamp-axis').click();
  await page.waitForTimeout(25);
  const statsArt = await page.locator('#stats').textContent();
  assert.ok(
    statsArt?.includes('artificial: axis-line'),
    `expected axis-line artificial stats, got: ${statsArt}`,
  );
  await page.locator('#btn-lamp-preset').click();
  const statsNat = await page.locator('#stats').textContent();
  assert.ok(
    statsNat?.includes('scheme: orbital'),
    `expected return to natural orbital scheme, got: ${statsNat}`,
  );

  assert.deepEqual(pageErrors, [], `unexpected pageerrors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);

  console.info(
    '[light-workbench] PASS: 5/5 ring presets, shadow-square scrub, arch-bounce & artificial lamp verified (0 errors)',
  );
} finally {
  await browser.close();
  await server.close();
}

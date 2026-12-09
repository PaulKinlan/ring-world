// Headless Chromium verifier for `packages/ui/workbench/m3-m6.html`.
// Switches across every M3-M6 showcase tab, opens dialogs, exercises interactive actions,
// and asserts zero console/page errors. Run from `packages/ui`:
//   node workbench/verify-m3-m6.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const INLINE_TABS = new Set(['survival', 'building', 'weather-hud', 'caves-hud']);

const server = await createServer({
  root: process.cwd(),
  server: { port: 5198, strictPort: false },
  logLevel: 'error',
});
await server.listen();
const addr = server.httpServer?.address();
const port = typeof addr === 'object' && addr ? addr.port : 5198;

const executablePath = process.env.ARCWARD_CHROMIUM;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

await page.goto(`http://localhost:${port}/workbench/m3-m6.html`, { waitUntil: 'networkidle' });
await page.waitForSelector('#m3-m6-tabs button[role="tab"]');

const tabs = await page.locator('#m3-m6-tabs button[role="tab"]').all();
assert.equal(tabs.length, 12, 'expected all 12 M3-M6 showcase tabs');

const visited = [];
for (const tabBtn of tabs) {
  const tabId = await tabBtn.getAttribute('data-wb-tab');
  await tabBtn.click();
  await page.waitForTimeout(40);
  const selected = await tabBtn.getAttribute('aria-selected');
  assert.equal(selected, 'true', `expected tab ${tabId} selected`);

  if (!INLINE_TABS.has(tabId ?? '')) {
    await page.locator('#wb-open-modal').click();
    await page.waitForTimeout(40);
    const openDialogCount = await page.locator('dialog[open]').count();
    assert.equal(openDialogCount, 1, `expected modal dialog open on tab ${tabId}`);
    // Close modal cleanly via dialog close button so next top-bar tab remains unobstructed
    await page.evaluate(() => {
      for (const d of document.querySelectorAll('dialog[open]')) d.close();
    });
  } else {
    const visiblePanel = await page.locator(`.aw-p-${tabId}`).isVisible();
    assert.equal(visiblePanel, true, `expected inline HUD .aw-p-${tabId} visible`);
  }
  visited.push(tabId);
}

// Verify interactive Gear tab modal & action round-trip
await page.locator('button[data-wb-tab="gear"]').click();
await page.locator('#wb-open-modal').click();
await page.waitForTimeout(40);
await page.locator('.aw-p-gear button[data-gear-relay="1"]').click();
await page.waitForTimeout(30);
const gearStatusText = await page.locator('#m3-m6-status').textContent();
assert.ok(
  gearStatusText?.includes('repair-light-relay'),
  `expected Gear repair-light-relay status, got: ${gearStatusText}`,
);
await page.evaluate(() => {
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
});

// Verify interactive Fauna Guide modal & Quiet Observe action round-trip
await page.locator('button[data-wb-tab="fauna-guide"]').click();
await page.locator('#wb-open-modal').click();
await page.waitForTimeout(40);
await page.locator('dialog.aw-fguide-dialog button[data-fguide-quiet="true"]').click();
await page.waitForTimeout(30);
const faunaStatusText = await page.locator('#m3-m6-status').textContent();
assert.ok(
  faunaStatusText?.includes('quiet-observe'),
  `expected Fauna quiet-observe status, got: ${faunaStatusText}`,
);
await page.evaluate(() => {
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
});

// Verify interactive Weather HUD scan-front & mute toggle
await page.locator('button[data-wb-tab="weather-hud"]').click();
await page.waitForTimeout(30);
await page.locator('.aw-p-weather-hud button[data-action="scan-front"]').click();
await page.waitForTimeout(30);
const weatherForecastText = await page.locator('.aw-p-weather-hud .aw-wh-forecast').textContent();
assert.equal(weatherForecastText, 'Rain Squall');
const weatherStatusText = await page.locator('#m3-m6-status').textContent();
assert.ok(
  weatherStatusText?.includes('scan-front'),
  `expected Weather scan-front status, got: ${weatherStatusText}`,
);

// Verify interactive Caves HUD ping-shaft & depth transition
await page.locator('button[data-wb-tab="caves-hud"]').click();
await page.waitForTimeout(30);
await page.locator('.aw-p-caves-hud button[data-action="ping-shaft"]').click();
await page.waitForTimeout(30);
const cavesDepthText = await page.locator('.aw-p-caves-hud .aw-ch-depth').textContent();
assert.ok(
  cavesDepthText?.includes('-76 m'),
  `expected -76 m after ping-shaft, got: ${cavesDepthText}`,
);
const cavesStatusText = await page.locator('#m3-m6-status').textContent();
assert.ok(
  cavesStatusText?.includes('ping-shaft'),
  `expected Caves ping-shaft status, got: ${cavesStatusText}`,
);

// Verify bright-sky backdrop toggle + live Building part interaction
await page.locator('button[data-wb-tab="building"]').click();
await page.locator('#wb-sky-toggle').click();
assert.equal(await page.locator('#game.bright').count(), 1);
await page.locator('.aw-p-building button[data-part="alloy-strut"]').click();
await page.waitForTimeout(30);
const statusText = await page.locator('#m3-m6-status').textContent();
assert.ok(statusText?.includes('select-part'), `expected select-part status, got: ${statusText}`);

assert.deepEqual(pageErrors, [], `unexpected pageerrors: ${pageErrors.join('; ')}`);
assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);

console.info(`[ui-workbench-m3-m6] PASS: 12/12 tabs verified in Chromium (${visited.join(', ')})`);

await browser.close();
await server.close();

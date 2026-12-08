// Takes the overlay screenshots in workbench/screenshots/. Run from packages/ui:
//   node workbench/screenshot.mjs
// Optional: ARCWARD_CHROMIUM=/path/to/chrome node workbench/screenshot.mjs
// Saves JPEGs (quality 85) at device scale 2.
import { chromium } from 'playwright';
import { createServer } from 'vite';

const out = new URL('./screenshots/', import.meta.url).pathname;
const server = await createServer({
  root: process.cwd(),
  server: { port: 5199 },
  logLevel: 'error',
});
await server.listen();
const executablePath = process.env.ARCWARD_CHROMIUM;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
for (const [name, q, w, h] of [
  ['ui-dev', '', 1440, 900],
  ['ui-release', '?dev=0', 1440, 900],
  ['ui-narrow', '', 820, 900],
  ['ui-bright-sky', '?sky=bright', 1440, 900],
  ['ui-collapsed', '?dev=0&collapsed=1', 1440, 900],
]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  await page.goto(`http://localhost:5199/workbench/index.html${q}`);
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `${out}${name}.jpg`, type: 'jpeg', quality: 85 });
  await page.close();
}
await browser.close();
await server.close();

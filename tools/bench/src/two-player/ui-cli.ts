// Standalone to keep control failures independent of the HTTP smoke report (#7090).
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../runner.ts';
import { parseTwoPlayerArgs } from './args.ts';
import { allowUiWrites, exerciseControl, observeTools, uiEnvironment } from './ui.ts';

const usage = `node tools/bench/src/two-player/ui-cli.ts <url> --write [--isolated-preview]
  Example: http://localhost:5173/w/delvor-furraszen/ba-bil/-2.5,1?look=0,-38
  Leaves a part and carve. Use a fresh, buildable site. For an HTTPS Worker preview
  confirm the database is isolated from production with --isolated-preview.
  Options: --timeout-ms, --poll-timeout-ms, --headed, --channel, --chrome-arg, --out`;

async function trial() {
  const args = process.argv.slice(2);
  const opts = parseTwoPlayerArgs(args.filter((arg) => arg !== '--isolated-preview'));
  if (opts.help) {
    console.log(usage);
    return;
  }
  if (!opts.ok || opts.requestedWriteMode !== 'write') throw new Error(opts.error ?? usage);
  const url = new URL(opts.url);
  const env = uiEnvironment(url);
  if (!env || (env === 'preview' && !args.includes('--isolated-preview'))) {
    throw new Error(
      'Refusing UI writes: expected loopback or an explicitly isolated Worker preview',
    );
  }
  const response = await fetch(`${url.origin}/_/health`, {
    redirect: 'error',
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  const health = await response.json();
  if (!response.ok || health.ok !== true || !allowUiWrites(opts, health.env))
    throw new Error('Refusing UI writes: health did not confirm target environment');
  url.searchParams.set('flags', 'building,digging,shared-edits');
  if (!url.searchParams.has('look')) url.searchParams.set('look', '0,-38');
  const browser = await chromium.launch(
    browserLaunchOptions(
      opts.headless,
      opts.chromeArgs,
      process.env.ARCWARD_CHROMIUM,
      process.platform,
      opts.channel,
    ),
  );
  try {
    async function openPlayer() {
      const page = await browser.newPage({
        serviceWorkers: 'block',
        viewport: { width: 960, height: 600 },
      });
      await page.addInitScript(observeTools);
      await page.context().route(
        (target) => target.origin !== url.origin,
        (route) => route.abort(),
      );
      const result = await page.goto(url.href, {
        waitUntil: 'domcontentloaded',
        timeout: opts.timeoutMs,
      });
      if (
        !result?.ok() ||
        result.request().redirectedFrom() ||
        new URL(page.url()).origin !== url.origin
      )
        throw new Error('Unexpected navigation');
      return page;
    }
    const [a, b] = await Promise.all([openPlayer(), openPlayer()]);
    const build = await exerciseControl(a, b, 'build', opts);
    const dig = await exerciseControl(a, b, 'dig', opts);
    const ok = build.status === 'passed' && dig.status === 'passed';
    const json = JSON.stringify(
      {
        trial: 'ui',
        ok,
        url: url.href,
        commit: health.commit,
        browser: browser.version(),
        build,
        dig,
      },
      null,
      2,
    );
    console.log(json);
    if (opts.outPath) await writeFile(opts.outPath, `${json}\n`);
    if (!ok) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

trial().catch((error) => {
  console.log(JSON.stringify({ trial: 'ui', ok: false, error: String(error) }));
  process.exitCode = 2;
});

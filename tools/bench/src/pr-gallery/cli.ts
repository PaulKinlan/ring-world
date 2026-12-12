import { REPO_ROOT } from '../discover.ts';
import { type BenchServer, startBenchServer } from '../server.ts';
import { captureOptionsFromArgs, parsePrGalleryArgs, runPrGalleryCapture } from './capture.ts';
import { renderPrGalleryMarkdown } from './render-card.ts';

export const PR_GALLERY_USAGE = `Usage: node --experimental-strip-types tools/bench/src/pr-gallery/cli.ts [options]

Captures the 4 canonical PR visual diff views (bare-desktop, arch-50km, mobile-portrait, dusk-night)
and writes PNGs, standalone offline gallery.html, and GitHub PR summary.md.

Options:
  --base <url>              Preview or local server base URL (http/https)
  --serve                   Start a local bench dev server automatically
  --out <dir>               Output artifact directory (default: .logs/pr-gallery)
  --baseline-dir <dir>      Optional baseline PNG directory (<view-id>.png)
  --views <list>            Comma-separated view IDs to capture
  --channel-threshold <n>   Channel delta threshold 0..255 (default: 4)
  --max-diff-ratio <r>      Max allowed changed pixel ratio 0..1 (default: 0.015)
  --settle-ms <ms>          Post-render settle delay in ms (default: 1500)
  --timeout-ms <ms>         Navigation/render timeout in ms (default: 45000)
  --update-baselines        Write captured candidate PNGs into --baseline-dir
  --fail-on-diff            Exit non-zero if any view exceeds --max-diff-ratio
  --no-embed-html           Link PNG files instead of embedding base64 URIs in gallery.html
  --headed                  Run Playwright Chromium headed (macOS Metal real GPU)
  --headless                Run headless (default)
  --title <text>            Optional PR/gallery heading
  --commit <sha>            Optional commit SHA shown in summary
  --pr <number>             Optional PR number shown in summary
  --json                    Print JSON summary to stdout
  -h, --help                Show this help
`;

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parsePrGalleryArgs(argv);
  if (args.help) {
    console.log(PR_GALLERY_USAGE);
    return 0;
  }

  let server: BenchServer | undefined;
  try {
    let effectiveBaseUrl = args.baseUrl;
    if (args.serve) {
      server = await startBenchServer(REPO_ROOT);
      effectiveBaseUrl = server.url;
    }

    const captureOpts = captureOptionsFromArgs({
      ...args,
      baseUrl: effectiveBaseUrl,
    });
    const summary = await runPrGalleryCapture({
      ...captureOpts,
      log: (line) => {
        if (!args.json) console.error(`[pr-gallery] ${line}`);
      },
    });

    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(renderPrGalleryMarkdown(summary));
      console.error(`[pr-gallery] artifacts written to ${args.outDir}`);
    }

    const hasHardError = summary.entries.some(
      (e) =>
        e.diff.uniformFrameRejected || e.diff.dimensionMismatch || (e.pageErrors?.length ?? 0) > 0,
    );
    if (hasHardError) return 1;
    if (args.failOnDiff && !summary.passed) return 2;
    return 0;
  } finally {
    await server?.close().catch(() => {});
  }
}

if (import.meta.main) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`[pr-gallery] ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}

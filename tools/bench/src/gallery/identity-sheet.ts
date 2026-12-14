import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decodePng, encodePng, inspectUniformFrame } from '../../visual/png.ts';
import {
  buildShotUrl,
  resolveVisualFirstFrameTimeoutMs,
  VISUAL_GOTO_TIMEOUT_MS,
  VISUAL_SCREENSHOT_OPTIONS,
  visualLaunchSettings,
} from '../../visual/runner.ts';
import { formatAdapter, isSoftwareAdapter } from '../compare.ts';
import { REPO_ROOT } from '../discover.ts';
import { browserLaunchOptions, type ShotReadyResult } from '../runner.ts';
import { startPrebundledBenchServer } from '../server.ts';
import type { BenchScene } from '../types.ts';
import {
  type BlindIdentitySlot,
  buildBlindIdentitySlots,
  IDENTITY_BASELINE_WORLD,
  IDENTITY_PILOT_WORLDS,
  type IdentityPilotWorldSpec,
} from './identity-scenes.ts';
import { escapeHtml } from './report-helpers.ts';
import type { GalleryCaptureMode } from './types.ts';

interface IdentityCapturedFrame {
  readonly pngBytes: Uint8Array;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly firstFrameMs: number | null;
  readonly captureMs: number;
  readonly jsHeapUsedBytes: number | null;
  readonly uaMemoryBytes: number | null;
}

export type IdentityFrameCapturer = (input: {
  readonly label: string;
  readonly url: string;
  readonly settleMs: number;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly altM: number;
  readonly mode: GalleryCaptureMode;
}) => Promise<IdentityCapturedFrame>;

export interface IdentityTileResult {
  readonly blindWorldId: string;
  readonly slotLabel: string;
  readonly slot: 'A' | 'B';
  readonly imageRelPath: string;
  readonly width: number;
  readonly height: number;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly firstFrameMs: number | null;
  readonly captureMs: number;
  readonly jsHeapUsedBytes: number | null;
  readonly uaMemoryBytes: number | null;
}

export interface RunIdentityGalleryOptions {
  readonly mode?: GalleryCaptureMode;
  readonly outDir?: string;
  readonly repoRoot?: string;
  readonly worlds?: readonly IdentityPilotWorldSpec[];
  readonly baselineWorld?: IdentityPilotWorldSpec | null;
  readonly includeBaseline?: boolean;
  readonly shuffleSeed?: number;
  readonly settleMs?: number;
  readonly capturer?: IdentityFrameCapturer;
  readonly log?: (line: string) => void;
}

const FONT_5X7: Readonly<Record<string, readonly number[]>> = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
};

function drawBadgeLabel(
  canvas: Uint8Array,
  canvasW: number,
  canvasH: number,
  originX: number,
  originY: number,
  label: string,
): void {
  const scale = 2;
  const charW = 6 * scale;
  const pad = 6;
  const boxW = pad * 2 + label.length * charW;
  const boxH = pad * 2 + 7 * scale;
  for (let y = originY; y < Math.min(canvasH, originY + boxH); y++) {
    for (let x = originX; x < Math.min(canvasW, originX + boxW); x++) {
      const idx = (y * canvasW + x) * 4;
      canvas[idx] = 16;
      canvas[idx + 1] = 20;
      canvas[idx + 2] = 26;
      canvas[idx + 3] = 235;
    }
  }
  for (let c = 0; c < label.length; c++) {
    const glyph = FONT_5X7[label[c] ?? ''] ?? FONT_5X7['-'];
    if (!glyph) continue;
    const gx = originX + pad + c * charW;
    const gy = originY + pad;
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row] ?? 0;
      for (let col = 0; col < 5; col++) {
        if ((bits & (1 << (4 - col))) === 0) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = gx + col * scale + sx;
            const py = gy + row * scale + sy;
            if (px >= canvasW || py >= canvasH) continue;
            const idx = (py * canvasW + px) * 4;
            canvas[idx] = 244;
            canvas[idx + 1] = 246;
            canvas[idx + 2] = 250;
            canvas[idx + 3] = 255;
          }
        }
      }
    }
  }
}

/** Composes an unlabelled grid PNG (`W01-A` .. `W08-B` only) from captured frames in pure Node. */
export function composeBlindContactSheetPng(
  tiles: readonly { readonly label: string; readonly pngBytes: Uint8Array }[],
  columns = 4,
  thumbW = 400,
  thumbH = 225,
  gutter = 12,
): Uint8Array {
  const cols = Math.max(1, columns);
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  const outW = cols * thumbW + (cols + 1) * gutter;
  const outH = rows * thumbH + (rows + 1) * gutter;
  const rgba = new Uint8Array(outW * outH * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 15;
    rgba[i + 1] = 19;
    rgba[i + 2] = 24;
    rgba[i + 3] = 255;
  }

  for (let t = 0; t < tiles.length; t++) {
    const tile = tiles[t];
    if (!tile) continue;
    const decoded = decodePng(tile.pngBytes);
    const col = t % cols;
    const row = Math.floor(t / cols);
    const destX0 = gutter + col * (thumbW + gutter);
    const destY0 = gutter + row * (thumbH + gutter);

    for (let dy = 0; dy < thumbH; dy++) {
      const sy = Math.min(decoded.height - 1, Math.floor((dy * decoded.height) / thumbH));
      for (let dx = 0; dx < thumbW; dx++) {
        const sx = Math.min(decoded.width - 1, Math.floor((dx * decoded.width) / thumbW));
        const sIdx = (sy * decoded.width + sx) * 4;
        const dIdx = ((destY0 + dy) * outW + (destX0 + dx)) * 4;
        rgba[dIdx] = decoded.data[sIdx] ?? 0;
        rgba[dIdx + 1] = decoded.data[sIdx + 1] ?? 0;
        rgba[dIdx + 2] = decoded.data[sIdx + 2] ?? 0;
        rgba[dIdx + 3] = 255;
      }
    }
    drawBadgeLabel(rgba, outW, outH, destX0 + 6, destY0 + 6, tile.label);
  }
  return encodePng({ width: outW, height: outH, data: rgba });
}

function toIdentityBenchScene(input: {
  readonly label: string;
  readonly url: string;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly altM: number;
}): BenchScene {
  return {
    id: input.label,
    description: input.label,
    address: input.url,
    quality: 'high',
    durationS: 2,
    flags: [],
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    keyframes: [
      {
        atS: 0,
        pos: { ts0: 0, s: 0, u: 0, h: input.altM },
        look: [(input.yawDeg * Math.PI) / 180, (input.pitchDeg * Math.PI) / 180],
      },
    ],
  };
}

async function withIdentityPlaywright(
  mode: GalleryCaptureMode,
  repoRoot: string,
  run: (capture: IdentityFrameCapturer) => Promise<void>,
): Promise<void> {
  const { chromium } = await import('playwright');
  const launch = visualLaunchSettings(mode);
  const server = await startPrebundledBenchServer(repoRoot, { tempPrefix: 'arcward-identity-' });
  const headless = mode === 'hardware' ? process.platform === 'darwin' : true;
  const browser = await chromium.launch(browserLaunchOptions(headless, launch.args));
  const firstFrameTimeoutMs = resolveVisualFirstFrameTimeoutMs(mode);
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });
    const capture: IdentityFrameCapturer = async (input) => {
      const page = await context.newPage();
      const started = performance.now();
      const pageErrors: string[] = [];
      const onErr = (err: Error) => pageErrors.push(err.message);
      page.on('pageerror', onErr);
      try {
        const scene = toIdentityBenchScene(input);
        const targetUrl = buildShotUrl(
          server.url,
          scene,
          'high',
          input.settleMs,
          true,
          firstFrameTimeoutMs,
        );
        await page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: VISUAL_GOTO_TIMEOUT_MS,
        });
        await page.waitForFunction(
          () => Boolean((globalThis as { __arcwardShotReady?: unknown }).__arcwardShotReady),
          undefined,
          { timeout: VISUAL_GOTO_TIMEOUT_MS },
        );
        const ready = await page.evaluate(
          () =>
            (globalThis as { __arcwardShotReady?: Promise<ShotReadyResult> }).__arcwardShotReady,
        );
        if (!ready) throw new Error(`__arcwardShotReady not initialized on ${input.label}`);
        if (ready.errors.length > 0 || pageErrors.length > 0) {
          throw new Error([...ready.errors, ...pageErrors].join('; '));
        }
        if (ready.firstFrameMs === null) {
          throw new Error(`first frame timeout on ${input.label}`);
        }
        const mem = await page.evaluate(async () => {
          const perf = performance as Performance & {
            memory?: { usedJSHeapSize?: number };
            measureUserAgentSpecificMemory?: () => Promise<{ bytes?: number }>;
          };
          const jsHeapUsedBytes =
            typeof perf.memory?.usedJSHeapSize === 'number' &&
            Number.isFinite(perf.memory.usedJSHeapSize)
              ? perf.memory.usedJSHeapSize
              : null;
          let uaMemoryBytes: number | null = null;
          if (
            globalThis.crossOriginIsolated &&
            typeof perf.measureUserAgentSpecificMemory === 'function'
          ) {
            try {
              const res = await perf.measureUserAgentSpecificMemory();
              if (typeof res?.bytes === 'number' && Number.isFinite(res.bytes)) {
                uaMemoryBytes = res.bytes;
              }
            } catch {
              // Ignore optional UA memory failure.
            }
          }
          return { jsHeapUsedBytes, uaMemoryBytes };
        });
        const pngBytes = new Uint8Array(await page.screenshot(VISUAL_SCREENSHOT_OPTIONS));
        return {
          pngBytes,
          adapter: formatAdapter(ready.adapter),
          isSoftwareAdapter: ready.isSoftwareAdapter || isSoftwareAdapter(ready.adapter),
          firstFrameMs: ready.firstFrameMs,
          captureMs: performance.now() - started,
          jsHeapUsedBytes: mem.jsHeapUsedBytes,
          uaMemoryBytes: mem.uaMemoryBytes,
        };
      } finally {
        page.off('pageerror', onErr);
        await page.close().catch(() => {});
      }
    };
    await run(capture);
  } finally {
    await browser.close();
    await server.close();
  }
}

function buildBlindMarkdown(tiles: readonly IdentityTileResult[], adapter: string): string {
  const lines = [
    '# Ring Identity Blind Contact Sheet (#5980)',
    '',
    `- **Adapter:** \`${adapter}\``,
    '- **Contact sheet PNG:** `blind-contact-sheet.png`',
    '- **Note:** All seed names, generator IDs, and family labels are withheld from this sheet for blind grouping.',
    '',
    '| Slot | World ID | Sector Slot | Image | First Frame | Memory (UA / Heap) |',
    '| --- | --- | --- | --- | ---: | ---: |',
  ];
  for (const t of tiles) {
    const ff = t.firstFrameMs !== null ? `${Math.round(t.firstFrameMs)} ms` : 'n/a';
    const ua =
      t.uaMemoryBytes !== null ? `${(t.uaMemoryBytes / (1024 * 1024)).toFixed(1)} MiB` : 'n/a';
    const heap =
      t.jsHeapUsedBytes !== null ? `${(t.jsHeapUsedBytes / (1024 * 1024)).toFixed(1)} MiB` : 'n/a';
    lines.push(
      `| \`${t.slotLabel}\` | \`${t.blindWorldId}\` | ${t.slot} | \`${t.imageRelPath}\` | ${ff} | ${ua} / ${heap} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function buildBlindHtml(tiles: readonly IdentityTileResult[], adapter: string): string {
  const cards = tiles
    .map(
      (t) => `<figure class="tile">
  <img src="${escapeHtml(t.imageRelPath)}" alt="${escapeHtml(t.slotLabel)}">
  <figcaption><strong>${escapeHtml(t.slotLabel)}</strong> · ${t.width}x${t.height} · ${t.firstFrameMs !== null ? `${Math.round(t.firstFrameMs)} ms` : 'n/a'}</figcaption>
</figure>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Blind Identity Contact Sheet (#5980)</title>
<style>
  body { margin: 0; padding: 24px; background: #0f1318; color: #e8eef5; font-family: ui-sans-serif, system-ui, sans-serif; }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 18px; color: #9fb0c4; font-size: 13px; }
  .sheet { width: 100%; max-width: 1400px; border: 1px solid #2b3642; border-radius: 6px; margin-bottom: 24px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; }
  figure { margin: 0; background: #161c24; border: 1px solid #2b3642; border-radius: 6px; overflow: hidden; }
  img { display: block; width: 100%; height: auto; }
  figcaption { padding: 8px 10px; font-size: 12px; color: #c8d4e0; }
</style>
</head>
<body>
  <h1>Unlabelled Ring Identity Contact Sheet (#5980)</h1>
  <p>Adapter: ${escapeHtml(adapter)} · Group worlds W01–W08 visually and describe observed cues before reading key-private.json.</p>
  <img class="sheet" src="blind-contact-sheet.png" alt="Unlabelled 4x4 blind contact sheet">
  <div class="grid">${cards}</div>
</body>
</html>
`;
}

/** Captures blind identity contact sheets + matched-settings telemetry strictly into `.logs/bench/ring-identities/`. */
export async function runIdentityGallery(options: RunIdentityGalleryOptions = {}): Promise<{
  readonly outDir: string;
  readonly blindSheetPngPath: string;
  readonly blindHtmlPath: string;
  readonly blindMarkdownPath: string;
  readonly telemetryJsonPath: string;
  readonly privateKeyPath: string;
  readonly tiles: readonly IdentityTileResult[];
}> {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const mode: GalleryCaptureMode = options.mode ?? 'software';
  const outDir = options.outDir ?? resolve(repoRoot, '.logs', 'bench', 'ring-identities');
  const framesDir = join(outDir, 'frames');
  await mkdir(framesDir, { recursive: true });

  const worlds = options.worlds ?? IDENTITY_PILOT_WORLDS;
  const slots: readonly BlindIdentitySlot[] = buildBlindIdentitySlots(
    worlds,
    options.shuffleSeed ?? 5980,
  );
  const settleMs = options.settleMs ?? 1500;
  const log = options.log ?? ((line: string) => console.log(line));

  const tileResults: IdentityTileResult[] = [];
  const pngTiles: { readonly label: string; readonly pngBytes: Uint8Array }[] = [];
  const privateKeyRows: Record<string, unknown>[] = [];
  const telemetryRows: Record<string, unknown>[] = [];
  let adapter = 'unknown';

  const execute = async (capture: IdentityFrameCapturer) => {
    for (const s of slots) {
      log(`identity-gallery: ${s.slotLabel} (${mode})`);
      const frame = await capture({
        label: s.slotLabel,
        url: s.view.url,
        settleMs,
        yawDeg: s.view.yawDeg,
        pitchDeg: s.view.pitchDeg,
        altM: s.view.altM,
        mode,
      });
      if (mode === 'hardware' && frame.isSoftwareAdapter) {
        throw new Error(`hardware mode refused software GPU adapter (${frame.adapter})`);
      }
      const decoded = decodePng(frame.pngBytes);
      const uniform = inspectUniformFrame(decoded);
      if (uniform.uniform) {
        throw new Error(`blank-frame rejected on ${s.slotLabel}`);
      }
      adapter = frame.adapter;
      const rel = `frames/${s.slotLabel}.png`;
      await writeFile(join(outDir, rel), frame.pngBytes);
      pngTiles.push({ label: s.slotLabel, pngBytes: frame.pngBytes });
      tileResults.push({
        blindWorldId: s.blindWorldId,
        slotLabel: s.slotLabel,
        slot: s.slot,
        imageRelPath: rel,
        width: decoded.width,
        height: decoded.height,
        adapter: frame.adapter,
        isSoftwareAdapter: frame.isSoftwareAdapter,
        firstFrameMs: frame.firstFrameMs,
        captureMs: frame.captureMs,
        jsHeapUsedBytes: frame.jsHeapUsedBytes,
        uaMemoryBytes: frame.uaMemoryBytes,
      });
      telemetryRows.push({
        slotLabel: s.slotLabel,
        blindWorldId: s.blindWorldId,
        worldId: s.world.id,
        family: s.world.family,
        ringName: s.world.ringName,
        generator: s.world.generator,
        ringKey: s.world.ringKey,
        sector: s.view.sector,
        url: s.view.url,
        firstFrameMs: frame.firstFrameMs,
        captureMs: frame.captureMs,
        jsHeapUsedBytes: frame.jsHeapUsedBytes,
        uaMemoryBytes: frame.uaMemoryBytes,
        ...s.world.metrics,
      });
      if (s.slot === 'A') {
        privateKeyRows.push({
          blindWorldId: s.blindWorldId,
          worldId: s.world.id,
          family: s.world.family,
          ringName: s.world.ringName,
          generator: s.world.generator,
          ringKey: s.world.ringKey,
        });
      }
    }

    const baseline =
      options.baselineWorld === undefined ? IDENTITY_BASELINE_WORLD : options.baselineWorld;
    if (options.includeBaseline !== false && baseline) {
      for (const view of baseline.views) {
        const label = `${baseline.id}-${view.slot}`;
        log(`identity-gallery: ${label} (baseline, ${mode})`);
        const frame = await capture({
          label,
          url: view.url,
          settleMs,
          yawDeg: view.yawDeg,
          pitchDeg: view.pitchDeg,
          altM: view.altM,
          mode,
        });
        telemetryRows.push({
          slotLabel: label,
          blindWorldId: 'BASELINE',
          worldId: baseline.id,
          family: baseline.family,
          ringName: baseline.ringName,
          generator: baseline.generator,
          ringKey: baseline.ringKey,
          sector: view.sector,
          url: view.url,
          firstFrameMs: frame.firstFrameMs,
          captureMs: frame.captureMs,
          jsHeapUsedBytes: frame.jsHeapUsedBytes,
          uaMemoryBytes: frame.uaMemoryBytes,
          ...baseline.metrics,
        });
      }
    }
  };

  if (options.capturer) {
    await execute(options.capturer);
  } else {
    await withIdentityPlaywright(mode, repoRoot, execute);
  }

  const sheetBytes = composeBlindContactSheetPng(pngTiles);
  const blindSheetPngPath = join(outDir, 'blind-contact-sheet.png');
  const blindHtmlPath = join(outDir, 'blind-sheet.html');
  const blindMarkdownPath = join(outDir, 'blind-summary.md');
  const telemetryJsonPath = join(outDir, 'matched-telemetry.json');
  const privateKeyPath = join(outDir, 'key-private.json');

  await Promise.all([
    writeFile(blindSheetPngPath, sheetBytes),
    writeFile(blindHtmlPath, buildBlindHtml(tileResults, adapter), 'utf8'),
    writeFile(blindMarkdownPath, buildBlindMarkdown(tileResults, adapter), 'utf8'),
    writeFile(
      telemetryJsonPath,
      `${JSON.stringify({ mode, adapter, rows: telemetryRows }, null, 2)}\n`,
      'utf8',
    ),
    writeFile(privateKeyPath, `${JSON.stringify({ key: privateKeyRows }, null, 2)}\n`, 'utf8'),
  ]);

  return {
    outDir,
    blindSheetPngPath,
    blindHtmlPath,
    blindMarkdownPath,
    telemetryJsonPath,
    privateKeyPath,
    tiles: tileResults,
  };
}

import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../../visual/png.ts';
import { parseIdentityCliArgs } from './identity-cli.ts';
import {
  buildBlindIdentitySlots,
  IDENTITY_BASELINE_WORLD,
  IDENTITY_PILOT_WORLDS,
} from './identity-scenes.ts';
import { composeBlindContactSheetPng, runIdentityGallery } from './identity-sheet.ts';
import { parseGalleryPlayableUrl } from './resolve.ts';

function makePatternPng(width: number, height: number, seed: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = (x * 7 + seed * 37) % 255;
      rgba[i + 1] = (y * 11 + seed * 53) % 255;
      rgba[i + 2] = ((x + y) * 5 + seed * 19) % 255;
      rgba[i + 3] = 255;
    }
  }
  return encodePng({ width, height, data: rgba });
}

const temps: string[] = [];
function makeTmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'arcward-identity-test-'));
  temps.push(d);
  return d;
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ring identity blind gallery & contact sheet (#5980 stage 2)', () => {
  it('defines 8 unique pilot worlds x 2 sectors (16 views) + baseline with valid canonical URLs', () => {
    expect(IDENTITY_PILOT_WORLDS).toHaveLength(8);
    const drowned = IDENTITY_PILOT_WORLDS.filter((w) => w.family === 'drowned');
    const garden = IDENTITY_PILOT_WORLDS.filter((w) => w.family === 'garden');
    expect(drowned).toHaveLength(4);
    expect(garden).toHaveLength(4);

    const slots = buildBlindIdentitySlots(IDENTITY_PILOT_WORLDS, 5980);
    expect(slots).toHaveLength(16);

    const ringKeys = new Set(IDENTITY_PILOT_WORLDS.map((w) => w.ringKey));
    expect(ringKeys.size).toBe(8);

    const urls = new Set<string>();
    for (const s of slots) {
      const parsed = parseGalleryPlayableUrl(s.view.url);
      expect(parsed.ringName).toBe(s.world.ringName);
      expect(parsed.sector).toBe(s.view.sector);
      expect(urls.has(s.view.url)).toBe(false);
      urls.add(s.view.url);
    }
    // Verify blind shuffle interleaves families rather than clustering 1..4 drowned then 5..8 garden.
    const aSlots = slots.filter((s) => s.slot === 'A').map((s) => s.world.family);
    expect(aSlots.slice(0, 4)).not.toEqual(['drowned', 'drowned', 'drowned', 'drowned']);
    expect(aSlots.slice(0, 4)).not.toEqual(['garden', 'garden', 'garden', 'garden']);

    for (const v of IDENTITY_BASELINE_WORLD.views) {
      expect(parseGalleryPlayableUrl(v.url).ringName).toBe(IDENTITY_BASELINE_WORLD.ringName);
    }
  });

  it('writes strictly unlabelled blind contact sheets and separates private key & telemetry', async () => {
    const outDir = makeTmpDir();
    let idx = 0;
    const res = await runIdentityGallery({
      mode: 'software',
      outDir,
      includeBaseline: true,
      capturer: async () => {
        idx++;
        return {
          pngBytes: makePatternPng(64, 36, idx),
          adapter: 'swiftshader (mock)',
          isSoftwareAdapter: true,
          firstFrameMs: 120 + idx,
          captureMs: 250 + idx,
          jsHeapUsedBytes: 42 * 1024 * 1024,
          uaMemoryBytes: 180 * 1024 * 1024,
        };
      },
      log: () => {},
    });

    expect(res.tiles).toHaveLength(16);
    const decodedSheet = decodePng(await readFile(res.blindSheetPngPath));
    expect(decodedSheet.width).toBe(4 * 400 + 5 * 12);
    expect(decodedSheet.height).toBe(4 * 225 + 5 * 12);

    const blindHtml = await readFile(res.blindHtmlPath, 'utf8');
    const blindMd = await readFile(res.blindMarkdownPath, 'utf8');
    const combinedBlind = `${blindHtml}\n${blindMd}`.toLowerCase();
    for (const forbidden of [
      'drowned',
      'garden',
      'archipelago-v1',
      'cloud-forest-v1',
      'terraced-garden-v1',
      'redwood-calderas-v1',
      'amber-hollow',
      'glass-veil',
      'cold-meridian',
      'saltmarch',
      'verdant-reach',
      'mirelight',
      'willowmere',
    ]) {
      expect(combinedBlind, `blind output leaked ${forbidden}`).not.toContain(forbidden);
    }
    expect(blindMd).toContain('W01-A');
    expect(blindMd).toContain('W08-B');

    const telemetry = JSON.parse(await readFile(res.telemetryJsonPath, 'utf8')) as {
      rows: { worldId: string; uaMemoryBytes: number }[];
    };
    expect(telemetry.rows).toHaveLength(18);
    expect(telemetry.rows.some((r) => r.worldId === IDENTITY_BASELINE_WORLD.id)).toBe(true);

    const priv = JSON.parse(await readFile(res.privateKeyPath, 'utf8')) as {
      key: { blindWorldId: string }[];
    };
    expect(priv.key).toHaveLength(8);
  });

  it('composes unlabelled sheet tiles cleanly and rejects software adapter in hardware mode', async () => {
    const outDir = makeTmpDir();
    const sheet = composeBlindContactSheetPng(
      [
        { label: 'W01-A', pngBytes: makePatternPng(32, 18, 1) },
        { label: 'W01-B', pngBytes: makePatternPng(32, 18, 2) },
      ],
      2,
      100,
      56,
      8,
    );
    const decoded = decodePng(sheet);
    expect(decoded.width).toBe(2 * 100 + 3 * 8);
    expect(decoded.height).toBe(1 * 56 + 2 * 8);

    await expect(
      runIdentityGallery({
        mode: 'hardware',
        outDir,
        capturer: async () => ({
          pngBytes: makePatternPng(32, 18, 3),
          adapter: 'swiftshader',
          isSoftwareAdapter: true,
          firstFrameMs: 100,
          captureMs: 200,
          jsHeapUsedBytes: null,
          uaMemoryBytes: null,
        }),
        log: () => {},
      }),
    ).rejects.toThrow(/refused software GPU adapter/);
  });

  it('parses identity CLI arguments cleanly', () => {
    expect(parseIdentityCliArgs(['--check'])).toEqual({
      mode: 'software',
      check: true,
      list: false,
      reveal: false,
    });
    expect(parseIdentityCliArgs(['--mode', 'hardware', '--reveal', '--out', 'tmp'])).toEqual({
      mode: 'hardware',
      check: false,
      list: false,
      reveal: true,
      outDir: 'tmp',
    });
  });
});

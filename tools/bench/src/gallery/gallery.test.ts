import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePng } from '../../visual/png.ts';
import { parseGalleryCliArgs } from './cli.ts';
import {
  evaluateGalleryCapture,
  readGalleryBaselineManifest,
  writeGalleryBaseline,
} from './diff.ts';
import {
  GALLERY_ENTRIES,
  GALLERY_UNITS_AND_PRECEDENCE,
  PRESERVED_REFERENCE_VIEWS,
} from './manifest.ts';
import {
  formatGalleryAddress,
  parseGalleryPlayableUrl,
  resolveGalleryEntryFacts,
  verifyGalleryEntryFacts,
} from './resolve.ts';
import { runGallerySuite } from './runner.ts';
import { GALLERY_COVERAGE_AXES, type GalleryEntry } from './types.ts';
import {
  formatCoverageTableMarkdown,
  selectGalleryEntries,
  validateGalleryManifest,
} from './validate.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-gallery-test-'));
  tempDirs.push(dir);
  return dir;
}

function makePatternPng(width: number, height: number, accentOffsetX = 0): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inBox = x >= 8 + accentOffsetX && x < 24 + accentOffsetX && y >= 6 && y < 18;
      data[idx] = inBox ? 240 : Math.min(255, x * 4);
      data[idx + 1] = inBox ? 40 : Math.min(255, y * 6);
      data[idx + 2] = inBox ? 40 : 120;
      data[idx + 3] = 255;
    }
  }
  return encodePng({ width, height, data });
}

function makeSolidPng(width: number, height: number, r = 0, g = 0, b = 0): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return encodePng({ width, height, data });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('deterministic 24-world reference gallery manifest (#5994)', () => {
  it('validates uniqueness, 24 distinct world keys, all 9 coverage axes, and 7 preserved ref-* views', () => {
    const validation = validateGalleryManifest(GALLERY_ENTRIES);
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);
    expect(validation.entryCount).toBe(24);
    expect(validation.distinctWorldCount).toBe(24);
    expect(validation.preservedRefCount).toBe(7);
    expect(validation.coverage).toHaveLength(GALLERY_COVERAGE_AXES.length);
    for (const row of validation.coverage) {
      expect(row.covered).toBe(true);
      expect(row.worldIds.length).toBeGreaterThanOrEqual(1);
    }
    expect(GALLERY_UNITS_AND_PRECEDENCE.precedenceOrder.length).toBeGreaterThanOrEqual(3);
    expect(PRESERVED_REFERENCE_VIEWS.every((r) => r.id.startsWith('ref-'))).toBe(true);
    expect(formatCoverageTableMarkdown(validation.coverage)).toContain('| `caves` |');
  });

  it('rejects duplicate seeds pretending to be 20 worlds and missing contrast categories', () => {
    const first = GALLERY_ENTRIES[0] as GalleryEntry;
    const repeatedAngles: GalleryEntry[] = Array.from({ length: 20 }, (_, idx) => ({
      ...first,
      id: `angle-${idx}`,
      worldGroupId: 'amber-hollow',
      canonicalAddress: formatGalleryAddress({
        ringName: 'amber-hollow',
        sector: 'kir-bava',
        xKm: 2191.909,
        yKm: -4847.616,
        t: 0.35,
        lookDeg: [idx * 15, 8],
        altM: 120,
        overrides: first.overrides,
      }),
      playableUrl: formatGalleryAddress({
        ringName: 'amber-hollow',
        sector: 'kir-bava',
        xKm: 2191.909,
        yKm: -4847.616,
        t: 0.35,
        lookDeg: [idx * 15, 8],
        altM: 120,
        overrides: first.overrides,
      }),
    }));
    const res = validateGalleryManifest(repeatedAngles, { checkPreservedFiles: false });
    expect(res.valid).toBe(false);
    expect(res.distinctWorldCount).toBe(1);
    expect(res.errors.some((e) => e.includes('Distinct world count must be 20–30'))).toBe(true);
    expect(res.errors.some((e) => e.includes('Coverage hole'))).toBe(true);
  });

  it('selects pilot (3), quick (6), full (24), tags, and rejects unknown IDs', () => {
    expect(selectGalleryEntries(GALLERY_ENTRIES, { subset: 'pilot' })).toHaveLength(3);
    expect(selectGalleryEntries(GALLERY_ENTRIES, { subset: 'quick' })).toHaveLength(6);
    expect(selectGalleryEntries(GALLERY_ENTRIES, { subset: 'full' })).toHaveLength(24);
    expect(
      selectGalleryEntries(GALLERY_ENTRIES, { ids: ['silver-spindle-closed-cyl'] }),
    ).toHaveLength(1);
    expect(selectGalleryEntries(GALLERY_ENTRIES, { tags: ['caves'] })).toHaveLength(2);
    expect(() => selectGalleryEntries(GALLERY_ENTRIES, { ids: ['nonexistent-world'] })).toThrow(
      /Unknown gallery entry/,
    );
  });

  it('resolves identical deterministic facts across repeated runs and honors URL precedence', () => {
    const starwell = GALLERY_ENTRIES.find((e) => e.id === 'starwell-rift-cave-mouth');
    if (!starwell) throw new Error('Missing starwell-rift-cave-mouth');
    const a = resolveGalleryEntryFacts(starwell);
    const b = resolveGalleryEntryFacts(starwell);
    expect(a).toEqual(b);
    expect(a.terrainVersion).toBe(2);
    expect(verifyGalleryEntryFacts(starwell, a)).toEqual([]);

    const parsed = parseGalleryPlayableUrl(
      '/r/starwell-rift/go-ber/-269.623,-0.204?t=0.5&look=90,5&class=tuned&terrainVersion=2',
    );
    expect(parsed.overrides.ringClass).toBe('tuned');
    expect(parsed.terrainVersion).toBe(2);
    expect(parsed.lookDeg).toEqual([90, 5]);
  });
});

describe('independent world-drift, blank-frame, missing-baseline & diff gates (#5994)', () => {
  const sampleEntry = GALLERY_ENTRIES[0] as GalleryEntry;

  it('flags world/generator/pose drift BEFORE visual comparison', () => {
    const validFacts = resolveGalleryEntryFacts(sampleEntry);
    const driftedFacts = {
      ...validFacts,
      generator: 'oneill-habitat-v1' as const,
      lookRad: [Math.PI, 0] as const,
    };
    const mismatches = verifyGalleryEntryFacts(sampleEntry, driftedFacts);
    expect(mismatches.map((m) => m.field)).toContain('generator');
    expect(mismatches.map((m) => m.field)).toContain('cameraPoseDeg');

    const res = evaluateGalleryCapture({
      entry: sampleEntry,
      candidatePng: makePatternPng(48, 32),
      baselinePng: makePatternPng(48, 32),
      baselinePath: 'baselines/sample.png',
      mode: 'software',
      adapter: 'google · swiftshader',
      isSoftwareAdapter: true,
      driftMismatches: mismatches,
    });
    expect(res.status).toBe('world-drift');
    expect(res.passed).toBe(false);
    expect(res.message).toContain('generator');
  });

  it('rejects solid black/blank frames as blank-frame before writing or passing', () => {
    const res = evaluateGalleryCapture({
      entry: sampleEntry,
      candidatePng: makeSolidPng(48, 32, 0, 0, 0),
      baselinePng: makePatternPng(48, 32),
      baselinePath: 'baselines/sample.png',
      mode: 'software',
      adapter: 'google · swiftshader',
      isSoftwareAdapter: true,
      driftMismatches: [],
    });
    expect(res.status).toBe('blank-frame');
    expect(res.passed).toBe(false);
  });

  it('reports missing-baseline without creating or overwriting baseline files', async () => {
    const dir = makeTempDir();
    const outDir = join(dir, 'out');
    const baselinesDir = join(dir, 'baselines');
    const result = await runGallerySuite({
      mode: 'software',
      subset: 'pilot',
      ids: [sampleEntry.id],
      outDir,
      baselinesDir,
      capturer: async () => ({
        pngBytes: makePatternPng(48, 32),
        adapter: 'google · swiftshader',
        isSoftwareAdapter: true,
        firstFrameMs: 120,
        captureMs: 250,
      }),
    });
    expect(result.report.passed).toBe(false);
    expect(result.report.missingCount).toBe(1);
    expect(result.report.views[0]?.status).toBe('missing-baseline');
    expect(existsSync(join(baselinesDir, `${sampleEntry.id}.png`))).toBe(false);
  });

  it('produces actionable visual-regression diff heatmap on deliberate pixel change & supports --update', async () => {
    const dir = makeTempDir();
    const outDir = join(dir, 'out');
    const baselinesDir = join(dir, 'baselines');

    // Intentional baseline update with required reason succeeds and records provenance.
    const updated = await runGallerySuite({
      mode: 'hardware',
      ids: [sampleEntry.id],
      updateBaselines: true,
      reason: 'Initial Metal 3 hardware baseline inspection passed',
      outDir,
      baselinesDir,
      capturer: async () => ({
        pngBytes: makePatternPng(48, 32, 0),
        adapter: 'apple · metal-3',
        isSoftwareAdapter: false,
        firstFrameMs: 85,
        captureMs: 190,
      }),
    });
    expect(updated.report.passed).toBe(true);
    expect(updated.report.views[0]?.status).toBe('updated');
    const manifest = await readGalleryBaselineManifest(baselinesDir);
    expect(manifest?.records[sampleEntry.id]?.reason).toBe(
      'Initial Metal 3 hardware baseline inspection passed',
    );

    // Cross-driver comparison (software run against hardware baseline) is refused.
    const crossDriver = await runGallerySuite({
      mode: 'software',
      ids: [sampleEntry.id],
      outDir,
      baselinesDir,
      capturer: async () => ({
        pngBytes: makePatternPng(48, 32, 0),
        adapter: 'google · swiftshader',
        isSoftwareAdapter: true,
        firstFrameMs: 400,
        captureMs: 900,
      }),
    });
    expect(crossDriver.report.views[0]?.status).toBe('unsupported-adapter');

    // Deliberate visual change on matching hardware GPU yields visual-regression + diff.png + HTML contact sheet.
    const regressed = await runGallerySuite({
      mode: 'hardware',
      ids: [sampleEntry.id],
      outDir,
      baselinesDir,
      capturer: async () => ({
        pngBytes: makePatternPng(48, 32, 16),
        adapter: 'apple · metal-3',
        isSoftwareAdapter: false,
        firstFrameMs: 88,
        captureMs: 210,
      }),
    });
    expect(regressed.report.passed).toBe(false);
    expect(regressed.report.failedCount).toBe(1);
    const view = regressed.report.views[0];
    if (!view?.diffPath) throw new Error('Expected view and diffPath');
    expect(view.status).toBe('visual-regression');
    expect(view.diffRatio).toBeGreaterThan(0.05);
    expect(view.maxChannelDelta).toBeGreaterThan(100);
    expect(existsSync(join(outDir, view.diffPath))).toBe(true);

    const html = readFileSync(regressed.htmlPath, 'utf8');
    expect(html).toContain('Contact Sheet (Grouped by Tag)');
    expect(html).toContain(sampleEntry.playableUrl.replaceAll('&', '&amp;'));
    expect(html).toContain(`--id ${sampleEntry.id} --mode hardware`);

    // Baseline stays untouched after comparison!
    const afterManifest = await readGalleryBaselineManifest(baselinesDir);
    expect(afterManifest?.records[sampleEntry.id]?.reason).toBe(
      'Initial Metal 3 hardware baseline inspection passed',
    );
  });

  it('refuses baseline replacement without reason or on blank frames', async () => {
    const dir = makeTempDir();
    const facts = resolveGalleryEntryFacts(sampleEntry);
    await expect(
      writeGalleryBaseline({
        baselinesDir: dir,
        entry: sampleEntry,
        facts,
        pngBytes: makePatternPng(32, 24),
        width: 32,
        height: 24,
        mode: 'hardware',
        gitSha: 'abc1234',
        adapter: 'apple · metal-3',
        isSoftwareAdapter: false,
        reason: '   ',
      }),
    ).rejects.toThrow(/requires non-empty --reason/);

    await expect(
      writeGalleryBaseline({
        baselinesDir: dir,
        entry: sampleEntry,
        facts,
        pngBytes: makeSolidPng(32, 24, 0, 0, 0),
        width: 32,
        height: 24,
        mode: 'hardware',
        gitSha: 'abc1234',
        adapter: 'apple · metal-3',
        isSoftwareAdapter: false,
        reason: 'accidental black frame',
      }),
    ).rejects.toThrow(/blank\/uniform frame/);
  });

  it('parses CLI flags accurately', () => {
    const parsed = parseGalleryCliArgs([
      '--subset',
      'quick',
      '--mode',
      'hardware',
      '--id',
      'a,b',
      '--tags',
      'caves,pilot',
      '--update',
      '--reason',
      'reviewed shift',
      '--json',
    ]);
    expect(parsed.subset).toBe('quick');
    expect(parsed.mode).toBe('hardware');
    expect(parsed.ids).toEqual(['a', 'b']);
    expect(parsed.tags).toEqual(['caves', 'pilot']);
    expect(parsed.update).toBe(true);
    expect(parsed.reason).toBe('reviewed shift');
    expect(parsed.json).toBe(true);
    expect(() => parseGalleryCliArgs(['--subset', 'invalid'])).toThrow(/Invalid --subset/);
  });
});

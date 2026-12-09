import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findDenseSettlementCenter,
  resolveModelRingSpec,
  sampleModelSector,
} from '../workbench/models.ts';
import {
  findWetHydrologySpot,
  resolveWaterRingSpec,
  sampleWaterOverviewStrip,
  sampleWaterRegion,
} from '../workbench/water.ts';

const WORKBENCH_DIR = resolve(import.meta.dirname, '../workbench');
const CARD_HREF_RE = /<a\b[^>]*class="[^"]*\bcard\b[^"]*"[^>]*\bhref="([^"]+)"/g;

function extractCardHrefs(html: string): string[] {
  const hrefs: string[] = [];
  for (const match of html.matchAll(CARD_HREF_RE)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    hrefs.push(raw.replace(/^\.\//, ''));
  }
  return hrefs;
}

describe('@arcward/worldgen workbench gallery index', () => {
  const html = readFileSync(resolve(WORKBENCH_DIR, 'index.html'), 'utf8');
  const htmlFiles = readdirSync(WORKBENCH_DIR)
    .filter((name) => name.endsWith('.html') && name !== 'index.html')
    .sort();
  const cardHrefs = extractCardHrefs(html);

  it('links every sibling *.html workbench file with no broken or duplicate hrefs', () => {
    expect(htmlFiles.length).toBeGreaterThanOrEqual(12);
    expect(htmlFiles).toContain('terrain.html');
    expect(htmlFiles).toContain('transit.html');
    expect(htmlFiles).toContain('models.html');
    expect(htmlFiles).toContain('water.html');

    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const href of cardHrefs) {
      if (seen.has(href)) duplicates.push(href);
      seen.add(href);
    }
    expect(duplicates).toEqual([]);

    const missingFromIndex = htmlFiles.filter((file) => !seen.has(file));
    expect(missingFromIndex).toEqual([]);

    const siblingSet = new Set(htmlFiles);
    const brokenTargets = cardHrefs.filter((href) => !siblingSet.has(href));
    expect(brokenTargets).toEqual([]);
  });

  it('samples Model Sites belts and clusters cleanly across ring conditions (#1133)', () => {
    const { ctx } = resolveModelRingSpec('pale-span', 'small', 'wrecked');
    const hit = findDenseSettlementCenter(ctx);
    expect(Number.isFinite(hit.centerS_m)).toBe(true);
    expect(Number.isFinite(hit.centerU_m)).toBe(true);

    const sector = sampleModelSector(ctx, {
      centerS_m: hit.centerS_m,
      centerU_m: hit.centerU_m,
      spanCells: 4,
      gridRes: 24,
    });
    expect(sector.cells.length).toBeGreaterThan(0);
    expect(sector.sites.length).toBeGreaterThan(0);
    expect(sector.coarseHeightsM.length).toBe(24 * 24);
    for (const row of sector.sites) {
      expect(Number.isFinite(row.sAbsM)).toBe(true);
      expect(Number.isFinite(row.dirS)).toBe(true);
      expect(Number.isFinite(row.dirU)).toBe(true);
    }
  });

  it('samples Water Hydrology overview strip, wet channels, and finite flow vectors cleanly', () => {
    const { ctx } = resolveWaterRingSpec('pale-span', 'small');
    const strip = sampleWaterOverviewStrip(ctx, 48, 8);
    expect(strip.heightsM.length).toBe(48 * 8);
    expect(strip.wetRatio).toBeGreaterThanOrEqual(0);
    expect(strip.wetRatio).toBeLessThanOrEqual(1);

    const spot = findWetHydrologySpot(ctx, 'river-lake');
    expect(Number.isFinite(spot.centerS_m)).toBe(true);

    const region = sampleWaterRegion(ctx, {
      centerS_m: spot.centerS_m,
      centerU_m: spot.centerU_m,
      spanM: 4096,
      gridSize: 20,
    });
    expect(region.kindIds.length).toBe(400);
    expect(region.maxDepthM).toBeGreaterThanOrEqual(0);
    expect(region.maxFlowSpeedMps).toBeGreaterThanOrEqual(0);
  });

  it('keeps all worldgen workbench HTML/TS files free of innerHTML with a11y CSS and pagehide/pageshow lifecycle', () => {
    const allHtml = readdirSync(WORKBENCH_DIR)
      .filter((name) => name.endsWith('.html'))
      .sort();
    expect(allHtml.length).toBeGreaterThanOrEqual(13);

    for (const file of allHtml) {
      const src = readFileSync(resolve(WORKBENCH_DIR, file), 'utf8');
      expect(src, `${file} viewport`).toContain('name="viewport"');
      expect(src, `${file} :focus-visible`).toContain(':focus-visible');
      expect(src, `${file} prefers-reduced-motion`).toContain(
        '@media (prefers-reduced-motion: reduce)',
      );
      expect(src, `${file} forced-colors`).toContain('@media (forced-colors: active)');
      expect(src, `${file} pagehide`).toContain('pagehide');
      expect(src, `${file} pageshow`).toContain('pageshow');
      expect(src, `${file} persisted`).toContain('persisted');
      expect(src, `${file} no innerHTML`).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }

    for (const tsFile of ['models.ts', 'water.ts']) {
      const src = readFileSync(resolve(WORKBENCH_DIR, tsFile), 'utf8');
      expect(src, `${tsFile} no innerHTML`).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }
  });
});

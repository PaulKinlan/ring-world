import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKBENCH_DIR = resolve(import.meta.dirname, '../workbench');
const CARD_HREF_RE = /<a\b[^>]*class="[^"]*\bcard\b[^"]*"[^>]*\bhref="([^"]+)"/g;
const NEW_WORKBENCH_CONTROLLERS = [
  ['ecology.html', '../src/ecology/workbench.ts'],
  ['survey-lens.html', '../src/survey-lens/workbench.ts'],
  ['echo-stones.html', '../src/echo-stones/workbench.ts'],
  ['signal-cairns.html', '../src/signal-cairns/workbench.ts'],
  ['inscriptions.html', '../src/inscriptions/workbench.ts'],
  ['transit-ride.html', '../src/transit-ride/workbench.ts'],
  ['underground-caves.html', '../src/underground-caves/workbench.ts'],
  ['sky-living-artefact.html', '../src/sky-living-artefact/workbench.ts'],
  ['weather-terminator.html', '../src/weather-terminator/workbench.ts'],
] as const;

function extractCardHrefs(html: string): string[] {
  const hrefs: string[] = [];
  for (const match of html.matchAll(CARD_HREF_RE)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    hrefs.push(raw.replace(/^\.\//, ''));
  }
  return hrefs;
}

describe('@arcward/render workbench gallery index', () => {
  const html = readFileSync(resolve(WORKBENCH_DIR, 'index.html'), 'utf8');
  const htmlFiles = readdirSync(WORKBENCH_DIR)
    .filter((name) => name.endsWith('.html') && name !== 'index.html')
    .sort();
  const cardHrefs = extractCardHrefs(html);

  it('links every sibling *.html workbench file with no broken or duplicate hrefs', () => {
    expect(htmlFiles).toHaveLength(42);
    for (const required of [
      'craft.html',
      'fauna.html',
      'ridge.html',
      'world-markings.html',
      'system-space.html',
      'ecology.html',
      'survey-lens.html',
      'echo-stones.html',
      'signal-cairns.html',
      'inscriptions.html',
      'transit-ride.html',
      'underground-caves.html',
      'sky-living-artefact.html',
      'weather-terminator.html',
    ]) {
      expect(htmlFiles).toContain(required);
    }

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

  it('keeps the All filter count and every milestone filter aligned with section card counts', () => {
    const allMatch = html.match(/<button\b[^>]*data-filter="all"[^>]*>All \((\d+)\)<\/button>/);
    expect(allMatch).not.toBeNull();
    expect(Number(allMatch?.[1])).toBe(cardHrefs.length);

    for (const match of html.matchAll(
      /<button\b[^>]*data-filter="([^"]+)"[^>]*>[^(]+\((\d+)\)<\/button>/g,
    )) {
      const group = match[1];
      const count = Number(match[2]);
      if (group === 'all') continue;
      const sectionRe = new RegExp(
        `<section\\b[^>]*data-group="${group}"[^>]*>([\\s\\S]*?)<\\/section>`,
      );
      const secMatch = html.match(sectionRe);
      expect(secMatch).not.toBeNull();
      const secCards = extractCardHrefs(secMatch?.[1] ?? '');
      expect(secCards).toHaveLength(count);
    }
  });

  it('wires all 9 new interactive controller workbench pages with valid imports and DOM element ids', () => {
    for (const [pageFile, moduleRel] of NEW_WORKBENCH_CONTROLLERS) {
      const pageHtml = readFileSync(resolve(WORKBENCH_DIR, pageFile), 'utf8');
      expect(pageHtml).toContain(moduleRel);
      expect(existsSync(resolve(WORKBENCH_DIR, moduleRel))).toBe(true);
      expect(pageHtml).toContain("params.get('hud') !== '0'");
      expect(pageHtml).toContain("'pagehide'");
      expect(pageHtml).toContain("'pageshow'");
      expect(pageHtml).toContain('e.persisted');
      expect(pageHtml).toContain('statsEl.textContent');
      const pagehideIdx = pageHtml.indexOf("'pagehide'");
      const mountCallIdx = pageHtml.search(/mount[A-Za-z]+Workbench\(/);
      expect(pagehideIdx).toBeGreaterThan(-1);
      expect(pagehideIdx).toBeLessThan(mountCallIdx);
      for (const idMatch of pageHtml.matchAll(/document\.getElementById\('([^']+)'\)/g)) {
        const elId = idMatch[1];
        expect(pageHtml).toContain(`id="${elId}"`);
      }
    }
  });
});

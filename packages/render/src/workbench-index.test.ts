import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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

describe('@arcward/render workbench gallery index', () => {
  const html = readFileSync(resolve(WORKBENCH_DIR, 'index.html'), 'utf8');
  const htmlFiles = readdirSync(WORKBENCH_DIR)
    .filter((name) => name.endsWith('.html') && name !== 'index.html')
    .sort();
  const cardHrefs = extractCardHrefs(html);

  it('links every sibling *.html workbench file with no broken or duplicate hrefs', () => {
    expect(htmlFiles.length).toBeGreaterThanOrEqual(25);
    expect(htmlFiles).toContain('craft.html');
    expect(htmlFiles).toContain('world-markings.html');
    expect(htmlFiles).toContain('system-space.html');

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

  it('keeps the All filter count aligned with the linked workbench cards', () => {
    const allMatch = html.match(/<button\b[^>]*data-filter="all"[^>]*>All \((\d+)\)<\/button>/);
    expect(allMatch).not.toBeNull();
    expect(Number(allMatch?.[1])).toBe(cardHrefs.length);
  });
});

// Keeps the "What stays in your browser" table on the privacy page in step with SAVE_SPECS
// (task launch-privacy-and-terms, #5899). A file snapshot of the whole page: fails when the
// generated block is out of date; rewrite it with
//   pnpm --filter @arcward/web exec vitest run -u --project node src/save-registry/legal-privacy.test.ts
import { describe, expect, it } from 'vitest';
import { SAVE_SPECS } from './stores.ts';
import type { SaveArea, SaveKind } from './types.ts';

// Raw text, not code: the static page this test keeps in sync.
const PAGE_PATH = '../../public/legal/privacy/index.html';
const page =
  Object.values(
    import.meta.glob<string>('../../public/legal/privacy/index.html', {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
  )[0] ?? '';

const START =
  '<!-- save-specs:start (generated from apps/web/src/save-registry/stores.ts; do not edit by hand) -->';
const END = '<!-- save-specs:end -->';

const KIND_TITLES: Record<SaveKind, string> = {
  world: 'What you changed in a ring',
  progress: 'What you found or achieved',
  settings: 'How you like the game',
  device: 'Facts about this device',
  cache: 'Things that can be rebuilt',
  session: 'This tab only',
};

const AREA_NAMES: Record<SaveArea, string> = {
  local: 'local storage',
  session: 'session storage',
  idb: 'IndexedDB',
  opfs: 'private files',
  cache: 'cache',
};

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** The generated block, markers included, indented to sit inside `<main>`. */
function renderStoresBlock(specs: typeof SAVE_SPECS): string {
  const kinds = Object.keys(KIND_TITLES) as SaveKind[];
  const known = new Set<string>(kinds);
  const unknown = specs.filter((s) => !known.has(s.kind));
  if (unknown.length > 0) {
    throw new Error(`no privacy page title for kind ${unknown.map((s) => s.kind).join(', ')}`);
  }
  const lines: string[] = [START];
  for (const kind of kinds) {
    const rows = specs.filter((s) => s.kind === kind);
    if (rows.length === 0) continue;
    lines.push(`      <h3>${escapeHtml(KIND_TITLES[kind])}</h3>`);
    lines.push('      <div class="table-wrap">');
    lines.push('        <table>');
    lines.push('          <thead><tr><th>What</th><th>Where</th></tr></thead>');
    lines.push('          <tbody>');
    for (const s of rows) {
      const where = [...new Set(s.locations.map((l) => AREA_NAMES[l.area]))].join(', ');
      lines.push(
        `            <tr><td>${escapeHtml(s.holds)}</td><td>${escapeHtml(where)}</td></tr>`,
      );
    }
    lines.push('          </tbody>');
    lines.push('        </table>');
    lines.push('      </div>');
  }
  lines.push(`      ${END}`);
  return lines.join('\n');
}

function spliceStoresBlock(html: string, block: string): string {
  const start = html.indexOf(START);
  const end = html.indexOf(END);
  if (start < 0 || end < start) throw new Error('privacy page is missing the save-specs markers');
  return html.slice(0, start) + block + html.slice(end + END.length);
}

describe('privacy page browser storage table', () => {
  it('lists every SAVE_SPECS entry (fix: vitest -u on this file)', async () => {
    expect(page).toContain('<h1>Privacy</h1>');
    expect(SAVE_SPECS.length).toBeGreaterThan(20);
    await expect(spliceStoresBlock(page, renderStoresBlock(SAVE_SPECS))).toMatchFileSnapshot(
      PAGE_PATH,
    );
  });

  it('gives every store a row', () => {
    const block = renderStoresBlock(SAVE_SPECS);
    for (const s of SAVE_SPECS) expect(block).toContain(escapeHtml(s.holds));
  });

  it('escapes text from the registry', () => {
    const block = renderStoresBlock([
      { ...SAVE_SPECS[0], holds: '<b>&"' } as (typeof SAVE_SPECS)[number],
    ]);
    expect(block).toContain('&lt;b&gt;&amp;&quot;');
    expect(block).not.toContain('<b>');
  });
});

// Pure Node unit tests for assets/social/compose-og-card.ts (Refs #4823).
// Run with: node --experimental-strip-types --test assets/social/compose-og-card.test.ts
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { IP_HYGIENE_RE } from '../../tools/check/src/ip-hygiene.ts';
import {
  ALL_OG_CARD_SPECS,
  buildOgCardHtml,
  buildStarInRingSvg,
  escapeHtml,
  HOME_CARD_SPEC,
  OG_CARD_HEIGHT,
  OG_CARD_WIDTH,
  parseJpegDimensions,
  WORLD_CARD_SPECS,
} from './compose-og-card.ts';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

test('defines all 10 required OG card specs (home + 9 world variants) with zero #8544 IP terms', () => {
  assert.equal(ALL_OG_CARD_SPECS.length, 10);
  assert.equal(HOME_CARD_SPEC.filename, 'home.jpg');
  const expectedWorldFiles = [
    'world-small.jpg',
    'world-tuned.jpg',
    'world-bishop.jpg',
    'world-orbital.jpg',
    'world-great.jpg',
    'world-island-three.jpg',
    'world-island-three-banded.jpg',
    'world-topopolis.jpg',
    'world-dusk.jpg',
  ];
  assert.deepEqual(
    WORLD_CARD_SPECS.map((s) => s.filename),
    expectedWorldFiles,
  );
  for (const spec of ALL_OG_CARD_SPECS) {
    for (const text of [spec.eyebrow, spec.title, spec.subtitle, spec.domain ?? '']) {
      IP_HYGIENE_RE.lastIndex = 0;
      assert.equal(IP_HYGIENE_RE.test(text), false, `IP hygiene hit in ${spec.id}: "${text}"`);
    }
  }
});

test('buildOgCardHtml escapes untrusted characters and embeds vector star-in-ring SVG', () => {
  const html = buildOgCardHtml(
    {
      id: 'xss',
      filename: 'xss.jpg',
      kind: 'world',
      eyebrow: 'ARCWARD <script>alert(1)</script>',
      title: 'Ring "Alpha" & \'Beta\'',
      subtitle: '100 km\x00\x07',
      domain: 'arcward.app',
    },
    'data:image/png;base64,AA==',
  );
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  assert.equal(html.includes('Ring &quot;Alpha&quot; &amp; &#39;Beta&#39;'), true);
  assert.equal(html.includes('\x00'), false);
  assert.equal(html.includes('viewBox="0 0 512 512"'), true);
  assert.equal(html.includes(`${OG_CARD_WIDTH}px`), true);
  assert.equal(html.includes(`${OG_CARD_HEIGHT}px`), true);
  assert.equal(escapeHtml('a<b>c"d\'e&f'), 'a&lt;b&gt;c&quot;d&#39;e&amp;f');
  assert.equal(buildStarInRingSvg(48).includes('width="48" height="48"'), true);
});

test('parseJpegDimensions reads archived key-art sources and rejects corrupt input', async () => {
  for (const name of ['og-hero-v1-dawn.jpg', 'og-hero-v2-twilight.jpg']) {
    const bytes = await readFile(resolve(THIS_DIR, 'sources', name));
    const dims = parseJpegDimensions(bytes);
    assert.equal(dims.width, 1344);
    assert.equal(dims.height, 756);
  }
  assert.throws(() => parseJpegDimensions(new Uint8Array([0, 1, 2, 3])), /Invalid JPEG/);
});

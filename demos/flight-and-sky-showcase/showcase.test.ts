import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildShowcaseLaunchUrl,
  SHOWCASE_BUNDLES,
  SHOWCASE_FLAGS,
  stepPreviewScene,
} from './main.ts';

const DIR = dirname(fileURLToPath(import.meta.url));

const REQUIRED_FLAGS = [
  'craft-boost-gates',
  'craft-ghost',
  'landing-beacons',
  'sky-patrol',
  'thermal-radar',
  'photo-mode',
  'waypoints',
  'eclipse-watch',
  'biome-scanner',
  'ambient-mixer',
  'flythrough-tours',
  'arch-lens',
  'thermal-plumes',
] as const;

describe('demos/flight-and-sky-showcase standalone suite', () => {
  it('covers all 13 flight and sky showcase flags with collision-free hotkeys', () => {
    const ids = new Set(SHOWCASE_FLAGS.map((f) => f.id));
    for (const req of REQUIRED_FLAGS) {
      assert.equal(ids.has(req), true, `Missing showcase flag: ${req}`);
    }
    const hotkeys = new Set<string>();
    for (const spec of SHOWCASE_FLAGS) {
      assert.equal(hotkeys.has(spec.hotkey), false, `Duplicate hotkey: ${spec.hotkey}`);
      hotkeys.add(spec.hotkey);
    }
    assert.ok(SHOWCASE_BUNDLES.length >= 3);
  });

  it('builds safe launcher URLs and finite preview kinematics across edge inputs', () => {
    assert.equal(
      buildShowcaseLaunchUrl('https://arcward.app/', 'Amber-Hollow', ['sky-patrol', 'thermal-radar']),
      'https://arcward.app/r/amber-hollow?flags=sky-patrol,thermal-radar,flag-hub',
    );
    assert.equal(
      buildShowcaseLaunchUrl('javascript:alert(1)', 'bad ring!', ['flag-hub'], false),
      'https://arcward.app/r/amber-reach?flags=flag-hub',
    );

    const frame = stepPreviewScene(4.2, 0.5, 1.5);
    assert.equal(Number.isFinite(frame.netLiftMps), true);
    assert.equal(frame.sunVisible, 1);
    assert.equal(frame.flyers.length, 5);
    assert.equal(frame.gates.length, 3);

    const safe = stepPreviewScene(Number.NaN, Number.POSITIVE_INFINITY, -5);
    assert.equal(Number.isFinite(safe.netLiftMps), true);
    assert.equal(Number.isFinite(safe.craftXNorm), true);
  });

  it('complies with zero innerHTML, zero !important, and #5106 CSS media queries', () => {
    const html = readFileSync(join(DIR, 'index.html'), 'utf8');
    const ts = readFileSync(join(DIR, 'main.ts'), 'utf8');

    assert.equal(/\.\s*(?:innerHTML|outerHTML)\s*=|\.\s*insertAdjacentHTML\s*\(/.test(ts), false);
    assert.equal(/!important/.test(html), false);
    assert.equal(/!important/.test(ts), false);
    assert.equal(html.includes(':focus-visible'), true);
    assert.equal(html.includes('@media (prefers-reduced-motion: reduce)'), true);
    assert.equal(html.includes('@media (forced-colors: active)'), true);
  });
});

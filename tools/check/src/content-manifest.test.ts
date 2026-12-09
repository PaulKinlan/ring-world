import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_MANIFEST_REL_PATH,
  checkContentManifest,
  renderContentManifest,
  writeContentManifest,
} from './content-manifest.ts';

const repo = resolve(import.meta.dirname, '../../..');

describe('content-manifest (#878)', () => {
  it('passes on the real repository checkout', () => {
    expect(checkContentManifest(repo)).toEqual([]);
  });

  it('detects missing, stale, and newly added content JSON files deterministically', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-content-manifest-'));
    try {
      const dirs = [
        'packages/content/src/ring-classes',
        'packages/content/src/star-classes',
        'packages/content/src/materials',
        'packages/content/src/province-styles',
        'packages/content/src/life/plant-species',
        'packages/content/src/water',
      ];
      for (const d of dirs) mkdirSync(join(tmp, d), { recursive: true });
      writeFileSync(join(tmp, 'packages/content/src/ring-classes/small.json'), '{"id":"small"}\n');
      writeFileSync(
        join(tmp, 'packages/content/src/star-classes/yellow.json'),
        '{"id":"yellow"}\n',
      );
      writeFileSync(join(tmp, 'packages/content/src/materials/rock.json'), '{"id":1}\n');
      writeFileSync(
        join(tmp, 'packages/content/src/province-styles/redwold.json'),
        '{"id":"redwold"}\n',
      );
      writeFileSync(
        join(tmp, 'packages/content/src/life/plant-species/frost-larch.json'),
        '{"id":"frost-larch"}\n',
      );
      writeFileSync(join(tmp, 'packages/content/src/water/default.json'), '{"key":"default"}\n');

      // Missing manifest is reported.
      const missing = checkContentManifest(tmp);
      expect(missing).toHaveLength(1);
      expect(missing[0]).toContain('missing generated workerd manifest');

      // Writing produces a clean, idempotent manifest.
      expect(writeContentManifest(tmp)).toBe(true);
      expect(writeContentManifest(tmp)).toBe(false);
      expect(checkContentManifest(tmp)).toEqual([]);

      const rendered = renderContentManifest(tmp);
      expect(rendered).toContain("'./ring-classes/small.json': ringClassSmall,");
      expect(rendered).toContain("'./plant-species/frost-larch.json': plantSpeciesFrostLarch,");
      expect(rendered).toContain("'./default.json': waterLookDefault,");

      // Adding a JSON file causes checkContentManifest to flag drift immediately.
      writeFileSync(
        join(tmp, 'packages/content/src/water/clear-teal.json'),
        '{"key":"clear-teal"}\n',
      );
      const stale = checkContentManifest(tmp);
      expect(stale).toHaveLength(1);
      expect(stale[0]).toContain(CONTENT_MANIFEST_REL_PATH);
      expect(stale[0]).toContain('out of date');

      // Re-writing resolves the drift.
      expect(writeContentManifest(tmp)).toBe(true);
      expect(checkContentManifest(tmp)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

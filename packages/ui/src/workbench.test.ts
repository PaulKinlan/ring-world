import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  createExtendedPanelPayloads,
  EXTENDED_PANELS,
  M1_PANEL_IDS,
  M3_M6_PANEL_IDS,
  SHOWCASE_TAB_PANEL_IDS,
  WORKBENCH_COVERED_PANEL_IDS,
} from '../workbench/all-panels.ts';
import { SHOWCASE_TABS } from '../workbench/m3-m6.ts';
import {
  normalizeChordDriveDetail,
  normalizeThermalDetail,
  UI_MARKING_PIGMENT_IDS,
  UI_MARKING_STAMP_IDS,
} from './index.ts';
import { discoverPanels } from './mount.ts';
import { isValidUiCairnPhrase } from './panels/cairns/types.ts';
import { FLAG_HUB_PRESETS } from './panels/flag-hub/types.ts';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(SRC_DIR, '..');
const PANELS_DIR = resolve(SRC_DIR, 'panels');
const ALL_PANELS_HTML = resolve(UI_ROOT, 'workbench/all-panels.html');
const ALL_PANELS_TS = resolve(UI_ROOT, 'workbench/all-panels.ts');
const M3_M6_TS = resolve(UI_ROOT, 'workbench/m3-m6.ts');

function listDiskPanelDirs(): string[] {
  return readdirSync(PANELS_DIR, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(resolve(PANELS_DIR, entry.name, 'panel.ts')),
    )
    .map((entry) => entry.name)
    .sort();
}

describe('@arcward/ui complete panel & workbench coverage', () => {
  test('discoverPanels() auto-discovers every panel directory under src/panels/* with valid metadata', () => {
    const diskDirs = listDiskPanelDirs();
    const discovered = discoverPanels();
    const discoveredIds = discovered.map((p) => p.id).sort();

    expect(diskDirs.length).toBeGreaterThanOrEqual(39);
    expect(discoveredIds).toEqual(diskDirs);

    const allowedAreas = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
    const seenIds = new Set<string>();
    for (const panel of discovered) {
      expect(seenIds.has(panel.id)).toBe(false);
      seenIds.add(panel.id);
      expect(allowedAreas.has(panel.area)).toBe(true);
      expect(Number.isFinite(panel.order)).toBe(true);
      expect(typeof panel.mount).toBe('function');
    }
  });

  test('WORKBENCH_COVERED_PANEL_IDS covers 100% of discovered panels with disjoint groups', () => {
    const discoveredIds = discoverPanels()
      .map((p) => p.id)
      .sort();

    expect(M1_PANEL_IDS.length).toBe(16);
    expect(M3_M6_PANEL_IDS.length).toBe(12);
    expect(EXTENDED_PANELS.length).toBe(11);

    const uniqueCovered = new Set(WORKBENCH_COVERED_PANEL_IDS);
    expect(uniqueCovered.size).toBe(WORKBENCH_COVERED_PANEL_IDS.length);
    expect([...WORKBENCH_COVERED_PANEL_IDS].sort()).toEqual(discoveredIds);
  });

  test('m3-m6 SHOWCASE_TABS stays intact at 12 tabs and maps cleanly to M3_M6_PANEL_IDS', () => {
    expect(SHOWCASE_TABS).toHaveLength(12);
    const mappedIds = SHOWCASE_TABS.map((t) => SHOWCASE_TAB_PANEL_IDS[t.id]);
    expect(mappedIds).toEqual(M3_M6_PANEL_IDS);
  });

  test('all-panels workbench HTML and scripts contain valid anchors, a11y guards, and zero innerHTML', () => {
    const html = readFileSync(ALL_PANELS_HTML, 'utf8');
    const ts = readFileSync(ALL_PANELS_TS, 'utf8');
    const m3m6 = readFileSync(M3_M6_TS, 'utf8');

    for (const requiredId of [
      'id="game"',
      'id="all-panels-bar"',
      'id="all-panels-tabs"',
      'id="wb-open-modal"',
      'id="wb-sky-toggle"',
      'id="wb-phone-toggle"',
      'id="wb-craft-cycle"',
      'id="wb-status"',
      'id="ui"',
      'src="./all-panels.ts"',
    ]) {
      expect(html).toContain(requiredId);
    }

    expect(html).toContain('prefers-reduced-motion');
    expect(html).toContain('forced-colors: active');
    expect(html).toContain(':focus-visible');

    for (const source of [ts, m3m6]) {
      expect(source).not.toMatch(/\.innerHTML\s*[+=]?=/);
      expect(source).not.toMatch(/\.outerHTML\s*[+=]?=/);
      expect(source).not.toContain('insertAdjacentHTML');
    }
  });

  test('createExtendedPanelPayloads produces valid normalized fixtures for all 11 extended panels', () => {
    const payloads = createExtendedPanelPayloads({ nonce: 3, openModal: true });

    expect(payloads.artifacts.artifacts?.length).toBeGreaterThanOrEqual(2);
    expect(payloads.artifacts.openComposerNonce).toBe(3);
    expect(payloads.audioCaptionCue.direction).toBe('right');
    expect(payloads.cairns.cairns?.every((c) => isValidUiCairnPhrase(c.phrase))).toBe(true);

    const normalizedChord = normalizeChordDriveDetail(payloads.chordArc);
    expect(normalizedChord).not.toBeNull();
    expect(normalizedChord?.active).toBe(true);
    expect(normalizedChord?.phase).toBe('coast');
    expect(normalizedChord?.previewPoints?.length).toBeGreaterThanOrEqual(2);

    expect(payloads.craft.tier).toBe('flycycle');
    expect(payloads.craft.mounted).toBe(true);

    expect(payloads.echoStones.stones?.length).toBeGreaterThanOrEqual(1);
    expect(payloads.fieldJournal.entries?.length).toBeGreaterThanOrEqual(1);
    expect(payloads.fieldJournal.summary?.totalEntries).toBe(1);
    expect(payloads.presence.beacons?.length).toBeGreaterThanOrEqual(2);
    expect(payloads.surveyCallouts.pins?.length).toBeGreaterThanOrEqual(1);

    const normalizedThermals = normalizeThermalDetail(payloads.thermals);
    expect(normalizedThermals).not.toBeNull();
    expect(normalizedThermals?.active).toBe(true);
    expect(normalizedThermals?.liftMps).toBeGreaterThan(0);

    expect(payloads.worldMarkings.counts?.ringCount).toBeGreaterThanOrEqual(1);
    expect(UI_MARKING_STAMP_IDS.length).toBe(16);
    expect(UI_MARKING_PIGMENT_IDS.length).toBe(6);
  });

  test('core M1 workbench index.html and main.ts include a11y CSS, pagehide/pageshow cleanup, and zero innerHTML', () => {
    const html = readFileSync(resolve(UI_ROOT, 'workbench/index.html'), 'utf8');
    const main = readFileSync(resolve(UI_ROOT, 'workbench/main.ts'), 'utf8');
    const allPanelsHtml = readFileSync(resolve(UI_ROOT, 'workbench/all-panels.html'), 'utf8');
    const allPanelsTs = readFileSync(resolve(UI_ROOT, 'workbench/all-panels.ts'), 'utf8');

    expect(html).toContain(':focus-visible');
    expect(html).toContain('@media (prefers-reduced-motion: reduce)');
    expect(html).toContain('@media (forced-colors: active)');
    expect(allPanelsHtml).toContain('.aw-wb-btn:focus-visible');

    for (const ts of [main, allPanelsTs]) {
      expect(ts).toContain('pagehide');
      expect(ts).toContain('pageshow');
      expect(ts).toContain('persisted');
    }
    for (const src of [html, main, allPanelsHtml, allPanelsTs]) {
      expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }
  });

  test('demos/m2-m6-showcase/README.md flags, Flag Hub presets, and /wb/ links match repository sources', () => {
    const repoRoot = resolve(UI_ROOT, '../..');
    const readmePath = resolve(repoRoot, 'demos/m2-m6-showcase/README.md');
    const readme = readFileSync(readmePath, 'utf8');
    const flagsDir = resolve(repoRoot, 'apps/web/src/flags');

    // Every `?flags=...` token in showcase URLs must map to a real flag module.
    const flagMatches = readme.matchAll(/\?flags=([a-z0-9,-]+)/g);
    let urlCount = 0;
    for (const m of flagMatches) {
      urlCount++;
      const tokens = (m[1] ?? '').split(',').filter(Boolean);
      expect(tokens.length).toBeGreaterThan(0);
      for (const token of tokens) {
        expect(
          existsSync(resolve(flagsDir, `${token}.ts`)),
          `missing flag module ${token}.ts`,
        ).toBe(true);
      }
    }
    expect(urlCount).toBeGreaterThan(0);

    // Every Preset ID in Section 1 must match FLAG_HUB_PRESETS, and every preset must be listed.
    const section1 = readme.split('## 2.')[0] ?? '';
    const presetIds = new Set(FLAG_HUB_PRESETS.map((p) => p.id));
    const listedPresets = new Set<string>();
    for (const line of section1.split('\n')) {
      if (!line.startsWith('| **')) continue;
      const cols = line.split('|').map((c) => c.trim());
      const presetCol = cols[2] ?? '';
      const idMatch = /^`([a-z0-9-]+)`$/.exec(presetCol);
      if (idMatch?.[1]) {
        expect(presetIds.has(idMatch[1]), `unknown Flag Hub preset ID "${idMatch[1]}"`).toBe(true);
        listedPresets.add(idMatch[1]);
      }
    }
    for (const id of presetIds) {
      expect(
        listedPresets.has(id),
        `FLAG_HUB_PRESETS "${id}" missing from showcase Section 1`,
      ).toBe(true);
    }

    // Every `/wb/<pkg>/<file>.html` link in Section 3 must exist on disk.
    const wbHtmlMatches = readme.matchAll(/\/wb\/([a-z0-9-]+)\/([a-z0-9-]+\.html)/g);
    for (const m of wbHtmlMatches) {
      const pkg = m[1];
      const file = m[2];
      expect(
        existsSync(resolve(repoRoot, 'packages', pkg ?? '', 'workbench', file ?? '')),
        `missing workbench HTML packages/${pkg}/workbench/${file}`,
      ).toBe(true);
    }
  });
});

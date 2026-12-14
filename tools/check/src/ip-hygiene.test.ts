import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAll } from './cli.ts';
import {
  checkIpHygiene,
  findIpHygieneMatches,
  IP_HYGIENE_DIRS,
  LEGACY_IP_HYGIENE_ALLOWLIST,
} from './ip-hygiene.ts';
import { withRepoSnapshot } from './snapshot.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function withTempRepo(files: Record<string, string>, fn: (root: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'ip-hygiene-'));
  try {
    for (const [rel, body] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(resolve(full, '..'), { recursive: true });
      writeFileSync(full, body, 'utf8');
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('ip-hygiene static guard (#8544)', () => {
  it('detects all external IP categories with exact 1-based line numbers', () => {
    const samples = [
      '// inspired by Larry Niven',
      'export const name = "Classic Ringworld";',
      'const alloy = "scrith";',
      'const faction = "Kzinti warrior" + "Kzin";',
      'const builder = "Pierson Puppeteer";',
      'const crew = "Louis Wu and Teela Brown with Nessus and Speaker-to-Animals";',
      'const lore = "Chmeee Hindmost Pak Protector Rishathra tanj cziltang stepping disk stepping disc";',
      'const spire = "Fist-of-God and Fist of God";',
      'const habitat = "Rendezvous with Rama by Arthur C. Clarke";',
      'const game = "No Man\'s Sky and NMS and cat people";',
      'const ship = "Iain M. Banks Culture Orbital General Systems Vehicle";',
      'const sci = "Forerunner Master Chief Cortana Haloverse UNSC Gundam";',
      'const desert = "Arrakis Shai-Hulud Fremen";',
      'const space = "Star Wars Tatooine Coruscant Lightsaber Star Trek Starfleet Klingon Romulan Tricorder Holodeck";',
      'const games = "Subnautica Minecraft Factorio Kerbal Outer Wilds Elite Dangerous Star Citizen Eve Online";',
    ];
    const source = samples.join('\n');
    const hits = findIpHygieneMatches(source);
    const terms = hits.map((h) => h.term.toLowerCase());

    expect(hits.every((h) => h.line >= 1 && h.line <= samples.length)).toBe(true);
    expect(hits[0]).toEqual({ line: 1, term: 'Niven' });
    expect(hits[1]).toEqual({ line: 2, term: 'Ringworld' });
    expect(hits[2]).toEqual({ line: 3, term: 'scrith' });
    expect(terms).toEqual(
      expect.arrayContaining([
        'niven',
        'ringworld',
        'scrith',
        'kzinti',
        'kzin',
        'pierson',
        'puppeteer',
        'louis wu',
        'teela brown',
        'nessus',
        'speaker-to-animals',
        'chmeee',
        'hindmost',
        'pak protector',
        'rishathra',
        'tanj',
        'cziltang',
        'stepping disk',
        'stepping disc',
        'fist-of-god',
        'fist of god',
        'rama',
        'arthur c. clarke',
        "no man's sky",
        'nms',
        'cat people',
        'iain m. banks',
        'culture orbital',
        'general systems vehicle',
        'forerunner',
        'master chief',
        'cortana',
        'haloverse',
        'unsc',
        'gundam',
        'arrakis',
        'shai-hulud',
        'fremen',
        'star wars',
        'tatooine',
        'coruscant',
        'lightsaber',
        'star trek',
        'starfleet',
        'klingon',
        'romulan',
        'tricorder',
        'holodeck',
        'subnautica',
        'minecraft',
        'factorio',
        'kerbal',
        'outer wilds',
        'elite dangerous',
        'star citizen',
        'eve online',
      ]),
    );
  });

  it('produces zero false positives on Arcward hard-SF, optics, terrain, and code tokens', () => {
    const cleanSource = [
      "// Repo: ring-world — Arcward open orbital habitat & O'Neill Island Three cylinder.",
      "// Physics references: Gerard O'Neill (1974), Forrest Bishop (1997), McKendree, Stanford torus.",
      'export const directions = ["arcward", "spinward", "antispinward", "rimward"] as const;',
      'export const passes = ["ice-halo", "halo-sundogs", "tangent-halo", "shadow-squares", "desert-dunes"] as const;',
      'const terrain = "steep river banks, alluvial floodplain, panorama ridge, diorama view";',
      'const code = { parameter: 1, enums: [], columns: 4, unscaled: true, sentinel: -1, culture: "local", enterprise: false };',
      'const framing = "dramatic frame parameterisation across orbital shade-squares and acoustic-wing flycycles";',
    ].join('\n');

    expect(findIpHygieneMatches(cleanSource)).toEqual([]);
  });

  it('scans runtime .ts, .tsx, .wgsl, and .css under packages/ and apps/ while ignoring tests, .d.ts, dist, and fixtures', () => {
    withTempRepo(
      {
        'packages/audio/src/clean.ts': 'export const label = "Arcward rim-wall ascender";\n',
        'packages/render/src/bad/shader.wgsl': '// Bad scrith foundation\nfn main() {}\n',
        'apps/web/src/bad/panel.css': "/* No Man's Sky styling */\n.aw-x { display: block; }\n",
        'apps/web/src/bad/view.tsx': 'export const title = "Kzin Outpost";\n',
        'apps/web/src/bad/feature.ts': 'export const ok = 1;\nexport const bad = "Niven";\n',
        // Ignored files must never trigger errors:
        'apps/web/src/bad/feature.test.ts': 'const re = /niven|ringworld|kzin/i;\n',
        'apps/web/src/bad/feature.browser.test.ts': 'const s = "Rama Puppeteer";\n',
        'apps/web/src/bad/feature.spec.ts': 'const s = "Forerunner";\n',
        'apps/web/src/bad/types.d.ts': 'export type RingworldLegacy = string;\n',
        'apps/web/dist/bundle.ts': 'export const x = "Niven";\n',
        'apps/web/src/fixtures/sample.ts': 'export const x = "Kzin";\n',
        'tools/check/src/guard.ts': 'export const re = /niven|ringworld/i;\n',
      },
      (root) => {
        const errors = checkIpHygiene(root, { legacyAllowlist: {} });
        expect(errors).toEqual([
          "packages/render/src/bad/shader.wgsl:1: external IP term 'scrith' is forbidden (#8544); describe Arcward concepts in original hard-SF terms",
          "apps/web/src/bad/feature.ts:2: external IP term 'Niven' is forbidden (#8544); describe Arcward concepts in original hard-SF terms",
          "apps/web/src/bad/panel.css:1: external IP term 'No Man's Sky' is forbidden (#8544); describe Arcward concepts in original hard-SF terms",
          "apps/web/src/bad/view.tsx:1: external IP term 'Kzin' is forbidden (#8544); describe Arcward concepts in original hard-SF terms",
        ]);
      },
    );
  });

  it('strictly caps LEGACY_IP_HYGIENE_ALLOWLIST so removing legacy hits passes and adding one fails', () => {
    const file = 'apps/web/src/legacy/model.ts';
    const allow = { [file]: 2 };

    // Exactly at cap (2) -> pass
    withTempRepo({ [file]: '// Ringworld comment\nconst x = "Rama";\n' }, (root) =>
      expect(checkIpHygiene(root, { legacyAllowlist: allow })).toEqual([]),
    );

    // Below cap (1) -> pass (shrinks cleanly without conflicts)
    withTempRepo({ [file]: '// Ringworld comment\nconst x = "Arcward";\n' }, (root) =>
      expect(checkIpHygiene(root, { legacyAllowlist: allow })).toEqual([]),
    );

    // Exceeds cap (3 > 2) -> reports only the newly added violation on line 3
    withTempRepo(
      { [file]: '// Ringworld comment\nconst x = "Rama";\nconst y = "Niven";\n' },
      (root) => {
        expect(checkIpHygiene(root, { legacyAllowlist: allow })).toEqual([
          `${file}:3: external IP term 'Niven' is forbidden (#8544); describe Arcward concepts in original hard-SF terms`,
        ]);
      },
    );
  });

  it('reports a deleted allowlist target on the next repo scan even with no remaining hits', () => {
    const file = 'apps/web/src/legacy/model.ts';
    const opts = { legacyAllowlist: { [file]: 1 } };
    withTempRepo({ [file]: 'export const label = "Arcward";\n' }, (root) => {
      expect(checkIpHygiene(root, opts)).toEqual([]);
      rmSync(join(root, file));
      expect(checkIpHygiene(root, opts)).toEqual([
        `${file}: missing IP hygiene target; remove its LEGACY_IP_HYGIENE_ALLOWLIST entry`,
      ]);
    });
  });

  it('keeps LEGACY_IP_HYGIENE_ALLOWLIST sorted, valid, and pointing only to existing runtime files', () => {
    const keys = Object.keys(LEGACY_IP_HYGIENE_ALLOWLIST);
    const sorted = [...keys].sort((a, b) => a.localeCompare(b));
    expect(keys).toEqual(sorted);
    expect(IP_HYGIENE_DIRS).toEqual(['packages', 'apps']);

    for (const key of keys) {
      const cap = LEGACY_IP_HYGIENE_ALLOWLIST[key];
      expect(Number.isInteger(cap) && (cap ?? 0) > 0, `${key} cap must be positive int`).toBe(true);
      expect(key.startsWith('packages/') || key.startsWith('apps/'), `${key} in scope`).toBe(true);
      expect(existsSync(join(REPO_ROOT, key)), `${key} must exist in repo`).toBe(true);
    }
  });

  it('wires checkIpHygiene into runAll and passes cleanly on the live repository', () => {
    const errors = withRepoSnapshot(REPO_ROOT, () => checkIpHygiene(REPO_ROOT));
    expect(errors).toEqual([]);

    // Prove `runAll` executes `checkIpHygiene` on a tiny synthetic workspace without re-scanning all 19 checks on the full repo.
    withTempRepo(
      {
        'apps/web/src/bad.ts': 'export const label = "Classic Ringworld";\n',
      },
      (root) => {
        const allErrors = runAll(root);
        expect(allErrors.some((e) => e.includes("external IP term 'Ringworld'"))).toBe(true);
      },
    );
  });
});

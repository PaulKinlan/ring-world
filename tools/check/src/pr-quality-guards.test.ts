import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkForcedColorsButtons,
  checkForcedColorsStates,
  checkPassOrderUniqueness,
  checkPrQualityGuards,
  checkRenderPassHygiene,
  checkRingGenProperty,
  checkWorldgenNonPotWrap,
  formatReviewMatrixPrompt,
  LEGACY_CLOUD_OFFSET_COLLISIONS,
  LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST,
  LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST,
  LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST,
  LEGACY_MISSING_VIEWPORT_PASSES,
  LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST,
  pillarsForPaths,
  type ReviewPillar,
} from './pr-quality-guards.ts';

function withTempWorkspace(files: Record<string, string>, fn: (root: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'pr-guards-unit-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('6-pillar quality review matrix routing (#5447)', () => {
  const cases: readonly {
    readonly name: string;
    readonly paths: readonly string[];
    readonly expected: readonly ReviewPillar[];
  }[] = [
    {
      name: 'render pass triggers visual-fidelity, performance, and architecture-bloat',
      paths: ['packages/render/src/sky/pass.ts'],
      expected: ['correctness', 'performance', 'security', 'visual-fidelity', 'architecture-bloat'],
    },
    {
      name: 'assets and WGSL shaders trigger visual-fidelity',
      paths: ['assets/surfaces/basalt/albedo.ktx2', 'packages/render/src/sky/sky.wgsl'],
      expected: ['correctness', 'performance', 'security', 'visual-fidelity', 'architecture-bloat'],
    },
    {
      name: 'apps/web UI modules trigger a11y-mobile without visual-fidelity',
      paths: ['apps/web/src/hud/boot.ts'],
      expected: ['correctness', 'performance', 'security', 'a11y-mobile', 'architecture-bloat'],
    },
    {
      name: 'packages/ui components trigger a11y-mobile',
      paths: ['packages/ui/src/drawer.ts'],
      expected: ['correctness', 'performance', 'security', 'a11y-mobile', 'architecture-bloat'],
    },
    {
      name: 'collector routes keep core security/correctness/perf/architecture pillars',
      paths: ['apps/collector/src/router.ts'],
      expected: ['correctness', 'performance', 'security', 'architecture-bloat'],
    },
    {
      name: 'MCP modules stay inside core security/correctness/perf/architecture pillars',
      paths: ['packages/mcp/src/server.ts'],
      expected: ['correctness', 'performance', 'security', 'architecture-bloat'],
    },
    {
      name: 'worldgen modules do not trigger UI or render pillars unnecessarily',
      paths: ['packages/worldgen/src/terrain/height.ts'],
      expected: ['correctness', 'performance', 'security', 'architecture-bloat'],
    },
    {
      name: 'visual-target design doc activates visual-fidelity while preserving #5351 verdicts',
      paths: ['docs/design/33-visual-target.md'],
      expected: ['correctness', 'performance', 'security', 'visual-fidelity'],
    },
    {
      name: 'docs-only PR still retains correctness, performance, and security (#5351)',
      paths: ['docs/ops/cloudflare.md'],
      expected: ['correctness', 'performance', 'security'],
    },
    {
      name: 'normalizes Windows separators, leading ./, duplicates, and shuffled order',
      paths: [
        'apps\\web\\src\\hud\\boot.ts',
        './packages/render/src/sky/pass.ts',
        'packages/render/src/sky/pass.ts',
        'apps/collector/src/router.ts',
      ],
      expected: [
        'correctness',
        'performance',
        'security',
        'visual-fidelity',
        'a11y-mobile',
        'architecture-bloat',
      ],
    },
    {
      name: 'ignores near-miss path prefixes without false positives',
      paths: ['packages/renderer/src/index.ts', 'apps/web/src-old/legacy.ts'],
      expected: ['correctness', 'performance', 'security', 'architecture-bloat'],
    },
  ];

  for (const tc of cases) {
    it(tc.name, () => {
      expect(pillarsForPaths(tc.paths)).toEqual(tc.expected);
    });
  }

  it('produces identical ordering for shuffled mixed inputs', () => {
    const a = pillarsForPaths([
      'packages/ui/src/drawer.ts',
      'packages/render/src/sky/pass.ts',
      'apps/collector/src/router.ts',
    ]);
    const b = pillarsForPaths([
      'apps/collector/src/router.ts',
      'packages/render/src/sky/pass.ts',
      'packages/ui/src/drawer.ts',
    ]);
    expect(a).toEqual(b);
  });

  it('formats a deduplicated Markdown review checklist with path-specific cues', () => {
    const renderUiPrompt = formatReviewMatrixPrompt([
      'packages/render/src/sky/pass.ts',
      'apps/web/src/hud/boot.ts',
      'apps/collector/src/router.ts',
    ]);
    expect(renderUiPrompt).toContain('### 1. Correctness');
    expect(renderUiPrompt).toContain('### 2. Performance');
    expect(renderUiPrompt).toContain('### 3. Security');
    expect(renderUiPrompt).toContain('### 4. Visual Fidelity & Subtlety');
    expect(renderUiPrompt).toContain('### 5. Accessibility & Mobile Ergonomics');
    expect(renderUiPrompt).toContain('### 6. Architecture & Anti-Bloat');
    expect(renderUiPrompt).toContain('44x44');
    expect(renderUiPrompt).toContain('0.875rem');
    expect(renderUiPrompt).toContain('ButtonFace');
    expect(renderUiPrompt).toContain('390x844');
    expect(renderUiPrompt).toContain('prefers-reduced-motion');
    expect(renderUiPrompt).toContain('subtle');
    expect(renderUiPrompt).toContain('trust-boundary');
    expect(renderUiPrompt.match(/### 1\. Correctness/g)).toHaveLength(1);

    const docsPrompt = formatReviewMatrixPrompt(['docs/ops/cloudflare.md']);
    expect(docsPrompt).toContain('### 1. Correctness');
    expect(docsPrompt).toContain('### 2. Performance');
    expect(docsPrompt).toContain('### 3. Security');
    expect(docsPrompt).not.toContain('### 4. Visual Fidelity');
    expect(docsPrompt).not.toContain('### 5. Accessibility');
    expect(docsPrompt).not.toContain('### 6. Architecture');
  });
});

describe('checkPrQualityGuards isolated regression suite (#5447)', () => {
  it('enforces zero legacy PASS_ORDER.clouds, non-PoT wrap, and forced-colors allowlist entries (#6814, #6835)', () => {
    expect(Object.keys(LEGACY_CLOUD_OFFSET_COLLISIONS)).toHaveLength(0);
    expect(Object.keys(LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST)).toHaveLength(0);
    expect(Object.keys(LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST)).toHaveLength(0);
    expect(Object.keys(LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST)).toHaveLength(0);
    expect(Object.keys(LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST)).toHaveLength(0);
  });

  it('passes valid synthetic workspace and flags every static guard violation cleanly', () => {
    withTempWorkspace(
      {
        'packages/render/src/good-sky/pass.ts': [
          'export const ORDER = PASS_ORDER.clouds + 91;',
          'export class GoodSkyPass {',
          '  init(ring: any) { return ring.generator.seed; }',
          '  encode(ctx: any) {',
          '    const rp = ctx.encoder.beginRenderPass({});',
          '    applySharedColorViewport(rp, 1280, 720, 1280, 720);',
          '    rp.end();',
          '  }',
          '}',
        ].join('\n'),
        'packages/worldgen/src/generators/good-v1.ts':
          'export const wrap = (ctx: any, ts: number, step: number) => ctx.tilesAround0 % step === 0 ? ts : ts;\n',
        'packages/ui/src/panels/good/panel.ts': [
          'const CSS = `',
          '  .aw-good-btn:hover { background: #222; }',
          '  @media (forced-colors: active) {',
          '    .aw-good-btn, .aw-good-btn:hover { background: ButtonFace; color: ButtonText; }',
          '    .aw-good-btn:focus-visible { outline: 2px solid Highlight; }',
          '  }',
          '`;',
          'export { CSS };',
        ].join('\n'),
      },
      (root) => {
        expect(checkPrQualityGuards(root)).toEqual([]);
      },
    );

    withTempWorkspace(
      {
        'packages/render/src/alpha/pass.ts': [
          'export const ALPHA = PASS_ORDER.clouds + 95;',
          'export class AlphaPass {',
          '  encode(ctx: any) {',
          '    const t0 = performance.now();',
          '    const rp = ctx.encoder.beginRenderPass({});',
          '    rp.end();',
          '    return t0 + ctx.ring.gen;',
          '  }',
          '}',
        ].join('\n'),
        'packages/render/src/beta/pass.ts': 'export const BETA = PASS_ORDER.clouds + 95;\n',
        'packages/worldgen/src/generators/bad-v1.ts':
          'export const wrap = (ctx: any, step: number) => Math.floor(ctx.tilesAround0 / step);\n',
        'apps/web/src/bad-hud/boot.ts': [
          'const CSS = `',
          '  .aw-bad-btn:hover { color: red; }',
          '  @media (forced-colors: active) {',
          '    .aw-bad-btn { background: Canvas; color: CanvasText; }',
          '  }',
          '`;',
          'export function mount(d: Document) { return d.createElement("button") + CSS; }',
        ].join('\n'),
      },
      (root) => {
        const orderErrs = checkPassOrderUniqueness(root, { cloudOffsets: {} });
        const hygieneErrs = checkRenderPassHygiene(root, {
          missingViewport: {},
          perfNowInEncode: {},
        });
        const ringGenErrs = checkRingGenProperty(root, { ringGen: {} });
        const wrapErrs = checkWorldgenNonPotWrap(root, { worldgenNonPotWrap: {} });
        const fcBtnErrs = checkForcedColorsButtons(root, { forcedColorsButtons: {} });
        const fcStateErrs = checkForcedColorsStates(root, {
          forcedColorsSpecificity: {},
          forcedColorsFocus: {},
        });

        expect(orderErrs).toHaveLength(2);
        expect(hygieneErrs.some((e) => e.includes('applySharedColorViewport'))).toBe(true);
        expect(hygieneErrs.some((e) => e.includes('performance.now()'))).toBe(true);
        expect(ringGenErrs).toHaveLength(1);
        expect(wrapErrs).toHaveLength(1);
        expect(fcBtnErrs).toHaveLength(1);
        expect(fcStateErrs.some((e) => e.includes('Highlight'))).toBe(true);
        expect(fcStateErrs.some((e) => e.includes('overridden'))).toBe(true);
      },
    );
  });

  it('recognizes if/else shared-pass branches cleanly while catching missing/sequential/branch-local gaps (#6847)', () => {
    expect(LEGACY_MISSING_VIEWPORT_PASSES).toEqual({
      'packages/render/src/atmosphere/pass.ts': 2,
      'packages/render/src/avatars/pass.ts': 1,
      'packages/render/src/prepass/pass.ts': 3,
      'packages/render/src/world-markings/pass.ts': 1,
    });

    // 1. Both if(shared)/else(beginRenderPass) and dual if(begin)/else(begin) with post-chain applySharedColorViewport PASS.
    withTempWorkspace(
      {
        'packages/render/src/branch-good/pass.ts': [
          'export class BranchGoodPass {',
          '  encode(ctx: any) {',
          '    let pass: any = null;',
          '    try {',
          '      if (ctx.shared) { pass = ctx.shared.encoder; } else { pass = ctx.encoder.beginRenderPass({}); }',
          '      applySharedColorViewport(pass, 640, 360, ctx.width, ctx.height);',
          '      pass.draw(3);',
          '    } finally { pass?.end(); }',
          '  }',
          '}',
        ].join('\n'),
        'packages/render/src/dual-branch-good/pass.ts': [
          'export class DualBranchGoodPass {',
          '  encode(ctx: any) {',
          '    let pass: any = null;',
          '    try {',
          '      if (ctx.hw) { pass = ctx.encoder.beginRenderPass({ a: 1 }); }',
          '      else { pass = ctx.encoder.beginRenderPass({ b: 1 }); }',
          '      applySharedColorViewport(pass, 640, 360, ctx.width, ctx.height);',
          '      pass.draw(3);',
          '    } finally { pass?.end(); }',
          '  }',
          '}',
        ].join('\n'),
      },
      (root) => {
        expect(checkRenderPassHygiene(root, { missingViewport: {} })).toEqual([]);
      },
    );

    // 2. else-branch beginRenderPass missing applySharedColorViewport FAILS.
    withTempWorkspace(
      {
        'packages/render/src/branch-bad/pass.ts': [
          'export class BranchBadPass {',
          '  encode(ctx: any) {',
          '    let pass: any = null;',
          '    try {',
          '      if (ctx.shared) { pass = ctx.shared.encoder; } else { pass = ctx.encoder.beginRenderPass({}); }',
          '      pass.draw(3);',
          '    } finally { pass?.end(); }',
          '  }',
          '}',
        ].join('\n'),
      },
      (root) => {
        const errs = checkRenderPassHygiene(root, { missingViewport: {} });
        expect(errs).toHaveLength(1);
        expect(errs[0]).toContain('branch-bad/pass.ts:5:');
      },
    );

    // 3. Sequential beginRenderPass calls: first missing applySharedColorViewport MUST fail even when second calls it;
    //    mutually-exclusive sibling else calling applySharedColorViewport MUST NOT mask an unprotected if branch.
    withTempWorkspace(
      {
        'packages/render/src/seq-bad/pass.ts': [
          'export class SeqBadPass {',
          '  encode(ctx: any) {',
          '    const p1 = ctx.encoder.beginRenderPass({});',
          '    p1.draw(3);',
          '    p1.end();',
          '    const p2 = ctx.encoder.beginRenderPass({});',
          '    applySharedColorViewport(p2, 640, 360, ctx.width, ctx.height);',
          '    p2.end();',
          '  }',
          '}',
        ].join('\n'),
        'packages/render/src/sibling-bad/pass.ts': [
          'export class SiblingBadPass {',
          '  encode(ctx: any) {',
          '    if (ctx.fast) {',
          '      const p1 = ctx.encoder.beginRenderPass({});',
          '      p1.draw(3);',
          '    } else {',
          '      const p2 = ctx.encoder.beginRenderPass({});',
          '      applySharedColorViewport(p2, 640, 360, ctx.width, ctx.height);',
          '    }',
          '  }',
          '}',
        ].join('\n'),
      },
      (root) => {
        const errs = checkRenderPassHygiene(root, { missingViewport: {} });
        expect(errs).toHaveLength(2);
        expect(errs.some((e) => e.includes('seq-bad/pass.ts:3:'))).toBe(true);
        expect(errs.some((e) => e.includes('sibling-bad/pass.ts:4:'))).toBe(true);
      },
    );
  });
});

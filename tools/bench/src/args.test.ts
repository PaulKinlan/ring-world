import { describe, expect, it } from 'vitest';
import { parseBenchArgs } from './args.ts';
import { MACBOOK_RETINA_SCENES, MACBOOK_RETINA_VIEWPORT } from './presets.ts';

describe('parseBenchArgs', () => {
  it('defaults to all scenes in headless mode', () => {
    expect(parseBenchArgs([])).toEqual({
      scenes: [],
      direct: false,
      headless: true,
      headlessExplicit: false,
      chromeArgs: [],
      flashCheck: false,
      visual: false,
      visualArgs: [],
      list: false,
      json: false,
      help: false,
    });
  });

  it('parses scenes, compare, save, duration, and regression threshold', () => {
    const parsed = parseBenchArgs([
      '--',
      'great-noon-walk',
      'small-ring-arch',
      '--compare',
      'main',
      '--fail-on-regression',
      '10',
      '--save',
      'pr',
      '--duration',
      '8',
      '--out',
      '.logs/bench/out.json',
      '--summary-md',
      '.logs/bench/summary.md',
      '--headed',
    ]);
    expect(parsed.scenes).toEqual(['great-noon-walk', 'small-ring-arch']);
    expect(parsed.compare).toBe('main');
    expect(parsed.failOnRegressionPct).toBe(10);
    expect(parsed.saveBaseline).toBe('pr');
    expect(parsed.durationS).toBe(8);
    expect(parsed.out).toBe('.logs/bench/out.json');
    expect(parsed.summaryMd).toBe('.logs/bench/summary.md');
    expect(parsed.headless).toBe(false);
  });

  it('defaults --gpu-check to headless Metal on macOS and headed elsewhere unless overridden', () => {
    const macDefault = parseBenchArgs(['--gpu-check', 'render-sky'], 'darwin');
    expect(macDefault.gpuCheck).toBe('render-sky');
    expect(macDefault.headless).toBe(true);

    const macHeaded = parseBenchArgs(['--headed', '--gpu-check', 'render-sky'], 'darwin');
    expect(macHeaded.headless).toBe(false);

    const linuxHeaded = parseBenchArgs(['--gpu-check', 'render-sky'], 'linux');
    expect(linuxHeaded.gpuCheck).toBe('render-sky');
    expect(linuxHeaded.headless).toBe(false);

    const linuxHeadless = parseBenchArgs(['--headless', '--gpu-check', 'render-sky'], 'linux');
    expect(linuxHeadless.headless).toBe(true);
  });

  it('routes --visual and forwards remaining flags to visual/cli.ts', () => {
    const bare = parseBenchArgs(['--visual']);
    expect(bare.visual).toBe(true);
    expect(bare.visualArgs).toEqual([]);
    expect(bare.help).toBe(false);

    const forwarded = parseBenchArgs([
      '--',
      '--visual',
      '--hardware',
      '--update',
      '--shots',
      'ref-first-light,ref-long-dusk',
      '--out',
      '.logs/vis',
      '--threshold',
      '12',
      '--max-diff',
      '0.02',
      '--settle-ms',
      '2000',
    ]);
    expect(forwarded.visual).toBe(true);
    expect(forwarded.visualArgs).toEqual([
      '--hardware',
      '--update',
      '--shots',
      'ref-first-light,ref-long-dusk',
      '--out',
      '.logs/vis',
      '--threshold',
      '12',
      '--max-diff',
      '0.02',
      '--settle-ms',
      '2000',
    ]);

    const visualHelp = parseBenchArgs(['--visual', '--help']);
    expect(visualHelp.visual).toBe(true);
    expect(visualHelp.help).toBe(false);
    expect(visualHelp.visualArgs).toEqual(['--help']);

    // --chrome-arg value named --visual stays a chrome arg rather than switching modes.
    const chromeArg = parseBenchArgs(['--chrome-arg', '--visual']);
    expect(chromeArg.visual).toBe(false);
    expect(chromeArg.chromeArgs).toEqual(['--visual']);

    expect(() => parseBenchArgs(['--visual', '--gpu-check', 'bench-reference-views'])).toThrow(
      /--visual cannot be combined with --gpu-check/,
    );
    expect(() => parseBenchArgs(['--visual', '--flash-check'])).toThrow(
      /--visual cannot be combined with --flash-check/,
    );
  });

  it('parses --flash-check and rejects invalid combinations (#184)', () => {
    const flash = parseBenchArgs(['--flash-check', 'flash-eclipse-pan', '--duration', '3']);
    expect(flash.flashCheck).toBe(true);
    expect(flash.scenes).toEqual(['flash-eclipse-pan']);
    expect(flash.durationS).toBe(3);

    expect(() => parseBenchArgs(['--flash-check', '--gpu-check', 'render-sky'])).toThrow(
      /--flash-check cannot be combined with --gpu-check/,
    );
  });

  it('rejects unknown flags and bad numeric arguments', () => {
    expect(() => parseBenchArgs(['--nope'])).toThrow(/unknown option/);
    expect(() => parseBenchArgs(['--duration', '-5'])).toThrow(/positive number/);
    expect(() => parseBenchArgs(['--compare'])).toThrow(/requires a value/);
  });

  it('guards nullish/non-array argv and non-string tokens', () => {
    expect(parseBenchArgs(null as never).scenes).toEqual([]);
    expect(parseBenchArgs(undefined as never).headless).toBe(true);
    const mixed = parseBenchArgs([null as never, 'great-noon-walk', 42 as never, '--json']);
    expect(mixed.scenes).toEqual(['great-noon-walk']);
    expect(mixed.json).toBe(true);
    const visualMixed = parseBenchArgs(['--visual', null as never, '--hardware']);
    expect(visualMixed.visual).toBe(true);
    expect(visualMixed.visualArgs).toEqual(['--hardware']);
    expect(() => parseBenchArgs(['--out', null as never])).toThrow(/requires a value/);
    expect(() => parseBenchArgs(['--compare', '   '])).toThrow(/requires a value/);
    expect(() => parseBenchArgs(['--save', ''])).toThrow(/requires a value/);
  });

  it('parses --preset macbook and defines 1440x900@2x MacBook Retina presets with dynres ON (#4575)', () => {
    const parsed = parseBenchArgs(['--preset', 'macbook', '--duration', '6']);
    expect(parsed.preset).toBe('macbook');
    expect(parsed.durationS).toBe(6);

    expect(MACBOOK_RETINA_VIEWPORT).toEqual({ width: 1440, height: 900, deviceScaleFactor: 2 });
    expect(MACBOOK_RETINA_SCENES).toHaveLength(6);
    expect(MACBOOK_RETINA_SCENES.map((s) => s.id)).toEqual([
      'macbook-great-bare-low',
      'macbook-great-bare-high',
      'macbook-coastal-low',
      'macbook-coastal-high',
      'macbook-into-the-ground-low',
      'macbook-into-the-ground-high',
    ]);
    for (const scene of MACBOOK_RETINA_SCENES) {
      expect(scene.viewport).toEqual(MACBOOK_RETINA_VIEWPORT);
      expect(scene.address).not.toContain('scale=fixed');
      expect(scene.flags ?? []).not.toContain('no-internal-pixel-cap');
    }
  });
});

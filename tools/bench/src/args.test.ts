import { describe, expect, it } from 'vitest';
import { parseBenchArgs } from './args.ts';

describe('parseBenchArgs', () => {
  it('defaults to all scenes in headless mode', () => {
    expect(parseBenchArgs([])).toEqual({
      scenes: [],
      direct: false,
      headless: true,
      headlessExplicit: false,
      chromeArgs: [],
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

  it('rejects unknown flags and bad numeric arguments', () => {
    expect(() => parseBenchArgs(['--nope'])).toThrow(/unknown option/);
    expect(() => parseBenchArgs(['--duration', '-5'])).toThrow(/positive number/);
    expect(() => parseBenchArgs(['--compare'])).toThrow(/requires a value/);
  });
});

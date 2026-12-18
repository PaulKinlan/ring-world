import { expect, it } from 'vitest';
import { smokeDisplay } from './display.ts';

const swift = { headless: true, args: ['--use-angle=vulkan', '--use-vulkan=swiftshader'] };
const viewport = { width: 1280, height: 800 };

it('reduces software backing pixels without changing the desktop layout or world flags', () => {
  const url = new URL('http://localhost/w/test?flags=ring-repairs');
  expect(smokeDisplay(url, swift)).toEqual({ viewport, deviceScaleFactor: 0.5 });
  expect(url.searchParams.get('flags')).toBe('ring-repairs,no-render-hifi');
  expect(url.searchParams.get('q')).toBe('low');
});

it('leaves native, headed and explicit quality runs alone', () => {
  for (const [query, launch] of [
    ['', { headless: true, args: ['--use-angle=vulkan'] }],
    ['', { ...swift, headless: false }],
    ['?flags=render-hifi', swift],
    ['?q=high', swift],
    ['?quality=medium', swift],
  ] as const) {
    const url = new URL(`http://localhost/w/test${query}`);
    expect(smokeDisplay(url, launch)).toEqual({ viewport });
    expect(url.search).toBe(query);
  }
});

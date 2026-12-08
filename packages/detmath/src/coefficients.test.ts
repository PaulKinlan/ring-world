// Every coefficient is written as a decimal literal with its IEEE 754 bit pattern in a
// comment beside it (JavaScript has no hexadecimal float literals). This checks that each
// literal parses to exactly the bits in its comment, and that no long literal lacks one.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toHex } from './testing/table.ts';

const DIR = new URL('./', import.meta.url);
const SOURCES = readdirSync(DIR)
  .filter((f) => f.endsWith('.ts') && !f.includes('.test.') && !f.includes('.bench.'))
  .map((f) => ({ file: f, lines: readFileSync(new URL(f, DIR), 'utf8').split('\n') }));

const WITH_BITS = /(-?\d[\d.]*(?:e[+-]?\d+)?)\s*[,;]?\s*\/\/\s*0x([0-9A-F]{8})_([0-9A-F]{8})/i;
// A float literal with five or more significant digits.
const LONG_FLOAT = /(?<![\w.])-?(?:\d+\.\d*|\.\d+)(?:e[+-]?\d+)?|(?<![\w.])\d+e[+-]?\d+/gi;

describe('coefficients', () => {
  it('parse to the bit patterns written beside them', () => {
    const wrong: string[] = [];
    let count = 0;
    for (const { file, lines } of SOURCES) {
      lines.forEach((line, i) => {
        const m = line.match(WITH_BITS);
        if (!m) return;
        count++;
        const want = `${m[2]}${m[3]}`.toUpperCase();
        const got = toHex(Number(m[1]));
        if (got !== want)
          wrong.push(`${file}:${i + 1}: ${m[1]} is 0x${got}, comment says 0x${want}`);
      });
    }
    expect(wrong).toEqual([]);
    expect(count).toBeGreaterThan(80);
  });

  it('every long float literal carries its bit pattern', () => {
    const missing: string[] = [];
    for (const { file, lines } of SOURCES) {
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        for (const m of code.matchAll(LONG_FLOAT)) {
          const digits = m[0]
            .replace(/^-/, '')
            .replace(/e.*$/i, '')
            .replace('.', '')
            .replace(/^0+/, '');
          if (digits.length >= 5 && !WITH_BITS.test(line))
            missing.push(`${file}:${i + 1}: ${m[0]}`);
        }
      });
    }
    expect(missing).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  compactOversizedLoafEvent,
  extractCrashReportTags,
  extractLoafDetails,
  MAX_CRASH_REPORT_TAGS,
  scrubCrashReportBody,
} from './crash-loaf.ts';
import { scrubJsonValue } from './privacy.ts';

describe('crash-loaf helpers (#4796)', () => {
  it('extracts and bounds window.crashReport tags from object or JSON-string crash_report_api / crash_report', () => {
    expect(extractCrashReportTags(null)).toBeNull();
    expect(extractCrashReportTags({ reason: 'oom' })).toBeNull();

    const parsedFromJsonString = extractCrashReportTags({
      reason: 'oom',
      crash_report_api: JSON.stringify({
        ringClass: 'small',
        habitat: 'Open Ring',
        qualityTier: 'high',
        emailLeak: 'user@example.com?token=secret',
        numFrames: 42,
        webgpu: true,
        ignoredNested: { bad: 1 },
      }),
    });
    expect(parsedFromJsonString).toEqual({
      ringClass: 'small',
      habitat: 'Open Ring',
      qualityTier: 'high',
      emailLeak: '<email>?<query>',
      numFrames: 42,
      webgpu: true,
    });

    // Rejects prototype keys, invalid key chars, and enforces MAX_CRASH_REPORT_TAGS (32).
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_CRASH_REPORT_TAGS + 10; i++) {
      many[`k${i}`] = `v${i}\n`;
    }
    const bounded = extractCrashReportTags({
      crash_report: Object.assign(Object.create(null), {
        constructor: 'bad',
        prototype: 'bad',
        '1bad': 'bad',
        ...many,
      }),
    });
    expect(bounded).not.toBeNull();
    expect(Object.keys(bounded ?? {})).toHaveLength(MAX_CRASH_REPORT_TAGS);
    expect(Object.hasOwn(bounded ?? {}, 'constructor')).toBe(false);
    expect(bounded?.k0).toBe('v0');
  });

  it('preserves crash_report_api tags when an oversized stack exceeds MAX_BODY_JSON', async () => {
    const out = JSON.parse(
      await scrubCrashReportBody(
        {
          reason: 'oom',
          is_top_level: true,
          page_visibility: 'visible',
          stack: 'at frame (https://arcward.app/assets/sim.js:1:1)\n'.repeat(60),
          crash_report_api: {
            ringClass: 'small',
            qualityTier: 'high',
            mode: 'fly',
          },
        },
        1024,
      ),
    ) as Record<string, unknown>;

    expect(out.reason).toBe('oom');
    expect(out.truncated).toBe(true);
    expect(out.crash_report_api).toEqual({
      ringClass: 'small',
      qualityTier: 'high',
      mode: 'fly',
    });
  });

  it('scrubs non-http scriptSource/src schemes in scrubJsonValue while preserving same-origin script URLs', async () => {
    const scrubbed = (await scrubJsonValue({
      styleDuration: 18.4,
      forcedStyleDuration: 6.2,
      scripts: [
        {
          src: 'https://arcward.app/assets/boot-abcd1234.js?token=leak',
          invoker: 'requestAnimationFrame',
          ms: 34,
        },
        {
          scriptSource: 'chrome-extension://abcdef/content.js?user=alice@example.com',
          invoker: 'TimerHandler:setTimeout',
          ms: 14,
        },
      ],
    })) as Record<string, unknown>;

    const details = extractLoafDetails({ ms: 72, ...scrubbed });
    expect(details.styleDuration).toBe(18.4);
    expect(details.forcedStyleDuration).toBe(6.2);
    expect(details.scriptSource).toBe('https://arcward.app/assets/boot-abcd1234.js');
    expect(details.invoker).toBe('requestAnimationFrame');
    expect(details.scripts[1]?.src).toBe('<url>');

    const compacted = compactOversizedLoafEvent(
      {
        start: 1000,
        ms: 95,
        styleDuration: 24,
        forcedStyleDuration: 8,
        scripts: Array.from({ length: 40 }, (_, i) => ({
          src: `https://arcward.app/assets/chunk-${i}.js`,
          invoker: 'EventListener',
          ms: 95 - i,
        })),
      },
      4096,
    ) as Record<string, unknown>;
    expect(compacted.truncated).toBe(true);
    expect(compacted.styleDuration).toBe(24);
    expect((compacted.scripts as unknown[]).length).toBeLessThanOrEqual(4);
  });
});

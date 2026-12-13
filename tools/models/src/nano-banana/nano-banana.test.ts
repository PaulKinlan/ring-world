// Zero-network unit tests for Gemini Nano Banana 3 studio bridge (`#5859`).
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { writeRgbPng } from '../fauna-skin-codec.ts';
import { executeStudioBridgeJsonPayload, runNanoBananaCli } from './cli.ts';
import {
  generateWithNanoBanana,
  getNanoBananaStatus,
  resolveNanoBananaConfig,
  runStudioBridgeJob,
} from './client.ts';
import { decodePngToRgb24, isPngBytes, resizeRgb24Bilinear } from './png-decode.ts';
import {
  assertHardSfPrompt,
  BLUEPRINT_TECHNICAL_SUFFIX,
  BLUEPRINT_VIEW_DIRECTIVES,
  buildStudioPrompt,
  findDisallowedIpTerms,
  PBR_RELIEF_TECHNICAL_SUFFIX,
  RELIEF_STAMP_TECHNICAL_SUFFIX,
  STUDIO_SUBJECT_PRESETS,
} from './prompts.ts';
import { buildRule5Provenance, sha256Hex } from './provenance.ts';
import { convertImageToReliefStamp, convertReliefPlateToPbr } from './relief.ts';
import { DEFAULT_NANO_BANANA_MODEL, NanoBananaError } from './types.ts';

function makeSeamlessReliefPng(size = 64): Uint8Array {
  const rgb = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const v = (2 * Math.PI * y) / size;
    for (let x = 0; x < size; x++) {
      const u = (2 * Math.PI * x) / size;
      const h = 0.5 + 0.25 * Math.sin(u * 2) * Math.cos(v * 2) + 0.12 * Math.cos(u * 5 + v * 3);
      const q = Math.max(0, Math.min(255, Math.round(h * 255)));
      const o = (y * size + x) * 3;
      rgb[o] = q;
      rgb[o + 1] = q;
      rgb[o + 2] = q;
    }
  }
  return writeRgbPng(size, rgb);
}

function makeNonTileablePlatePng(size = 64): Uint8Array {
  const rgb = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ramp = x < size / 2 ? 40 : 215;
      const o = (y * size + x) * 3;
      rgb[o] = ramp;
      rgb[o + 1] = ramp;
      rgb[o + 2] = ramp;
    }
  }
  return writeRgbPng(size, rgb);
}

function makeRgbaPng(width: number, height: number): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    // Minimal CRC placeholder isn't checked by decodePngToRgb24; compute real CRC for full validity.
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.byteLength; i++) {
      crc ^= out[i] ?? 0;
      for (let b = 0; b < 8; b++) crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    dv.setUint32(8 + data.byteLength, (crc ^ 0xffffffff) >>> 0, false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (1 + width * 4) + 1 + x * 4;
      raw[o] = 200;
      raw[o + 1] = 100;
      raw[o + 2] = 50;
      raw[o + 3] = x === 0 ? 0 : 255;
    }
  }
  const parts = [
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('nano-banana prompt builders & #8544 IP hygiene', () => {
  it('builds studio prompts for blueprint, pbr-relief, and relief-stamp modes', () => {
    const bp = buildStudioPrompt({ mode: 'blueprint', subject: 'explorer-suit', view: 'front' });
    expect(bp.aspectRatio).toBe('1:1');
    expect(bp.prompt).toContain(BLUEPRINT_VIEW_DIRECTIVES.front);
    expect(bp.prompt).toContain(STUDIO_SUBJECT_PRESETS['explorer-suit']);
    expect(bp.prompt).toContain(BLUEPRINT_TECHNICAL_SUFFIX);

    const sheet = buildStudioPrompt({ mode: 'blueprint', subject: 'explorer-suit' });
    expect(sheet.aspectRatio).toBe('16:9');

    const relief = buildStudioPrompt({
      mode: 'pbr-relief',
      subject: 'bevelled structural basalt alloy plating',
    });
    expect(relief.aspectRatio).toBe('1:1');
    expect(relief.prompt).toContain(PBR_RELIEF_TECHNICAL_SUFFIX);

    const stamp = buildStudioPrompt({
      mode: 'relief-stamp',
      subject: 'concentric astronomical ring seal relief',
    });
    expect(stamp.prompt).toContain(RELIEF_STAMP_TECHNICAL_SUFFIX);
  });

  it('rejects external franchise IP vocabulary (#8544)', () => {
    expect(findDisallowedIpTerms('ringworld explorer suit')).toContain('ringworld');
    expect(() => assertHardSfPrompt('ringworld explorer suit')).toThrow(NanoBananaError);
  });
});

describe('pure-Node PNG decode & Design 71 relief/stamp conversion', () => {
  it('decodes RGB and RGBA PNGs cleanly without external tools', () => {
    const png = makeSeamlessReliefPng(64);
    expect(isPngBytes(png)).toBe(true);
    const decoded = decodePngToRgb24(png);
    expect(decoded.width).toBe(64);
    expect(decoded.height).toBe(64);
    expect(decoded.rgb24.byteLength).toBe(64 * 64 * 3);

    const rgba = makeRgbaPng(4, 4);
    const decodedRgba = decodePngToRgb24(rgba, [10, 20, 30]);
    expect(decodedRgba.rgb24[0]).toBe(10);
    expect(decodedRgba.rgb24[1]).toBe(20);
    expect(decodedRgba.rgb24[2]).toBe(30);
    expect(decodedRgba.rgb24[3]).toBe(200);

    const resized = resizeRgb24Bilinear(decodedRgba.rgb24, 4, 4, 16);
    expect(resized.byteLength).toBe(16 * 16 * 3);
  });

  it('converts a seamless plate into Design 71 OpenGL +Y normals, MR, and BC5 KTX2', () => {
    const plate = makeSeamlessReliefPng(64);
    const res = convertReliefPlateToPbr(plate, { size: 64, normalStrength: 3.2 });
    expect(res.size).toBe(64);
    expect(res.seamless.passed).toBe(true);
    expect(Math.abs(res.meanNx)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(res.meanNy)).toBeLessThanOrEqual(0.03);
    expect(res.normalPsnrDb).toBeGreaterThanOrEqual(28);
    expect(res.mrPsnrDb).toBeGreaterThanOrEqual(30);
    // KTX2 magic bytes
    expect(Array.from(res.normalKtx2.slice(0, 4))).toEqual([0xab, 0x4b, 0x54, 0x58]);
    expect(isPngBytes(res.normalPng)).toBe(true);
    expect(isPngBytes(res.mrPng)).toBe(true);
  });

  it('rejects stepped edge seam unless repairSeam is enabled', () => {
    const broken = makeNonTileablePlatePng(64);
    expect(() => convertReliefPlateToPbr(broken, { size: 64 })).toThrow(NanoBananaError);
    const repaired = convertReliefPlateToPbr(broken, {
      size: 64,
      repairSeam: true,
      allowSeamFailure: true,
    });
    expect(repaired.repaired).toBe(true);
    expect(repaired.seamless.seamRatioH).toBeLessThanOrEqual(1.35);
  });

  it('builds a feathered relief displacement stamp fading cleanly to zero on borders', () => {
    const plate = makeSeamlessReliefPng(64);
    const stamp = convertImageToReliefStamp(plate, { size: 64, featherFraction: 0.15 });
    expect(stamp.size).toBe(64);
    expect(stamp.heightU8[0]).toBe(0);
    expect(stamp.heightU8[63 * 64 + 63]).toBe(0);
    expect(stamp.max).toBeGreaterThan(0.5);
    expect(isPngBytes(stamp.stampPng)).toBe(true);
  });
});

describe('Rule 5 provenance & Gemini Nano Banana 3 mocked client', () => {
  it('builds Rule 5 prompt.json + SOURCE.md and rejects machine paths or keys', () => {
    const bundle = buildRule5Provenance({
      id: 'builder/alloy-plate',
      kind: 'surface',
      generatorModel: DEFAULT_NANO_BANANA_MODEL,
      generatedDate: '2026-12-13',
      prompt: 'Seamless basalt alloy plating',
      sourceSha256: 'a'.repeat(64),
      resolution: [512, 512],
      command: 'node tools/models/src/nano-banana/cli.ts generate --mode pbr-relief',
      mode: 'pbr-relief',
    });
    expect(bundle.promptJsonText).toContain(`"generatorModel": "${DEFAULT_NANO_BANANA_MODEL}"`);
    expect(bundle.sourceMdText).toContain(`SourceSha256: ${'a'.repeat(64)}`);

    expect(() =>
      buildRule5Provenance({
        id: 'bad/path',
        kind: 'surface',
        generatorModel: 'nano-banana-3',
        prompt: `From ${'/'}Users/alice/secret.png`,
        sourceSha256: 'b'.repeat(64),
        resolution: [256, 256],
        command: 'cli',
        mode: 'pbr-relief',
      }),
    ).toThrow(NanoBananaError);
  });

  it('reports safe status and offline fallback when unconfigured', async () => {
    const status = getNanoBananaStatus({});
    expect(status).toEqual({
      configured: false,
      offlineFallback: true,
      model: DEFAULT_NANO_BANANA_MODEL,
      modes: ['blueprint', 'pbr-relief', 'relief-stamp'],
      keySource: 'none',
    });

    const unconf = await generateWithNanoBanana(
      { mode: 'blueprint', subject: 'explorer-suit' },
      { env: {} },
    );
    expect(unconf.ok).toBe(false);
    expect(unconf.configured).toBe(false);
    expect(unconf.offlineFallback).toBe(true);
    expect(unconf.errorCode).toBe('UNCONFIGURED');

    const cfg = resolveNanoBananaConfig({
      GOOGLE_API_KEY: 'test-google-key',
      ARCWARD_NANO_BANANA_MODEL: 'gemini-3-pro-image-preview',
    });
    expect(cfg.keySource).toBe('GOOGLE_API_KEY');
    expect(cfg.model).toBe('gemini-3-pro-image-preview');
  });

  it('calls mocked fetch with x-goog-api-key header (never URL) and runs studio post-processing', async () => {
    const plate = makeSeamlessReliefPng(64);
    let seenUrl = '';
    let seenHeaderKey = '';

    const mockFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      const headers = new Headers(init?.headers);
      seenHeaderKey = headers.get('x-goog-api-key') ?? '';
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'Generated seamless grey relief' },
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: Buffer.from(plate).toString('base64'),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const outDir = mkdtempSync(join(tmpdir(), 'nano-banana-test-'));
    tempDirs.push(outDir);

    const job = await runStudioBridgeJob(
      {
        mode: 'pbr-relief',
        subject: 'precision hexagonal structural alloy plate',
        id: 'test/alloy-plate',
        size: 64,
        outDir: '.',
      },
      {
        env: { GEMINI_API_KEY: 'secret-test-key-12345' },
        fetchFn: mockFetch,
        allowedOutRoot: outDir,
      },
    );

    expect(seenUrl).toContain(`/${encodeURIComponent(DEFAULT_NANO_BANANA_MODEL)}:generateContent`);
    expect(seenUrl).not.toContain('secret-test-key');
    expect(seenHeaderKey).toBe('secret-test-key-12345');
    expect(job.ok).toBe(true);
    expect(job.offline).toBe(false);
    expect(job.rawImageSha256).toBe(sha256Hex(plate));
    expect(job.pbrRelief?.size).toBe(64);
    expect(job.writtenFiles?.length).toBeGreaterThanOrEqual(8);
    expect(readFileSync(join(outDir, 'SOURCE.md'), 'utf8')).toContain(sha256Hex(plate));
  });

  it('processes offline PNG uploads and stdin-JSON bridge payloads with zero network or API key', async () => {
    const plate = makeSeamlessReliefPng(64);
    const jsonRes = await executeStudioBridgeJsonPayload(
      {
        mode: 'relief-stamp',
        subject: 'radial surveyor emblem',
        size: 64,
        offlinePlateBase64: `data:image/png;base64,${Buffer.from(plate).toString('base64')}`,
      },
      process.cwd(),
    );
    expect(jsonRes.ok).toBe(true);
    expect(jsonRes.offline).toBe(true);
    expect((jsonRes.reliefStamp as { size: number }).size).toBe(64);

    const cliStatus = await runNanoBananaCli(['status']);
    expect(cliStatus.code).toBe(0);
    expect(JSON.parse(cliStatus.stdout).offlineFallback).toBe(true);
  });

  it('flushes >64 KiB JSON stdout over a subprocess pipe without truncating (#5953)', async () => {
    const plate = makeSeamlessReliefPng(64);
    const cliPath = resolve(import.meta.dirname, 'cli.ts');
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolveRun, rejectRun) => {
        const child = spawn(
          process.execPath,
          ['--experimental-strip-types', cliPath, '--json-stdin'],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        );
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on('data', (c: Buffer) => out.push(c));
        child.stderr.on('data', (c: Buffer) => err.push(c));
        child.on('error', rejectRun);
        child.on('close', (code) => {
          resolveRun({
            code,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
          });
        });
        child.stdin.end(
          JSON.stringify({
            mode: 'pbr-relief',
            subject: 'pipe flush regression panel',
            size: 256,
            repairSeam: true,
            offlinePlateBase64: Buffer.from(plate).toString('base64'),
          }),
        );
      },
    );

    expect(result.code, `${result.stderr}\n${result.stdout.slice(0, 400)}`).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(65_536);
    const parsed = JSON.parse(result.stdout.trim()) as {
      ok: boolean;
      mode: string;
      pbrRelief?: { normalPngBase64?: string; mrPngBase64?: string };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.mode).toBe('pbr-relief');
    expect(parsed.pbrRelief?.normalPngBase64?.length).toBeGreaterThan(10_000);
    expect(parsed.pbrRelief?.mrPngBase64?.length).toBeGreaterThan(10_000);
  });
});

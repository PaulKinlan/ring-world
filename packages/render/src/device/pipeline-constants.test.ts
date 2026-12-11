// Regression guard verifying WebGPU pipeline stage `constants` against transitive WGSL
// `override` reachability from each stage entry point (#5074).
// WebGPU rejects pipeline creation if `vertex.constants`, `fragment.constants`, or
// `compute.constants` supplies an override identifier not statically referenced by that
// exact stage's entry point.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RenderPass, RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { AtmosphereHifiApplyPass } from '../atmosphere-hifi/apply-pass.ts';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses } from '../frame/passes.ts';
import { ToneMap } from '../frame/tonemap.ts';
import { OverviewSkirtPass } from '../horizon-skirt/pass.ts';
import { BloomPyramid } from '../post/bloom.ts';
import { PostToneMapStage, TONEMAP_PARAMS_FLOATS } from '../post/tonemap.ts';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDER_ROOT = path.resolve(SRC_ROOT, '..');

/**
 * Disjoint files owned by in-flight PRs whose owners already tracked fixing their
 * mismatch (#12318, #12319). Allowing only the exact named `(file::entryPoint, key)`
 * keeps this suite green against `main` until those PRs merge, without relaxing checks
 * on any other stage or file.
 */
const IN_FLIGHT_PR_EXCEPTIONS = new Map<string, ReadonlySet<string>>([
  ['src/terrain/pass.ts::fsSurfacesFar', new Set(['TER_HAS_AO'])],
  ['src/reflections/ssr.ts::csWetOpaqueSsr', new Set(['SSR_TEMPORAL', 'SSR_USE_WATER_DEPTH'])],
]);

// ---------------------------------------------------------------------------
// WGSL transitive `override` reachability analysis
// ---------------------------------------------------------------------------

function stripWgslComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

interface ParsedWgsl {
  readonly overrides: ReadonlySet<string>;
  readonly funcs: ReadonlyMap<string, string>;
  readonly clean: string;
  readonly reachCache: Map<string, { entryExists: boolean; reachable: ReadonlySet<string> }>;
}

const wgslStringParseCache = new Map<string, ParsedWgsl>();

function parseWgsl(code: string): ParsedWgsl {
  const cached = wgslStringParseCache.get(code);
  if (cached) return cached;

  const clean = stripWgslComments(code);
  const overrides = new Set<string>();
  for (const m of clean.matchAll(/\boverride\s+([A-Za-z_]\w*)\b/g)) {
    if (m[1]) overrides.add(m[1]);
  }

  const funcs = new Map<string, string>();
  let cursor = 0;
  const len = clean.length;
  while (cursor < len) {
    const slice = clean.slice(cursor);
    const fnMatch = slice.match(/\bfn\s+([A-Za-z_]\w*)\s*\(/);
    if (!fnMatch || fnMatch.index === undefined || !fnMatch[1]) break;
    const fnName = fnMatch[1];
    const fnStart = cursor + fnMatch.index;
    const braceIdx = clean.indexOf('{', fnStart + fnMatch[0].length);
    if (braceIdx === -1) break;
    let depth = 0;
    let j = braceIdx;
    let closed = false;
    while (j < len) {
      const ch = clean[j];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          funcs.set(fnName, clean.slice(fnStart, j + 1));
          cursor = j + 1;
          closed = true;
          break;
        }
      }
      j++;
    }
    if (!closed) break;
  }

  const parsed: ParsedWgsl = { overrides, funcs, clean, reachCache: new Map() };
  wgslStringParseCache.set(code, parsed);
  return parsed;
}

function getReachableOverrides(
  code: string,
  entryPoint: string,
): { entryExists: boolean; reachable: ReadonlySet<string> } {
  const { overrides, funcs, clean, reachCache } = parseWgsl(code);
  const memoized = reachCache.get(entryPoint);
  if (memoized) return memoized;

  if (!funcs.has(entryPoint)) {
    const miss = { entryExists: false, reachable: new Set<string>() };
    reachCache.set(entryPoint, miss);
    return miss;
  }

  let topLevel = clean;
  for (const body of funcs.values()) {
    topLevel = topLevel.replace(body, '\n');
  }
  const moduleDecls = new Map<string, string>();
  for (const m of topLevel.matchAll(/\b(?:var(?:<[^>]+>)?|const|let)\s+([A-Za-z_]\w*)[^;]*;/g)) {
    if (m[1]) moduleDecls.set(m[1], m[0]);
  }

  const visitedFns = new Set<string>();
  const tokens = new Set<string>();
  const walkFn = (name: string): void => {
    if (visitedFns.has(name)) return;
    visitedFns.add(name);
    const body = funcs.get(name);
    if (!body) return;
    for (const m of body.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
      const id = m[1];
      if (!id) continue;
      tokens.add(id);
      if (funcs.has(id) && !visitedFns.has(id)) walkFn(id);
    }
  };
  walkFn(entryPoint);

  const expanded = new Set<string>();
  const queue = [...tokens];
  while (queue.length > 0) {
    const id = queue.pop();
    if (!id || expanded.has(id)) continue;
    expanded.add(id);
    const decl = moduleDecls.get(id);
    if (decl) {
      for (const m of decl.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
        if (m[1] && !expanded.has(m[1])) queue.push(m[1]);
      }
    }
  }

  const reachable = new Set<string>();
  for (const ov of overrides) {
    if (expanded.has(ov)) reachable.add(ov);
  }
  const res = { entryExists: true, reachable };
  reachCache.set(entryPoint, res);
  return res;
}

function filterAllowed(relFile: string, entryPoint: string, badKeys: readonly string[]): string[] {
  const allowed = IN_FLIGHT_PR_EXCEPTIONS.get(`${relFile}::${entryPoint}`);
  if (!allowed) return [...badKeys];
  return badKeys.filter((k) => !allowed.has(k));
}

// ---------------------------------------------------------------------------
// Recording Mock GPUDevice for runtime pass/pipeline verification
// ---------------------------------------------------------------------------

interface CapturedStage {
  readonly label: string;
  readonly stage: 'vertex' | 'fragment' | 'compute';
  readonly entryPoint: string;
  readonly constantKeys: readonly string[];
  readonly code: string;
}

function makeRecordingDevice(hasF16: boolean) {
  const modules = new WeakMap<object, string>();
  const captured: CapturedStage[] = [];
  const features = new Set<string>(
    hasF16
      ? ['shader-f16', 'subgroups', 'texture-formats-tier1']
      : ['subgroups', 'texture-formats-tier1'],
  );

  function record(
    pipeLabel: string | undefined,
    stage: 'vertex' | 'fragment' | 'compute',
    stageDesc:
      | { module?: object; entryPoint?: string; constants?: Record<string, number> }
      | undefined,
  ): void {
    if (!stageDesc?.constants) return;
    const constantKeys = Object.keys(stageDesc.constants);
    if (constantKeys.length === 0) return;
    const code = stageDesc.module ? modules.get(stageDesc.module) : undefined;
    if (!code) return;
    captured.push({
      label: pipeLabel ?? '(unnamed)',
      stage,
      entryPoint: stageDesc.entryPoint ?? (stage === 'compute' ? 'main' : stage),
      constantKeys,
      code,
    });
  }

  const fakeTexView = {} as GPUTextureView;
  const fakeTexture = {
    width: 640,
    height: 360,
    depthOrArrayLayers: 1,
    format: 'rgba16float',
    createView: () => fakeTexView,
    destroy: () => {},
  } as unknown as GPUTexture;
  const fakeRp = {
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setViewport() {},
    setScissorRect() {},
    setStencilReference() {},
    setBlendConstant() {},
    draw() {},
    drawIndexed() {},
    drawIndirect() {},
    drawIndexedIndirect() {},
    end() {},
  } as unknown as GPURenderPassEncoder;
  const fakeCp = {
    setPipeline() {},
    setBindGroup() {},
    dispatchWorkgroups() {},
    dispatchWorkgroupsIndirect() {},
    end() {},
  } as unknown as GPUComputePassEncoder;
  const fakeEncoder = {
    beginRenderPass: () => fakeRp,
    beginComputePass: () => fakeCp,
    copyBufferToBuffer() {},
    copyTextureToTexture() {},
    copyBufferToTexture() {},
    copyTextureToBuffer() {},
    clearBuffer() {},
    resolveQuerySet() {},
    finish: () => ({}) as GPUCommandBuffer,
  } as unknown as GPUCommandEncoder;

  const device = {
    features,
    limits: {
      maxStorageBufferBindingSize: 134217728,
      maxBufferSize: 268435456,
      maxComputeWorkgroupsPerDimension: 65535,
      maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupSizeX: 256,
      maxComputeWorkgroupSizeY: 256,
      maxComputeWorkgroupSizeZ: 64,
      maxTextureDimension2D: 8192,
      maxTextureDimension3D: 2048,
      maxTextureArrayLayers: 256,
      maxSampledTexturesPerShaderStage: 16,
      maxStorageTexturesPerShaderStage: 8,
    },
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit() {},
      onSubmittedWorkDone: async () => {},
    },
    createShaderModule(desc: GPUShaderModuleDescriptor) {
      const mod = {};
      modules.set(mod, String(desc?.code ?? ''));
      return mod as GPUShaderModule;
    },
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createSampler: () => ({}) as GPUSampler,
    createQuerySet: () => ({ destroy() {} }) as unknown as GPUQuerySet,
    createBuffer: (d?: GPUBufferDescriptor) =>
      ({
        size: d?.size ?? 1024,
        destroy() {},
        getMappedRange: () => new ArrayBuffer(d?.size ?? 1024),
        unmap() {},
        mapAsync: async () => {},
      }) as unknown as GPUBuffer,
    createTexture: () => fakeTexture,
    createBindGroup: () => ({}) as GPUBindGroup,
    createCommandEncoder: () => fakeEncoder,
    createRenderPipeline(desc: GPURenderPipelineDescriptor) {
      record(desc.label, 'vertex', desc.vertex);
      record(desc.label, 'fragment', desc.fragment);
      return { getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline;
    },
    async createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
      record(desc.label, 'vertex', desc.vertex);
      record(desc.label, 'fragment', desc.fragment);
      return { getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline;
    },
    createComputePipeline(desc: GPUComputePipelineDescriptor) {
      record(desc.label, 'compute', desc.compute);
      return { getBindGroupLayout: () => ({}) } as unknown as GPUComputePipeline;
    },
    async createComputePipelineAsync(desc: GPUComputePipelineDescriptor) {
      record(desc.label, 'compute', desc.compute);
      return { getBindGroupLayout: () => ({}) } as unknown as GPUComputePipeline;
    },
  } as unknown as GPUDevice;

  return { device, captured, fakeTexView, fakeTexture, fakeRp, fakeEncoder };
}

function makeRichCtx(
  rec: ReturnType<typeof makeRecordingDevice>,
  ring: RingSpec,
  sharedMode: 'none' | 'ro-depth',
  prepassRan: boolean,
): HifiFrameContext {
  const targetNames = [
    'color',
    'depth',
    'normalRoughness',
    'motion',
    'ambient',
    'shadowMask',
    'waterMask',
    'waterDepth',
    'sceneCopy',
    'ssr',
    'bloomHalf',
    'historyRead',
    'historyWrite',
    'overviewAlbedo',
    'overviewHeights',
    'cloudShadow',
    'godRays',
  ] as const;
  const views: Record<string, GPUTextureView> = {};
  const textures: Record<string, GPUTexture> = {};
  for (const name of targetNames) {
    views[name] = {} as GPUTextureView;
    textures[name] = rec.fakeTexture;
  }
  const frameUniforms = rec.device.createBuffer({ size: 1024, usage: 0x0040 });
  return {
    device: rec.device,
    encoder: rec.fakeEncoder,
    colorView: views.color,
    depthView: views.depth,
    outputView: rec.fakeTexView,
    outputTexture: rec.fakeTexture,
    outputFormat: 'rgba8unorm',
    frameUniforms,
    ring,
    view: {
      sM: 12000,
      uM: 200,
      h: 45,
      yaw: 0.4,
      pitch: -0.05,
      fovRad: 1.05,
      roll: 0,
      timeS: 100,
    },
    origin: { absS: 12000, u: 200, h: 45 },
    timeS: 100,
    dtS: 1 / 60,
    width: 640,
    height: 360,
    frameSeq: 120,
    prepassRan,
    resolvedHistory: true,
    sharedColorPass:
      sharedMode === 'ro-depth'
        ? { encoder: rec.fakeRp, hasDepth: true, hasReadOnlyDepth: true }
        : undefined,
    artDials: [1, 1, 1, 1],
    preset: 'high',
    quality: 'high',
    targets: {
      internalWidth: 640,
      internalHeight: 360,
      views,
      textures,
      historyWrite: views.historyWrite,
      historyWriteTexture: textures.historyWrite,
      sceneColorTexture: textures.color,
      sceneDepthTexture: textures.depth,
      depthCopy: views.depth,
      depthCopyTexture: textures.depth,
      requestDepthCopy() {},
    },
  } as unknown as HifiFrameContext;
}

// ---------------------------------------------------------------------------
// Scope-aware TS/JS descriptor lexical scanner for static validation
// ---------------------------------------------------------------------------

interface Token {
  readonly type: 'id' | 'str' | 'num' | 'punct';
  readonly text: string;
  readonly strVal?: string;
  readonly start: number;
  readonly end: number;
  match?: number;
}

const REGEX_PRECEDING_IDS = new Set([
  'return',
  'throw',
  'case',
  'else',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
]);

function tokenizeSource(src: string): Token[] {
  const tokens: Token[] = [];
  const n = src.length;
  let i = 0;

  while (i < n) {
    const ch = src.charAt(i);
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let val = '';
      while (j < n && src[j] !== quote) {
        if (src[j] === '\\' && j + 1 < n) {
          val += src.charAt(j + 1);
          j += 2;
        } else {
          val += src.charAt(j);
          j++;
        }
      }
      tokens.push({ type: 'str', text: src.slice(i, j + 1), strVal: val, start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (ch === '`') {
      // Skip template literal text cleanly, keeping interpolation expressions tokenized only at top level
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (depth === 0 && src[j] === '`') {
          j++;
          break;
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          depth++;
          j += 2;
          continue;
        }
        if (depth > 0 && src[j] === '{') depth++;
        else if (depth > 0 && src[j] === '}') depth--;
        j++;
      }
      tokens.push({ type: 'str', text: '`template`', strVal: '', start: i, end: j });
      i = j;
      continue;
    }
    if (ch === '/') {
      const prev = tokens[tokens.length - 1];
      const canBeRegex =
        !prev ||
        (prev.type === 'punct' && ![']', ')', '}'].includes(prev.text)) ||
        (prev.type === 'id' && REGEX_PRECEDING_IDS.has(prev.text));
      if (canBeRegex) {
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          const c = src.charAt(j);
          if (c === '\\') {
            j += 2;
            continue;
          }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) {
            j++;
            while (j < n && /[a-z]/i.test(src.charAt(j))) j++;
            break;
          } else if (c === '\n') {
            break;
          }
          j++;
        }
        tokens.push({ type: 'str', text: '/regex/', start: i, end: j });
        i = j;
        continue;
      }
    }
    if (/[A-Za-z_$#]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src.charAt(j))) j++;
      tokens.push({ type: 'id', text: src.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[\w.xXbBoO]/.test(src.charAt(j))) j++;
      tokens.push({ type: 'num', text: src.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (src.startsWith('...', i)) {
      tokens.push({ type: 'punct', text: '...', start: i, end: i + 3 });
      i += 3;
      continue;
    }
    tokens.push({ type: 'punct', text: ch, start: i, end: i + 1 });
    i++;
  }

  // Pair opening and closing brackets for O(1) slice traversal
  const stack: number[] = [];
  const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
  const closeToOpen: Record<string, string> = { '}': '{', ')': '(', ']': '[' };
  for (let idx = 0; idx < tokens.length; idx++) {
    const t = tokens[idx];
    if (t?.type !== 'punct') continue;
    if (t.text in pairs) {
      stack.push(idx);
    } else if (t.text in closeToOpen) {
      while (stack.length > 0) {
        const openIdx = stack.pop();
        if (openIdx === undefined) break;
        const openTok = tokens[openIdx];
        if (openTok && openTok.text === closeToOpen[t.text]) {
          openTok.match = idx;
          t.match = openIdx;
          break;
        }
      }
    }
  }
  return tokens;
}

interface ScopedDecl {
  readonly scopeStart: number;
  readonly scopeEnd: number;
  readonly declIdx: number;
  readonly valStart: number;
  readonly valEnd: number;
}

function splitTopLevelProps(tokens: Token[], openBrace: number, closeBrace: number) {
  const props: Array<{ key: string | null; valStart: number; valEnd: number; isSpread: boolean }> =
    [];
  let i = openBrace + 1;
  while (i < closeBrace) {
    const t = tokens[i];
    if (!t) break;
    if (t.type === 'punct' && t.text === ',') {
      i++;
      continue;
    }
    const isSpread = t.type === 'punct' && t.text === '...';
    let colonIdx = -1;
    let endIdx = closeBrace;
    let j = i;
    while (j < closeBrace) {
      const jt = tokens[j];
      if (!jt) break;
      if (
        jt.type === 'punct' &&
        jt.match !== undefined &&
        (jt.text === '{' || jt.text === '(' || jt.text === '[')
      ) {
        j = jt.match + 1;
        continue;
      }
      if (jt.type === 'punct' && jt.text === ':' && colonIdx === -1 && !isSpread && j === i + 1) {
        colonIdx = j;
      } else if (jt.type === 'punct' && jt.text === ',') {
        endIdx = j;
        break;
      }
      j++;
    }
    if (isSpread) {
      props.push({ key: null, valStart: i + 1, valEnd: endIdx, isSpread: true });
    } else if (colonIdx !== -1) {
      const key = t.type === 'id' ? t.text : t.type === 'str' ? (t.strVal ?? null) : null;
      props.push({ key, valStart: colonIdx + 1, valEnd: endIdx, isSpread: false });
    } else if (t.type === 'id') {
      // Shorthand property `{ constants }`
      props.push({ key: t.text, valStart: i, valEnd: i + 1, isSpread: false });
    }
    i = endIdx + 1;
  }
  return props;
}

function skipTypeAnnotationEnd(tokens: Token[], idx: number, limit: number): number {
  let i = idx;
  let angle = 0;
  while (i < limit) {
    const t = tokens[i];
    if (!t) break;
    if (
      t.type === 'punct' &&
      t.match !== undefined &&
      (t.text === '(' || t.text === '{' || t.text === '[')
    ) {
      i = t.match + 1;
      continue;
    }
    if (t.type === 'punct' && t.text === '<') angle++;
    else if (t.type === 'punct' && t.text === '>') {
      if (angle > 0) angle--;
    } else if (angle === 0 && t.type === 'punct' && t.text === '=') {
      return i;
    }
    i++;
  }
  return -1;
}

function findStmtEnd(tokens: Token[], start: number, limit: number): number {
  let i = start;
  while (i < limit) {
    const t = tokens[i];
    if (!t) break;
    if (
      t.type === 'punct' &&
      t.match !== undefined &&
      (t.text === '{' || t.text === '(' || t.text === '[')
    ) {
      i = t.match + 1;
      continue;
    }
    if (t.type === 'punct' && t.text === ';') return i;
    i++;
  }
  return limit;
}

function analyzeFileConstants(
  src: string,
  shaders: ReadonlyArray<{ name: string; code: string }>,
): Array<{ entryPoint: string; stageHint: string; keySets: ReadonlyArray<ReadonlySet<string>> }> {
  const tokens = tokenizeSource(src);
  const declsByName = new Map<string, ScopedDecl[]>();
  const fnBodies = new Map<string, Array<{ open: number; close: number }>>();

  // Index block scopes `[openIdx, closeIdx]` and variable/function declarations
  const scopeStack: Array<{ start: number; end: number }> = [{ start: 0, end: tokens.length - 1 }];
  for (let i = 0; i < tokens.length; i++) {
    while (scopeStack.length > 1) {
      const top = scopeStack[scopeStack.length - 1];
      if (!top || i <= top.end) break;
      scopeStack.pop();
    }
    const curScope = scopeStack[scopeStack.length - 1];
    const t = tokens[i];
    if (!curScope || !t) continue;

    if (t.type === 'punct' && t.text === '{' && t.match !== undefined) {
      scopeStack.push({ start: i, end: t.match });
    }

    if (t.type === 'id' && (t.text === 'const' || t.text === 'let' || t.text === 'var')) {
      const nameTok = tokens[i + 1];
      if (nameTok?.type === 'id') {
        const eqIdx =
          tokens[i + 2]?.text === ':'
            ? skipTypeAnnotationEnd(tokens, i + 3, curScope.end)
            : tokens[i + 2]?.text === '='
              ? i + 2
              : -1;
        if (eqIdx !== -1) {
          const endIdx = findStmtEnd(tokens, eqIdx + 1, curScope.end);
          const list = declsByName.get(nameTok.text) ?? [];
          list.push({
            scopeStart: curScope.start,
            scopeEnd: curScope.end,
            declIdx: i,
            valStart: eqIdx + 1,
            valEnd: endIdx,
          });
          declsByName.set(nameTok.text, list);
        }
      }
    }

    // Track `this.#field = expr;` / `this.field = expr;` across methods in the same class body
    if (
      t.type === 'id' &&
      t.text === 'this' &&
      tokens[i + 1]?.text === '.' &&
      tokens[i + 2]?.type === 'id' &&
      tokens[i + 3]?.text === '=' &&
      tokens[i + 4]?.text !== 'null' &&
      tokens[i + 4]?.text !== 'undefined'
    ) {
      const fieldKey = `this.${tokens[i + 2]?.text ?? ''}`;
      const endIdx = findStmtEnd(tokens, i + 4, curScope.end);
      const list = declsByName.get(fieldKey) ?? [];
      list.push({
        scopeStart: 0,
        scopeEnd: tokens.length - 1,
        declIdx: i,
        valStart: i + 4,
        valEnd: endIdx,
      });
      declsByName.set(fieldKey, list);
    }

    // Track `function buildFoo(...) { ... }` bodies for helper return-key lookups
    const fnNameTok = tokens[i + 1];
    if (t.type === 'id' && t.text === 'function' && fnNameTok?.type === 'id') {
      const fnName = fnNameTok.text;
      let p = i + 2;
      const parenTok = tokens[p];
      if (parenTok?.text === '(' && parenTok.match !== undefined) {
        p = parenTok.match + 1;
      }
      while (p < curScope.end && tokens[p]?.text !== '{' && tokens[p]?.text !== ';') p++;
      const bodyTok = tokens[p];
      if (bodyTok?.text === '{' && bodyTok.match !== undefined) {
        const arr = fnBodies.get(fnName) ?? [];
        arr.push({ open: p, close: bodyTok.match });
        fnBodies.set(fnName, arr);
      }
    }
  }

  function lookupDecl(name: string, useIdx: number): ScopedDecl | null {
    const candidates = declsByName.get(name);
    if (!candidates) return null;
    let best: ScopedDecl | null = null;
    for (const d of candidates) {
      if (useIdx >= d.declIdx && useIdx <= d.scopeEnd) {
        if (
          !best ||
          d.scopeStart > best.scopeStart ||
          (d.scopeStart === best.scopeStart && d.declIdx > best.declIdx)
        ) {
          best = d;
        }
      }
    }
    return best;
  }

  function resolveObjExpr(
    valStart: number,
    valEnd: number,
    useIdx: number,
    seenObjects: Set<number>,
    seenDecls: Set<number>,
  ): Map<string, { valStart: number; valEnd: number }> | null {
    const first = tokens[valStart];
    if (!first) return null;
    if (first.text === '{' && first.match !== undefined) {
      return resolveObjProps(valStart, first.match, seenObjects, seenDecls);
    }
    if (
      first.type === 'id' &&
      first.text === 'this' &&
      tokens[valStart + 1]?.text === '.' &&
      tokens[valStart + 2]?.type === 'id' &&
      valEnd === valStart + 3
    ) {
      const decl = lookupDecl(`this.${tokens[valStart + 2]?.text ?? ''}`, useIdx);
      if (!decl || seenDecls.has(decl.declIdx)) return null;
      const nextSeen = new Set(seenDecls);
      nextSeen.add(decl.declIdx);
      return resolveObjExpr(decl.valStart, decl.valEnd, decl.declIdx, seenObjects, nextSeen);
    }
    if (first.type === 'id' && valEnd === valStart + 1) {
      const decl = lookupDecl(first.text, useIdx);
      if (!decl || seenDecls.has(decl.declIdx)) return null;
      const nextSeen = new Set(seenDecls);
      nextSeen.add(decl.declIdx);
      return resolveObjExpr(decl.valStart, decl.valEnd, decl.declIdx, seenObjects, nextSeen);
    }
    return null;
  }

  function resolveObjProps(
    openBrace: number,
    closeBrace: number,
    seenObjects: Set<number>,
    seenDecls: Set<number> = new Set(),
  ): Map<string, { valStart: number; valEnd: number }> {
    const out = new Map<string, { valStart: number; valEnd: number }>();
    if (seenObjects.has(openBrace)) return out;
    seenObjects.add(openBrace);
    for (const prop of splitTopLevelProps(tokens, openBrace, closeBrace)) {
      if (prop.isSpread) {
        // Resolve `...id` or `...obj.prop`
        const head = tokens[prop.valStart];
        const mid = tokens[prop.valStart + 1];
        const tail = tokens[prop.valStart + 2];
        if (head?.type === 'id' && prop.valEnd === prop.valStart + 1) {
          const spreadObj = resolveObjExpr(
            prop.valStart,
            prop.valEnd,
            openBrace,
            seenObjects,
            seenDecls,
          );
          if (spreadObj) {
            for (const [k, v] of spreadObj) out.set(k, v);
          }
        } else if (
          head?.type === 'id' &&
          mid?.text === '.' &&
          tail?.type === 'id' &&
          prop.valEnd === prop.valStart + 3
        ) {
          const parentProps = resolveObjExpr(
            prop.valStart,
            prop.valStart + 1,
            openBrace,
            seenObjects,
            seenDecls,
          );
          const sub = parentProps?.get(tail.text);
          if (sub) {
            const subObj = resolveObjExpr(
              sub.valStart,
              sub.valEnd,
              sub.valStart,
              seenObjects,
              seenDecls,
            );
            if (subObj) {
              for (const [k, v] of subObj) out.set(k, v);
            }
          }
        }
      } else if (prop.key) {
        out.set(prop.key, { valStart: prop.valStart, valEnd: prop.valEnd });
      }
    }
    return out;
  }

  function collectConstKeySets(
    valStart: number,
    valEnd: number,
    useIdx: number,
    seenDecls: Set<number>,
  ): ReadonlyArray<ReadonlySet<string>> | null {
    // Strip wrapping parens or `as ...`
    let s = valStart;
    let e = valEnd;
    while (s < e && tokens[s]?.text === '(' && tokens[s]?.match === e - 1) {
      s++;
      e--;
    }
    if (s >= e) return null;

    // Ternary `cond ? A : B` at top level of expression slice
    let qIdx = -1;
    let cIdx = -1;
    let i = s;
    while (i < e) {
      const jt = tokens[i];
      if (!jt) break;
      if (jt.match !== undefined && (jt.text === '{' || jt.text === '(' || jt.text === '[')) {
        i = jt.match + 1;
        continue;
      }
      if (jt.type === 'punct' && jt.text === '?' && qIdx === -1) qIdx = i;
      else if (jt.type === 'punct' && jt.text === ':' && qIdx !== -1) {
        cIdx = i;
        break;
      }
      i++;
    }
    if (qIdx !== -1 && cIdx !== -1) {
      const a = collectConstKeySets(qIdx + 1, cIdx, useIdx, seenDecls) ?? [];
      const b = collectConstKeySets(cIdx + 1, e, useIdx, seenDecls) ?? [];
      return [...a, ...b];
    }

    const first = tokens[s];
    if (!first) return null;
    if (first.type === 'id' && first.text === 'undefined') return [];

    // Direct object literal `{ ... }`
    if (first.type === 'punct' && first.text === '{' && first.match !== undefined) {
      const set = new Set<string>();
      for (const prop of splitTopLevelProps(tokens, s, first.match)) {
        if (prop.isSpread) {
          const sub = collectConstKeySets(prop.valStart, prop.valEnd, useIdx, seenDecls);
          if (sub) for (const ks of sub) for (const k of ks) set.add(k);
        } else if (prop.key) {
          set.add(prop.key);
        }
      }
      return [set];
    }

    // Identifier `fragConsts`
    if (first.type === 'id' && s + 1 === e) {
      const decl = lookupDecl(first.text, useIdx);
      if (!decl || seenDecls.has(decl.declIdx)) return null;
      const nextSeen = new Set(seenDecls);
      nextSeen.add(decl.declIdx);
      return collectConstKeySets(decl.valStart, decl.valEnd, decl.declIdx, nextSeen);
    }

    // Element access `SPEC_CONSTANTS[key]` -> extract uppercase keys from its initializer
    const accessTok = tokens[s + 1];
    if (first.type === 'id' && accessTok?.text === '[' && accessTok.match === e - 1) {
      const decl = lookupDecl(first.text, useIdx);
      if (!decl) return null;
      const startOff = tokens[decl.valStart]?.start ?? 0;
      const endOff = tokens[Math.max(decl.valStart, decl.valEnd - 1)]?.end ?? startOff;
      const rawSlice = src.slice(startOff, endOff);
      const keys = new Set<string>();
      for (const m of rawSlice.matchAll(/\b([A-Z][A-Z0-9_]+)\s*:/g)) {
        if (m[1]) keys.add(m[1]);
      }
      return keys.size > 0 ? [keys] : null;
    }

    // Helper call `buildXxxConstants(...)` -> collect return `{ ... }` keys from matching function
    if (first.type === 'id' && accessTok?.text === '(' && accessTok.match === e - 1) {
      const bodies = fnBodies.get(first.text);
      if (!bodies) return null;
      const out: ReadonlySet<string>[] = [];
      for (const b of bodies) {
        let k = b.open + 1;
        while (k < b.close) {
          const retObj = tokens[k + 1];
          if (
            tokens[k]?.type === 'id' &&
            tokens[k]?.text === 'return' &&
            retObj?.text === '{' &&
            retObj.match !== undefined
          ) {
            const sub = collectConstKeySets(k + 1, retObj.match + 1, k + 1, seenDecls);
            if (sub) out.push(...sub);
          }
          k++;
        }
      }
      return out.length > 0 ? out : null;
    }

    return null;
  }

  // Find every object literal `{ ... }` that declares a `constants:` property AND distinguish
  // real pipeline stage objects (vertex / fragment / compute) from unrelated helpers.
  const results: Array<{
    entryPoint: string;
    stageHint: string;
    keySets: ReadonlyArray<ReadonlySet<string>>;
  }> = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.type !== 'punct' || t.text !== '{' || t.match === undefined) continue;
    const closeBrace = t.match;

    // Identify enclosing property key (`vertex:`, `fragment:`, `compute:`) if any
    const stageHint =
      (i >= 2 && tokens[i - 1]?.text === ':' && tokens[i - 2]?.type === 'id'
        ? tokens[i - 2]?.text
        : undefined) ?? 'stage';

    const directProps = splitTopLevelProps(tokens, i, closeBrace);
    const directConstProp = directProps.find((p) => !p.isSpread && p.key === 'constants');
    if (!directConstProp) continue;

    // Skip TypeScript interface/type definitions like `{ constants?: Record<string, number> }`
    const constSlice = src.slice(
      tokens[directConstProp.valStart]?.start ?? 0,
      tokens[Math.max(directConstProp.valStart, directConstProp.valEnd - 1)]?.end ?? 0,
    );
    if (/^\s*Record</.test(constSlice)) continue;

    // Ensure this is a pipeline stage object (has `module` / `entryPoint` directly or via `...spread`,
    // or sits under `vertex:` / `fragment:` / `compute:`).
    const resolved = resolveObjProps(i, closeBrace, new Set());
    const epExpr = resolved.get('entryPoint');
    let entryPoint: string | null = null;
    if (epExpr && tokens[epExpr.valStart]?.type === 'str') {
      entryPoint = tokens[epExpr.valStart]?.strVal ?? null;
    } else if (stageHint === 'compute') {
      entryPoint = 'main';
    } else if (stageHint === 'vertex') {
      entryPoint = 'vs';
    } else if (stageHint === 'fragment') {
      entryPoint = 'fs';
    }
    if (!entryPoint) continue;

    // Verify at least one shader in the same module directory defines `entryPoint` (skips non-pipeline dicts)
    const checkedEp = entryPoint;
    const matchingShaders = shaders.filter(
      (s) => getReachableOverrides(s.code, checkedEp).entryExists,
    );
    if (matchingShaders.length === 0) continue;

    const keySets = collectConstKeySets(
      directConstProp.valStart,
      directConstProp.valEnd,
      directConstProp.valStart,
      new Set(),
    );
    if (!keySets || keySets.length === 0) continue;

    results.push({ entryPoint: checkedEp, stageHint, keySets });
  }

  return results;
}

function collectFiles(
  dir: string,
  predicate: (filePath: string) => boolean,
  out: string[] = [],
): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, predicate, out);
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

const renderModules = import.meta.glob<Record<string, unknown>>([
  '../*/*wgsl*.ts',
  '../*/model.ts',
  '../*/shader*.ts',
  '../frame/tonemap.ts',
  '../post/tonemap.ts',
  '../atmosphere-hifi/apply-pass.ts',
  '../hdr/encode.ts',
  '../reflections/ssr.ts',
  '!../**/*.test.ts',
  '!../**/*.browser.test.ts',
]);

describe('WebGPU pipeline stage override constants (#5074)', () => {
  it('runtime pass and post pipelines only supply overrides reachable from each stage entry point', async () => {
    const baseRing = debugRing();
    const dryAirlessRing: RingSpec = {
      ...baseRing,
      oceanFraction: 0,
      atmosphere: { ...baseRing.atmosphere, density: 0 },
    };
    const passes = discoverPasses();
    const failures: string[] = [];
    let totalCapturedStages = 0;

    for (const hasF16 of [false, true]) {
      const rec = makeRecordingDevice(hasF16);
      const uniformBuf = rec.device.createBuffer({ size: 256, usage: 0x0040 });

      // Cover standalone pipeline builders outside `src/*/pass.ts`
      for (const fmt of ['bgra8unorm', 'bgra8unorm-srgb'] as GPUTextureFormat[]) {
        new ToneMap(rec.device, fmt, uniformBuf);
        const tm = new PostToneMapStage(rec.device);
        const params = new Float32Array(TONEMAP_PARAMS_FLOATS);
        params[0] = 0.05;
        params[19] = 1.5;
        tm.encode(rec.fakeEncoder, {
          outputFormat: fmt,
          outputView: rec.fakeTexView,
          sceneView: rec.fakeTexView,
          bloomView: rec.fakeTexView,
          frameUniforms: uniformBuf,
          exposureStateBuffer: uniformBuf,
          params,
        });
        await Promise.resolve();
        tm.destroy();
      }
      const bloom = new BloomPyramid(rec.device);
      bloom.encode(rec.fakeEncoder, rec.fakeTexView, 640, 360);
      bloom.destroy();

      const hifiApply = new AtmosphereHifiApplyPass({ resources: null });
      await hifiApply.init(rec.device, baseRing);
      hifiApply.encode(makeRichCtx(rec, baseRing, 'ro-depth', true));
      hifiApply.destroy();

      for (const entry of passes) {
        const factory = entry.module.default;
        if (typeof factory !== 'function') continue;
        let pass: RenderPass | null = null;
        try {
          pass = (factory as unknown as (opts?: { ring?: RingSpec }) => RenderPass)({
            ring: baseRing,
          });
        } catch {
          try {
            pass = factory();
          } catch {
            continue;
          }
        }
        if (!pass || typeof pass.init !== 'function') continue;
        try {
          await pass.init(rec.device, baseRing);
          if (pass instanceof OverviewSkirtPass) {
            pass.uploadOverview({
              ringKey: 'test',
              width: 8,
              height: 4,
              rows: [0, 4],
              albedo: new Uint8Array(8 * 4 * 4),
              heights: new Float32Array(8 * 4),
            });
          }
          const hifiPass = pass as unknown as {
            setRing?(ring: RingSpec): unknown;
            preparePrepass?(ctx: HifiFrameContext): void;
            prepass?(ctx: HifiFrameContext, enc: GPURenderPassEncoder): void;
          };
          for (const r of [baseRing, dryAirlessRing]) {
            await hifiPass.setRing?.(r);
            for (const sharedMode of ['none', 'ro-depth'] as const) {
              const ctx = makeRichCtx(rec, r, sharedMode, true);
              hifiPass.preparePrepass?.(ctx);
              hifiPass.prepass?.(ctx, rec.fakeRp);
              pass.encode(ctx);
              await Promise.resolve();
            }
          }
        } finally {
          pass.destroy?.();
        }
      }

      totalCapturedStages += rec.captured.length;
      for (const stage of rec.captured) {
        const { entryExists, reachable } = getReachableOverrides(stage.code, stage.entryPoint);
        if (!entryExists) {
          failures.push(
            `[f16=${hasF16}] ${stage.label} (${stage.stage}:${stage.entryPoint}) entryPoint missing in module`,
          );
          continue;
        }
        const rawBad = stage.constantKeys.filter((k) => !reachable.has(k));
        if (rawBad.length > 0) {
          const matchingAllow = [...IN_FLIGHT_PR_EXCEPTIONS.entries()].some(
            ([k, set]) => k.endsWith(`::${stage.entryPoint}`) && rawBad.every((b) => set.has(b)),
          );
          if (!matchingAllow) {
            failures.push(
              `[f16=${hasF16}] ${stage.label} (${stage.stage}:${stage.entryPoint}) passes unreferenced override(s): ${rawBad.join(', ')}`,
            );
          }
        }
      }
    }

    expect(totalCapturedStages).toBeGreaterThan(100);
    expect(failures).toEqual([]);
  }, 15_000);

  it('every pipeline stage descriptor in packages/render/src/ passes only overrides used by its entry point', async () => {
    const tsFiles = collectFiles(
      SRC_ROOT,
      (p) =>
        p.endsWith('.ts') &&
        !p.endsWith('.test.ts') &&
        fs.readFileSync(p, 'utf8').includes('constants:'),
    ).sort();

    // Load `.wgsl` files directly from disk plus exported WGSL strings from pass/shader modules
    const shadersByDir = new Map<string, Array<{ name: string; code: string }>>();
    const addModuleShaders = (dir: string, modName: string, mod: Record<string, unknown>): void => {
      const list = shadersByDir.get(dir) ?? [];
      for (const [expName, expVal] of Object.entries(mod)) {
        if (typeof expVal === 'string' && expVal.includes('fn ')) {
          list.push({ name: `${modName}:${expName}`, code: expVal });
        } else if (typeof expVal === 'function' && /wgsl/i.test(expName)) {
          for (const arg of [false, true, 0, 1]) {
            try {
              const res = expVal(arg);
              if (typeof res === 'string' && res.includes('fn ')) {
                list.push({ name: `${modName}:${expName}(${String(arg)})`, code: res });
              }
            } catch {
              // Ignore functions requiring structured config
            }
          }
        }
      }
      shadersByDir.set(dir, list);
    };

    for (const wgslFile of collectFiles(SRC_ROOT, (p) => p.endsWith('.wgsl'))) {
      const dir = path.dirname(wgslFile);
      const list = shadersByDir.get(dir) ?? [];
      list.push({ name: path.basename(wgslFile), code: fs.readFileSync(wgslFile, 'utf8') });
      shadersByDir.set(dir, list);
    }

    for (const entry of discoverPasses()) {
      addModuleShaders(
        path.join(SRC_ROOT, entry.id),
        'pass.ts',
        entry.module as unknown as Record<string, unknown>,
      );
    }

    const dirsNeedingModules = new Set(tsFiles.map((f) => path.dirname(f)));
    for (const [globKey, loader] of Object.entries(renderModules)) {
      const abs = path.resolve(SRC_ROOT, globKey.slice(3));
      const dir = path.dirname(abs);
      const base = path.basename(abs);
      if (!dirsNeedingModules.has(dir)) continue;
      try {
        const mod = await loader();
        addModuleShaders(dir, base, mod);
      } catch {
        // Ignore modules that fail to load in headless Node
      }
    }

    const mismatches: string[] = [];
    let checkedFiles = 0;
    let checkedStages = 0;
    for (const file of tsFiles) {
      const rel = path.relative(RENDER_ROOT, file).replace(/\\/g, '/');
      const src = fs.readFileSync(file, 'utf8');
      const dir = path.dirname(file);
      const shaders = shadersByDir.get(dir) ?? [];
      if (shaders.length === 0) continue;

      const checks = analyzeFileConstants(src, shaders);
      if (checks.length > 0) checkedFiles++;
      for (const item of checks) {
        const matchingShaders = shaders.filter(
          (s) => getReachableOverrides(s.code, item.entryPoint).entryExists,
        );
        if (matchingShaders.length === 0) continue;
        checkedStages++;

        const usedPerShader = matchingShaders.map(
          (s) => getReachableOverrides(s.code, item.entryPoint).reachable,
        );
        for (const keySet of item.keySets) {
          const bad = [...keySet].filter((k) => !usedPerShader.some((used) => used.has(k)));
          const unallowed = filterAllowed(rel, item.entryPoint, bad);
          if (unallowed.length > 0) {
            mismatches.push(
              `${rel} (${item.stageHint}:${item.entryPoint}) passes unreferenced override(s): ${unallowed.join(', ')}`,
            );
          }
        }
      }
    }

    expect(checkedFiles).toBeGreaterThanOrEqual(65);
    expect(checkedStages).toBeGreaterThanOrEqual(150);
    expect(mismatches).toEqual([]);
  }, 15_000);
});

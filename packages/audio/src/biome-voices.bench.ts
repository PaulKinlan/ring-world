// Complete 41-voice pure-JS/TS-first vs. WASM AudioWorklet DSP, cold-compile, linear-memory
// residency & amortization benchmark suite across `@arcward/audio` (#5639, Design 70).
//
// Covers every checked-in `.wasm` kernel under `packages/audio/src/**` (41 / 41 verified by
// filesystem discovery), including the 4 currently tree-shaken kernels (`worklet/wind`,
// `unified-worklet`, `rim-ascender`, `salar-saltflats`), the 4 per-voice kernels (`chimes`,
// `music`, `soundscape/reverb`, `stings`), and the repo's only disposable kernel (`footsteps`).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { AlpineGlacierEngine } from './alpine-glacier/engine.ts';
import type { AlpineGlacierSampleInput } from './alpine-glacier/types.ts';
import { setForceAlpineGlacierTsFallback } from './alpine-glacier/wasm/runtime.ts';
import { type AmbienceParams, emptyAmbienceParams } from './ambience/params.ts';
import { AmbienceVoice } from './ambience/voice.ts';
import { setForceAmbienceTsFallback } from './ambience/wasm/index.ts';
import { AuroraChoirEngine } from './aurora-choir/engine.ts';
import type { AuroraChoirSampleInput } from './aurora-choir/types.ts';
import { setAuroraChoirWasmEnabled } from './aurora-choir/wasm/index.ts';
import { BeaconChimesEngine } from './beacon-chimes/engine.ts';
import type { BeaconChimeParams } from './beacon-chimes/types.ts';
import { setForceBeaconChimesTsFallback } from './beacon-chimes/wasm/runtime.ts';
import { BiomeAmbienceEngine } from './biome-ambience/engine.ts';
import type { BiomeAmbienceSample } from './biome-ambience/types.ts';
import { setForceBiomeAmbienceTsFallback } from './biome-ambience/wasm/runtime.ts';
import { BuildersGateEngine } from './builders-gate/engine.ts';
import type { BuildersGateSampleInput } from './builders-gate/types.ts';
import { setForceBuildersGateTsFallback } from './builders-gate/wasm/index.ts';
import { type BuildingAudioParams, emptyBuildingAudioParams } from './building/types.ts';
import { BuildingVoice } from './building/voice.ts';
import { setForceBuildingTsFallback } from './building/wasm/index.ts';
import { CaveDripEngine } from './cave-drip/engine.ts';
import type { CaveDripSampleInput } from './cave-drip/types.ts';
import { setCaveDripWasmEnabled } from './cave-drip/wasm/index.ts';
import { type ChimeParams, emptyChimeParams } from './chimes/params.ts';
import { ChimeVoice } from './chimes/voice.ts';
import { setChimeWasmDisabledForTest } from './chimes/wasm/index.ts';
import { CoralLagoonEngine } from './coral-lagoon/engine.ts';
import type { CoralLagoonSampleInput } from './coral-lagoon/types.ts';
import { setCoralLagoonWasmEnabled } from './coral-lagoon/wasm/index.ts';
import type { CraftAudioParams } from './craft/types.ts';
import { CraftAudioVoice } from './craft/voice.ts';
import { setForceCraftTsFallback } from './craft/wasm/index.ts';
import { CylinderResonanceEngine } from './cylinder-resonance/engine.ts';
import type { CylinderResonanceSample } from './cylinder-resonance/types.ts';
import { setForceCylinderResonanceTsFallback } from './cylinder-resonance/wasm/runtime.ts';
import { DesertCanyonEngine } from './desert-canyon/engine.ts';
import type { DesertCanyonSampleInput } from './desert-canyon/types.ts';
import { setForceDesertCanyonTsFallback } from './desert-canyon/wasm/runtime.ts';
import { type EchoStonePlaybackParams, emptyEchoStoneParams } from './echo-stones/types.ts';
import { EchoStoneVoice } from './echo-stones/voice.ts';
import { setForceEchoStonesTsFallback } from './echo-stones/wasm/index.ts';
import { ExcavationBedEngine } from './excavation-bed/engine.ts';
import type { ExcavationBedSampleInput } from './excavation-bed/types.ts';
import { setExcavationBedWasmEnabled } from './excavation-bed/wasm/index.ts';
import { emptyFaunaAudioParams, type FaunaAudioParams } from './fauna/types.ts';
import { FaunaVoice } from './fauna/voice.ts';
import { setForceFaunaTsFallback } from './fauna/wasm/index.ts';
import { emptyFootstepParams, type FootstepParams } from './footsteps/types.ts';
import { FootstepVoice } from './footsteps/voice.ts';
import { setFootstepsWasmDisabledForTest } from './footsteps/wasm/index.ts';
import { HabitatAcousticsEngine } from './habitat-acoustics/engine.ts';
import { setHabitatAcousticsWasmDisabledForTest } from './habitat-acoustics/wasm/runtime.ts';
import { HydroSkimmerSynth } from './hydro-skimmer/synth.ts';
import type { HydroSkimmerSample } from './hydro-skimmer/types.ts';
import { setForceHydroSkimmerTsFallback } from './hydro-skimmer/wasm/index.ts';
import { TransitMaglevEngine } from './maglev-transit/engine.ts';
import type { TransitMaglevSampleInput } from './maglev-transit/types.ts';
import { setMaglevTransitWasmFallbackForTest } from './maglev-transit/wasm/index.ts';
import { musicProfileFromRing } from './music/types.ts';
import { AmbientMusicVoice } from './music/voice.ts';
import { setMusicWasmDisabledForTest } from './music/wasm/index.ts';
import { ObsidianSteppeEngine } from './obsidian-steppe/engine.ts';
import type { ObsidianSteppeSampleInput } from './obsidian-steppe/types.ts';
import { setObsidianSteppeWasmEnabled } from './obsidian-steppe/wasm/index.ts';
import { RedwoodCanopyEngine } from './redwood-canopy/engine.ts';
import type { RedwoodCanopySampleInput } from './redwood-canopy/types.ts';
import { setRedwoodCanopyWasmEnabled } from './redwood-canopy/wasm/index.ts';
import { RimAscenderSynth } from './rim-ascender/synth.ts';
import type { RimAscenderSample } from './rim-ascender/types.ts';
import { setForceRimAscenderTsFallback } from './rim-ascender/wasm/index.ts';
import { SalarSaltflatsEngine } from './salar-saltflats/engine.ts';
import type { SalarSaltflatsSampleInput } from './salar-saltflats/types.ts';
import { setSalarSaltflatsWasmEnabled } from './salar-saltflats/wasm/index.ts';
import { ShelterHearthEngine } from './shelter-hearth/engine.ts';
import type { ShelterHearthSampleInput } from './shelter-hearth/types.ts';
import { setShelterHearthWasmFallbackForTest } from './shelter-hearth/wasm/index.ts';
import { SoaringWindEngine } from './soaring-wind/engine.ts';
import type { SoaringWindSample } from './soaring-wind/types.ts';
import { setSoaringWindWasmFallbackForTest } from './soaring-wind/wasm/index.ts';
import { XorShift32 } from './soundscape/dsp.ts';
import { emptySoundscapeParams, type SoundscapeParams } from './soundscape/params.ts';
import { CaveReverb } from './soundscape/reverb.ts';
import { SoundscapeVoice } from './soundscape/voice.ts';
import { setForceSoundscapeVoiceTsFallback } from './soundscape/voice-wasm/index.ts';
import { setCaveReverbWasmDisabledForTest } from './soundscape/wasm/index.ts';
import type { StingParams } from './stings/types.ts';
import { StingVoice } from './stings/voice.ts';
import { setStingWasmDisabledForTest } from './stings/wasm/index.ts';
import { WeatherAudioEngine } from './storm-audio/engine.ts';
import type { WeatherAudioParams } from './storm-audio/types.ts';
import { setForceStormAudioTsFallback } from './storm-audio/wasm/runtime.ts';
import { emptySurvivalAudioParams, type SurvivalAudioParams } from './survival/types.ts';
import { SurvivalVoice } from './survival/voice.ts';
import { setForceSurvivalTsFallback } from './survival/wasm/index.ts';
import { SystemSpaceVoice } from './system-space/voice.ts';
import { setForceSystemSpaceTsFallback } from './system-space/wasm/index.ts';
import { TidalEstuaryEngine } from './tidal-estuary/engine.ts';
import type { TidalEstuarySampleInput } from './tidal-estuary/types.ts';
import { setTidalEstuaryWasmEnabled } from './tidal-estuary/wasm/index.ts';
import type { TransitAudioParams } from './transit/types.ts';
import { TransitVoice } from './transit/voice.ts';
import { setForceTransitVoiceTsFallback } from './transit/wasm/index.ts';
import { TraversalAudioEngine } from './traversal-audio/engine.ts';
import type { TraversalAudioParams } from './traversal-audio/types.ts';
import { setForceTraversalAudioTsFallback } from './traversal-audio/wasm/runtime.ts';
import { UnifiedMixerDSP } from './unified-worklet/voice.ts';
import { setUnifiedWorkletWasmFallbackForTest } from './unified-worklet/wasm/index.ts';
import { VolcanicGeothermalEngine } from './volcanic-geothermal/engine.ts';
import type { VolcanicGeothermalSample } from './volcanic-geothermal/types.ts';
import { setForceVolcanicGeothermalTsFallback } from './volcanic-geothermal/wasm/index.ts';
import { WaterAcousticsEngine } from './water-acoustics/engine.ts';
import type { WaterAcousticsSample } from './water-acoustics/types.ts';
import { setForceWaterAcousticsTsFallback } from './water-acoustics/wasm/index.ts';
import { emptyWeatherParams, type WeatherParams } from './weather/types.ts';
import { WeatherVoice } from './weather/voice.ts';
import { setWeatherWasmDisabled } from './weather/wasm/runtime.ts';
import { setWindWorkletWasmDisabledForTest } from './worklet/wasm/index.ts';
import { WindVoice } from './worklet/wind-voice.ts';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const SAMPLE_RATE = 48_000;
const QUANTUM_FRAMES = 128;
const QUANTUM_BUDGET_US = (QUANTUM_FRAMES / SAMPLE_RATE) * 1e6; // 2666.67 us
const QUANTA_PER_SECOND = SAMPLE_RATE / QUANTUM_FRAMES; // 375 quanta/s
const SUBNORMAL_THRESHOLD = 1e-30;
const PURE_TS_FAST_US = 20; // < 20 us/quantum (< 0.75% of 2.667 ms real-time budget)
const MAX_SYNC_WASM_BYTES = 4096;
const BENCH_OPTS = { time: 40, warmupTime: 15 } as const;

type ResidencyClass = 'per-voice' | 'singleton' | 'disposable' | 'tree-shaken';
type DecisionVerdict = 'WAT_KEEP' | 'WAT_CONSOLIDATE_SHARED_MODULE' | 'JS_WINS_REVERT';

interface VoiceRunner {
  readonly step: (outL: Float32Array, outR: Float32Array, iter: number) => void;
  readonly cleanup?: () => void;
}

interface VoiceBenchEntry {
  readonly id: string;
  readonly wasmRelPath: string;
  readonly residencyClass: ResidencyClass;
  readonly inCoreSuite: boolean;
  readonly setTsFallback: (forceTs: boolean) => void;
  readonly createRunner: (forceTs: boolean) => VoiceRunner;
}

interface WasmBinaryMeta {
  readonly rawBytes: number;
  readonly base64Bytes: number;
  readonly initialPages: number;
  readonly maxPages: number | null;
  readonly unboundedMemory: boolean;
  readonly usesMemoryGrow: boolean;
  readonly usesSimd: boolean;
  readonly eagerTopLevelDecode: boolean;
  readonly coldDecodeMs: number;
  readonly coldCompileMs: number;
  readonly coldInstantiateMs: number;
  readonly coldTotalMs: number;
}

interface VoiceDecisionRow {
  readonly id: string;
  readonly wasmRelPath: string;
  readonly residencyClass: ResidencyClass;
  readonly meta: WasmBinaryMeta;
  readonly tsUs: number;
  readonly wasmUs: number;
  readonly tsQ1Us: number;
  readonly tsQ3Us: number;
  readonly wasmQ1Us: number;
  readonly wasmQ3Us: number;
  readonly nonOverlappingIqr: boolean;
  readonly speedup: number;
  readonly tsQuantumPct: number;
  readonly wasmQuantumPct: number;
  readonly savedUsPerQuantum: number;
  readonly nAmortizeQuanta: number;
  readonly tauBreakEvenS: number;
  readonly pureTsUnder20Us: boolean;
  readonly compileSpikeRisk: boolean;
  readonly verdict: DecisionVerdict;
}

let checksumSink = 0;

// Pre-seeded deterministic stereo noise excitation for CaveReverb.
const REVERB_EXCITE_L = new Float32Array(QUANTUM_FRAMES);
const REVERB_EXCITE_R = new Float32Array(QUANTUM_FRAMES);
{
  const rng = new XorShift32(0x1357_9bdf);
  for (let i = 0; i < QUANTUM_FRAMES; i++) {
    REVERB_EXCITE_L[i] = rng.next() * 0.25;
    REVERB_EXCITE_R[i] = rng.next() * 0.25;
  }
}

// ---------------------------------------------------------------------------
// Pure-JS Base64 Decoder + WASM Section 5 (Memory) Binary Parser
// ---------------------------------------------------------------------------

const B64_LUT = new Int16Array(128).fill(-1);
{
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    B64_LUT[chars.charCodeAt(i)] = i;
  }
}

function decodeBase64PureJs(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = 0;
  let pad = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c === 61) pad++;
    else if (c < 128 && (B64_LUT[c] ?? -1) >= 0) cleanLen++;
  }
  const outLen = ((cleanLen + pad) >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let oi = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c >= 128) continue;
    const v = B64_LUT[c] ?? -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (oi < outLen) out[oi++] = (acc >>> bits) & 0xff;
    }
  }
  return out;
}

function readVarUint(
  bytes: Uint8Array,
  start: number,
  limit: number,
): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < limit && shift < 35) {
    const b = bytes[pos++] ?? 0;
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
  }
  throw new Error(`Truncated LEB128 varuint at offset ${start}`);
}

function parseWasmMemoryPages(bytes: Uint8Array): {
  readonly initialPages: number;
  readonly maxPages: number | null;
} {
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    throw new Error('Invalid WASM magic header');
  }
  let pos = 8;
  while (pos < bytes.byteLength) {
    const sectionId = bytes[pos++] ?? 0;
    const sizeInfo = readVarUint(bytes, pos, bytes.byteLength);
    const sectionStart = sizeInfo.next;
    const sectionEnd = sectionStart + sizeInfo.value;
    if (sectionId === 5) {
      const countInfo = readVarUint(bytes, sectionStart, sectionEnd);
      if (countInfo.value > 0) {
        const flags = bytes[countInfo.next] ?? 0;
        const initInfo = readVarUint(bytes, countInfo.next + 1, sectionEnd);
        if ((flags & 0x01) !== 0) {
          const maxInfo = readVarUint(bytes, initInfo.next, sectionEnd);
          return { initialPages: initInfo.value, maxPages: maxInfo.value };
        }
        return { initialPages: initInfo.value, maxPages: null };
      }
    }
    pos = sectionEnd;
  }
  return { initialPages: 0, maxPages: 0 };
}

function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (idx - lo);
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return quantile(s, 0.5);
}

function assertCleanStereoBuffer(
  left: Float32Array,
  right: Float32Array,
  frames: number,
  label: string,
): number {
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    const l = left[i] ?? Number.NaN;
    const r = right[i] ?? Number.NaN;
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      throw new Error(`${label}: non-finite sample at ${i} (L=${l}, R=${r})`);
    }
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if ((al > 0 && al < SUBNORMAL_THRESHOLD) || (ar > 0 && ar < SUBNORMAL_THRESHOLD)) {
      throw new Error(`${label}: denormal sample at ${i} (L=${l}, R=${r})`);
    }
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }
  return peak;
}

function discoverAllWasmFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...discoverAllWasmFiles(p));
    else if (entry.name.endsWith('.wasm')) {
      out.push(relative(SRC_DIR, p).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

async function inspectAndTimeWasmKernel(wasmRelPath: string): Promise<WasmBinaryMeta> {
  const wasmAbs = join(SRC_DIR, wasmRelPath);
  const watAbs = wasmAbs.replace(/\.wasm$/, '.wat');
  const kernelDir = dirname(wasmAbs);
  const bytesFile = join(kernelDir, 'bytes.ts');
  const loaderFile = statSync(join(kernelDir, 'index.ts'), { throwIfNoEntry: false })?.isFile()
    ? join(kernelDir, 'index.ts')
    : join(kernelDir, 'runtime.ts');

  const committed = new Uint8Array(readFileSync(wasmAbs));
  const watSource = readFileSync(watAbs, 'utf8');
  const loaderSource = readFileSync(loaderFile, 'utf8');
  const { initialPages, maxPages } = parseWasmMemoryPages(committed);

  const mod = (await import(pathToFileURL(bytesFile).href)) as Record<string, unknown>;
  const b64 = Object.values(mod).find((v): v is string => typeof v === 'string');
  if (!b64) throw new Error(`No base64 string export in ${bytesFile}`);

  // Detect eager top-level base64 decoding (outside function bodies, e.g. `const BYTES = decode...(...)`).
  const eagerTopLevelDecode =
    /^(?:const|let)\s+\w+\s*=\s*(?:decode\w*|base64ToBytes|atob)\s*\(/m.test(loaderSource);

  // Measure cold pure-JS base64 decode, sync WebAssembly.Module compile, and Instance init.
  const decodeSamples: number[] = [];
  const compileSamples: number[] = [];
  const instSamples: number[] = [];
  for (let rep = 0; rep < 5; rep++) {
    const t0 = performance.now();
    const decoded = decodeBase64PureJs(b64);
    const t1 = performance.now();
    const wasmMod = new WebAssembly.Module(decoded);
    const t2 = performance.now();
    const inst = new WebAssembly.Instance(wasmMod, {});
    const t3 = performance.now();
    decodeSamples.push(t1 - t0);
    compileSamples.push(t2 - t1);
    instSamples.push(t3 - t2);
    checksumSink += Object.keys(inst.exports).length;
  }

  const coldDecodeMs = median(decodeSamples);
  const coldCompileMs = median(compileSamples);
  const coldInstantiateMs = median(instSamples);

  return {
    rawBytes: committed.byteLength,
    base64Bytes: b64.length,
    initialPages,
    maxPages,
    unboundedMemory: maxPages === null,
    usesMemoryGrow: /\bmemory\.grow\b/.test(watSource),
    usesSimd: /\bv128\b/.test(watSource),
    eagerTopLevelDecode,
    coldDecodeMs,
    coldCompileMs,
    coldInstantiateMs,
    coldTotalMs: coldDecodeMs + coldCompileMs + coldInstantiateMs,
  };
}

// ---------------------------------------------------------------------------
// Complete 41-Voice Registry (100% of checked-in @arcward/audio .wasm kernels)
// ---------------------------------------------------------------------------

const ALL_41_VOICES: readonly VoiceBenchEntry[] = [
  {
    id: 'alpine-glacier',
    wasmRelPath: 'alpine-glacier/wasm/alpine-glacier-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceAlpineGlacierTsFallback(ts),
    createRunner: () => {
      const sample: AlpineGlacierSampleInput = {
        generatorId: 'glacial-icecap-v1',
        altitudeM: 22,
        groundH: 18,
        windSpeedMps: 19,
        iceCoverage: 0.95,
        calvingProximity: 0.9,
        daylight: 0.9,
        gain: 0.9,
        seed: 10_101,
      };
      const engine = new AlpineGlacierEngine(SAMPLE_RATE, sample);
      engine.triggerCalving(0.9, 0.2);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) engine.triggerCalving(0.85, -0.2);
          engine.renderBlock(l, r);
        },
      };
    },
  },
  {
    id: 'ambience',
    wasmRelPath: 'ambience/wasm/ambience-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setForceAmbienceTsFallback(ts),
    createRunner: () => {
      const params: AmbienceParams = {
        ...emptyAmbienceParams(),
        shelter: 0.25,
        waterProximity: 0.85,
        waterFlow: 0.72,
        waterPan: 0.35,
        airDensity: 1.0,
        airThicknessM: 10_000,
        windGain: 0.9,
        waterGain: 0.85,
      };
      const voice = new AmbienceVoice(SAMPLE_RATE, 0x1001, params, 260, 22);
      return { step: (l, r) => voice.render(l, r, l.length, 260, 22, params) };
    },
  },
  {
    id: 'aurora-choir',
    wasmRelPath: 'aurora-choir/wasm/aurora-choir-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setAuroraChoirWasmEnabled(!ts),
    createRunner: () => {
      const sample: AuroraChoirSampleInput = {
        mode: 'polar-curtain',
        auroraIntensity: 0.92,
        eclipseDepth: 0.55,
        nightFactor: 0.9,
        altitudeM: 2_400,
        airDensity: 1.0,
        gain: 0.9,
        seed: 10_202,
      };
      const engine = new AuroraChoirEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.process(l, r) };
    },
  },
  {
    id: 'beacon-chimes',
    wasmRelPath: 'beacon-chimes/wasm/beacon-chimes-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceBeaconChimesTsFallback(ts),
    createRunner: () => {
      const params: Partial<BeaconChimeParams> = {
        airDensity: 1,
        gain: 1,
        sources: [
          { id: 1, category: 'ruin', distanceM: 35, azimuthRad: -0.9, radialVelocityMps: -20 },
          { id: 2, category: 'portal', distanceM: 50, azimuthRad: 0.8, radialVelocityMps: 12 },
          { id: 3, category: 'cairn', distanceM: 25, azimuthRad: 0.1, radialVelocityMps: 0 },
        ],
      };
      const engine = new BeaconChimesEngine(SAMPLE_RATE, params);
      return { step: (l, r) => engine.processBlock(l, r) };
    },
  },
  {
    id: 'biome-ambience',
    wasmRelPath: 'biome-ambience/wasm/biome-ambience-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setForceBiomeAmbienceTsFallback(ts),
    createRunner: () => {
      const sample: Partial<BiomeAmbienceSample> = {
        seed: 0x4004,
        altitudeM: 18,
        groundH: 6,
        windSpeedMps: 16,
        forestDensity: 0.9,
        oceanFraction: 0.75,
        daylight: 0.22,
        airDensity: 1.0,
        ends: 'caps',
        radiusM: 3_200,
        inOptionBWindow: false,
        gain: 0.9,
      };
      const engine = new BiomeAmbienceEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.processBlock(l, r) };
    },
  },
  {
    id: 'builders-gate',
    wasmRelPath: 'builders-gate/wasm/builders-gate-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceBuildersGateTsFallback(ts),
    createRunner: () => {
      const sample: BuildersGateSampleInput = {
        phase: 'gate-transit',
        cabinPressurized: true,
        airDensity: 0.3,
        gateProximity: 0.95,
        gatePan: 0.4,
        railCharge: 0.85,
        speedFactor: 0.8,
        orbitalHush: 0.7,
        gain: 0.85,
      };
      const engine = new BuildersGateEngine(SAMPLE_RATE, sample);
      engine.triggerHarmonicSurge(0.85, 0.25);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) engine.triggerHarmonicSurge(0.8, -0.2);
          engine.renderBlock(l, r);
        },
      };
    },
  },
  {
    id: 'building',
    wasmRelPath: 'building/wasm/building-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceBuildingTsFallback(ts),
    createRunner: () => {
      const params: BuildingAudioParams = {
        ...emptyBuildingAudioParams(),
        windStrength: 0.8,
        shelterEnclosure: 0.65,
        beaconWarmth: 0.75,
        airDensity: 1.2,
      };
      const voice = new BuildingVoice(SAMPLE_RATE, 0x1007, params);
      voice.trigger('timber-beam', 'place', -0.2, 0.85);
      return {
        step: (l, r, iter) => {
          if ((iter & 15) === 0) voice.trigger('stone-wall', 'place', 0.2, 0.85);
          voice.render(l, r, l.length, params);
        },
      };
    },
  },
  {
    id: 'cave-drip',
    wasmRelPath: 'cave-drip/wasm/cave-drip-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setCaveDripWasmEnabled(!ts),
    createRunner: () => {
      const sample: CaveDripSampleInput = {
        theme: 'karst-cenote',
        enclosure: 0.92,
        wetness: 0.88,
        depthM: 120,
        undercroft: 0.5,
        airDensity: 1.0,
        gain: 0.9,
        seed: 10_303,
      };
      const engine = new CaveDripEngine(SAMPLE_RATE, sample);
      engine.triggerCaveDrip(0.85, 0.15, 1.0);
      engine.triggerRockfallRumble(0.75, -0.2);
      return {
        step: (l, r, iter) => {
          if ((iter & 15) === 0) engine.triggerCaveDrip(0.8, (iter & 16) === 0 ? -0.3 : 0.3, 1.05);
          engine.renderBlock(l, r);
        },
      };
    },
  },
  {
    id: 'chimes',
    wasmRelPath: 'chimes/wasm/chime-kernel.wasm',
    residencyClass: 'per-voice',
    inCoreSuite: true,
    setTsFallback: (ts) => setChimeWasmDisabledForTest(ts),
    createRunner: () => {
      const params: ChimeParams = {
        ...emptyChimeParams(),
        scaleId: 2,
        materialId: 0,
        gain: 1.0,
        pan: 0.2,
        windStrength: 0.92,
        gustStrength: 0.8,
        seed: 98_765,
      };
      const voice = new ChimeVoice(SAMPLE_RATE, params);
      return { step: (l, r) => voice.render(l, r, l.length, params) };
    },
  },
  {
    id: 'coral-lagoon',
    wasmRelPath: 'coral-lagoon/wasm/coral-lagoon-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setCoralLagoonWasmEnabled(!ts),
    createRunner: () => {
      const sample: CoralLagoonSampleInput = {
        mode: 'atoll-reef',
        lagoonPresence: 0.94,
        reefVitality: 0.92,
        windSpeedMps: 14,
        duskFactor: 0.78,
        airDensity: 1,
        gain: 0.8,
        seed: 0x33c0_a701,
      };
      const engine = new CoralLagoonEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.process(l, r) };
    },
  },
  {
    id: 'craft',
    wasmRelPath: 'craft/wasm/craft-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceCraftTsFallback(ts),
    createRunner: () => {
      const params: Partial<CraftAudioParams> = {
        tier: 'flycycle',
        mounted: true,
        speedMps: 72,
        altAglM: 1.4,
        energy: 0.65,
        boostActive: true,
        overWater: true,
        airDensity: 1,
        rollRad: 0.16,
        mono: false,
        gain: 1,
      };
      const voice = new CraftAudioVoice(SAMPLE_RATE, params);
      return { step: (l, r) => voice.render(l, r, l.length, params) };
    },
  },
  {
    id: 'cylinder-resonance',
    wasmRelPath: 'cylinder-resonance/wasm/cylinder-resonance-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceCylinderResonanceTsFallback(ts),
    createRunner: () => {
      const sample: Partial<CylinderResonanceSample> = {
        ends: 'caps',
        radiusM: 3_200,
        gravityG: 1,
        bands: 6,
        sNorm: 1.5 / 6,
        altitudeM: 2_600,
        airDensity: 1,
        gain: 1,
      };
      const engine = new CylinderResonanceEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.processBlock(l, r) };
    },
  },
  {
    id: 'desert-canyon',
    wasmRelPath: 'desert-canyon/wasm/desert-canyon-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceDesertCanyonTsFallback(ts),
    createRunner: () => {
      const sample: DesertCanyonSampleInput = {
        generatorId: 'desert-dunes-v1',
        altitudeM: 10,
        groundH: 6,
        windSpeedMps: 14,
        duneProximity: 0.85,
        slotEnclosure: 0.65,
        sunIntensity: 0.85,
        gain: 0.9,
        seed: 0x3344_5566,
      };
      const engine = new DesertCanyonEngine(SAMPLE_RATE, sample);
      engine.triggerCrackle(0.8, 0.2);
      return {
        step: (l, r, iter) => {
          if ((iter & 15) === 0) engine.triggerCrackle(0.75, -0.2);
          engine.renderBlock(l, r);
        },
      };
    },
  },
  {
    id: 'echo-stones',
    wasmRelPath: 'echo-stones/wasm/echo-stones-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setForceEchoStonesTsFallback(ts),
    createRunner: () => {
      const params: EchoStonePlaybackParams = {
        ...emptyEchoStoneParams(),
        active: true,
        timbre: 'crystal',
        cadence: 'wonder',
        seed: 0x7007,
        patina: 0.55,
        distanceM: 6,
        pan: -0.25,
        airDensity: 1,
        gain: 0.9,
      };
      const voice = new EchoStoneVoice(SAMPLE_RATE, params);
      voice.trigger('crystal', 'wonder', 0x7007, 0.55);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) voice.trigger('crystal', 'wonder', 0x7007 + iter, 0.55);
          voice.render(l, r, l.length, params);
        },
      };
    },
  },
  {
    id: 'excavation-bed',
    wasmRelPath: 'excavation-bed/wasm/excavation-bed-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setExcavationBedWasmEnabled(!ts),
    createRunner: () => {
      const sample: ExcavationBedSampleInput = {
        stratum: 'basalt',
        digIntensity: 0.88,
        depthM: 45,
        airDensity: 1.0,
        pan: 0.15,
        gain: 0.9,
        seed: 10_404,
      };
      const engine = new ExcavationBedEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.render(l, r) };
    },
  },
  {
    id: 'fauna',
    wasmRelPath: 'fauna/wasm/fauna-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setForceFaunaTsFallback(ts),
    createRunner: () => {
      const params: FaunaAudioParams = {
        ...emptyFaunaAudioParams(),
        faunaDensity: 0.9,
        ecologyHealth: 0.88,
        birdActivity: 0.85,
        insectActivity: 0.8,
        gliderActivity: 0.75,
        gliderPan: 0.3,
        herdProximity: 0.7,
        herdPan: -0.3,
        airDensity: 1.0,
        airThicknessM: 10_000,
      };
      const voice = new FaunaVoice(SAMPLE_RATE, 0xa00a, params);
      return { step: (l, r) => voice.render(l, r, l.length, params) };
    },
  },
  {
    id: 'footsteps',
    wasmRelPath: 'footsteps/wasm/footsteps-kernel.wasm',
    residencyClass: 'disposable',
    inCoreSuite: true,
    setTsFallback: (ts) => setFootstepsWasmDisabledForTest(ts),
    createRunner: () => {
      const params: FootstepParams = {
        ...emptyFootstepParams(),
        airDensity: 1.0,
        airThicknessM: 10_000,
        gain: 0.95,
      };
      const voice = new FootstepVoice(SAMPLE_RATE, 0x5005, params);
      voice.trigger('rock', 'step', 0.85, -0.2);
      voice.trigger('grass', 'land', 0.9, 0.2);
      return {
        step: (l, r, iter) => {
          if ((iter & 7) === 0) {
            voice.trigger((iter & 8) === 0 ? 'rock' : 'water', 'step', 0.85, -0.25);
            voice.trigger('grass', 'land', 0.8, 0.25);
          }
          voice.render(l, r, l.length, params);
        },
        cleanup: () => voice.reset(),
      };
    },
  },
  {
    id: 'habitat-acoustics',
    wasmRelPath: 'habitat-acoustics/wasm/habitat-acoustics-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setHabitatAcousticsWasmDisabledForTest(ts),
    createRunner: () => {
      const engine = new HabitatAcousticsEngine({
        sampleRate: SAMPLE_RATE,
        ring: { seed: 0x5151, ends: 'caps', radiusM: 3_200 },
        initialParams: {
          gain: 0.9,
          biome: 'forest',
          forestCanopy: 0.9,
          meadowOpenness: 0.45,
          coastProximity: 0.55,
          aglM: 900,
          daylight: 0.25,
          airDensity: 1.0,
        },
      });
      return { step: (l, r) => engine.processBlock(l, r, l.length) };
    },
  },
  {
    id: 'hydro-skimmer',
    wasmRelPath: 'hydro-skimmer/wasm/hydro-skimmer-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceHydroSkimmerTsFallback(ts),
    createRunner: () => {
      const sample: Partial<HydroSkimmerSample> = {
        speedMps: 18,
        waterContact: 1,
        cascadeProximity: 0.65,
        seed: 101,
      };
      const synth = new HydroSkimmerSynth(SAMPLE_RATE, sample);
      return { step: (l, r) => synth.processBlock(l, r) };
    },
  },
  {
    id: 'maglev-transit',
    wasmRelPath: 'maglev-transit/wasm/maglev-transit-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setMaglevTransitWasmFallbackForTest(ts),
    createRunner: (forceTs) => {
      const sample: TransitMaglevSampleInput = {
        lineMode: 'under-floor-tube',
        speedMps: 140,
        braking: 0.45,
        bulkheadSpacingM: 28,
        cabinPressurized: true,
        airDensity: 1.0,
        gain: 0.9,
        seed: 10_505,
      };
      const engine = new TransitMaglevEngine(SAMPLE_RATE, sample, { forceTs });
      engine.triggerStationDetent(0.8, 0.15);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) engine.triggerStationDetent(0.75, -0.15);
          engine.renderBlock(l, r);
        },
      };
    },
  },
  {
    id: 'music',
    wasmRelPath: 'music/wasm/music-kernel.wasm',
    residencyClass: 'per-voice',
    inCoreSuite: true,
    setTsFallback: (ts) => setMusicWasmDisabledForTest(ts),
    createRunner: () => {
      const profile = musicProfileFromRing({ seed: 0x2002, starClass: 'G', ringClass: 'standard' });
      const voice = new AmbientMusicVoice(SAMPLE_RATE, profile);
      voice.setParams({
        gain: 0.9,
        daylight: 0.8,
        eclipse: 0.1,
        enclosure: 0.2,
        windIntensity: 0.15,
        duck: 0,
        mono: false,
      });
      voice.triggerBloom('horizon', { intensity: 0.95 });
      return {
        step: (l, r, iter) => {
          if ((iter & 63) === 0) voice.triggerBloom('horizon', { intensity: 0.95 });
          voice.render(l, r);
        },
      };
    },
  },
  {
    id: 'obsidian-steppe',
    wasmRelPath: 'obsidian-steppe/wasm/obsidian-steppe-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setObsidianSteppeWasmEnabled(!ts),
    createRunner: () => {
      const sample: ObsidianSteppeSampleInput = {
        mode: 'obsidian-plain',
        steppePresence: 1.0,
        windSpeedMps: 26,
        mineralDryness: 1.0,
        thermalShift: 1.0,
        monoAudio: false,
        seed: 9091,
      };
      const engine = new ObsidianSteppeEngine(SAMPLE_RATE, sample);
      engine.triggerShardClink(0.8, 0.2, 1.0);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) engine.triggerColumnResonance(0.75, -0.2, 1.0);
          engine.process(l, r);
        },
      };
    },
  },
  {
    id: 'redwood-canopy',
    wasmRelPath: 'redwood-canopy/wasm/redwood-canopy-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setRedwoodCanopyWasmEnabled(!ts),
    createRunner: () => {
      const sample: RedwoodCanopySampleInput = {
        mode: 'redwood-grove',
        canopyDensity: 0.92,
        mistMoisture: 0.85,
        windSpeedMps: 18,
        duskFactor: 0.65,
        airDensity: 1.0,
        gain: 0.9,
        seed: 10_606,
      };
      const engine = new RedwoodCanopyEngine(SAMPLE_RATE, sample);
      engine.triggerNeedleDrip(0.8, 0.2, 1.0);
      engine.triggerCanopyCall(0.75, -0.25, 1.0);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) engine.triggerNeedleDrip(0.75, 0.15, 1.05);
          engine.process(l, r);
        },
      };
    },
  },
  {
    id: 'rim-ascender',
    wasmRelPath: 'rim-ascender/wasm/rim-ascender-kernel.wasm',
    residencyClass: 'tree-shaken',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceRimAscenderTsFallback(ts),
    createRunner: () => {
      const sample: Partial<RimAscenderSample> = {
        speedMps: 220,
        airDensity: 0.4,
        railEngagement: 1,
        seed: 101,
      };
      const synth = new RimAscenderSynth(SAMPLE_RATE, sample);
      return { step: (l, r) => synth.processBlock(l, r) };
    },
  },
  {
    id: 'salar-saltflats',
    wasmRelPath: 'salar-saltflats/wasm/salar-saltflats-kernel.wasm',
    residencyClass: 'tree-shaken',
    inCoreSuite: false,
    setTsFallback: (ts) => setSalarSaltflatsWasmEnabled(!ts),
    createRunner: () => {
      const sample: SalarSaltflatsSampleInput = {
        mode: 'mirror-basin',
        salarPresence: 0.95,
        solarHeat: 0.88,
        windSpeedMps: 16,
        brineFilm: 0.75,
        airDensity: 1.0,
        gain: 0.9,
        seed: 10_707,
      };
      const engine = new SalarSaltflatsEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.process(l, r) };
    },
  },
  {
    id: 'shelter-hearth',
    wasmRelPath: 'shelter-hearth/wasm/shelter-hearth-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setShelterHearthWasmFallbackForTest(ts),
    createRunner: (forceTs) => {
      const sample: ShelterHearthSampleInput = {
        enclosure: 0.9,
        hearthLit: true,
        hearthWarmth: 0.88,
        exteriorWindMps: 18,
        exteriorRain: 0.75,
        material: 'timber',
        gain: 0.9,
        seed: 10_808,
      };
      const engine = new ShelterHearthEngine(SAMPLE_RATE, sample, { forceTs });
      engine.triggerEmberPop(0.8, 0.2);
      return {
        step: (l, r, iter) => {
          if ((iter & 15) === 0) engine.triggerEmberPop(0.75, -0.2);
          engine.renderBlock(l, r);
        },
      };
    },
  },
  {
    id: 'soaring-wind',
    wasmRelPath: 'soaring-wind/wasm/soaring-wind-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setSoaringWindWasmFallbackForTest(ts),
    createRunner: (forceTs) => {
      const sample: Partial<SoaringWindSample> = {
        airspeedMps: 145,
        altitudeM: 1_800,
        airDensity: 1.0,
        thermalLift: 0.85,
        cloudMoisture: 0.65,
        bankRad: 0.45,
        gain: 0.9,
      };
      const engine = new SoaringWindEngine(SAMPLE_RATE, sample, { forceTs });
      return { step: (l, r) => engine.render(l, r) };
    },
  },
  {
    id: 'soundscape/voice',
    wasmRelPath: 'soundscape/voice-wasm/soundscape-voice-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => {
      // Hold Ambience + CaveReverb in pure TS so we isolate soundscape-voice-kernel's own delta.
      setForceSoundscapeVoiceTsFallback(ts);
      setForceAmbienceTsFallback(true);
      setCaveReverbWasmDisabledForTest(true);
    },
    createRunner: () => {
      const params: SoundscapeParams = {
        ...emptySoundscapeParams(),
        shelter: 0.3,
        waterProximity: 0.75,
        waterFlow: 0.65,
        airDensity: 1.0,
        airThicknessM: 10_000,
        rimProximity: 0.72,
        rimPan: 0.35,
        highAltitude: 0.45,
        enclosure: 0.65,
        caveDepth: 0.7,
        dripActivity: 0.7,
        foliageRustle: 0.8,
        biomeChorus: 0.7,
        waterfallProximity: 0.65,
        craftAirspeed: 0.55,
      };
      const voice = new SoundscapeVoice(SAMPLE_RATE, 0x3003, params, 320, 34);
      return {
        step: (l, r) => voice.render(l, r, l.length, 320, 34, params),
        cleanup: () => {
          setForceAmbienceTsFallback(false);
          setCaveReverbWasmDisabledForTest(false);
        },
      };
    },
  },
  {
    id: 'soundscape/reverb',
    wasmRelPath: 'soundscape/wasm/reverb-kernel.wasm',
    residencyClass: 'per-voice',
    inCoreSuite: true,
    setTsFallback: (ts) => setCaveReverbWasmDisabledForTest(ts),
    createRunner: () => {
      const reverb = new CaveReverb(SAMPLE_RATE);
      return {
        step: (l, r) => {
          l.set(REVERB_EXCITE_L);
          r.set(REVERB_EXCITE_R);
          reverb.processBlock(l, r, l.length, 0.72, 0.8, false, 0.35, 0.25);
        },
      };
    },
  },
  {
    id: 'stings',
    wasmRelPath: 'stings/wasm/sting-kernel.wasm',
    residencyClass: 'per-voice',
    inCoreSuite: true,
    setTsFallback: (ts) => setStingWasmDisabledForTest(ts),
    createRunner: () => {
      const params: Partial<StingParams> = { musicGain: 1.0, uiGain: 1.0, mono: false };
      const voice = new StingVoice(SAMPLE_RATE, 0x6006);
      voice.trigger('discovery', { intensity: 0.9, pan: 0.15 });
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) voice.trigger('discovery', { intensity: 0.9, pan: 0.15 });
          voice.render(l, r, l.length, params);
        },
      };
    },
  },
  {
    id: 'storm-audio',
    wasmRelPath: 'storm-audio/wasm/storm-audio-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceStormAudioTsFallback(ts),
    createRunner: () => {
      const params: Partial<WeatherAudioParams> = {
        precipitation: 'rain',
        intensity: 1,
        windSpeedMps: 28,
        airDensity: 1,
      };
      const engine = new WeatherAudioEngine(SAMPLE_RATE, params);
      return { step: (l, r) => engine.processBlock(l, r) };
    },
  },
  {
    id: 'survival',
    wasmRelPath: 'survival/wasm/survival-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceSurvivalTsFallback(ts),
    createRunner: () => {
      const params: SurvivalAudioParams = {
        ...emptySurvivalAudioParams(),
        airDensity: 1.4,
        pressurized: true,
        shelterEnclosure: 0.7,
        warmth: 0.2,
        exertion: 0.8,
        oxygen: 0.25,
      };
      const voice = new SurvivalVoice(SAMPLE_RATE, 0x1011, params);
      voice.trigger('visor-seal', 0, 0.85, false);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0) voice.trigger('pressurize', 0.1, 0.8, false);
          voice.render(l, r, l.length, params);
        },
      };
    },
  },
  {
    id: 'system-space',
    wasmRelPath: 'system-space/wasm/system-space-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceSystemSpaceTsFallback(ts),
    createRunner: () => {
      const voice = new SystemSpaceVoice(SAMPLE_RATE, 0x1012, {
        active: true,
        phase: 'launching',
        phaseProgress: 0.55,
        cabinPressurized: true,
        cabinLevel: 0.85,
        launchDrive: 0.9,
      });
      return { step: (l, r) => voice.render(l, r, l.length) };
    },
  },
  {
    id: 'tidal-estuary',
    wasmRelPath: 'tidal-estuary/wasm/tidal-estuary-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setTidalEstuaryWasmEnabled(!ts),
    createRunner: () => {
      const sample: TidalEstuarySampleInput = {
        mode: 'mangrove-delta',
        wetlandPresence: 0.9,
        tideSurge: 0.75,
        windSpeedMps: 11,
        duskFactor: 0.7,
        seed: 101,
      };
      const engine = new TidalEstuaryEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.process(l, r) };
    },
  },
  {
    id: 'transit',
    wasmRelPath: 'transit/wasm/transit-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceTransitVoiceTsFallback(ts),
    createRunner: () => {
      const params: TransitAudioParams = {
        active: true,
        riding: true,
        speedNormalized: 0.85,
        viaductExposure: 0.75,
        tunnelMix: 0.65,
        rimExpress: 0.8,
        directionPan: 0.25,
        airDensity: 1.0,
        mono: false,
      };
      const voice = new TransitVoice(SAMPLE_RATE, 0x1013, params);
      voice.trigger('departure-chime', 0.1, 0.85, 'rim-wall-terminal', false);
      return {
        step: (l, r, iter) => {
          if ((iter & 31) === 0)
            voice.trigger('tunnel-entry', -0.1, 0.8, 'undercroft-vault', false);
          voice.render(l, r, l.length, params);
        },
      };
    },
  },
  {
    id: 'traversal-audio',
    wasmRelPath: 'traversal-audio/wasm/traversal-audio-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceTraversalAudioTsFallback(ts),
    createRunner: () => {
      const params: Partial<TraversalAudioParams> = {
        airDensity: 1,
        mode: 'glider',
        grounded: false,
        speedMps: 45,
        verticalSpeedMps: -22,
        bankRad: 0.65,
        surface: 'metal',
      };
      const engine = new TraversalAudioEngine(SAMPLE_RATE, params);
      engine.trigger({ kind: 'land', intensity: 0.85, surface: 'metal', pan: 0.2 });
      return {
        step: (l, r, iter) => {
          if ((iter & 15) === 0) {
            engine.trigger({ kind: 'step', intensity: 0.75, surface: 'rock', pan: -0.2 });
          }
          engine.processBlock(l, r);
        },
      };
    },
  },
  {
    id: 'unified-worklet',
    wasmRelPath: 'unified-worklet/wasm/unified-worklet-kernel.wasm',
    residencyClass: 'tree-shaken',
    inCoreSuite: true,
    setTsFallback: (ts) => setUnifiedWorkletWasmFallbackForTest(ts),
    createRunner: (forceTs) => {
      const mixer = new UnifiedMixerDSP({
        sampleRate: SAMPLE_RATE,
        seed: 0xb00b,
        tier: 'high',
        forceTs,
        initialParams: {
          masterGain: 0.9,
          windStrength: 0.75,
          windGain: 0.8,
          ambientGain: 0.65,
          waterProximity: 0.8,
          waterFlow: 0.6,
          waterGain: 0.8,
          airDensity: 1.0,
          airThicknessM: 10_000,
        },
      });
      mixer.triggerVoice({ kind: 'chime', gain: 0.7, pan: -0.2, freqHz: 440, priority: 0.8 });
      return {
        step: (l, r, iter) => {
          if ((iter & 15) === 0) {
            mixer.triggerVoice({ kind: 'chime', gain: 0.7, pan: 0.2, freqHz: 520, priority: 0.8 });
          }
          mixer.processBlock(l, r, l.length);
        },
      };
    },
  },
  {
    id: 'volcanic-geothermal',
    wasmRelPath: 'volcanic-geothermal/wasm/volcanic-geothermal-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: false,
    setTsFallback: (ts) => setForceVolcanicGeothermalTsFallback(ts),
    createRunner: () => {
      const sample: Partial<VolcanicGeothermalSample> = {
        generatorId: 'volcanic-caldera-v1',
        ventProximity: 0.9,
        springProximity: 0.9,
        calderaActivity: 0.85,
        altitudeM: 25,
        airDensity: 1,
        gain: 1,
        seed: 1337,
      };
      const engine = new VolcanicGeothermalEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.renderBlock(l, r) };
    },
  },
  {
    id: 'water-acoustics',
    wasmRelPath: 'water-acoustics/wasm/water-acoustics-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setForceWaterAcousticsTsFallback(ts),
    createRunner: () => {
      const sample: Partial<WaterAcousticsSample> = {
        altitudeM: -12,
        oceanFraction: 0.9,
        waveEnergy: 0.78,
        airDensity: 1.0,
        gain: 0.9,
        seed: 0x9009,
      };
      const engine = new WaterAcousticsEngine(SAMPLE_RATE, sample);
      return { step: (l, r) => engine.processBlock(l, r) };
    },
  },
  {
    id: 'weather',
    wasmRelPath: 'weather/wasm/weather-kernel.wasm',
    residencyClass: 'singleton',
    inCoreSuite: true,
    setTsFallback: (ts) => setWeatherWasmDisabled(ts),
    createRunner: () => {
      const params: WeatherParams = {
        ...emptyWeatherParams(),
        rainIntensity: 0.92,
        shelter: 0.18,
        airDensity: 1.0,
        airThicknessM: 10_000,
        rainGain: 0.9,
        thunderGain: 0.9,
      };
      const voice = new WeatherVoice(SAMPLE_RATE, 0x8008, params);
      voice.scheduleStrike(0, 0.3, 0.9);
      return {
        step: (l, r, iter) => {
          if ((iter & 63) === 0) voice.scheduleStrike(0, 0.3, 0.9);
          voice.render(l, r, l.length, params);
        },
      };
    },
  },
  {
    id: 'worklet/wind',
    wasmRelPath: 'worklet/wasm/wind-kernel.wasm',
    residencyClass: 'tree-shaken',
    inCoreSuite: false,
    setTsFallback: (ts) => setWindWorkletWasmDisabledForTest(ts),
    createRunner: () => {
      const voice = new WindVoice(SAMPLE_RATE, 0.78, 0x9e37_79b9);
      return { step: (l, r) => voice.render(l, r, l.length, 0.82) };
    },
  },
];

// ---------------------------------------------------------------------------
// Design 70 Objective Verdict Classifier
// ---------------------------------------------------------------------------

function classifyVoiceVerdict(params: {
  readonly tsUs: number;
  readonly wasmUs: number;
  readonly speedup: number;
  readonly savedUsPerQuantum: number;
  readonly tauBreakEvenS: number;
  readonly nonOverlappingIqr: boolean;
  readonly residencyClass: ResidencyClass;
}): DecisionVerdict {
  const { tsUs, speedup, savedUsPerQuantum, tauBreakEvenS, nonOverlappingIqr, residencyClass } =
    params;

  // Negative ROI, regression, or break-even beyond 30 s session budget -> JS_WINS_REVERT.
  if (savedUsPerQuantum <= 0 || speedup < 1.35 || tauBreakEvenS > 30) {
    return 'JS_WINS_REVERT';
  }

  // Already trivial in pure JS/TS (< 20 us = < 0.75% of 2.667 ms quantum):
  // unless WASM delivers a strong >= 2.0x non-overlapping speedup (still better consolidated
  // onto a shared linear memory if singleton), pure JS/TS wins cleanly.
  if (tsUs < PURE_TS_FAST_US) {
    if (residencyClass === 'tree-shaken' || speedup < 2.0 || !nonOverlappingIqr) {
      return 'JS_WINS_REVERT';
    }
    return 'WAT_CONSOLIDATE_SHARED_MODULE';
  }

  // Meaningful DSP load (>= 20 us/quantum) with clear paired speedup (>= 2.0x & non-overlapping IQR).
  if (speedup >= 2.0 && nonOverlappingIqr) {
    return 'WAT_KEEP';
  }

  // Modest speedup (1.35x..2.0x) on >= 20 us/quantum voice -> consolidate or optimize TS first.
  return 'WAT_CONSOLIDATE_SHARED_MODULE';
}

// ---------------------------------------------------------------------------
// Test 1: Complete 41-Voice Pure-JS/TS vs. WASM Lifecycle & Residency Sweep
// ---------------------------------------------------------------------------

test('41-voice complete AudioWorklet DSP, cold-compile, residency & amortization sweep', async () => {
  // 1. Verify 100% coverage against every checked-in `.wasm` file under `packages/audio/src/`.
  const discovered = discoverAllWasmFiles(SRC_DIR);
  const registered = ALL_41_VOICES.map((v) => v.wasmRelPath).sort();
  expect(discovered).toHaveLength(41);
  expect(registered).toEqual(discovered);

  // Warm V8 WASM compiler engine once with a minimal 8-byte empty module (Design 70 §4).
  const emptyWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  new WebAssembly.Instance(new WebAssembly.Module(emptyWasm), {});

  const outL = new Float32Array(QUANTUM_FRAMES);
  const outR = new Float32Array(QUANTUM_FRAMES);
  const BATCH_QUANTA = 64;
  const ABBA_PAIRS = 8; // 8 interleaved pairs (ABBAABBA) = 512 quanta per mode
  const WARMUP_QUANTA = 256;

  const rows: VoiceDecisionRow[] = [];

  for (const entry of ALL_41_VOICES) {
    const meta = await inspectAndTimeWasmKernel(entry.wasmRelPath);
    expect(meta.rawBytes, `${entry.id} exceeds 4096 B sync cap`).toBeLessThanOrEqual(
      MAX_SYNC_WASM_BYTES,
    );

    let tsRunner: VoiceRunner | null = null;
    let wasmRunner: VoiceRunner | null = null;

    try {
      // Construct & validate Pure-TS FIRST.
      entry.setTsFallback(true);
      tsRunner = entry.createRunner(true);
      let tsPeak = 0;
      for (let w = 0; w < 8; w++) {
        tsRunner.step(outL, outR, w);
        const p = assertCleanStereoBuffer(outL, outR, QUANTUM_FRAMES, `${entry.id}[ts]`);
        if (p > tsPeak) tsPeak = p;
      }

      // Construct & validate WASM.
      entry.setTsFallback(false);
      wasmRunner = entry.createRunner(false);
      let wasmPeak = 0;
      for (let w = 0; w < 8; w++) {
        wasmRunner.step(outL, outR, w);
        const p = assertCleanStereoBuffer(outL, outR, QUANTUM_FRAMES, `${entry.id}[wasm]`);
        if (p > wasmPeak) wasmPeak = p;
      }

      expect(tsPeak, `${entry.id} pure-ts produced silence`).toBeGreaterThan(0);
      expect(wasmPeak, `${entry.id} wasm produced silence`).toBeGreaterThan(0);

      // Warmup both paths thoroughly so V8 TurboFan & Liftoff/TurboFan WASM settle before paired timing.
      entry.setTsFallback(true);
      for (let w = 8; w < 8 + WARMUP_QUANTA; w++) tsRunner.step(outL, outR, w);
      entry.setTsFallback(false);
      for (let w = 8; w < 8 + WARMUP_QUANTA; w++) wasmRunner.step(outL, outR, w);

      // Interleaved ABBAABBA paired timing (8 pairs x 64 quanta).
      const tsSamplesUs: number[] = [];
      const wasmSamplesUs: number[] = [];
      let tsIter = 8 + WARMUP_QUANTA;
      let wasmIter = 8 + WARMUP_QUANTA;

      const runTsBatch = (): number => {
        entry.setTsFallback(true);
        const t0 = performance.now();
        for (let b = 0; b < BATCH_QUANTA; b++) {
          tsRunner?.step(outL, outR, tsIter++);
          checksumSink += (outL[0] ?? 0) + (outR[QUANTUM_FRAMES - 1] ?? 0);
        }
        return ((performance.now() - t0) * 1000) / BATCH_QUANTA;
      };

      const runWasmBatch = (): number => {
        entry.setTsFallback(false);
        const t0 = performance.now();
        for (let b = 0; b < BATCH_QUANTA; b++) {
          wasmRunner?.step(outL, outR, wasmIter++);
          checksumSink += (outL[0] ?? 0) + (outR[QUANTUM_FRAMES - 1] ?? 0);
        }
        return ((performance.now() - t0) * 1000) / BATCH_QUANTA;
      };

      for (let p = 0; p < ABBA_PAIRS; p++) {
        if ((p & 1) === 0) {
          tsSamplesUs.push(runTsBatch());
          wasmSamplesUs.push(runWasmBatch());
        } else {
          wasmSamplesUs.push(runWasmBatch());
          tsSamplesUs.push(runTsBatch());
        }
      }

      const tsSorted = [...tsSamplesUs].sort((a, b) => a - b);
      const wasmSorted = [...wasmSamplesUs].sort((a, b) => a - b);
      const tsUs = quantile(tsSorted, 0.5);
      const wasmUs = quantile(wasmSorted, 0.5);
      const tsQ1Us = quantile(tsSorted, 0.25);
      const tsQ3Us = quantile(tsSorted, 0.75);
      const wasmQ1Us = quantile(wasmSorted, 0.25);
      const wasmQ3Us = quantile(wasmSorted, 0.75);
      const nonOverlappingIqr = wasmQ3Us < tsQ1Us;
      const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
      const savedUsPerQuantum = tsUs - wasmUs;
      const nAmortizeQuanta =
        savedUsPerQuantum > 0
          ? Math.ceil((meta.coldTotalMs * 1000) / savedUsPerQuantum)
          : Number.POSITIVE_INFINITY;
      const tauBreakEvenS = Number.isFinite(nAmortizeQuanta)
        ? nAmortizeQuanta / QUANTA_PER_SECOND
        : Number.POSITIVE_INFINITY;
      const pureTsUnder20Us = tsUs < PURE_TS_FAST_US;
      const compileSpikeRisk = meta.coldTotalMs >= 0.25 || meta.eagerTopLevelDecode;

      const verdict = classifyVoiceVerdict({
        tsUs,
        wasmUs,
        speedup,
        savedUsPerQuantum,
        tauBreakEvenS,
        nonOverlappingIqr,
        residencyClass: entry.residencyClass,
      });

      rows.push({
        id: entry.id,
        wasmRelPath: entry.wasmRelPath,
        residencyClass: entry.residencyClass,
        meta,
        tsUs,
        wasmUs,
        tsQ1Us,
        tsQ3Us,
        wasmQ1Us,
        wasmQ3Us,
        nonOverlappingIqr,
        speedup,
        tsQuantumPct: (tsUs / QUANTUM_BUDGET_US) * 100,
        wasmQuantumPct: (wasmUs / QUANTUM_BUDGET_US) * 100,
        savedUsPerQuantum,
        nAmortizeQuanta,
        tauBreakEvenS,
        pureTsUnder20Us,
        compileSpikeRisk,
        verdict,
      });
    } finally {
      tsRunner?.cleanup?.();
      wasmRunner?.cleanup?.();
      entry.setTsFallback(false);
    }
  }

  // Emit complete 41-voice pure-JS/TS vs. WASM decision table.
  console.log(
    '\n=== @arcward/audio 41-Voice Pure-JS/TS vs. WASM Decision Table (128f @ 48 kHz = 2666.7 us) ===',
  );
  console.log(
    '| # | Voice | Pure TS (us) | TS % | WASM (us) | WASM % | Speedup | Cold (ms) | Pages (init/max) | N_amort (q / s) | Residency | <20us TS | Verdict |',
  );
  console.log('|---:|---|---:|---:|---:|---:|---:|---:|---|---:|---|:---:|---|');
  rows.forEach((row, idx) => {
    const pagesStr = `${row.meta.initialPages}/${row.meta.maxPages ?? 'unb'}`;
    const amortStr = Number.isFinite(row.nAmortizeQuanta)
      ? `${row.nAmortizeQuanta} / ${row.tauBreakEvenS.toFixed(2)}s`
      : 'INF / INF';
    console.log(
      `| ${idx + 1} | ${row.id} | ${row.tsUs.toFixed(2)} | ${row.tsQuantumPct.toFixed(2)}% | ${row.wasmUs.toFixed(2)} | ${row.wasmQuantumPct.toFixed(2)}% | ${row.speedup.toFixed(2)}x | ${row.meta.coldTotalMs.toFixed(3)} | ${pagesStr} | ${amortStr} | ${row.residencyClass} | ${row.pureTsUnder20Us ? 'YES' : 'no'} | ${row.verdict} |`,
    );
  });

  const totalTsUs = rows.reduce((acc, r) => acc + r.tsUs, 0);
  const totalWasmUs = rows.reduce((acc, r) => acc + r.wasmUs, 0);
  const totalColdMs = rows.reduce((acc, r) => acc + r.meta.coldTotalMs, 0);
  const totalPages = rows.reduce((acc, r) => acc + r.meta.initialPages, 0);
  const unboundedCount = rows.filter((r) => r.meta.unboundedMemory).length;
  const under20Count = rows.filter((r) => r.pureTsUnder20Us).length;
  const keepCount = rows.filter((r) => r.verdict === 'WAT_KEEP').length;
  const consolidateCount = rows.filter((r) => r.verdict === 'WAT_CONSOLIDATE_SHARED_MODULE').length;
  const revertCount = rows.filter((r) => r.verdict === 'JS_WINS_REVERT').length;
  const eagerCount = rows.filter((r) => r.meta.eagerTopLevelDecode).length;

  console.log(
    `\nSummary (41 voices): pureTS_sum=${totalTsUs.toFixed(1)} us (${((totalTsUs / QUANTUM_BUDGET_US) * 100).toFixed(1)}% of 1 quantum), wasm_sum=${totalWasmUs.toFixed(1)} us (${((totalWasmUs / QUANTUM_BUDGET_US) * 100).toFixed(1)}%), cold_sum=${totalColdMs.toFixed(2)} ms, pages=${totalPages} (${((totalPages * 64) / 1024).toFixed(2)} MiB), unbounded=${unboundedCount}, pureTS<20us=${under20Count}, eagerDecode=${eagerCount}`,
  );
  console.log(
    `Verdicts: WAT_KEEP=${keepCount}, WAT_CONSOLIDATE_SHARED_MODULE=${consolidateCount}, JS_WINS_REVERT=${revertCount}\n`,
  );

  expect(rows).toHaveLength(41);
  expect(Number.isFinite(checksumSink)).toBe(true);
});

// ---------------------------------------------------------------------------
// Test 2: Vitest `bench.compare` Sweep Across the 27 Remaining Biome/Feature Voices
// (Combined with the 14 voices in `dsp-core.bench.ts` = 41 / 41 voices)
// ---------------------------------------------------------------------------

const BIOME_AND_FEATURE_VOICES = ALL_41_VOICES.filter((v) => !v.inCoreSuite);

for (const entry of BIOME_AND_FEATURE_VOICES) {
  test(`biome-voice [128f @ 48kHz]: ${entry.id} (${entry.residencyClass})`, async ({ bench }) => {
    const outL = new Float32Array(QUANTUM_FRAMES);
    const outR = new Float32Array(QUANTUM_FRAMES);
    let tsRunner: VoiceRunner | null = null;
    let wasmRunner: VoiceRunner | null = null;

    try {
      entry.setTsFallback(true);
      tsRunner = entry.createRunner(true);
      tsRunner.step(outL, outR, 0);
      assertCleanStereoBuffer(outL, outR, QUANTUM_FRAMES, `${entry.id}[ts-pre]`);

      entry.setTsFallback(false);
      wasmRunner = entry.createRunner(false);
      wasmRunner.step(outL, outR, 0);
      assertCleanStereoBuffer(outL, outR, QUANTUM_FRAMES, `${entry.id}[wasm-pre]`);

      let tsIter = 1;
      let wasmIter = 1;
      const r = await bench.compare(
        bench('pure-ts', () => {
          entry.setTsFallback(true);
          tsRunner?.step(outL, outR, tsIter++);
          checksumSink += (outL[0] ?? 0) + (outR[QUANTUM_FRAMES - 1] ?? 0);
        }),
        bench('wasm', () => {
          entry.setTsFallback(false);
          wasmRunner?.step(outL, outR, wasmIter++);
          checksumSink += (outL[0] ?? 0) + (outR[QUANTUM_FRAMES - 1] ?? 0);
        }),
        BENCH_OPTS,
      );

      const tsUs = r.get('pure-ts').latency.mean * 1000;
      const wasmUs = r.get('wasm').latency.mean * 1000;
      const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
      console.log(
        `biome-128\t${entry.id.padEnd(22)}\tts ${tsUs.toFixed(2).padStart(7)} us (${((tsUs / QUANTUM_BUDGET_US) * 100).toFixed(2)}%)\twasm ${wasmUs.toFixed(2).padStart(7)} us\tspeedup ${speedup.toFixed(2)}x`,
      );
      expect(Number.isFinite(checksumSink)).toBe(true);
    } finally {
      tsRunner?.cleanup?.();
      wasmRunner?.cleanup?.();
      entry.setTsFallback(false);
    }
  });
}

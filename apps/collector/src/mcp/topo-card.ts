// Pure-CPU deterministic topographic & horizon SVG card renderer for Remote MCP
// (`render_topo_card`, < 5 ms CPU, zero WebGPU, zero external assets, strict XML escaping).
import { floorMod, type Ground, type RingSpec, TILE_BASE_M, type Water } from '@arcward/core';
import {
  type AgentLocalGrid,
  type AgentPose,
  type AgentRadarItem,
  EYE_HEIGHT_M,
  getCraftState,
  MAX_LOCAL_GRID_SIZE,
  type World,
} from '@arcward/sim';
import { heightsBatchInto, type RingContext } from '@arcward/worldgen';
import {
  describeHabitatGeometry,
  formatHabitatBadge,
  type HabitatGeometryInfo,
} from './habitat.ts';
import { aliasRingKey } from './id-alias.ts';
import { sampleLocalGridForTopoCard } from './local-grid.ts';
import { MCP_TOPO_DEFAULT_SIZE_PX, MCP_TOPO_MAX_SIZE_PX, MCP_TOPO_MIN_SIZE_PX } from './types.ts';

export type TopoCardView = 'topdown' | 'horizon';

export interface TopoCardOptions {
  readonly view?: TopoCardView;
  readonly radiusM?: number;
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly ctx: RingContext;
  readonly ground: Ground;
  readonly water?: Water | null;
  readonly radar?: readonly AgentRadarItem[];
  readonly pose?: AgentPose;
}

export interface TopoCardResult {
  readonly view: TopoCardView;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly radiusM: number;
  readonly mimeType: 'image/svg+xml';
  readonly habitat: HabitatGeometryInfo;
  readonly svg: string;
}

const MAX_GRID_CELLS = MAX_LOCAL_GRID_SIZE * MAX_LOCAL_GRID_SIZE;
const SHADE_BUMP_COUNT = 53; // integers -26..+26
const SHADE_BUMP_OFFSET = 26;
const HORIZON_SAMPLES = 37;

const SURFACE_RGB: readonly (readonly [number, number, number])[] = [
  [82, 126, 76], // 0: G / default meadow
  [34, 94, 148], // 1: W water
  [186, 166, 118], // 2: S sand
  [114, 112, 118], // 3: R rock
  [208, 220, 232], // 4: I snow / ice
  [142, 128, 112], // 5: F foundation
  [32, 30, 40], // 6: B boundary / rim / window
];

const FILL_LUT_SIZE = SURFACE_RGB.length * SHADE_BUMP_COUNT;

const FILL_LUT: readonly string[] = (() => {
  const clampByte = (v: number) => Math.max(12, Math.min(244, v));
  const hex2 = (v: number) => clampByte(v).toString(16).padStart(2, '0');
  const out: string[] = [];
  for (let codeIdx = 0; codeIdx < SURFACE_RGB.length; codeIdx++) {
    const [r, g, b] = SURFACE_RGB[codeIdx] as readonly [number, number, number];
    for (let bumpIdx = 0; bumpIdx < SHADE_BUMP_COUNT; bumpIdx++) {
      const bump = bumpIdx - SHADE_BUMP_OFFSET;
      out.push(`#${hex2(r + bump)}${hex2(g + bump)}${hex2(b + bump)}`);
    }
  }
  return out;
})();

// Preallocated module scratch for top-down shading, run-bucketing, and horizon trig (non-escaping).
const bandBuf = new Int32Array(MAX_GRID_CELLS);
const fillKeyBuf = new Uint16Array(MAX_GRID_CELLS);
const fillHeadBuf = new Int16Array(FILL_LUT_SIZE);
const fillTailBuf = new Int16Array(FILL_LUT_SIZE);
const usedFillKeysBuf = new Uint16Array(FILL_LUT_SIZE);
const runNextBuf = new Int16Array(MAX_GRID_CELLS);
const runRowBuf = new Uint8Array(MAX_GRID_CELLS);
const runColBuf = new Uint8Array(MAX_GRID_CELLS);
const runLenBuf = new Uint8Array(MAX_GRID_CELLS);
const FOV_RAD = (110 * Math.PI) / 180;
const FOV_COS = new Float64Array(HORIZON_SAMPLES);
const FOV_SIN = new Float64Array(HORIZON_SAMPLES);
for (let i = 0; i < HORIZON_SAMPLES; i++) {
  const delta = (i / (HORIZON_SAMPLES - 1) - 0.5) * FOV_RAD;
  FOV_COS[i] = Math.cos(delta);
  FOV_SIN[i] = Math.sin(delta);
}
const HORIZON_LAYER_FILLS = ['#22364d', '#2d4b4a', '#3f5f48'] as const;
const HORIZON_LAYER_STROKES = ['#4d6f94', '#608c84', '#7fa885'] as const;

interface TopDownLayout {
  readonly cellW: number;
  readonly cellH: number;
  readonly ch: string;
  readonly xStrs: readonly string[];
  readonly yStrs: readonly string[];
  readonly wStrs: readonly string[];
  readonly frameSvg: string;
  readonly chevronSvg: string;
}

const topDownLayoutCache = new Map<string, TopDownLayout>();

function getTopDownLayout(widthPx: number, heightPx: number, size: number): TopDownLayout {
  const key = `${widthPx}:${heightPx}:${size}`;
  const cached = topDownLayoutCache.get(key);
  if (cached !== undefined) return cached;
  const headerH = 26;
  const footerH = 22;
  const pad = 12;
  const mapW = widthPx - pad * 2;
  const mapH = heightPx - headerH - footerH - pad;
  const cellW = mapW / size;
  const cellH = mapH / size;
  const xStrs: string[] = new Array<string>(size + 1);
  const yStrs: string[] = new Array<string>(size + 1);
  const wStrs: string[] = new Array<string>(size + 1);
  for (let c = 0; c <= size; c++) {
    xStrs[c] = (pad + c * cellW).toFixed(1);
    wStrs[c] = c === 0 ? '0' : (c * cellW + 0.4).toFixed(1);
  }
  for (let r = 0; r <= size; r++) {
    yStrs[r] = (headerH + r * cellH).toFixed(1);
  }
  const cx = pad + mapW * 0.5;
  const cy = headerH + mapH * 0.5;
  const cxStr = cx.toFixed(1);
  const cyStr = cy.toFixed(1);
  const frameSvg =
    `<rect x="${pad}" y="${headerH}" width="${mapW}" height="${mapH}" fill="none" stroke="#3a4c5e" stroke-width="1"/>` +
    `<circle cx="${cxStr}" cy="${cyStr}" r="${(Math.min(mapW, mapH) * 0.35).toFixed(1)}" fill="none" stroke="rgba(220,240,255,0.22)" stroke-dasharray="3 3" stroke-width="1"/>`;
  const chevronSvg = `<polygon points="${cxStr},${(cy - 6).toFixed(1)} ${(cx - 4.5).toFixed(1)},${(cy + 4.5).toFixed(1)} ${cxStr},${(cy + 2).toFixed(1)} ${(cx + 4.5).toFixed(1)},${(cy + 4.5).toFixed(1)}" fill="#ffffff" stroke="#0d131a" stroke-width="1"/>`;
  const layout: TopDownLayout = {
    cellW,
    cellH,
    ch: (cellH + 0.4).toFixed(1),
    xStrs,
    yStrs,
    wStrs,
    frameSvg,
    chevronSvg,
  };
  if (topDownLayoutCache.size >= 8) topDownLayoutCache.clear();
  topDownLayoutCache.set(key, layout);
  return layout;
}

const OVERLAY_FILLS: Record<string, string> = {
  cairn: '#ffcb6b',
  echo_stone: '#7fdbca',
  explorer: '#ff757f',
};
const HORIZON_BATCH_COUNT = HORIZON_SAMPLES * 3;
const horizonXBuf: string[] = new Array<string>(HORIZON_SAMPLES);
let cachedHorizonWidthPx = -1;
const horizonCosBuf = new Float64Array(HORIZON_SAMPLES);
const horizonSinBuf = new Float64Array(HORIZON_SAMPLES);
const horizonTs0Buf = new Float64Array(HORIZON_BATCH_COUNT);
const horizonSBuf = new Float64Array(HORIZON_BATCH_COUNT);
const horizonUBuf = new Float64Array(HORIZON_BATCH_COUNT);
const horizonHeightsBuf = new Float64Array(HORIZON_BATCH_COUNT);
const horizonWrapOut = { ts0: 0, s: 0, u: 0 };

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const SURFACE_CODE_IDX = new Uint8Array(96);
SURFACE_CODE_IDX[87] = 1; // W
SURFACE_CODE_IDX[83] = 2; // S
SURFACE_CODE_IDX[82] = 3; // R
SURFACE_CODE_IDX[73] = 4; // I
SURFACE_CODE_IDX[70] = 5; // F
SURFACE_CODE_IDX[66] = 6; // B

function surfaceFillKey(charCode: number, elevDeltaM: number): number {
  const shade = elevDeltaM <= -80 ? -1 : elevDeltaM >= 80 ? 1 : elevDeltaM / 80;
  const bump = Math.round(shade * SHADE_BUMP_OFFSET);
  const codeIdx = charCode < 96 ? (SURFACE_CODE_IDX[charCode] as number) : 0;
  return codeIdx * SHADE_BUMP_COUNT + bump + SHADE_BUMP_OFFSET;
}

function wrapRingStepInto(
  ts0In: number,
  sIn: number,
  uIn: number,
  ds: number,
  du: number,
  circumferenceM: number,
): void {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const sTot = sIn + ds;
  const dTiles = Math.floor(sTot / TILE_BASE_M);
  const tsRaw = ts0In + dTiles;
  const ts0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(tsRaw, tilesPerRing) : tsRaw;
  horizonWrapOut.ts0 = ts0;
  horizonWrapOut.s = sTot - dTiles * TILE_BASE_M;
  horizonWrapOut.u = uIn + du;
}

function renderTopDownSvg(
  ring: RingSpec,
  grid: AgentLocalGrid,
  altM: number,
  aglM: number,
  yawDeg: number,
  habitat: HabitatGeometryInfo,
  widthPx: number,
  heightPx: number,
  radiusM: number,
): string {
  const size = grid.size;
  const headerH = 26;
  const pad = 12;
  const { cellW, cellH, ch, xStrs, yStrs, wStrs, frameSvg, chevronSvg } = getTopDownLayout(
    widthPx,
    heightPx,
    size,
  );

  const elevDeltaDm = grid.elevDeltaDm;
  const surface = grid.surface;
  const total = size * size;
  for (let i = 0; i < total; i++) {
    const elevM = (elevDeltaDm[i] ?? 0) * 0.1;
    bandBuf[i] = Math.floor(elevM / 15);
    fillKeyBuf[i] = surfaceFillKey(surface.charCodeAt(i), elevM);
  }

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}" role="img" aria-label="Arcward topographic card">`,
  );
  parts.push(`<rect width="${widthPx}" height="${heightPx}" fill="#0d131a"/>`);
  parts.push(
    `<text x="${pad}" y="17" fill="#d7e4f2" font-family="monospace" font-size="11">${escapeXml(
      `${aliasRingKey(ring.name)} · ${formatHabitatBadge(habitat)} · TOPDOWN · R=${Math.round(radiusM)}m · HDG ${Math.round(yawDeg)}°`,
    )}</text>`,
  );

  // Coalesce horizontal same-fill runs and group by fill color into compact `<path>` elements,
  // and merge 15 m contour steps into one `<path>` (shrinks SVG & JSON cost without pixel drift).
  fillHeadBuf.fill(-1);
  let usedKeyCount = 0;
  let runCount = 0;
  const contourChunks: string[] = [];
  for (let row = 0; row < size; row++) {
    const rowBase = row * size;
    let col = 0;
    while (col < size) {
      const startC = col;
      const fillKey = fillKeyBuf[rowBase + col] as number;
      col++;
      while (col < size && fillKeyBuf[rowBase + col] === fillKey) {
        col++;
      }
      const runIdx = runCount++;
      runRowBuf[runIdx] = row;
      runColBuf[runIdx] = startC;
      runLenBuf[runIdx] = col - startC;
      runNextBuf[runIdx] = -1;
      const prevTail = fillHeadBuf[fillKey] === -1 ? -1 : (fillTailBuf[fillKey] as number);
      if (prevTail === -1) {
        fillHeadBuf[fillKey] = runIdx;
        usedFillKeysBuf[usedKeyCount++] = fillKey;
      } else {
        runNextBuf[prevTail] = runIdx;
      }
      fillTailBuf[fillKey] = runIdx;
    }

    if (row + 1 < size) {
      const nextRowBase = rowBase + size;
      const yEdge = yStrs[row + 1] as string;
      let hc = 0;
      while (hc < size) {
        if (bandBuf[rowBase + hc] !== bandBuf[nextRowBase + hc]) {
          const startC = hc;
          hc++;
          while (hc < size && bandBuf[rowBase + hc] !== bandBuf[nextRowBase + hc]) {
            hc++;
          }
          contourChunks.push(`M${xStrs[startC]},${yEdge}H${xStrs[hc]}`);
        } else {
          hc++;
        }
      }
    }
  }

  for (let k = 0; k < usedKeyCount; k++) {
    const fillKey = usedFillKeysBuf[k] as number;
    let runIdx = fillHeadBuf[fillKey] as number;
    parts.push('<path fill="', FILL_LUT[fillKey] as string, '" d="');
    while (runIdx !== -1) {
      const w = wStrs[runLenBuf[runIdx] as number] as string;
      parts.push(
        `M${xStrs[runColBuf[runIdx] as number]},${yStrs[runRowBuf[runIdx] as number]}h${w}v${ch}h-${w}z`,
      );
      runIdx = runNextBuf[runIdx] as number;
    }
    parts.push('"/>');
  }

  for (let col = 0; col + 1 < size; col++) {
    const xEdge = xStrs[col + 1] as string;
    let vr = 0;
    while (vr < size) {
      const idx = vr * size + col;
      if (bandBuf[idx] !== bandBuf[idx + 1]) {
        const startR = vr;
        vr++;
        while (vr < size && bandBuf[vr * size + col] !== bandBuf[vr * size + col + 1]) {
          vr++;
        }
        contourChunks.push(`M${xEdge},${yStrs[startR]}V${yStrs[vr]}`);
      } else {
        vr++;
      }
    }
  }

  if (contourChunks.length > 0) {
    parts.push(
      `<path d="${contourChunks.join('')}" fill="none" stroke="rgba(10,16,22,0.45)" stroke-width="0.8"/>`,
    );
  }

  // Map border & concentric range ring.
  parts.push(frameSvg);

  // Overlays (landmarks, cairns, echo-stones, explorers).
  for (let i = 0; i < grid.overlays.length; i++) {
    const ov = grid.overlays[i];
    if (!ov) continue;
    const ox = (pad + (ov.col + 0.5) * cellW).toFixed(1);
    const oy = (headerH + (ov.row + 0.5) * cellH).toFixed(1);
    const color = OVERLAY_FILLS[ov.kind] ?? '#f8f9fa';
    parts.push(
      `<circle cx="${ox}" cy="${oy}" r="3.2" fill="${color}" stroke="#0d131a" stroke-width="1"/>`,
    );
  }

  // Ego heading chevron at center (always pointing up = forward).
  parts.push(chevronSvg);

  const footY = heightPx - 7;
  parts.push(
    `<text x="${pad}" y="${footY}" fill="#9bb2c9" font-family="monospace" font-size="10">${escapeXml(
      `ALT ${Math.round(altM)}m · AGL ${aglM.toFixed(1)}m · ${size}x${size} @ ${grid.stepM}m`,
    )}</text>`,
  );
  parts.push('</svg>');
  return parts.join('');
}

function renderHorizonSvg(
  ring: RingSpec,
  ctx: RingContext,
  pose: AgentPose,
  habitat: HabitatGeometryInfo,
  radar: readonly AgentRadarItem[],
  widthPx: number,
  heightPx: number,
  radiusM: number,
): string {
  const headerH = 26;
  const footerH = 22;
  const pad = 12;
  const plotW = widthPx - pad * 2;
  const plotH = heightPx - headerH - footerH - pad;
  const horizonY = headerH + plotH * 0.54;
  const yawRad = (pose.yawDeg * Math.PI) / 180;
  const eyeH = pose.pos.h + 1.7;
  const C = ring.circumferenceM;

  const layerDists = [
    Math.max(240, Math.min(4_000, radiusM)),
    Math.max(100, Math.min(1_200, radiusM * 0.38)),
    Math.max(40, Math.min(320, radiusM * 0.14)),
  ] as const;

  const cosYaw = Math.cos(yawRad);
  const sinYaw = Math.sin(yawRad);
  for (let i = 0; i < HORIZON_SAMPLES; i++) {
    const fc = FOV_COS[i] as number;
    const fs = FOV_SIN[i] as number;
    horizonCosBuf[i] = cosYaw * fc - sinYaw * fs;
    horizonSinBuf[i] = sinYaw * fc + cosYaw * fs;
  }
  if (cachedHorizonWidthPx !== widthPx) {
    cachedHorizonWidthPx = widthPx;
    for (let i = 0; i < HORIZON_SAMPLES; i++) {
      horizonXBuf[i] = (pad + (i / (HORIZON_SAMPLES - 1)) * plotW).toFixed(1);
    }
  }

  const skyLineY = (headerH + plotH * 0.18).toFixed(1);
  const horizonLineY = horizonY.toFixed(1);
  const baseY = (headerH + plotH).toFixed(1);
  const padLeftX = pad.toFixed(1);
  const padRightX = (pad + plotW).toFixed(1);
  const minY = headerH + 2;
  const maxY = headerH + plotH - 2;
  const yScale = plotH * 1.1;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}" role="img" aria-label="Arcward horizon card">`,
    `<rect width="${widthPx}" height="${heightPx}" fill="#0d131a"/>`,
    `<rect x="${pad}" y="${headerH}" width="${plotW}" height="${plotH}" fill="#132236"/>`,
    `<line x1="${pad}" y1="${skyLineY}" x2="${pad + plotW}" y2="${skyLineY}" stroke="rgba(210,228,255,0.22)" stroke-width="4"/>`,
    `<line x1="${pad}" y1="${horizonLineY}" x2="${pad + plotW}" y2="${horizonLineY}" stroke="rgba(255,255,255,0.16)" stroke-dasharray="3 3" stroke-width="1"/>`,
  ];

  const poseTs0 = pose.pos.ts0;
  const poseS = pose.pos.s;
  const poseU = pose.pos.u;
  for (let li = 0; li < 3; li++) {
    const distM = layerDists[li] as number;
    const baseIdx = li * HORIZON_SAMPLES;
    for (let i = 0; i < HORIZON_SAMPLES; i++) {
      wrapRingStepInto(
        poseTs0,
        poseS,
        poseU,
        (horizonCosBuf[i] as number) * distM,
        (horizonSinBuf[i] as number) * distM,
        C,
      );
      horizonTs0Buf[baseIdx + i] = horizonWrapOut.ts0;
      horizonSBuf[baseIdx + i] = horizonWrapOut.s;
      horizonUBuf[baseIdx + i] = horizonWrapOut.u;
    }
  }
  try {
    heightsBatchInto(
      ctx,
      horizonTs0Buf,
      horizonSBuf,
      horizonUBuf,
      HORIZON_BATCH_COUNT,
      horizonHeightsBuf,
    );
  } catch {
    horizonHeightsBuf.fill(0);
  }

  for (let li = 0; li < 3; li++) {
    const distM = layerDists[li] as number;
    const baseIdx = li * HORIZON_SAMPLES;
    const pts: string[] = new Array<string>(HORIZON_SAMPLES + 2);
    pts[0] = `${padLeftX},${baseY}`;
    for (let i = 0; i < HORIZON_SAMPLES; i++) {
      const sampled = horizonHeightsBuf[baseIdx + i] as number;
      const clampedElev = Math.max(
        -0.45,
        Math.min(0.55, Math.atan2((Number.isFinite(sampled) ? sampled : 0) - eyeH, distM)),
      );
      const y = Math.max(minY, Math.min(maxY, horizonY - clampedElev * yScale)).toFixed(1);
      pts[i + 1] = `${horizonXBuf[i]},${y}`;
    }
    pts[HORIZON_SAMPLES + 1] = `${padRightX},${baseY}`;
    parts.push(
      `<polygon points="${pts.join(' ')}" fill="${HORIZON_LAYER_FILLS[li]}" stroke="${HORIZON_LAYER_STROKES[li]}" stroke-width="1.1"/>`,
    );
  }

  // Project radar contacts inside the 110° forward FOV onto the horizon strip.
  const maxContacts = Math.min(radar.length, 12);
  for (let i = 0; i < maxContacts; i++) {
    const item = radar[i];
    if (!item || Math.abs(item.relBearingDeg) > 55) continue;
    const x = (pad + ((item.relBearingDeg + 55) / 110) * plotW).toFixed(1);
    const clampedElev = Math.max(
      -0.4,
      Math.min(0.45, Math.atan2(item.elevDeltaM, Math.max(10, item.distM))),
    );
    const y = Math.max(
      headerH + 8,
      Math.min(headerH + plotH - 8, horizonY - clampedElev * plotH),
    ).toFixed(1);
    const fill =
      item.kind === 'cairn' ? '#ffcb6b' : item.kind === 'echo_stone' ? '#7fdbca' : '#ffffff';
    parts.push(
      `<circle cx="${x}" cy="${y}" r="3" fill="${fill}" stroke="#0d131a" stroke-width="1"/>`,
    );
  }

  parts.push(
    `<rect x="${pad}" y="${headerH}" width="${plotW}" height="${plotH}" fill="none" stroke="#3a4c5e" stroke-width="1"/>`,
    `<text x="${pad}" y="17" fill="#d7e4f2" font-family="monospace" font-size="11">${escapeXml(`${aliasRingKey(ring.name)} · ${formatHabitatBadge(habitat)} · HORIZON · HDG ${Math.round(pose.yawDeg)}°`)}</text>`,
    `<text x="${pad}" y="${heightPx - 7}" fill="#9bb2c9" font-family="monospace" font-size="10">${escapeXml(`ALT ${Math.round(pose.pos.h)}m · R=${Math.round(radiusM)}m · ${radar.length} contacts`)}</text>`,
    '</svg>',
  );
  return parts.join('');
}

/**
 * Renders a deterministic pure-CPU topographic or horizon SVG card (`< 5 ms`, zero WebGPU).
 */
export function renderTopoCard(world: World, opts: TopoCardOptions): TopoCardResult {
  const ring = world.ring;
  if (!ring) {
    throw new Error('world has no active ring');
  }
  const view: TopoCardView = opts.view === 'horizon' ? 'horizon' : 'topdown';
  const widthPx = clampInt(
    opts.widthPx,
    MCP_TOPO_DEFAULT_SIZE_PX,
    MCP_TOPO_MIN_SIZE_PX,
    MCP_TOPO_MAX_SIZE_PX,
  );
  const heightPx = clampInt(
    opts.heightPx,
    view === 'horizon' ? Math.round(widthPx * 0.625) : widthPx,
    MCP_TOPO_MIN_SIZE_PX,
    MCP_TOPO_MAX_SIZE_PX,
  );
  const radiusM =
    typeof opts.radiusM === 'number' && Number.isFinite(opts.radiusM) && opts.radiusM > 0
      ? Math.max(32, Math.min(8_000, opts.radiusM))
      : view === 'horizon'
        ? 1_200
        : 160;

  if (view === 'horizon') {
    const pose = opts.pose;
    if (!pose) {
      throw new Error('renderTopoCard(horizon): pose is required');
    }
    const habitat = describeHabitatGeometry(ring, pose.pos);
    const svg = renderHorizonSvg(
      ring,
      opts.ctx,
      pose,
      habitat,
      opts.radar ?? [],
      widthPx,
      heightPx,
      radiusM,
    );
    return { view, widthPx, heightPx, radiusM, mimeType: 'image/svg+xml', habitat, svg };
  }

  const gridSize = 17;
  const stepM = Math.max(2, Math.round((radiusM * 2) / (gridSize - 1)));
  const grid = sampleLocalGridForTopoCard(world, {
    size: gridSize,
    stepM,
    ctx: opts.ctx,
    ground: opts.ground,
    water: opts.water ?? null,
  });

  let altM: number;
  let aglM: number;
  let yawDeg: number;
  let habitatPos = grid.originPos;
  if (opts.pose) {
    altM = opts.pose.pos.h;
    aglM = opts.pose.aglM;
    yawDeg = opts.pose.yawDeg;
    habitatPos = opts.pose.pos;
  } else {
    const craft = getCraftState(world);
    altM = craft?.mounted
      ? craft.pos.h
      : Number.isFinite(world.view?.pos?.h)
        ? world.view.pos.h - EYE_HEIGHT_M
        : grid.originPos.h;
    const rawAgl = altM - grid.originHeightM;
    aglM = Number.isFinite(rawAgl) ? Math.round(Math.max(0, rawAgl) * 100) / 100 : 0;
    yawDeg = Math.round(grid.yawDeg * 10) / 10;
  }
  const habitat = describeHabitatGeometry(ring, habitatPos);
  const svg = renderTopDownSvg(ring, grid, altM, aglM, yawDeg, habitat, widthPx, heightPx, radiusM);
  return { view, widthPx, heightPx, radiusM, mimeType: 'image/svg+xml', habitat, svg };
}

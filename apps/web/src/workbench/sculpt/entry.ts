// Entry controller for `/wb/sculpt/` — Arcward Zero-Blender 3D Sculpt & Model Studio (#5860).
import type { Condition, DecodedModel, ModelManifest, SourceMesh, StarClass } from '@arcward/core';
import {
  applyTurnaroundPreset,
  buildViewProjMatrix,
  frameCameraForBounds,
  type SculptCameraState,
  TURNAROUND_PRESETS,
  type TurnaroundViewId,
} from './camera.ts';
import { exportAnnotationsJson, type FeedbackPin } from './feedback-pins.ts';
import { decodedModelToSourceMesh, decodeSculptGlb } from './glb-codec.ts';
import {
  computeModelBudgetStats,
  encodeSculptGlb,
  estimateGzipBytes,
  type SculptModelBudgetStats,
} from './glb-encode.ts';
import {
  DEFAULT_SCULPT_PARAMS,
  processSculptMesh,
  type SculptOpsParams,
} from './mesh-ops-adapter.ts';
import { fetchNanoBananaStatus, type NanoBananaStatus } from './nano-banana-client.ts';
import {
  generateProceduralRecipe,
  PROCEDURAL_RECIPES,
  type ProceduralRecipeId,
  serializeSculptRecipe,
} from './procedural-recipes.ts';
import { applyStudioImageUrl, attachCanvasAndMediaHandlers } from './sculpt-interactions.ts';
import {
  bindParamControls,
  blobToBase64,
  buildSculptStudioUi,
  createUiEl,
  populateSourceSelect,
  renderPinsList,
  syncPinOverlay,
  triggerDownload,
} from './sculpt-ui.ts';
import { canvasToPngBlob, composeTurnaroundSheetCanvas } from './turnaround.ts';
import { SculptGpuViewport, type SculptInspectMode } from './viewport-gpu.ts';
import {
  buildWave44PresetModel,
  fetchWave44Presets,
  type Wave44PresetMeta,
} from './wave44-models-client.ts';

interface SculptWorkbenchControl {
  setState(opts: {
    sourceId?: string;
    inspectMode?: SculptInspectMode;
    wireframe?: boolean;
    lod?: number;
    creaseDeg?: number;
    subdivideLevel?: 0 | 1 | 2;
    taubinIterations?: number;
    sdfBlend?: number;
    provinceId?: string;
    starClass?: StarClass;
    condition?: Condition;
    dayFrac?: number;
    yaw?: number;
    pitch?: number;
    distance?: number;
    viewPreset?: TurnaroundViewId;
    reliefStrength?: number;
  }): Promise<void>;
  captureTurnaroundSheetBase64(): Promise<string>;
  captureViewBase64(opts: {
    viewPreset?: TurnaroundViewId;
    inspectMode?: SculptInspectMode;
    wireframe?: boolean;
    width?: number;
    height?: number;
  }): Promise<string>;
  getStats(): {
    readonly ready: boolean;
    readonly fatal: string;
    readonly adapter: string;
    readonly sourceId: string;
    readonly vertexCount: number;
    readonly triangleCount: number;
    readonly rawGlbBytes: number;
    readonly gzipBytes: number;
    readonly pinCount: number;
    readonly uncapturedErrors: number;
  };
}

interface ActiveModelState {
  sourceId: string;
  sourceKind: 'recipe' | 'glb';
  baseMesh: SourceMesh;
  baseMasks: Uint8Array;
  baseDecoded: DecodedModel | null;
  processedMesh: SourceMesh;
  processedMasks: Uint8Array;
  decoded: DecodedModel;
  edgeIndices: Uint32Array;
  budget: SculptModelBudgetStats;
  gzipBytes: number;
}

const urlParams = new URLSearchParams(location.search);
const root = document.getElementById('sculpt-app');
if (!root) throw new Error('Missing #sculpt-app mount container');

let viewport: SculptGpuViewport | null = null;
let fatalMessage = '';
let manifestEntries: ModelManifest['models'] = [];
let wave44Presets: readonly Wave44PresetMeta[] = [];
let active: ActiveModelState | null = null;
let camera: SculptCameraState = frameCameraForBounds({
  min: [-1, 0, -1],
  max: [1, 2, 1],
  radius: 1.5,
});
let params: SculptOpsParams = { ...DEFAULT_SCULPT_PARAMS };
let pins: FeedbackPin[] = [];
let pinPlacementMode = false;
let pointerDown = false;
let userCustomRelief = false;
let wave44BuildSeq = 0;
let dayFrac = 0.52;
const cachedGlbBytes = new Map<string, ArrayBuffer>();

const ui = buildSculptStudioUi(root, (presetId) => {
  if (!active) return;
  camera = applyTurnaroundPreset(active.decoded.boundsM, presetId, camera.fovRad);
});

function getRenderParams() {
  return {
    inspectMode: (ui.selInspectMode.value as SculptInspectMode) || 'lit',
    wireframe: ui.chkWire.checked,
    activeLod: Number(ui.selLod.value) || 0,
    provinceId: ui.selProv.value || 'alpine-fjord',
    starClass: (ui.selStar.value as StarClass) || 'yellow',
    dayFrac,
    condition: (ui.selCond.value as Condition) || 'pristine',
    reliefStrength: Number(ui.sReliefAmt.input.value),
    blueprintFrontOpacity: Number(ui.sFrontOp.input.value),
    blueprintSideOpacity: Number(ui.sSideOp.input.value),
  };
}

function updateBudgetUi(): void {
  if (!active) return;
  const b = active.budget;
  ui.bVerts.textContent = b.vertexCount.toLocaleString();
  ui.bTris.textContent = b.triangleCount.toLocaleString();
  ui.bRaw.textContent = `${(b.rawGlbBytes / 1024).toFixed(1)} KiB`;
  ui.bGz.textContent = `${(active.gzipBytes / 1024).toFixed(1)} KiB`;
  ui.bRadius.textContent = `${b.radiusM.toFixed(2)} m`;
  ui.hudTop.textContent = [
    `${active.sourceId} | LOD ${b.activeLod} (${b.lodCount} avail)`,
    `Verts: ${b.vertexCount.toLocaleString()} | Tris: ${b.triangleCount.toLocaleString()} | Est Gzip: ${(active.gzipBytes / 1024).toFixed(1)} KiB`,
    `Crease ${params.creaseDeg}° · Subdiv ${params.subdivideLevel} · Taubin ${params.taubinIterations} · SDF ${params.sdfBlend.toFixed(2)}`,
  ].join('\n');
}

async function maybeAutoApplyExplorerRelief(sourceId: string, reliefUrl?: string): Promise<void> {
  if (userCustomRelief || !viewport) return;
  const targetUrl =
    reliefUrl ??
    (sourceId === 'explorer/explorer-suit'
      ? '/_/sculpt/models/relief?presetId=explorer%2Fexplorer-suit'
      : undefined);
  if (!targetUrl) return;
  try {
    await applyStudioImageUrl(ui, viewport, 'relief', targetUrl, true);
  } catch {
    // Relief normal map optional outside dev/asset server.
  }
}

async function rebuildWave44Preset(presetId: string, resetCamera: boolean): Promise<boolean> {
  const seq = ++wave44BuildSeq;
  const built = await buildWave44PresetModel({
    presetId,
    sdfBlend: params.sdfBlend,
    subdivideLevel: params.subdivideLevel,
    taubinIterations: params.taubinIterations,
    creaseDeg: params.creaseDeg,
  });
  if (seq !== wave44BuildSeq || !built.ok || !built.glbBytes) return false;
  await applyDecodedGlb(presetId, decodeSculptGlb(built.glbBytes), resetCamera, built.reliefUrl);
  return true;
}

async function rebuildGeometryFromBase(): Promise<void> {
  if (!active) return;
  if (active.sourceId.startsWith('wave44/')) {
    const ok = await rebuildWave44Preset(active.sourceId, false);
    if (ok) return;
  }
  if (active.sourceKind === 'recipe') {
    const rid = active.sourceId.replace(/^recipe\//, '') as ProceduralRecipeId;
    const gen = generateProceduralRecipe(rid, params.sdfBlend);
    active.baseMesh = gen.mesh;
    active.baseMasks = gen.masks;
  }
  const activeLod = Number(ui.selLod.value) || 0;
  const baseForLod =
    active.sourceKind === 'glb' && active.baseDecoded
      ? decodedModelToSourceMesh(active.baseDecoded, activeLod)
      : { mesh: active.baseMesh, masks: active.baseMasks };
  const result = processSculptMesh(baseForLod.mesh, baseForLod.masks, params);
  active.processedMesh = result.mesh;
  active.processedMasks = result.masks;
  active.decoded = result.decoded;
  active.edgeIndices = result.edgeIndices;

  const glbBytes = encodeSculptGlb(result.mesh, result.masks, result.decoded.lods);
  active.budget = computeModelBudgetStats(result.decoded, glbBytes.byteLength, 0);
  active.gzipBytes = await estimateGzipBytes(glbBytes);
  viewport?.setModel(result.decoded, result.edgeIndices);
  updateBudgetUi();
}

async function applyDecodedGlb(
  sourceId: string,
  decoded: DecodedModel,
  resetCamera = true,
  reliefUrl?: string,
): Promise<void> {
  const prevLod = Number(ui.selLod.value) || 0;
  ui.selLod.textContent = '';
  for (let l = 0; l < decoded.lods.length; l++) {
    const opt = createUiEl(
      'option',
      undefined,
      `LOD ${l} (${Math.floor((decoded.lods[l]?.indexCount ?? 0) / 3)} tris)`,
    );
    opt.value = String(l);
    ui.selLod.append(opt);
  }
  const lodToUse = Math.max(0, Math.min(decoded.lods.length - 1, resetCamera ? 0 : prevLod));
  ui.selLod.value = String(lodToUse);
  const base = decodedModelToSourceMesh(decoded, lodToUse);
  const proc = processSculptMesh(base.mesh, base.masks, params);
  const glbOut = encodeSculptGlb(proc.mesh, proc.masks, proc.decoded.lods);
  active = {
    sourceId,
    sourceKind: 'glb',
    baseMesh: base.mesh,
    baseMasks: base.masks,
    baseDecoded: decoded,
    processedMesh: proc.mesh,
    processedMasks: proc.masks,
    decoded: proc.decoded,
    edgeIndices: proc.edgeIndices,
    budget: computeModelBudgetStats(proc.decoded, glbOut.byteLength, 0),
    gzipBytes: await estimateGzipBytes(glbOut),
  };
  viewport?.setModel(active.decoded, active.edgeIndices);
  if (resetCamera) camera = frameCameraForBounds(active.decoded.boundsM, 'three-quarter');
  updateBudgetUi();
  void maybeAutoApplyExplorerRelief(sourceId, reliefUrl);
}

async function selectSource(sourceId: string, resetCamera = true): Promise<void> {
  if (sourceId.startsWith('wave44/')) {
    const ok = await rebuildWave44Preset(sourceId, resetCamera);
    if (ok) return;
  }
  if (sourceId.startsWith('recipe/')) {
    const rid = sourceId.replace(/^recipe\//, '') as ProceduralRecipeId;
    const meta = PROCEDURAL_RECIPES.find((r) => r.id === rid) ?? PROCEDURAL_RECIPES[0];
    if (!meta) return;
    const gen = generateProceduralRecipe(meta.id, params.sdfBlend);
    const proc = processSculptMesh(gen.mesh, gen.masks, params);
    const glbBytes = encodeSculptGlb(proc.mesh, proc.masks);
    active = {
      sourceId: `recipe/${meta.id}`,
      sourceKind: 'recipe',
      baseMesh: gen.mesh,
      baseMasks: gen.masks,
      baseDecoded: null,
      processedMesh: proc.mesh,
      processedMasks: proc.masks,
      decoded: proc.decoded,
      edgeIndices: proc.edgeIndices,
      budget: computeModelBudgetStats(proc.decoded, glbBytes.byteLength, 0),
      gzipBytes: await estimateGzipBytes(glbBytes),
    };
    ui.selLod.textContent = '';
    const opt = createUiEl('option', undefined, 'LOD 0 (Procedural)');
    opt.value = '0';
    ui.selLod.append(opt);
    viewport?.setModel(active.decoded, active.edgeIndices);
    if (resetCamera) camera = frameCameraForBounds(active.decoded.boundsM, 'three-quarter');
    updateBudgetUi();
    return;
  }

  const entry = manifestEntries.find((m) => m.id === sourceId);
  if (!entry) return;
  let buf = cachedGlbBytes.get(entry.id);
  if (!buf) {
    const res = await fetch(`/assets/models/${entry.file}`);
    if (!res.ok) throw new Error(`Failed loading /assets/models/${entry.file} (${res.status})`);
    buf = await res.arrayBuffer();
    cachedGlbBytes.set(entry.id, buf);
  }
  await applyDecodedGlb(entry.id, decodeSculptGlb(buf), resetCamera);
}

function populateSourceDropdown(filterText = ''): void {
  populateSourceSelect(ui.selSource, manifestEntries, filterText, wave44Presets);
}

function renderPinsPanel(): void {
  renderPinsList(
    ui.pinsList,
    pins,
    (id) => {
      pins = pins.filter((p) => p.id !== id);
      renderPinsPanel();
    },
    (id, note) => {
      pins = pins.map((p) => (p.id === id ? { ...p, note } : p));
    },
  );
}

function syncPinOverlayPositions(): void {
  syncPinOverlay(ui, camera, pins);
}

async function buildTurnaroundSheetCanvas(): Promise<HTMLCanvasElement> {
  if (!viewport || !active) throw new Error('Viewport/model not ready');
  const rp = getRenderParams();
  const tiles = [];
  for (const preset of TURNAROUND_PRESETS) {
    const tileCam = applyTurnaroundPreset(active.decoded.boundsM, preset.id, camera.fovRad);
    const tileCanvas = await viewport.captureViewToCanvas(616, 440, tileCam, rp);
    tiles.push({
      viewId: preset.id,
      label: preset.label,
      camera: tileCam,
      viewProj: buildViewProjMatrix(tileCam, 616 / 440),
      image: tileCanvas,
      width: 616,
      height: 440,
    });
  }
  return composeTurnaroundSheetCanvas(tiles, {
    modelId: active.sourceId,
    summaryLine: `${active.budget.vertexCount}v · ${active.budget.triangleCount} tris · ${(active.gzipBytes / 1024).toFixed(1)} KiB gz · Crease ${params.creaseDeg}°`,
    pins,
  });
}

ui.selSource.addEventListener('change', () => void selectSource(ui.selSource.value, true));
ui.inputFilter.addEventListener('input', () => populateSourceDropdown(ui.inputFilter.value));
ui.selLod.addEventListener('change', () => void rebuildGeometryFromBase());

bindParamControls(
  ui,
  () => params,
  (next) => {
    params = next;
  },
  () => void rebuildGeometryFromBase(),
);

ui.btnDropPinMode.addEventListener('click', () => {
  pinPlacementMode = !pinPlacementMode;
  ui.canvas.dataset.pinMode = String(pinPlacementMode);
  ui.btnDropPinMode.textContent = pinPlacementMode
    ? 'Pin Mode: ON (Click Mesh)'
    : 'Pin Mode: Click Mesh';
});
ui.btnExportGlb.addEventListener('click', () => {
  if (!active) return;
  const bytes = encodeSculptGlb(active.processedMesh, active.processedMasks, active.decoded.lods);
  const name = active.sourceId.replace(/\//g, '_') || 'model';
  triggerDownload(
    `${name}.glb`,
    new Blob([bytes.buffer as ArrayBuffer], { type: 'model/gltf-binary' }),
  );
});
ui.btnExportRecipe.addEventListener('click', () => {
  if (!active) return;
  const json = serializeSculptRecipe({
    v: 1,
    sourceId: active.sourceId,
    sourceKind: active.sourceKind,
    params,
    provinceId: ui.selProv.value,
    starClass: ui.selStar.value,
    condition: ui.selCond.value,
    pins,
  });
  triggerDownload('sculpt-recipe.json', new Blob([json], { type: 'application/json' }));
});
ui.btnExportAnnotations.addEventListener('click', () => {
  if (!active) return;
  const json = exportAnnotationsJson(
    active.sourceId,
    active.budget.vertexCount,
    active.budget.triangleCount,
    pins,
  );
  triggerDownload('annotations.json', new Blob([json], { type: 'application/json' }));
});
ui.btnClearPins.addEventListener('click', () => {
  pins = [];
  renderPinsPanel();
});
ui.btnExportTurnaround.addEventListener('click', () => {
  void buildTurnaroundSheetCanvas().then(async (sheet) => {
    const safeName = active?.sourceId.replace(/\//g, '_') || 'model';
    triggerDownload(`${safeName}-turnaround.png`, await canvasToPngBlob(sheet));
  });
});

attachCanvasAndMediaHandlers(ui, {
  getCamera: () => camera,
  setCamera: (next) => {
    camera = next;
  },
  getViewport: () => viewport,
  getDecoded: () => active?.decoded ?? null,
  isPinMode: () => pinPlacementMode,
  isPointerActive: () => pointerDown,
  setPointerActive: (down) => {
    pointerDown = down;
  },
  onPinAdded: (pin) => {
    const nextId = pins.reduce((m, p) => Math.max(m, p.id), 0) + 1;
    pins = [...pins, { ...pin, id: nextId }];
    renderPinsPanel();
  },
  onLocalGlbLoaded: (name, decoded) => applyDecodedGlb(`local/${name}`, decoded),
  onCustomReliefStateChanged: (isCustom) => {
    userCustomRelief = isCustom;
  },
});

let prevTime = performance.now();
function loop(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - prevTime) * 0.001));
  prevTime = now;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.max(1, Math.floor(ui.canvas.clientWidth * dpr));
  const h = Math.max(1, Math.floor(ui.canvas.clientHeight * dpr));
  if (ui.canvas.width !== w || ui.canvas.height !== h) {
    ui.canvas.width = w;
    ui.canvas.height = h;
  }
  if (ui.chkTurntable.checked && !pointerDown) camera = { ...camera, yaw: camera.yaw + dt * 0.55 };
  if (viewport && active) {
    viewport.renderFrame(camera, getRenderParams());
    syncPinOverlayPositions();
  }
  requestAnimationFrame(loop);
}

async function boot(): Promise<void> {
  void fetchNanoBananaStatus().then((st: NanoBananaStatus) => {
    ui.nanoStatusLine.textContent = st.configured
      ? `Nano Banana 3 READY (${st.model ?? 'dev bridge'})`
      : st.available
        ? `Dev Bridge Active (${st.model ?? 'offline plate'} — drop PNG or set API key)`
        : 'Offline Fallback Mode (no API key — PNG/JPG drop active)';
  });
  try {
    const [w44, manRes] = await Promise.all([
      fetchWave44Presets(),
      fetch('/assets/models/manifest.json'),
    ]);
    wave44Presets = w44;
    if (manRes.ok) {
      const man = (await manRes.json()) as ModelManifest;
      if (Array.isArray(man?.models)) manifestEntries = man.models;
    }
  } catch {
    wave44Presets = await fetchWave44Presets();
  }
  populateSourceDropdown();

  try {
    viewport = await SculptGpuViewport.create(ui.canvas);
    ui.badgeAdapter.textContent = viewport.adapterLabel;
  } catch (err) {
    fatalMessage = err instanceof Error ? err.message : String(err);
    ui.badgeAdapter.textContent = 'WebGPU unavailable';
    ui.errorBox.textContent = `WebGPU initialization failed: ${fatalMessage}`;
    ui.errorBox.classList.remove('sculpt-hidden');
  }

  const defaultSource =
    wave44Presets.find((p) => p.id === 'wave44/explorer-suit')?.id ??
    (manifestEntries.some((m) => m.id === 'explorer/explorer-suit')
      ? 'explorer/explorer-suit'
      : 'recipe/explorer-suit');
  const initialSource = urlParams.get('model') || defaultSource;
  const targetId = [...ui.selSource.options].some((o) => o.value === initialSource)
    ? initialSource
    : defaultSource;
  ui.selSource.value = targetId;
  await selectSource(targetId, true);
  requestAnimationFrame(loop);
}

const control: SculptWorkbenchControl = {
  async setState(opts) {
    if (opts.inspectMode !== undefined) ui.selInspectMode.value = opts.inspectMode;
    if (opts.wireframe !== undefined) ui.chkWire.checked = opts.wireframe;
    if (opts.provinceId !== undefined) ui.selProv.value = opts.provinceId;
    if (opts.starClass !== undefined) ui.selStar.value = opts.starClass;
    if (opts.condition !== undefined) ui.selCond.value = opts.condition;
    if (opts.dayFrac !== undefined) dayFrac = opts.dayFrac;
    if (opts.reliefStrength !== undefined) ui.sReliefAmt.input.value = String(opts.reliefStrength);

    let needRebuild = false;
    if (opts.creaseDeg !== undefined) {
      params = { ...params, creaseDeg: opts.creaseDeg };
      ui.sCrease.input.value = String(opts.creaseDeg);
      needRebuild = true;
    }
    if (opts.subdivideLevel !== undefined) {
      params = { ...params, subdivideLevel: opts.subdivideLevel };
      ui.sSubdiv.input.value = String(opts.subdivideLevel);
      needRebuild = true;
    }
    if (opts.taubinIterations !== undefined) {
      params = { ...params, taubinIterations: opts.taubinIterations };
      ui.sTaubin.input.value = String(opts.taubinIterations);
      needRebuild = true;
    }
    if (opts.sdfBlend !== undefined) {
      params = { ...params, sdfBlend: opts.sdfBlend };
      ui.sSdf.input.value = String(opts.sdfBlend);
      needRebuild = true;
    }
    if (opts.sourceId !== undefined && opts.sourceId !== active?.sourceId) {
      await selectSource(opts.sourceId, true);
    } else if (needRebuild) {
      await rebuildGeometryFromBase();
    }
    if (opts.lod !== undefined) {
      ui.selLod.value = String(opts.lod);
      if (active?.sourceKind === 'glb') await rebuildGeometryFromBase();
    }
    if (opts.viewPreset !== undefined && active) {
      camera = applyTurnaroundPreset(active.decoded.boundsM, opts.viewPreset, camera.fovRad);
    }
    if (opts.yaw !== undefined) camera = { ...camera, yaw: opts.yaw };
    if (opts.pitch !== undefined) camera = { ...camera, pitch: opts.pitch };
    if (opts.distance !== undefined) camera = { ...camera, distance: opts.distance };
  },
  async captureTurnaroundSheetBase64() {
    return blobToBase64(await canvasToPngBlob(await buildTurnaroundSheetCanvas()));
  },
  async captureViewBase64(opts) {
    if (!viewport || !active) throw new Error('Viewport/model not ready');
    const cam = opts.viewPreset
      ? applyTurnaroundPreset(active.decoded.boundsM, opts.viewPreset, camera.fovRad)
      : camera;
    const base = getRenderParams();
    const tile = await viewport.captureViewToCanvas(opts.width ?? 640, opts.height ?? 480, cam, {
      ...base,
      inspectMode: opts.inspectMode ?? base.inspectMode,
      wireframe: opts.wireframe ?? base.wireframe,
    });
    return blobToBase64(await canvasToPngBlob(tile));
  },
  getStats() {
    return {
      ready: Boolean(viewport && active && !fatalMessage),
      fatal: fatalMessage,
      adapter: viewport?.adapterLabel ?? 'unavailable',
      sourceId: active?.sourceId ?? '',
      vertexCount: active?.budget.vertexCount ?? 0,
      triangleCount: active?.budget.triangleCount ?? 0,
      rawGlbBytes: active?.budget.rawGlbBytes ?? 0,
      gzipBytes: active?.gzipBytes ?? 0,
      pinCount: pins.length,
      uncapturedErrors: viewport?.uncapturedErrors ?? 0,
    };
  },
};

(globalThis as { __sculptWorkbench?: SculptWorkbenchControl }).__sculptWorkbench = control;
void boot();

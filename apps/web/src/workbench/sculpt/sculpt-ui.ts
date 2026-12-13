// XSS-safe DOM builder (strictly createElement / textContent) for `/wb/sculpt/` (#5860).
import type { ModelManifest } from '@arcward/core';
import {
  buildViewProjMatrix,
  projectWorldPointToScreen,
  type SculptCameraState,
  TURNAROUND_PRESETS,
  type TurnaroundViewId,
} from './camera.ts';
import type { FeedbackPin } from './feedback-pins.ts';
import { DEFAULT_SCULPT_PARAMS, type SculptOpsParams } from './mesh-ops-adapter.ts';
import { listSculptProvinces, SCULPT_STAR_OPTIONS } from './palette-bridge.ts';
import { PROCEDURAL_RECIPES } from './procedural-recipes.ts';
import type { Wave44PresetMeta } from './wave44-models-client.ts';

export function createUiEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface SliderHandle {
  readonly row: HTMLDivElement;
  readonly input: HTMLInputElement;
  readonly valEl: HTMLElement;
}

function makeSlider(
  labelText: string,
  min: number,
  max: number,
  step: number,
  initial: number,
  unit = '',
): SliderHandle {
  const row = createUiEl('div', 'sculpt-slider-row');
  const head = createUiEl('div', 'sculpt-slider-head');
  const valEl = createUiEl('strong', undefined, `${initial}${unit}`);
  head.append(createUiEl('span', undefined, labelText), valEl);
  const input = createUiEl('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(initial);
  row.append(head, input);
  return { row, input, valEl };
}

function makeSelectRow(label: string, selectEl: HTMLSelectElement): HTMLDivElement {
  const wrap = createUiEl('div', 'sculpt-field');
  wrap.append(createUiEl('label', undefined, label), selectEl);
  return wrap;
}

function populateOptions(
  sel: HTMLSelectElement,
  items: readonly (readonly [string, string])[],
): void {
  for (const [value, text] of items) {
    const o = createUiEl('option', undefined, text);
    o.value = value;
    sel.append(o);
  }
}

export interface SculptUiHandles {
  readonly badgeAdapter: HTMLElement;
  readonly btnDropPinMode: HTMLButtonElement;
  readonly btnExportTurnaround: HTMLButtonElement;
  readonly btnExportGlb: HTMLButtonElement;
  readonly btnExportRecipe: HTMLButtonElement;
  readonly selSource: HTMLSelectElement;
  readonly inputFilter: HTMLInputElement;
  readonly fileGlbInput: HTMLInputElement;
  readonly btnUploadGlb: HTMLButtonElement;
  readonly selInspectMode: HTMLSelectElement;
  readonly selLod: HTMLSelectElement;
  readonly chkWire: HTMLInputElement;
  readonly selProv: HTMLSelectElement;
  readonly selStar: HTMLSelectElement;
  readonly selCond: HTMLSelectElement;
  readonly sCrease: SliderHandle;
  readonly sSubdiv: SliderHandle;
  readonly sTaubin: SliderHandle;
  readonly sSdf: SliderHandle;
  readonly btnResetParams: HTMLButtonElement;
  readonly bVerts: HTMLElement;
  readonly bTris: HTMLElement;
  readonly bRaw: HTMLElement;
  readonly bGz: HTMLElement;
  readonly bRadius: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly pinsLayer: HTMLDivElement;
  readonly hudTop: HTMLPreElement;
  readonly errorBox: HTMLDivElement;
  readonly chkTurntable: HTMLInputElement;
  readonly inputPinNote: HTMLInputElement;
  readonly pinsList: HTMLDivElement;
  readonly btnExportAnnotations: HTMLButtonElement;
  readonly btnClearPins: HTMLButtonElement;
  readonly nanoStatusLine: HTMLDivElement;
  readonly selNanoMode: HTMLSelectElement;
  readonly nanoPrompt: HTMLTextAreaElement;
  readonly btnNanoGen: HTMLButtonElement;
  readonly nanoDrop: HTMLDivElement;
  readonly fileFrontInput: HTMLInputElement;
  readonly fileSideInput: HTMLInputElement;
  readonly fileReliefInput: HTMLInputElement;
  readonly btnUploadFront: HTMLButtonElement;
  readonly btnUploadSide: HTMLButtonElement;
  readonly btnUploadRelief: HTMLButtonElement;
  readonly btnClearRelief: HTMLButtonElement;
  readonly sFrontOp: SliderHandle;
  readonly sSideOp: SliderHandle;
  readonly sReliefAmt: SliderHandle;
}

export function buildSculptStudioUi(
  root: HTMLElement,
  onViewPreset: (presetId: TurnaroundViewId) => void,
): SculptUiHandles {
  const topbar = createUiEl('header', 'sculpt-topbar');
  const titleGroup = createUiEl('div', 'sculpt-title');
  const badgeAdapter = createUiEl('span', 'sculpt-badge', 'WebGPU initializing…');
  titleGroup.append(
    createUiEl('span', undefined, 'ARCWARD SCULPT STUDIO'),
    createUiEl('span', 'sculpt-badge', '/wb/sculpt/'),
    badgeAdapter,
  );
  const topActions = createUiEl('div', 'sculpt-topbar-actions');
  const btnDropPinMode = createUiEl('button', 'gold', 'Pin Mode: Click Mesh');
  const btnExportTurnaround = createUiEl('button', 'primary', 'Export 6-View PNG');
  const btnExportGlb = createUiEl('button', 'primary', 'Export .GLB');
  const btnExportRecipe = createUiEl('button', undefined, 'Export Recipe JSON');
  topActions.append(btnDropPinMode, btnExportTurnaround, btnExportGlb, btnExportRecipe);
  topbar.append(titleGroup, topActions);

  const leftRail = createUiEl('aside', 'sculpt-rail sculpt-rail-left');
  const secSource = createUiEl('section', 'sculpt-sec');
  secSource.append(createUiEl('h2', undefined, 'Model & Recipe Source'));
  const selSource = createUiEl('select');
  const inputFilter = createUiEl('input');
  inputFilter.type = 'text';
  inputFilter.placeholder = 'Filter 150 GLBs…';
  const filterRow = createUiEl('div', 'sculpt-field');
  filterRow.append(createUiEl('label', undefined, 'Catalog Filter'), inputFilter);
  const fileGlbInput = createUiEl('input', 'sculpt-hidden');
  fileGlbInput.type = 'file';
  fileGlbInput.accept = '.glb,.json';
  const btnUploadGlb = createUiEl('button', undefined, 'Load Local .GLB / Recipe');
  secSource.append(
    makeSelectRow('Asset / Recipe', selSource),
    filterRow,
    btnUploadGlb,
    fileGlbInput,
  );

  const secInspect = createUiEl('section', 'sculpt-sec');
  secInspect.append(createUiEl('h2', undefined, 'Shading & Arcward Look'));
  const selInspectMode = createUiEl('select');
  populateOptions(selInspectMode, [
    ['lit', 'Lit (Arcward PBR)'],
    ['smooth-normals', 'Smooth Normals'],
    ['flat-normals', 'Flat Normals'],
    ['uv', 'UV Grid'],
    ['ao', 'Ambient Occlusion'],
    ['edge-wear', 'Edge Wear Mask'],
  ]);
  const selLod = createUiEl('select');
  populateOptions(selLod, [
    ['0', 'LOD 0'],
    ['1', 'LOD 1'],
    ['2', 'LOD 2'],
  ]);
  const wireRow = createUiEl('label');
  const chkWire = createUiEl('input');
  chkWire.type = 'checkbox';
  wireRow.append(chkWire, document.createTextNode(' Wireframe Overlay'));
  const selProv = createUiEl('select');
  populateOptions(
    selProv,
    listSculptProvinces().map((p) => [p.id, p.name] as const),
  );
  const selStar = createUiEl('select');
  populateOptions(
    selStar,
    SCULPT_STAR_OPTIONS.map((s) => [s.id, s.label] as const),
  );
  const selCond = createUiEl('select');
  populateOptions(selCond, [
    ['pristine', 'pristine'],
    ['weathered', 'weathered'],
    ['failing', 'failing'],
    ['wrecked', 'wrecked'],
  ]);
  secInspect.append(
    makeSelectRow('Inspect Mode', selInspectMode),
    makeSelectRow('LOD Level', selLod),
    wireRow,
    makeSelectRow('Province', selProv),
    makeSelectRow('Star Class', selStar),
    makeSelectRow('Condition', selCond),
  );

  const secSculpt = createUiEl('section', 'sculpt-sec');
  secSculpt.append(createUiEl('h2', undefined, 'Parametric Mesh Ops'));
  const sCrease = makeSlider('Crease Angle', 0, 90, 1, DEFAULT_SCULPT_PARAMS.creaseDeg, '°');
  const sSubdiv = makeSlider('Subdivision Level', 0, 2, 1, DEFAULT_SCULPT_PARAMS.subdivideLevel);
  const sTaubin = makeSlider('Taubin Smoothing', 0, 20, 1, DEFAULT_SCULPT_PARAMS.taubinIterations);
  const sSdf = makeSlider('SDF Blend Weight', 0, 1, 0.05, DEFAULT_SCULPT_PARAMS.sdfBlend);
  const btnResetParams = createUiEl('button', undefined, 'Reset Mesh Ops');
  secSculpt.append(sCrease.row, sSubdiv.row, sTaubin.row, sSdf.row, btnResetParams);

  const secBudget = createUiEl('section', 'sculpt-sec');
  secBudget.append(createUiEl('h2', undefined, 'Budget Meter'));
  const budgetGrid = createUiEl('div', 'sculpt-meter');
  const bVerts = createUiEl('span', undefined, '—');
  const bTris = createUiEl('span', undefined, '—');
  const bRaw = createUiEl('span', undefined, '—');
  const bGz = createUiEl('span', undefined, '—');
  const bRadius = createUiEl('span', undefined, '—');
  budgetGrid.append(
    createUiEl('span', undefined, 'Vertices'),
    bVerts,
    createUiEl('span', undefined, 'Triangles'),
    bTris,
    createUiEl('span', undefined, 'Raw GLB'),
    bRaw,
    createUiEl('span', undefined, 'Est. Gzip'),
    bGz,
    createUiEl('span', undefined, 'Radius'),
    bRadius,
  );
  secBudget.append(budgetGrid);
  leftRail.append(secSource, secInspect, secSculpt, secBudget);

  const stage = createUiEl('main', 'sculpt-stage');
  const canvas = createUiEl('canvas');
  canvas.id = 'sculpt-canvas';
  const pinsLayer = createUiEl('div');
  pinsLayer.id = 'sculpt-pins-layer';
  const hudTop = createUiEl('pre', 'sculpt-hud-top', 'initializing model…');
  const errorBox = createUiEl('div', 'sculpt-error sculpt-hidden');
  const viewBar = createUiEl('div', 'sculpt-view-bar');
  const chkTurntable = createUiEl('input');
  chkTurntable.type = 'checkbox';
  for (const preset of TURNAROUND_PRESETS) {
    const b = createUiEl('button', undefined, preset.label);
    b.addEventListener('click', () => {
      chkTurntable.checked = false;
      onViewPreset(preset.id);
    });
    viewBar.append(b);
  }
  const lblTurn = createUiEl('label');
  lblTurn.append(chkTurntable, document.createTextNode(' Turntable'));
  viewBar.append(lblTurn);
  stage.append(canvas, pinsLayer, hudTop, viewBar, errorBox);

  const rightRail = createUiEl('aside', 'sculpt-rail sculpt-rail-right');
  const secPins = createUiEl('section', 'sculpt-sec');
  secPins.append(createUiEl('h2', undefined, '3D Surface Feedback Pins'));
  const inputPinNote = createUiEl('input');
  inputPinNote.type = 'text';
  inputPinNote.placeholder = 'Default note for next pin…';
  const pinsList = createUiEl('div');
  const pinActions = createUiEl('div', 'sculpt-btn-row');
  const btnExportAnnotations = createUiEl('button', 'primary', 'Export Pins JSON');
  const btnClearPins = createUiEl('button', undefined, 'Clear Pins');
  pinActions.append(btnExportAnnotations, btnClearPins);
  secPins.append(inputPinNote, pinActions, pinsList);

  const secNano = createUiEl('section', 'sculpt-sec');
  secNano.append(createUiEl('h2', undefined, 'Nano Banana 3 Studio'));
  const nanoStatusLine = createUiEl('div', undefined, 'Checking /_/sculpt/nano-banana/status…');
  const selNanoMode = createUiEl('select');
  populateOptions(selNanoMode, [
    ['blueprint', 'Blueprint Turnaround'],
    ['pbr-relief', 'PBR Relief Skin'],
    ['relief-stamp', 'Relief Stamp'],
  ]);
  const nanoPrompt = createUiEl('textarea');
  nanoPrompt.rows = 2;
  nanoPrompt.placeholder = 'Prompt: Arcward explorer suit carapace, panel seams…';
  const btnNanoGen = createUiEl('button', 'primary', 'Generate with Nano Banana 3');
  const nanoDrop = createUiEl(
    'div',
    'sculpt-dropzone',
    'Drop PNG/JPG here for offline Blueprint or Relief Skin',
  );

  const makeImgInput = () => {
    const inp = createUiEl('input', 'sculpt-hidden');
    inp.type = 'file';
    inp.accept = 'image/png,image/jpeg,image/webp';
    return inp;
  };
  const fileFrontInput = makeImgInput();
  const fileSideInput = makeImgInput();
  const fileReliefInput = makeImgInput();

  const blueprintBtns = createUiEl('div', 'sculpt-btn-row');
  const btnUploadFront = createUiEl('button', undefined, 'Front Plane PNG');
  const btnUploadSide = createUiEl('button', undefined, 'Side Plane PNG');
  blueprintBtns.append(btnUploadFront, btnUploadSide);

  const reliefBtns = createUiEl('div', 'sculpt-btn-row');
  const btnUploadRelief = createUiEl('button', undefined, 'Load Relief Skin');
  const btnClearRelief = createUiEl('button', undefined, 'Clear Skin');
  reliefBtns.append(btnUploadRelief, btnClearRelief);

  const sFrontOp = makeSlider('Front Plane Opacity', 0, 1, 0.05, 0);
  const sSideOp = makeSlider('Side Plane Opacity', 0, 1, 0.05, 0);
  const sReliefAmt = makeSlider('PBR Relief Strength', 0, 1, 0.05, 0.85);

  secNano.append(
    nanoStatusLine,
    makeSelectRow('Mode', selNanoMode),
    nanoPrompt,
    btnNanoGen,
    nanoDrop,
    blueprintBtns,
    reliefBtns,
    fileFrontInput,
    fileSideInput,
    fileReliefInput,
    sFrontOp.row,
    sSideOp.row,
    sReliefAmt.row,
  );
  rightRail.append(secPins, secNano);
  root.append(topbar, leftRail, stage, rightRail);

  return {
    badgeAdapter,
    btnDropPinMode,
    btnExportTurnaround,
    btnExportGlb,
    btnExportRecipe,
    selSource,
    inputFilter,
    fileGlbInput,
    btnUploadGlb,
    selInspectMode,
    selLod,
    chkWire,
    selProv,
    selStar,
    selCond,
    sCrease,
    sSubdiv,
    sTaubin,
    sSdf,
    btnResetParams,
    bVerts,
    bTris,
    bRaw,
    bGz,
    bRadius,
    canvas,
    pinsLayer,
    hudTop,
    errorBox,
    chkTurntable,
    inputPinNote,
    pinsList,
    btnExportAnnotations,
    btnClearPins,
    nanoStatusLine,
    selNanoMode,
    nanoPrompt,
    btnNanoGen,
    nanoDrop,
    fileFrontInput,
    fileSideInput,
    fileReliefInput,
    btnUploadFront,
    btnUploadSide,
    btnUploadRelief,
    btnClearRelief,
    sFrontOp,
    sSideOp,
    sReliefAmt,
  };
}

export function triggerDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function populateSourceSelect(
  selSource: HTMLSelectElement,
  manifestEntries: ModelManifest['models'],
  filterText = '',
  wave44Presets: readonly Wave44PresetMeta[] = [],
): void {
  const q = filterText.trim().toLowerCase();
  const prev = selSource.value;
  selSource.textContent = '';

  if (wave44Presets.length > 0) {
    const grpW44 = document.createElement('optgroup');
    grpW44.label = 'Wave 44-A/B Studio (v128 WASM SDF / Subd)';
    for (const p of wave44Presets) {
      if (q && !p.id.toLowerCase().includes(q) && !p.label.toLowerCase().includes(q)) continue;
      const o = createUiEl('option', undefined, p.label);
      o.value = p.id;
      grpW44.append(o);
    }
    if (grpW44.childElementCount > 0) selSource.append(grpW44);
  }

  const grpRecipes = document.createElement('optgroup');
  grpRecipes.label = 'Procedural Zero-Blender Recipes';
  for (const r of PROCEDURAL_RECIPES) {
    const id = `recipe/${r.id}`;
    if (q && !id.includes(q) && !r.label.toLowerCase().includes(q)) continue;
    const o = createUiEl('option', undefined, r.label);
    o.value = id;
    grpRecipes.append(o);
  }
  if (grpRecipes.childElementCount > 0) selSource.append(grpRecipes);

  const grpGlb = document.createElement('optgroup');
  grpGlb.label = `Shipped Assets (${manifestEntries.length} GLBs)`;
  for (const m of manifestEntries) {
    if (q && !m.id.toLowerCase().includes(q) && !m.kind.toLowerCase().includes(q)) continue;
    const o = createUiEl('option', undefined, `${m.id} (${m.vertexCount}v)`);
    o.value = m.id;
    grpGlb.append(o);
  }
  if (grpGlb.childElementCount > 0) selSource.append(grpGlb);
  if (prev && [...selSource.options].some((o) => o.value === prev)) selSource.value = prev;
}

export function renderPinsList(
  container: HTMLElement,
  pins: readonly FeedbackPin[],
  onDelete: (id: number) => void,
  onEditNote: (id: number, note: string) => void,
): void {
  container.textContent = '';
  for (const pin of pins) {
    const card = createUiEl('div', 'sculpt-pin-card');
    const head = createUiEl('div', 'sculpt-pin-head');
    head.append(createUiEl('strong', undefined, `Pin #${pin.id} (${pin.viewPreset})`));
    const btnDel = createUiEl('button', undefined, '×');
    btnDel.addEventListener('click', () => onDelete(pin.id));
    head.append(btnDel);
    const noteInput = createUiEl('input');
    noteInput.type = 'text';
    noteInput.value = pin.note;
    noteInput.addEventListener('input', () => onEditNote(pin.id, noteInput.value));
    const posText = createUiEl(
      'span',
      undefined,
      `pos (${pin.position.map((n) => n.toFixed(2)).join(', ')})`,
    );
    card.append(head, noteInput, posText);
    container.append(card);
  }
}

export function syncPinOverlay(
  ui: Pick<SculptUiHandles, 'canvas' | 'pinsLayer'>,
  camera: SculptCameraState,
  pins: readonly FeedbackPin[],
): void {
  ui.pinsLayer.textContent = '';
  if (pins.length === 0) return;
  const w = ui.canvas.clientWidth || ui.canvas.width;
  const h = ui.canvas.clientHeight || ui.canvas.height;
  const vp = buildViewProjMatrix(camera, w / Math.max(1, h));
  for (const pin of pins) {
    const p = projectWorldPointToScreen(pin.position, vp, w, h);
    if (!p.visible) continue;
    const marker = createUiEl('div', 'sculpt-pin-marker', String(pin.id));
    marker.style.left = `${p.x}px`;
    marker.style.top = `${p.y}px`;
    marker.title = `#${pin.id}: ${pin.note}`;
    ui.pinsLayer.append(marker);
  }
}

export function syncParamSliders(ui: SculptUiHandles, params: SculptOpsParams): void {
  const entries: readonly [SliderHandle, number, string][] = [
    [ui.sCrease, params.creaseDeg, '°'],
    [ui.sSubdiv, params.subdivideLevel, ''],
    [ui.sTaubin, params.taubinIterations, ''],
    [ui.sSdf, params.sdfBlend, ''],
  ];
  for (const [s, v, unit] of entries) {
    s.input.value = String(v);
    s.valEl.textContent = `${v}${unit}`;
  }
}

export function bindParamControls(
  ui: SculptUiHandles,
  getParams: () => SculptOpsParams,
  setParams: (next: SculptOpsParams) => void,
  onRebuild: () => void,
): void {
  const bind = (s: SliderHandle, suffix: string, update?: (val: number) => SculptOpsParams) => {
    s.input.addEventListener('input', () => {
      const val = Number(s.input.value);
      s.valEl.textContent = `${val}${suffix}`;
      if (update) {
        setParams(update(val));
        onRebuild();
      }
    });
  };
  bind(ui.sCrease, '°', (v) => ({ ...getParams(), creaseDeg: v }));
  bind(ui.sSubdiv, '', (v) => ({ ...getParams(), subdivideLevel: v === 1 || v === 2 ? v : 0 }));
  bind(ui.sTaubin, '', (v) => ({ ...getParams(), taubinIterations: v }));
  bind(ui.sSdf, '', (v) => ({ ...getParams(), sdfBlend: v }));
  bind(ui.sFrontOp, '');
  bind(ui.sSideOp, '');
  bind(ui.sReliefAmt, '');
  ui.btnResetParams.addEventListener('click', () => {
    const next = { ...DEFAULT_SCULPT_PARAMS };
    setParams(next);
    syncParamSliders(ui, next);
    onRebuild();
  });
}

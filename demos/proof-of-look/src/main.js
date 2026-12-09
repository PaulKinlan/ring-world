import { QUALITY, Renderer } from './renderer.js';

const params = new URLSearchParams(location.search);
globalThis.__skip = params.get('skip') || ''; // debugging: comma-separated passes to skip
const deg = Math.PI / 180;

// A tuned ring (docs/design/01): radius 100,000 km, width 20,000 km, so the arch is a broad
// band overhead. Day and night are orbital: the star rises and sets.
const RING = { R: 1.0e8, W: 2.0e7, wallH: 1.0e6, atmTop: 100000 };

export const PRESETS = {
  'first-light': {
    label: 'First light, across the water',
    cam: [-5600, 0, 4135],
    yaw: 180,
    pitch: 7,
    fov: 62,
    sunEl: 7,
    sunAz: 25,
    clouds: 0.3,
    haze: 1.4,
    exposure: 1.0,
  },
  'into-the-star': {
    label: 'Into the star, backlit forest',
    cam: [-5600, 0, 4135],
    yaw: 15,
    pitch: 4,
    fov: 62,
    sunEl: 5,
    sunAz: 15,
    clouds: 0.45,
    haze: 1.4,
    exposure: 1.0,
  },
  'high-day': {
    label: 'High day over the water',
    cam: [-5600, 0, 4135],
    yaw: 200,
    pitch: 12,
    fov: 64,
    sunEl: 55,
    sunAz: 120,
    clouds: 0.55,
    haze: 0.8,
    exposure: 1.0,
  },
  'long-dusk': {
    label: 'Long dusk, arch still lit',
    cam: [-5600, 0, 4135],
    yaw: 180,
    pitch: 20,
    fov: 66,
    sunEl: 1.2,
    sunAz: 20,
    clouds: 0.35,
    haze: 2.0,
    exposure: 1.0,
  },
  ridge: {
    label: 'From above the shore',
    cam: [-5600, 500, 4300],
    yaw: 185,
    pitch: -4,
    fov: 60,
    sunEl: 12,
    sunAz: 40,
    clouds: 0.5,
    haze: 1.2,
    exposure: 1.0,
  },
};

const state = {
  pos: [0, 0, 0],
  yaw: 0,
  pitch: 0,
  fovY: 60 * deg,
  sunEl: 10,
  sunAz: 200,
  sunDir: [0, 0, 1],
  sunIlluminance: 22,
  sunTint: [1.0, 0.97, 0.92],
  sunRadius: 0.55 * deg,
  rayleigh: 1.0,
  mie: 1.0,
  mieG: 0.8,
  haze: 1.5,
  cloudCoverage: 0.45,
  cloudDensity: 1.0,
  cloudBase: 2300,
  cloudTop: 5200,
  ring: RING,
  waterLevel: 0,
  exposure: 1.2,
  bloom: 0.05,
  time: 0,
  windTime: 0,
  accumulate: true,
  grass: true,
  walk: true,
  eye: 1.7,
};

function sunFromAngles() {
  const e = state.sunEl * deg,
    a = state.sunAz * deg;
  state.sunDir = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
}

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  state.pos = [...p.cam];
  state.yaw = p.yaw * deg;
  state.pitch = p.pitch * deg;
  state.fovY = p.fov * deg;
  state.sunEl = p.sunEl;
  state.sunAz = p.sunAz;
  state.cloudCoverage = p.clouds;
  state.haze = p.haze;
  state.exposure = p.exposure;
  state.walk = p.cam[1] === 0;
  state.camLift = p.cam[1];
  sunFromAngles();
  syncUI();
}

// ---------- UI ----------
const $ = (id) => document.getElementById(id);
function showError(message) {
  document.body?.classList.add('has-error');
  const errEl = $('error');
  if (errEl) {
    errEl.textContent = message;
    errEl.hidden = false;
  } else {
    console.error(message);
  }
}

function syncUI() {
  $('sunEl').value = state.sunEl;
  $('sunAz').value = state.sunAz;
  $('clouds').value = state.cloudCoverage;
  $('haze').value = state.haze;
  $('exposure').value = state.exposure;
  $('walk').checked = state.walk;
}

async function main() {
  const canvas = $('view');
  if (!(canvas instanceof HTMLCanvasElement)) {
    showError('Missing #view canvas element.');
    return;
  }
  const rawQ = params.get('q') || params.get('quality') || 'hero';
  const qName = Object.hasOwn(QUALITY, rawQ) ? rawQ : 'hero';
  const r = new Renderer(canvas, qName, { offscreen: params.has('offscreen') });

  let disposed = false;
  let rafId = 0;
  let timerId = 0;
  let resizeObserver = null;
  const ac = new AbortController();

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    clearTimeout(timerId);
    resizeObserver?.disconnect();
    ac.abort();
    r.device?.destroy?.();
  };
  window.addEventListener('pagehide', cleanup, { signal: ac.signal });

  try {
    await r.init();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    showError(`${msg} This demo needs a recent Chrome with WebGPU.`);
    cleanup();
    return;
  }
  if (disposed) {
    cleanup();
    return;
  }
  window.__renderer = r;
  const fixedW = +params.get('w'),
    fixedH = +params.get('h');
  const size = () => {
    if (disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = fixedW || Math.round(canvas.clientWidth * dpr);
    const h = fixedH || Math.round(canvas.clientHeight * dpr);
    r.resize(w, h);
  };
  size();
  resizeObserver = new ResizeObserver(size);
  resizeObserver.observe(canvas);

  const presetSel = $('preset');
  for (const [k, p] of Object.entries(PRESETS)) presetSel.add(new Option(p.label, k));
  const rawPreset = params.get('preset') || 'first-light';
  const presetName = Object.hasOwn(PRESETS, rawPreset) ? rawPreset : 'first-light';
  presetSel.value = presetName;
  presetSel.onchange = () => applyPreset(presetSel.value);
  const qSel = $('quality');
  for (const [k, q] of Object.entries(QUALITY)) qSel.add(new Option(q.label, k));
  qSel.value = qName;
  qSel.onchange = () => {
    params.set('q', qSel.value);
    params.set('preset', presetSel.value);
    location.search = params.toString();
  };
  applyPreset(presetSel.value);
  if (params.get('cam')) {
    const c = params.get('cam').split(',').map(Number);
    if (c.length >= 5 && c.every(Number.isFinite)) {
      state.pos = [c[0], c[1], c[2]];
      state.yaw = c[3] * deg;
      state.pitch = c[4] * deg;
      state.walk = false;
    }
  }
  if (params.get('sun')) {
    const s = params.get('sun').split(',').map(Number);
    if (s.length >= 2 && Number.isFinite(s[0]) && Number.isFinite(s[1])) {
      state.sunEl = s[0];
      state.sunAz = s[1];
      sunFromAngles();
    }
  }
  for (const id of ['sunEl', 'sunAz'])
    $(id).oninput = () => {
      state[id] = +$(id).value;
      sunFromAngles();
    };
  $('clouds').oninput = () => {
    state.cloudCoverage = +$('clouds').value;
  };
  $('haze').oninput = () => {
    state.haze = +$('haze').value;
  };
  $('exposure').oninput = () => {
    state.exposure = +$('exposure').value;
  };
  $('walk').onchange = () => {
    state.walk = $('walk').checked;
    if (state.walk) state.camLift = 0;
  };
  $('animate').onchange = () => {
    state.animate = $('animate').checked;
  };
  $('grass').onchange = () => {
    state.grass = $('grass').checked;
  };
  $('hide').onclick = () => document.body.classList.toggle('clean');
  if (params.has('clean')) document.body.classList.add('clean');
  state.animate = !params.has('still');
  $('animate').checked = state.animate;

  // ---------- controls: drag to look, WASD to move, wheel for speed ----------
  const keys = new Set();
  let speed = 6,
    dragging = false,
    lx = 0,
    ly = 0;
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.target instanceof Element && e.target.tagName !== 'INPUT') keys.add(e.code);
      if (e.code === 'KeyH') document.body.classList.toggle('clean');
    },
    { signal: ac.signal },
  );
  window.addEventListener('keyup', (e) => keys.delete(e.code), { signal: ac.signal });
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      dragging = true;
      lx = e.clientX;
      ly = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    },
    { signal: ac.signal },
  );
  canvas.addEventListener(
    'pointerup',
    () => {
      dragging = false;
    },
    { signal: ac.signal },
  );
  canvas.addEventListener(
    'pointercancel',
    () => {
      dragging = false;
    },
    { signal: ac.signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!dragging) return;
      state.yaw -= (e.clientX - lx) * 0.0035 * (state.fovY / (60 * deg));
      state.pitch = Math.max(
        -1.5,
        Math.min(1.5, state.pitch - (e.clientY - ly) * 0.0035 * (state.fovY / (60 * deg))),
      );
      lx = e.clientX;
      ly = e.clientY;
    },
    { signal: ac.signal },
  );
  canvas.addEventListener(
    'wheel',
    (e) => {
      speed = Math.max(1, Math.min(5000, speed * Math.exp(-e.deltaY * 0.001)));
      e.preventDefault();
    },
    { passive: false, signal: ac.signal },
  );

  const stillFrames = +params.get('still') || 0;
  let last = performance.now(),
    fpsAcc = 0,
    fpsN = 0,
    fps = 0,
    frames = 0;
  let groundSettled = 0;
  const loop = () => {
    if (disposed) return;
    if (r.lostReason) {
      cleanup();
      showError(`${r.lostReason} This demo needs a recent Chrome with WebGPU.`);
      return;
    }
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fpsAcc += dt;
    fpsN++;
    if (fpsAcc > 0.5) {
      fps = fpsN / fpsAcc;
      fpsAcc = 0;
      fpsN = 0;
    }
    const fwd = [Math.sin(state.yaw), 0, Math.cos(state.yaw)];
    const right = [-Math.cos(state.yaw), 0, Math.sin(state.yaw)];
    const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 8 : 1;
    const mv = speed * boost * dt;
    if (keys.has('KeyW')) {
      state.pos[0] += fwd[0] * mv;
      state.pos[2] += fwd[2] * mv;
    }
    if (keys.has('KeyS')) {
      state.pos[0] -= fwd[0] * mv;
      state.pos[2] -= fwd[2] * mv;
    }
    if (keys.has('KeyD')) {
      state.pos[0] += right[0] * mv;
      state.pos[2] += right[2] * mv;
    }
    if (keys.has('KeyA')) {
      state.pos[0] -= right[0] * mv;
      state.pos[2] -= right[2] * mv;
    }
    if (keys.has('KeyE')) {
      state.pos[1] += mv;
      state.walk = false;
      $('walk').checked = false;
    }
    if (keys.has('KeyQ')) {
      state.pos[1] -= mv;
    }
    // stay above the ground; when walking, stand on it
    const g = Math.max(r.groundH, state.waterLevel);
    const want = g + state.eye + (state.camLift || 0);
    if (state.walk) {
      if (r.frameIndex > 2) {
        state.pos[1] += (want - state.pos[1]) * Math.min(1, dt * 12 + (groundSettled < 30 ? 1 : 0));
        groundSettled++;
      }
    } else if (state.pos[1] < g + 1.0) state.pos[1] = g + 1.0;
    if (state.animate) {
      state.time += dt;
      state.windTime += dt;
    }
    if (stillFrames && frames < 8) {
      state.pos[1] = Math.round(state.pos[1] * 100) / 100;
    }
    state.accumulate = !state.animate;
    // automatic exposure from the light actually falling on the ground (sky plus star)
    if (r.frameIndex % 20 === 3 && !r.ambPending) {
      r.ambPending = true;
      r.debugRead(r.ambBuf, 64)
        .then((a) => {
          r.ambPending = false;
          if (disposed) return;
          const lum = (i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
          const key = lum(0) + lum(12) * Math.max(state.sunDir[1], 0.0);
          const target = 4.0 / Math.max(key, 1e-3);
          if (!state.autoExp || Math.abs(target / state.autoExp - 1) > 0.05) state.autoExp = target;
        })
        .catch(() => {
          r.ambPending = false;
        });
    }
    state.exposureUsed = state.exposure * (state.autoExp || 0);

    try {
      r.frame(state);
    } catch (err) {
      cleanup();
      const msg = err instanceof Error ? err.message : String(err);
      showError(`WebGPU render error: ${msg}`);
      return;
    }
    frames++;
    if (stillFrames && frames > 10 && r.accumN >= stillFrames && !window.__ready) {
      const done = () => {
        window.__ready = true;
        document.title = 'ready';
      };
      if (r.offscreen) {
        r.readback()
          .then((img) => {
            if (disposed) return;
            const c2 = document.createElement('canvas');
            c2.width = img.width;
            c2.height = img.height;
            c2.style.cssText = 'position:fixed;inset:0;width:100%;height:100%';
            const ctx2d = c2.getContext('2d');
            if (ctx2d) ctx2d.putImageData(img, 0, 0);
            document.body.insertBefore(c2, canvas.nextSibling);
            done();
          })
          .catch((err) => {
            if (disposed) return;
            cleanup();
            const msg = err instanceof Error ? err.message : String(err);
            showError(`WebGPU readback error: ${msg}`);
          });
      } else done();
    }
    const gt = Object.entries(r.gpuTimes)
      .map(([k, v]) => `${k} ${v.toFixed(2)}`)
      .join(' · ');
    $('hud').textContent =
      `${fps.toFixed(0)} fps · ${r.rw}×${r.rh} internal · ${QUALITY[qName]?.label || qName}` +
      (gt ? `\nGPU ms: ${gt}` : '') +
      `\npos ${state.pos.map((v) => v.toFixed(0)).join(', ')} · yaw ${(state.yaw / deg).toFixed(0)}° pitch ${(state.pitch / deg).toFixed(0)}°` +
      (r.accumN > 0 ? ` · still, ${r.accumN} frames accumulated` : '') +
      (r.lastError ? `\nerror: ${r.lastError}` : '');
    if (disposed) return;
    if (r.offscreen) {
      r.device.queue
        .onSubmittedWorkDone()
        .then(() => {
          if (disposed) return;
          timerId = setTimeout(loop, 0);
        })
        .catch((err) => {
          if (disposed) return;
          cleanup();
          const msg = err instanceof Error ? err.message : String(err);
          showError(`WebGPU queue error: ${msg}`);
        });
    } else {
      rafId = requestAnimationFrame(loop);
    }
  };
  rafId = requestAnimationFrame(loop);
}

window.addEventListener('pageshow', (ev) => {
  if (ev.persisted) location.reload();
});

main().catch((e) => {
  const msg = e instanceof Error ? e.message : String(e);
  showError(`Failed to start demo: ${msg}`);
});

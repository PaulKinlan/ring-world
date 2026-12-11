// Workbench for task input-device-orientation (design 43): draws a horizon and a compass
// rose from the phone's attitude, and shows the look the game's camera would be given.
// Open /wb/input/orientation.html on a phone over HTTPS (`pnpm dev` serves HTTPS).
import { LOOK_PITCH_LIMIT_RAD, LOOK_RAD_PER_PX } from '@arcward/core';
import {
  createOrientationLook,
  isOrientationReading,
  type OrientationLook,
  orientationToQuat,
  type Quat,
  quatForward,
  quatUp,
  type Vec3,
} from '../src/index.ts';

const DEG = 180 / Math.PI;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const readout = $<HTMLPreElement>('readout');
const status = $<HTMLSpanElement>('status');
const startBtn = $<HTMLButtonElement>('start');
const recentreBtn = $<HTMLButtonElement>('recentre');
const stopBtn = $<HTMLButtonElement>('stop');
const smoothBox = $<HTMLInputElement>('smooth');

/** The camera the game would have: starts looking along heading 0, level. */
const view = { yaw: 0, pitch: 0 };
const last = { alpha: 0, beta: 0, gamma: 0, events: 0, hz: 0, hzT: 0, hzN: 0 };
const raw: Quat = [0, 0, 0, 1];
const fwd: Vec3 = [0, 0, 0];
const up: Vec3 = [0, 0, 0];
let roll = 0;
let look: OrientationLook | undefined;

const screenAngle = (): number => screen.orientation?.angle ?? 0;

function onReading(e: DeviceOrientationEvent): void {
  if (!isOrientationReading(e)) return;
  last.alpha = e.alpha ?? 0;
  last.beta = e.beta ?? 0;
  last.gamma = e.gamma ?? 0;
  last.events++;
  last.hzN++;
  const t = performance.now();
  if (t - last.hzT >= 1000) {
    last.hz = (last.hzN * 1000) / (t - last.hzT);
    last.hzT = t;
    last.hzN = 0;
  }
  if (orientationToQuat(e.alpha, e.beta, e.gamma, screenAngle(), raw)) {
    quatForward(raw, fwd);
    quatUp(raw, up);
    // Roll of the picture about the view direction: how far its right edge is off level.
    const rightZ = fwd[0] * up[1] - fwd[1] * up[0];
    roll = Math.atan2(rightZ, up[2]);
  }
}

function make(): OrientationLook {
  return createOrientationLook({
    target: window,
    smoothing: smoothBox.checked ? {} : false,
    onLook: (dx, dy) => {
      view.yaw += dx * LOOK_RAD_PER_PX;
      view.pitch = Math.min(
        LOOK_PITCH_LIMIT_RAD,
        Math.max(-LOOK_PITCH_LIMIT_RAD, view.pitch - dy * LOOK_RAD_PER_PX),
      );
    },
  });
}

async function start(): Promise<void> {
  const ask = (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> })
    .requestPermission;
  if (typeof ask === 'function') {
    try {
      const answer = await ask.call(DeviceOrientationEvent);
      // Safari answers granted or denied. Chrome answers from its sensor setting, which can
      // also be undecided; readings then still arrive if the setting allows them.
      if (answer === 'denied') {
        status.textContent = 'Motion sensors are blocked for this site.';
        return;
      }
    } catch (err) {
      status.textContent = `Permission failed: ${String(err)}`;
      return;
    }
  }
  look?.stop();
  look = make();
  look.start(view.yaw, view.pitch);
  window.addEventListener('deviceorientation', onReading);
  status.textContent = 'Following the phone. No readings yet means this device has no sensor.';
  recentreBtn.disabled = false;
  stopBtn.disabled = false;
}

startBtn.addEventListener('click', () => void start());
recentreBtn.addEventListener('click', () => look?.recentre(view.yaw, view.pitch));
stopBtn.addEventListener('click', () => {
  look?.stop();
  window.removeEventListener('deviceorientation', onReading);
  status.textContent = 'Stopped.';
  recentreBtn.disabled = true;
  stopBtn.disabled = true;
});
smoothBox.addEventListener('change', () => {
  if (!look?.active) return;
  look.stop();
  look = make();
  look.start(view.yaw, view.pitch);
});

const ROSE = ['N', 'E', 'S', 'W'];

function draw(): void {
  requestAnimationFrame(draw);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx || w === 0 || h === 0) return;
  // About a 60 degree vertical field of view.
  const pxPerRad = h / (60 / DEG);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  // Right edge down (negative roll) shows the real horizon higher on the right.
  ctx.rotate(roll);
  const horizonY = view.pitch * pxPerRad;
  const far = Math.hypot(w, h) * 2;
  ctx.fillStyle = '#2b5a94';
  ctx.fillRect(-far, horizonY - far * 2, far * 2, far * 2);
  ctx.fillStyle = '#3d5a2a';
  ctx.fillRect(-far, horizonY, far * 2, far * 2);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.moveTo(-far, horizonY);
  ctx.lineTo(far, horizonY);
  ctx.stroke();
  // Heading ticks along the horizon every 15 degrees, letters at the quarters.
  ctx.fillStyle = '#f8fafc';
  ctx.font = `${14 * dpr}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  for (let deg = 0; deg < 360; deg += 15) {
    let d = deg / DEG - view.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > 1.2) continue;
    const x = Math.tan(d) * pxPerRad;
    const tall = deg % 90 === 0 ? 14 : 7;
    ctx.fillRect(x - dpr, horizonY - tall * dpr, 2 * dpr, tall * dpr);
    if (deg % 90 === 0) ctx.fillText(ROSE[deg / 90] ?? '', x, horizonY - 20 * dpr);
    else if (deg % 45 === 0) ctx.fillText(String(deg), x, horizonY - 12 * dpr);
  }
  ctx.restore();

  // The view's centre mark.
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 18 * dpr, h / 2);
  ctx.lineTo(w / 2 - 6 * dpr, h / 2);
  ctx.moveTo(w / 2 + 6 * dpr, h / 2);
  ctx.lineTo(w / 2 + 18 * dpr, h / 2);
  ctx.stroke();

  // Compass rose, bottom left: north turns against the view's heading.
  const r = Math.min(w, h) * 0.16;
  const cx = r + 14 * dpr;
  const cy = h - r - 14 * dpr;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = 'rgba(11,15,22,0.7)';
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = dpr;
  ctx.stroke();
  ctx.rotate(-view.yaw);
  ctx.fillStyle = '#f8fafc';
  ctx.font = `${12 * dpr}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 4; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 2);
    ctx.fillText(ROSE[i] ?? '', 0, -r + 10 * dpr);
    ctx.restore();
  }
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.moveTo(0, -r + 20 * dpr);
  ctx.lineTo(5 * dpr, 0);
  ctx.lineTo(-5 * dpr, 0);
  ctx.fill();
  ctx.restore();

  const at = look?.attitude();
  const f = (v: number, n = 1): string => v.toFixed(n).padStart(7);
  readout.textContent = [
    `reading  alpha ${f(last.alpha)}  beta ${f(last.beta)}  gamma ${f(last.gamma)}  screen ${screenAngle()}`,
    `phone    heading ${f((at?.heading ?? 0) * DEG)}  pitch ${f((at?.pitch ?? 0) * DEG)}  roll ${f(roll * DEG)}`,
    `view     heading ${f((((view.yaw * DEG) % 360) + 360) % 360)}  pitch ${f(view.pitch * DEG)}`,
    `events   ${last.events}  (${last.hz.toFixed(0)} per second)`,
  ].join('\n');
}
requestAnimationFrame(draw);

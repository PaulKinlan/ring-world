import { setTelemetry, telemetryEnabled } from '@arcward/obs';

export function setTelemetryConsent(on: boolean) {
  setTelemetry(on);
  let cookie = '';
  try {
    cookie = document.cookie;
  } catch {
    // Ignore restricted cookie access (e.g. sandboxed iframe).
  }
  const stored = telemetryEnabled({ search: '', cookie, gpc: false }) === on;
  let url: URL;
  try {
    url = new URL(location.href);
  } catch {
    location.reload();
    return;
  }
  const existing = url.searchParams.get('telemetry');
  if (!stored) {
    url.searchParams.set('telemetry', on ? 'on' : 'off');
  } else if (existing !== null) {
    url.searchParams.delete('telemetry');
  } else {
    location.reload();
    return;
  }
  const nextPath = `${url.pathname}${url.search}${url.hash}`;
  const curPath = `${location.pathname}${location.search}${location.hash}`;
  if (nextPath !== curPath) {
    location.assign(nextPath);
  } else {
    location.reload();
  }
}

/** Match obs.start's coarse buckets without storing a user agent or session in AE. */
export function platformClass(ua: string): string {
  return ua.includes('Android')
    ? 'Android'
    : (/iPhone|iPad|Windows|CrOS|Macintosh|Linux/.exec(ua)?.[0] ?? '');
}

/** GPU description reduced to vendor-level class for Analytics Engine blobs. */
export function gpuClass(gpu: string): string {
  if (typeof gpu !== 'string') return 'unknown';
  return (
    gpu
      .split(/[\s/:]/)[0]
      ?.toLowerCase()
      .slice(0, 32) || 'unknown'
  );
}

/** Read the optional ring class from the address, not the ring name. */
export function ringClass(address: string): string {
  if (typeof address !== 'string') return '';
  const m = /[?&;]class=([a-z0-9-]{1,32})/i.exec(address);
  return m?.[1] ?? '';
}

/** Canonical IPv6 /48, or the selected IPv4 prefix for native and mapped addresses. */
export function networkPrefix(ip: string, ipv4Bits: 24 | 32): string | null {
  if (!ip.includes(':')) {
    const bytes = ip.split('.');
    if (bytes.length !== 4 || bytes.some((b) => !/^\d{1,3}$/.test(b) || Number(b) > 255))
      return null;
    return bytes
      .slice(0, ipv4Bits / 8)
      .map(Number)
      .join('.');
  }
  // Let the URL parser validate IPv6 and canonicalize embedded IPv4 and leading zeros.
  if (!/^[a-f\d:.]+$/i.test(ip)) return null;
  let address: string;
  try {
    address = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [left, right] = address.split('::');
  const words = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  while (words.length + tail.length < 8) words.push('0');
  words.push(...tail);
  if (words.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    // IPv4-mapped IPv6 must share the native IPv4 bucket.
    const high = Number.parseInt(words[6] ?? '', 16);
    const low = Number.parseInt(words[7] ?? '', 16);
    return [high >> 8, high & 255, low >> 8, low & 255].slice(0, ipv4Bits / 8).join('.');
  }
  return words.slice(0, 3).join(':');
}

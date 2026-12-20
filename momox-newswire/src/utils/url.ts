/**
 * MomoX NewsWire v1.0 — URL Validation (SSRF Protection), Canonicalization & Hashing
 */

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
  '0.0.0.0',
]);

const TRACKING_PARAM_PREFIXES = ['utm_', 'mc_', 'ga_', 'fb_', 'ig_', 'oly_'];
const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'yclid',
  'ref',
  'ref_src',
  'ref_url',
  'source',
  's',
  'share',
  'cmpid',
  'icid',
  'ocid',
  'ncid',
  'taid',
]);

export interface UrlValidationResult {
  valid: boolean;
  reason?: string;
  url?: URL;
}

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b] = nums as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && nums[2] === 0) return true; // 192.0.0.0/24 IETF
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIPv6(hostname: string): boolean {
  const cleaned = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleaned.includes(':')) return false;

  if (cleaned === '::' || cleaned === '::1') return true;
  if (cleaned.startsWith('fe80:') || cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
    return true; // Link-local fe80::/10
  }
  if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
    return true; // Unique local fc00::/7
  }
  if (cleaned.startsWith('ff')) {
    return true; // Multicast
  }
  // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (cleaned.startsWith('::ffff:')) {
    const rest = cleaned.slice(7);
    if (rest.includes('.')) {
      return isPrivateOrReservedIPv4(rest);
    }
    // Block all hex-form IPv4-mapped addresses conservatively
    return true;
  }
  return false;
}

/**
 * Validates an external feed, article, or image URL against SSRF and unsafe schemes.
 */
export function validateExternalUrl(rawUrl: string): UrlValidationResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'URL is empty' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { valid: false, reason: 'URL exceeds maximum length (2048 chars)' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Invalid URL syntax' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded credentials in URL are not allowed' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { valid: false, reason: 'Missing hostname' };
  }

  if (BLOCKED_HOSTNAMES.has(host)) {
    return { valid: false, reason: `Blocked internal hostname: ${host}` };
  }

  if (
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.localdomain')
  ) {
    return { valid: false, reason: `Blocked internal domain suffix: ${host}` };
  }

  // Block integer/hex/octal obfuscated IPv4 (e.g. http://2130706433 or http://0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return { valid: false, reason: 'Numeric/obfuscated IP hostnames are not allowed' };
  }

  if (isPrivateOrReservedIPv4(host)) {
    return { valid: false, reason: 'Private or reserved IPv4 address is not allowed' };
  }

  if (isPrivateOrReservedIPv6(host)) {
    return { valid: false, reason: 'Private or reserved IPv6 address is not allowed' };
  }

  // Require at least one dot for non-IPv6 public domains
  if (!host.includes('.') && !host.includes(':')) {
    return { valid: false, reason: 'Single-label internal hostnames are not allowed' };
  }

  // Block non-standard sensitive ports if explicitly specified
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return { valid: false, reason: `Non-standard port blocked: ${parsed.port}` };
  }

  return { valid: true, url: parsed };
}

/**
 * Canonicalizes an article URL by stripping tracking query parameters,
 * fragments, default ports, and trailing slashes for reliable deduplication.
 */
export function canonicalizeUrl(rawUrl: string): string {
  const check = validateExternalUrl(rawUrl);
  if (!check.valid || !check.url) {
    return rawUrl.trim();
  }
  const url = new URL(check.url.toString());
  url.hash = '';
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');

  const keptParams: Array<[string, string]> = [];
  for (const [key, value] of url.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower)) continue;
    if (TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;
    keptParams.push([key, value]);
  }
  keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

  url.search = '';
  for (const [k, v] of keptParams) {
    url.searchParams.append(k, v);
  }

  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }

  return url.toString();
}

/**
 * Normalizes a headline for cross-feed duplicate detection.
 */
export function normalizeTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Computes a lowercase hex SHA-256 digest using Web Crypto API.
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Constant-time string comparison (prevents timing attacks on webhook secret verification).
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

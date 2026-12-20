/**
 * MomoX NewsWire v1.0 — Safe RSS/Atom HTTP Fetcher
 * Enforces SSRF validation, manual redirect verification, response byte caps,
 * AbortController timeouts, conditional GET (ETag/Last-Modified), and bounded retries.
 */

import {
  DEFAULT_FEED_TIMEOUT_MS,
  MAX_FEED_RESPONSE_BYTES,
  MAX_REDIRECTS,
  USER_AGENT,
} from '../constants';
import { validateExternalUrl } from '../utils/url';
import { parseFeedXml, type ParsedFeedResult } from './parser';

export interface FetchFeedOptions {
  etag?: string | null;
  lastModified?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export interface FetchFeedOutcome {
  ok: boolean;
  notModified?: boolean;
  status?: number;
  etag?: string | null;
  lastModified?: string | null;
  parsed?: ParsedFeedResult;
  error?: string;
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Feed response exceeds maximum size limit (${maxBytes} bytes)`);
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error(`Feed response exceeds maximum size limit (${maxBytes} bytes)`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Feed response exceeded maximum size limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(combined);
}

async function fetchSingleAttempt(
  initialUrl: string,
  options: Required<Pick<FetchFeedOptions, 'timeoutMs' | 'maxBytes'>> & {
    etag?: string | null;
    lastModified?: string | null;
    fetchImpl: typeof fetch;
  },
): Promise<FetchFeedOutcome> {
  let currentUrl = initialUrl;

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    const check = validateExternalUrl(currentUrl);
    if (!check.valid || !check.url) {
      return { ok: false, error: `Blocked URL: ${check.reason ?? 'invalid'}` };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);

    try {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1',
      };
      if (redirectCount === 0) {
        if (options.etag) headers['If-None-Match'] = options.etag;
        if (options.lastModified) headers['If-Modified-Since'] = options.lastModified;
      }

      const response = await options.fetchImpl(check.url.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status === 304) {
        return {
          ok: true,
          notModified: true,
          status: 304,
          etag: response.headers.get('etag') ?? options.etag ?? null,
          lastModified: response.headers.get('last-modified') ?? options.lastModified ?? null,
        };
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return { ok: false, status: response.status, error: 'Redirect missing Location header' };
        }
        if (redirectCount >= MAX_REDIRECTS) {
          return { ok: false, status: response.status, error: `Exceeded max redirects (${MAX_REDIRECTS})` };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, check.url).toString();
        } catch {
          return { ok: false, status: response.status, error: 'Invalid redirect target URL' };
        }
        const nextCheck = validateExternalUrl(nextUrl);
        if (!nextCheck.valid) {
          return { ok: false, status: response.status, error: `Unsafe redirect blocked: ${nextCheck.reason}` };
        }
        currentUrl = nextUrl;
        continue;
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          error: `HTTP ${response.status} ${response.statusText || ''}`.trim(),
        };
      }

      const xmlText = await readResponseWithLimit(response, options.maxBytes);
      const parsed = parseFeedXml(xmlText, currentUrl);

      if (parsed.format === 'unknown') {
        return {
          ok: false,
          status: response.status,
          error: 'Response is not a valid RSS or Atom feed',
        };
      }

      return {
        ok: true,
        status: response.status,
        etag: response.headers.get('etag'),
        lastModified: response.headers.get('last-modified'),
        parsed,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        error: isAbort ? `Feed request timed out after ${options.timeoutMs}ms` : msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, error: 'Exceeded maximum redirects' };
}

function isRetryableOutcome(outcome: FetchFeedOutcome): boolean {
  if (outcome.ok) return false;
  if (outcome.error?.startsWith('Blocked URL') || outcome.error?.startsWith('Unsafe redirect')) {
    return false;
  }
  if (outcome.status && outcome.status >= 400 && outcome.status < 500 && outcome.status !== 429) {
    return false;
  }
  return true;
}

/**
 * Fetches and parses a feed with bounded retries and exponential backoff.
 */
export async function fetchFeedSafe(
  feedUrl: string,
  options: FetchFeedOptions = {},
): Promise<FetchFeedOutcome> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FEED_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_FEED_RESPONSE_BYTES;
  const maxRetries = Math.min(Math.max(options.maxRetries ?? 2, 0), 3);
  const fetchImpl = options.fetchImpl ?? fetch;

  let lastOutcome: FetchFeedOutcome = { ok: false, error: 'Not attempted' };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastOutcome = await fetchSingleAttempt(feedUrl, {
      timeoutMs,
      maxBytes,
      etag: options.etag,
      lastModified: options.lastModified,
      fetchImpl,
    });

    if (lastOutcome.ok || !isRetryableOutcome(lastOutcome) || attempt === maxRetries) {
      return lastOutcome;
    }

    const backoffMs = Math.min(400 * 2 ** attempt, 2000);
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }

  return lastOutcome;
}

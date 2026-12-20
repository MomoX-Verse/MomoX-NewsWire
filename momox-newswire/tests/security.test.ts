import { describe, expect, it } from 'vitest';
import {
  decodeHtmlEntities,
  escapeTelegramHtml,
  stripHtmlToPlainText,
  truncateTelegramHtml,
} from '../src/utils/html';
import { redactSecrets } from '../src/utils/logger';
import {
  canonicalizeUrl,
  normalizeTitleForDedup,
  sha256Hex,
  timingSafeEqual,
  validateExternalUrl,
} from '../src/utils/url';

describe('SSRF & External URL Validation', () => {
  it('allows valid public HTTPS and HTTP URLs', () => {
    expect(validateExternalUrl('https://feeds.bbci.co.uk/news/world/rss.xml').valid).toBe(true);
    expect(validateExternalUrl('http://example.com/feed.xml').valid).toBe(true);
  });

  it('blocks localhost, private IPv4, metadata IPs, IPv6 loopback, and obfuscated IPs', () => {
    const unsafeUrls = [
      'http://localhost/feed.xml',
      'http://127.0.0.1/admin',
      'http://10.0.0.5/internal.xml',
      'http://172.16.0.1/rss',
      'http://192.168.1.10/rss',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/cgnat',
      'http://[::1]/rss',
      'http://[fe80::1]/rss',
      'http://[fc00::1]/rss',
      'http://[::ffff:127.0.0.1]/rss',
      'http://2130706433/rss',
      'http://0x7f000001/rss',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://service.local/rss',
      'http://user:pass@example.com/rss',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://example.com:8443/rss',
    ];

    for (const u of unsafeUrls) {
      expect(validateExternalUrl(u).valid, `Expected ${u} to be blocked`).toBe(false);
    }
  });

  it('canonicalizes URLs by removing tracking params, www, hash, and trailing slashes', () => {
    const a = canonicalizeUrl('https://www.Example.com/news/story-1/?utm_source=twitter&fbclid=abc&id=42#top');
    const b = canonicalizeUrl('https://example.com/news/story-1?id=42');
    expect(a).toBe(b);
  });

  it('normalizes headlines and hashes deterministically', async () => {
    const n1 = normalizeTitleForDedup('Breaking: AI Chip Launch — 2026!');
    const n2 = normalizeTitleForDedup('breaking ai chip launch 2026');
    expect(n1).toBe(n2);
    const h1 = await sha256Hex(n1);
    const h2 = await sha256Hex(n2);
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
  });

  it('compares webhook secrets in constant time', () => {
    expect(timingSafeEqual('secret-abc-123', 'secret-abc-123')).toBe(true);
    expect(timingSafeEqual('secret-abc-123', 'secret-abc-124')).toBe(false);
    expect(timingSafeEqual('short', 'much-longer-secret')).toBe(false);
  });
});

describe('HTML Sanitization, Escaping & Secret Redaction', () => {
  it('strips scripts/tags and decodes HTML entities cleanly', () => {
    const dirty = '<p>Hello <b>World</b> &amp; &quot;Friends&quot; <script>alert(1)</script></p>';
    expect(stripHtmlToPlainText(dirty)).toBe('Hello World & "Friends"');
    expect(decodeHtmlEntities('&#8377;500 &mdash; &#x26A1;')).toBe('₹500 — ⚡');
  });

  it('escapes HTML safely for Telegram parse_mode=HTML', () => {
    expect(escapeTelegramHtml('<script>& "test" >')).toBe('&lt;script&gt;&amp; &quot;test&quot; &gt;');
  });

  it('truncates Telegram HTML without leaving unclosed tags', () => {
    const html = '<b>' + 'A'.repeat(200) + '</b>';
    const truncated = truncateTelegramHtml(html, 80);
    expect(truncated.length).toBeLessThanOrEqual(80);
    expect(truncated.endsWith('</b>')).toBe(true);
  });

  it('redacts Telegram bot tokens and custom secrets from logs', () => {
    const token = '123456789:AAHfakeTokenValue_1234567890abcdef';
    const log = `POST https://api.telegram.org/bot${token}/sendMessage secret=mySuperSecretValue`;
    const clean = redactSecrets(log, ['mySuperSecretValue']);
    expect(clean).not.toContain(token);
    expect(clean).not.toContain('mySuperSecretValue');
    expect(clean).toContain('/bot[REDACTED]/');
  });
});

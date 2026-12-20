import { describe, expect, it } from 'vitest';
import {
  BRANDING_MESSAGE_HTML,
  TELEGRAM_MAX_CAPTION_LENGTH,
  TELEGRAM_MAX_MESSAGE_LENGTH,
} from '../src/constants';
import { formatArticleForTelegram } from '../src/telegram/formatter';
import type { EnrichedArticle } from '../src/types';
import { isBrandingDue, isIntervalDue, isWithinQuietHours } from '../src/utils/time';

describe('UTC Time, Quiet Hours & 72-Hour Branding Cadence', () => {
  it('handles same-day and overnight UTC quiet hours accurately', () => {
    const at23 = new Date('2026-12-20T23:30:00Z');
    const at03 = new Date('2026-12-20T03:15:00Z');
    const at12 = new Date('2026-12-20T12:00:00Z');

    // Overnight 22:00-06:00 UTC
    expect(isWithinQuietHours('22:00', '06:00', at23)).toBe(true);
    expect(isWithinQuietHours('22:00', '06:00', at03)).toBe(true);
    expect(isWithinQuietHours('22:00', '06:00', at12)).toBe(false);

    // Same-day 10:00-14:00 UTC
    expect(isWithinQuietHours('10:00', '14:00', at12)).toBe(true);
    expect(isWithinQuietHours('10:00', '14:00', at23)).toBe(false);
  });

  it('enforces exact 72-hour branding cadence', () => {
    const start = new Date('2026-12-20T00:00:00Z');
    const at71h = new Date(start.getTime() + 71 * 3_600_000);
    const at72h = new Date(start.getTime() + 72 * 3_600_000);

    expect(isBrandingDue(null, 72, start)).toBe(true);
    expect(isBrandingDue(start.toISOString(), 72, at71h)).toBe(false);
    expect(isBrandingDue(start.toISOString(), 72, at72h)).toBe(true);
  });

  it('evaluates per-channel run intervals properly', () => {
    const base = new Date('2026-12-20T10:00:00Z');
    expect(isIntervalDue(base.toISOString(), 15, new Date('2026-12-20T10:05:00Z'))).toBe(false);
    expect(isIntervalDue(base.toISOString(), 15, new Date('2026-12-20T10:15:00Z'))).toBe(true);
  });
});

describe('Telegram Formatter & Exact Branding Message', () => {
  it('matches the exact required MomoX Verse branding message with clickable owner link', () => {
    expect(BRANDING_MESSAGE_HTML).toBe(
      '⚡ Powered by MomoX Verse | MomoX NewsWire | Owner: <a href="https://t.me/Its_MomoSama">@Its_MomoSama</a>',
    );
  });

  it('escapes unsafe HTML in article fields and enforces Telegram length limits', () => {
    const article: EnrichedArticle = {
      feedId: 1,
      feedName: 'Tech <Daily>',
      sourceAttribution: 'Tech & Co',
      sourceSiteUrl: 'https://tech.example.com/',
      category: 'tech',
      title: 'Quantum <Breakthrough> ' + 'X'.repeat(1200),
      excerpt: 'Short excerpt & details <script>bad()</script>',
      articleUrl: 'https://tech.example.com/story',
      canonicalUrl: 'https://tech.example.com/story',
      urlHash: 'h1',
      titleHash: 'h2',
      guidHash: null,
      publishedAt: '2026-12-20T14:00:00.000Z',
      thumbnailUrl: null,
      isBreaking: true,
    };

    const formatted = formatArticleForTelegram(article, 'default', true);
    expect(formatted.messageHtml).toContain('🚨 <b>BREAKING</b>');
    expect(formatted.messageHtml).toContain('&lt;Breakthrough&gt;');
    expect(formatted.messageHtml).not.toContain('<script>');
    expect(formatted.messageHtml.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_LENGTH);
    expect(formatted.captionHtml.length).toBeLessThanOrEqual(TELEGRAM_MAX_CAPTION_LENGTH);
  });
});

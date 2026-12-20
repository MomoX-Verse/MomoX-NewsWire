/**
 * MomoX NewsWire v1.1 — Application Constants & Branding
 * Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)
 * License: MIT
 */

export const APP_NAME = 'MomoX NewsWire';
export const APP_VERSION = '1.1.0';
export const BRAND_NAME = 'MomoX Verse';
export const OWNER_HANDLE = '@Its_MomoSama';
export const OWNER_URL = 'https://t.me/Its_MomoSama';

/**
 * Exact branding message sent automatically once every 72 hours per channel
 * (enabled by default, configurable per channel, persistently tracked in D1).
 */
export const BRANDING_MESSAGE_HTML =
  `⚡ Powered by ${BRAND_NAME} | ${APP_NAME} | Owner: <a href="${OWNER_URL}">${OWNER_HANDLE}</a>`;

export const BUILTIN_CATEGORIES = [
  'india',
  'world',
  'tech',
  'business',
  'science',
  'sports',
  'entertainment',
  'gaming',
  'crypto',
] as const;

export const CATEGORY_EMOJI: Record<string, string> = {
  india: '🇮🇳',
  world: '🌍',
  tech: '💻',
  business: '📈',
  science: '🔬',
  sports: '🏆',
  entertainment: '🎬',
  gaming: '🎮',
  crypto: '₿',
};

export const DEFAULT_BREAKING_KEYWORDS = [
  'breaking',
  'urgent',
  'just in',
  'alert',
  'flash',
];

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_MAX_CAPTION_LENGTH = 1024;
export const MAX_EXCERPT_LENGTH = 280;
export const MAX_FEED_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap per feed
export const MAX_REDIRECTS = 3;
export const DEFAULT_FEED_TIMEOUT_MS = 10_000;
export const DEFAULT_TELEGRAM_TIMEOUT_MS = 12_000;
export const DEFAULT_BRANDING_INTERVAL_HOURS = 72;
export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_MAX_ARTICLE_AGE_HOURS = 24;
export const CRON_LOCK_NAME = 'newswire_publish_cycle';
export const CRON_LOCK_TTL_SECONDS = 240; // 4-minute lease
export const DELIVERY_CLAIM_TTL_SECONDS = 180; // 3-minute per-delivery processing lease
export const DEFAULT_MAX_DELIVERY_ATTEMPTS = 5;

export const TEMPLATE_PRESETS: Record<string, string> = {
  default:
    '{breaking_badge}{category_emoji} <b>{title}</b>\n\n{excerpt}\n\n📰 Source: <a href="{source_url}">{source_name}</a> | <a href="{article_url}">Read full article →</a>\n🕒 {published_at}',
  compact:
    '{breaking_badge}{category_emoji} <b>{title}</b>\n📰 <a href="{article_url}">{source_name}</a> · {published_at}',
  detailed:
    '{breaking_badge}{category_emoji} <b>[{category}] {title}</b>\n\n{excerpt}\n\n🔗 <a href="{article_url}">Original Article</a>\n📰 Publisher: <a href="{source_url}">{source_name}</a>\n🕒 Published (UTC): {published_at}',
};

export const USER_AGENT = `${APP_NAME}/${APP_VERSION} (+${OWNER_URL}; RSS/Atom Syndication Client)`;

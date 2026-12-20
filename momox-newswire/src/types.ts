/**
 * MomoX NewsWire v1.1 — Core TypeScript Types
 * Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)
 * License: MIT
 */

export interface Env {
  DB: D1Database;
  // Secrets (configured via `wrangler secret put` or `.dev.vars`)
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_USER_IDS: string;

  // Non-sensitive runtime vars from wrangler.toml
  APP_NAME?: string;
  APP_VERSION?: string;
  BRAND_NAME?: string;
  OWNER_HANDLE?: string;
  OWNER_URL?: string;
  DEFAULT_RETENTION_DAYS?: string;
  DEFAULT_MAX_ARTICLE_AGE_HOURS?: string;
  DEFAULT_BRANDING_INTERVAL_HOURS?: string;
  MAX_FEEDS_PER_RUN?: string;
  FEED_FETCH_TIMEOUT_MS?: string;
  TELEGRAM_TIMEOUT_MS?: string;
  LOG_LEVEL?: string;
}

export type NewsCategory =
  | 'india'
  | 'world'
  | 'tech'
  | 'business'
  | 'science'
  | 'sports'
  | 'entertainment'
  | 'gaming'
  | 'crypto'
  | string;

export interface ChannelRecord {
  channel_id: string;
  title: string;
  enabled: number;
  paused: number;
  categories_json: string;
  include_keywords_json: string;
  exclude_keywords_json: string;
  breaking_keywords_json: string;
  interval_minutes: number;
  max_posts_per_run: number;
  max_posts_per_day: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  template: string;
  enable_thumbnails: number;
  enable_breaking_alerts: number;
  branding_enabled: number;
  branding_interval_hours: number;
  last_branding_sent_at: string | null;
  last_run_at: string | null;
  seeded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelConfig {
  channelId: string;
  title: string;
  enabled: boolean;
  paused: boolean;
  categories: string[];
  includeKeywords: string[];
  excludeKeywords: string[];
  breakingKeywords: string[];
  intervalMinutes: number;
  maxPostsPerRun: number;
  maxPostsPerDay: number;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  template: string;
  enableThumbnails: boolean;
  enableBreakingAlerts: boolean;
  brandingEnabled: boolean;
  brandingIntervalHours: number;
  lastBrandingSentAt: string | null;
  lastRunAt: string | null;
  seededAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FeedRecord {
  id: number;
  slug: string;
  name: string;
  category: string;
  feed_url: string;
  site_url: string;
  format: 'rss' | 'atom';
  language: string;
  attribution: string;
  enabled: number;
  is_builtin: number;
  etag: string | null;
  last_modified: string | null;
  last_fetched_at: string | null;
  last_success_at: string | null;
  consecutive_failures: number;
  next_retry_after: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ParsedFeedItem {
  title: string;
  link: string;
  guid: string | null;
  excerpt: string;
  publishedAt: string | null; // UTC ISO-8601
  thumbnailUrl: string | null;
  categories: string[];
}

export interface EnrichedArticle {
  feedId: number;
  feedName: string;
  sourceAttribution: string;
  sourceSiteUrl: string;
  category: string;
  title: string;
  excerpt: string;
  articleUrl: string;
  canonicalUrl: string;
  urlHash: string;
  titleHash: string;
  guidHash: string | null;
  publishedAt: string; // UTC ISO-8601
  thumbnailUrl: string | null;
  isBreaking: boolean;
}

export interface IngestedArticleRecord {
  id: number;
  feed_id: number;
  feed_name: string;
  source_attribution: string;
  source_site_url: string;
  category: string;
  title: string;
  excerpt: string;
  article_url: string;
  canonical_url: string;
  url_hash: string;
  title_hash: string;
  guid_hash: string | null;
  thumbnail_url: string | null;
  published_at: string;
  ingested_at: string;
}

export type DeliveryStatus = 'pending' | 'processing' | 'delivered' | 'failed' | 'skipped';

export interface ChannelDeliveryRecord {
  id: number;
  channel_id: string;
  article_id: number;
  url_hash: string;
  title_hash: string;
  guid_hash: string | null;
  is_breaking: number;
  status: DeliveryStatus;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string;
  claimed_by: string | null;
  claim_expires_at: string | null;
  telegram_message_id: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PendingDeliveryWithArticle {
  delivery: ChannelDeliveryRecord;
  article: EnrichedArticle;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

export interface TelegramMessage {
  message_id: number;
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    username?: string;
  };
  chat: {
    id: number;
    type: 'private' | 'group' | 'supergroup' | 'channel';
    title?: string;
    username?: string;
  };
  date: number;
  text?: string;
}

export interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: {
    retry_after?: number;
    migrate_to_chat_id?: number;
  };
}

export interface TelegramChatMember {
  status: 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked';
  can_post_messages?: boolean;
}

export interface RunSummary {
  runId: string;
  startedAt: string;
  finishedAt: string;
  skippedDueToLock: boolean;
  feedsFetched: number;
  feedsFailed: number;
  channelsProcessed: number;
  articlesEnqueued: number;
  articlesPublished: number;
  articlesSeeded: number;
  deliveriesFailed: number;
  brandingMessagesSent: number;
  prunedRecords: number;
}

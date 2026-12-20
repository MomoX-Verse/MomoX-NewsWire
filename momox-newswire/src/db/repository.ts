/**
 * MomoX NewsWire v1.1 — Cloudflare D1 Repository
 * Encapsulates all persistent state: channels, feeds, durable ingested articles,
 * per-channel delivery queue with atomic lease claims, per-feed baselines,
 * deduplicated history, 72h branding tracking, distributed cron locks, and retention.
 */

import {
  DEFAULT_BRANDING_INTERVAL_HOURS,
  DEFAULT_BREAKING_KEYWORDS,
  DEFAULT_MAX_DELIVERY_ATTEMPTS,
  DEFAULT_RETENTION_DAYS,
} from '../constants';
import type {
  ChannelConfig,
  ChannelDeliveryRecord,
  ChannelRecord,
  EnrichedArticle,
  FeedRecord,
  IngestedArticleRecord,
  PendingDeliveryWithArticle,
} from '../types';
import { addSecondsIso, nowUtcIso, startOfUtcDayIso } from '../utils/time';

function parseStringArray(json: string, fallback: string[] = []): string[] {
  try {
    const parsed = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function mapChannelRecord(row: ChannelRecord): ChannelConfig {
  return {
    channelId: row.channel_id,
    title: row.title,
    enabled: row.enabled === 1,
    paused: row.paused === 1,
    categories: parseStringArray(row.categories_json, ['world', 'tech']),
    includeKeywords: parseStringArray(row.include_keywords_json, []),
    excludeKeywords: parseStringArray(row.exclude_keywords_json, []),
    breakingKeywords: parseStringArray(row.breaking_keywords_json, DEFAULT_BREAKING_KEYWORDS),
    intervalMinutes: row.interval_minutes,
    maxPostsPerRun: row.max_posts_per_run,
    maxPostsPerDay: row.max_posts_per_day,
    quietHoursStart: row.quiet_hours_start,
    quietHoursEnd: row.quiet_hours_end,
    template: row.template,
    enableThumbnails: row.enable_thumbnails === 1,
    enableBreakingAlerts: row.enable_breaking_alerts === 1,
    brandingEnabled: row.branding_enabled === 1,
    brandingIntervalHours: row.branding_interval_hours,
    lastBrandingSentAt: row.last_branding_sent_at,
    lastRunAt: row.last_run_at,
    seededAt: row.seeded_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapIngestedToEnriched(
  row: IngestedArticleRecord,
  isBreaking = false,
): EnrichedArticle {
  return {
    feedId: row.feed_id,
    feedName: row.feed_name,
    sourceAttribution: row.source_attribution,
    sourceSiteUrl: row.source_site_url,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    articleUrl: row.article_url,
    canonicalUrl: row.canonical_url,
    urlHash: row.url_hash,
    titleHash: row.title_hash,
    guidHash: row.guid_hash,
    publishedAt: row.published_at,
    thumbnailUrl: row.thumbnail_url,
    isBreaking,
  };
}

interface DeliveryJoinRow extends ChannelDeliveryRecord {
  a_feed_id: number;
  a_feed_name: string;
  a_source_attribution: string;
  a_source_site_url: string;
  a_category: string;
  a_title: string;
  a_excerpt: string;
  a_article_url: string;
  a_canonical_url: string;
  a_thumbnail_url: string | null;
  a_published_at: string;
}

export class NewsWireRepository {
  constructor(private readonly db: D1Database) {}

  // ==================== CHANNELS ====================

  async listChannels(onlyActive = false): Promise<ChannelConfig[]> {
    const sql = onlyActive
      ? 'SELECT * FROM channels WHERE enabled = 1 AND paused = 0 ORDER BY created_at ASC'
      : 'SELECT * FROM channels ORDER BY created_at ASC';
    const res = await this.db.prepare(sql).all<ChannelRecord>();
    return (res.results ?? []).map(mapChannelRecord);
  }

  async getChannel(channelId: string): Promise<ChannelConfig | null> {
    const row = await this.db
      .prepare('SELECT * FROM channels WHERE channel_id = ?')
      .bind(channelId)
      .first<ChannelRecord>();
    return row ? mapChannelRecord(row) : null;
  }

  async upsertChannel(channelId: string, title: string, now: Date = new Date()): Promise<ChannelConfig> {
    const ts = nowUtcIso(now);
    const existing = await this.getChannel(channelId);
    if (existing) {
      await this.db
        .prepare('UPDATE channels SET title = ?, enabled = 1, updated_at = ? WHERE channel_id = ?')
        .bind(title || existing.title, ts, channelId)
        .run();
    } else {
      await this.db
        .prepare(
          `INSERT INTO channels (
            channel_id, title, enabled, paused,
            categories_json, include_keywords_json, exclude_keywords_json, breaking_keywords_json,
            interval_minutes, max_posts_per_run, max_posts_per_day,
            template, enable_thumbnails, enable_breaking_alerts,
            branding_enabled, branding_interval_hours, created_at, updated_at
          ) VALUES (?, ?, 1, 0, ?, '[]', '[]', ?, 15, 3, 30, 'default', 1, 1, 1, ?, ?, ?)`,
        )
        .bind(
          channelId,
          title || channelId,
          JSON.stringify(['world', 'tech']),
          JSON.stringify(DEFAULT_BREAKING_KEYWORDS),
          DEFAULT_BRANDING_INTERVAL_HOURS,
          ts,
          ts,
        )
        .run();
    }
    const updated = await this.getChannel(channelId);
    if (!updated) throw new Error(`Failed to persist channel ${channelId}`);
    return updated;
  }

  async updateChannelField(
    channelId: string,
    updates: Partial<{
      paused: number;
      enabled: number;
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
    }>,
    now: Date = new Date(),
  ): Promise<boolean> {
    const entries = Object.entries(updates).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return false;

    const setClauses = entries.map(([col]) => `${col} = ?`);
    setClauses.push('updated_at = ?');
    const values = entries.map(([, val]) => val);
    values.push(nowUtcIso(now), channelId);

    const res = await this.db
      .prepare(`UPDATE channels SET ${setClauses.join(', ')} WHERE channel_id = ?`)
      .bind(...values)
      .run();

    return (res.meta?.changes ?? 0) > 0;
  }

  async deleteChannel(channelId: string): Promise<boolean> {
    await this.db.prepare('DELETE FROM channel_deliveries WHERE channel_id = ?').bind(channelId).run();
    await this.db.prepare('DELETE FROM channel_feed_baselines WHERE channel_id = ?').bind(channelId).run();
    await this.db.prepare('DELETE FROM published_articles WHERE channel_id = ?').bind(channelId).run();
    await this.db.prepare('DELETE FROM operational_logs WHERE channel_id = ?').bind(channelId).run();
    const res = await this.db.prepare('DELETE FROM channels WHERE channel_id = ?').bind(channelId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ==================== FEEDS & FAIR ROTATION ====================

  async listFeeds(category?: string, onlyEnabled = false): Promise<FeedRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (category) {
      clauses.push('category = ?');
      params.push(category.toLowerCase());
    }
    if (onlyEnabled) {
      clauses.push('enabled = 1');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db
      .prepare(`SELECT * FROM feeds ${where} ORDER BY category ASC, id ASC`)
      .bind(...params)
      .all<FeedRecord>();
    return res.results ?? [];
  }

  /**
   * Fair last-fetch-based feed rotation across either ALL enabled feeds (categories === null)
   * or a specific set of categories, respecting retry backoff (`next_retry_after`).
   */
  async listDueFeeds(
    categories: string[] | null,
    maxFeeds: number,
    now: Date = new Date(),
  ): Promise<FeedRecord[]> {
    const ts = nowUtcIso(now);
    if (categories === null) {
      const sql = `
        SELECT * FROM feeds
        WHERE enabled = 1
          AND (next_retry_after IS NULL OR next_retry_after <= ?)
        ORDER BY COALESCE(last_fetched_at, '1970-01-01T00:00:00.000Z') ASC, id ASC
        LIMIT ?
      `;
      const res = await this.db.prepare(sql).bind(ts, maxFeeds).all<FeedRecord>();
      return res.results ?? [];
    }

    if (categories.length === 0) return [];
    const placeholders = categories.map(() => '?').join(', ');
    const sql = `
      SELECT * FROM feeds
      WHERE enabled = 1
        AND category IN (${placeholders})
        AND (next_retry_after IS NULL OR next_retry_after <= ?)
      ORDER BY COALESCE(last_fetched_at, '1970-01-01T00:00:00.000Z') ASC, id ASC
      LIMIT ?
    `;
    const res = await this.db
      .prepare(sql)
      .bind(...categories.map((c) => c.toLowerCase()), ts, maxFeeds)
      .all<FeedRecord>();
    return res.results ?? [];
  }

  async listDueFeedsForCategories(
    categories: string[],
    maxFeeds: number,
    now: Date = new Date(),
  ): Promise<FeedRecord[]> {
    return this.listDueFeeds(categories, maxFeeds, now);
  }

  async listEnabledFeedIdsForCategories(categories: string[] | null): Promise<number[]> {
    if (categories === null) {
      const res = await this.db
        .prepare('SELECT id FROM feeds WHERE enabled = 1 ORDER BY id ASC')
        .all<{ id: number }>();
      return (res.results ?? []).map((r) => r.id);
    }
    if (categories.length === 0) return [];
    const placeholders = categories.map(() => '?').join(', ');
    const res = await this.db
      .prepare(`SELECT id FROM feeds WHERE enabled = 1 AND category IN (${placeholders}) ORDER BY id ASC`)
      .bind(...categories.map((c) => c.toLowerCase()))
      .all<{ id: number }>();
    return (res.results ?? []).map((r) => r.id);
  }

  async addFeed(input: {
    slug: string;
    name: string;
    category: string;
    feedUrl: string;
    siteUrl: string;
    format: 'rss' | 'atom';
    attribution: string;
    isBuiltin?: boolean;
  }, now: Date = new Date()): Promise<FeedRecord> {
    const ts = nowUtcIso(now);
    await this.db
      .prepare(
        `INSERT INTO feeds (
          slug, name, category, feed_url, site_url, format, language, attribution,
          enabled, is_builtin, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'en', ?, 1, ?, ?, ?)`,
      )
      .bind(
        input.slug,
        input.name,
        input.category.toLowerCase(),
        input.feedUrl,
        input.siteUrl,
        input.format,
        input.attribution,
        input.isBuiltin ? 1 : 0,
        ts,
        ts,
      )
      .run();

    const row = await this.db
      .prepare('SELECT * FROM feeds WHERE feed_url = ?')
      .bind(input.feedUrl)
      .first<FeedRecord>();
    if (!row) throw new Error('Failed to retrieve inserted feed');
    return row;
  }

  async removeFeed(feedId: number): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM feeds WHERE id = ?').bind(feedId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async toggleFeed(feedId: number, now: Date = new Date()): Promise<FeedRecord | null> {
    const existing = await this.db
      .prepare('SELECT * FROM feeds WHERE id = ?')
      .bind(feedId)
      .first<FeedRecord>();
    if (!existing) return null;

    const nextEnabled = existing.enabled === 1 ? 0 : 1;
    await this.db
      .prepare('UPDATE feeds SET enabled = ?, consecutive_failures = 0, next_retry_after = NULL, updated_at = ? WHERE id = ?')
      .bind(nextEnabled, nowUtcIso(now), feedId)
      .run();

    return this.db.prepare('SELECT * FROM feeds WHERE id = ?').bind(feedId).first<FeedRecord>();
  }

  async recordFeedFetchSuccess(
    feedId: number,
    etag: string | null,
    lastModified: string | null,
    now: Date = new Date(),
  ): Promise<void> {
    const ts = nowUtcIso(now);
    await this.db
      .prepare(
        `UPDATE feeds
         SET etag = COALESCE(?, etag),
             last_modified = COALESCE(?, last_modified),
             last_fetched_at = ?,
             last_success_at = ?,
             consecutive_failures = 0,
             next_retry_after = NULL,
             last_error = NULL,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(etag, lastModified, ts, ts, ts, feedId)
      .run();
  }

  async recordFeedFetchFailure(
    feedId: number,
    previousFailures: number,
    errorMessage: string,
    now: Date = new Date(),
  ): Promise<void> {
    const ts = nowUtcIso(now);
    const failures = previousFailures + 1;
    // Bounded exponential backoff: 5m, 10m, 20m, 40m, 80m, max 180m
    const backoffMinutes = Math.min(5 * 2 ** Math.min(failures - 1, 5), 180);
    const nextRetry = addSecondsIso(now, backoffMinutes * 60);
    await this.db
      .prepare(
        `UPDATE feeds
         SET last_fetched_at = ?,
             consecutive_failures = ?,
             next_retry_after = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(ts, failures, nextRetry, errorMessage.slice(0, 300), ts, feedId)
      .run();
  }

  // ==================== DURABLE INGESTED ARTICLES ====================

  async upsertIngestedArticle(
    article: EnrichedArticle,
    now: Date = new Date(),
  ): Promise<IngestedArticleRecord> {
    const ts = nowUtcIso(now);
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO ingested_articles (
          feed_id, feed_name, source_attribution, source_site_url, category,
          title, excerpt, article_url, canonical_url,
          url_hash, title_hash, guid_hash, thumbnail_url,
          published_at, ingested_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        article.feedId,
        article.feedName,
        article.sourceAttribution,
        article.sourceSiteUrl,
        article.category,
        article.title.slice(0, 300),
        article.excerpt,
        article.articleUrl,
        article.canonicalUrl,
        article.urlHash,
        article.titleHash,
        article.guidHash,
        article.thumbnailUrl,
        article.publishedAt,
        ts,
      )
      .run();

    const row = await this.db
      .prepare('SELECT * FROM ingested_articles WHERE feed_id = ? AND url_hash = ?')
      .bind(article.feedId, article.urlHash)
      .first<IngestedArticleRecord>();
    if (!row) {
      throw new Error(`Failed to persist ingested article for feed ${article.feedId}`);
    }
    return row;
  }

  async listIngestedArticlesForFeed(feedId: number, limit = 100): Promise<IngestedArticleRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM ingested_articles WHERE feed_id = ? ORDER BY published_at DESC LIMIT ?')
      .bind(feedId, limit)
      .all<IngestedArticleRecord>();
    return res.results ?? [];
  }

  // ==================== PER-FEED CHANNEL BASELINES ====================

  async listBaselinedFeedIds(channelId: string): Promise<Set<number>> {
    const res = await this.db
      .prepare('SELECT feed_id FROM channel_feed_baselines WHERE channel_id = ?')
      .bind(channelId)
      .all<{ feed_id: number }>();
    return new Set((res.results ?? []).map((r) => r.feed_id));
  }

  async markFeedBaselinedForChannel(
    channelId: string,
    feedId: number,
    seededCount: number,
    now: Date = new Date(),
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO channel_feed_baselines (channel_id, feed_id, seeded_at, seeded_count)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(channelId, feedId, nowUtcIso(now), seededCount)
      .run();
  }

  // ==================== DURABLE PER-CHANNEL DELIVERY QUEUE ====================

  async enqueueDelivery(
    input: {
      channelId: string;
      articleId: number;
      urlHash: string;
      titleHash: string;
      guidHash: string | null;
      isBreaking: boolean;
      maxAttempts?: number;
    },
    now: Date = new Date(),
  ): Promise<boolean> {
    const ts = nowUtcIso(now);
    const res = await this.db
      .prepare(
        `INSERT OR IGNORE INTO channel_deliveries (
          channel_id, article_id, url_hash, title_hash, guid_hash,
          is_breaking, status, attempt_count, max_attempts, next_attempt_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
      )
      .bind(
        input.channelId,
        input.articleId,
        input.urlHash,
        input.titleHash,
        input.guidHash,
        input.isBreaking ? 1 : 0,
        input.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS,
        ts,
        ts,
        ts,
      )
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async listDuePendingDeliveries(
    channelId: string,
    limit: number,
    breakingOnly: boolean,
    now: Date = new Date(),
  ): Promise<PendingDeliveryWithArticle[]> {
    const ts = nowUtcIso(now);
    const breakingClause = breakingOnly ? 'AND d.is_breaking = 1' : '';
    const sql = `
      SELECT
        d.*,
        a.feed_id AS a_feed_id,
        a.feed_name AS a_feed_name,
        a.source_attribution AS a_source_attribution,
        a.source_site_url AS a_source_site_url,
        a.category AS a_category,
        a.title AS a_title,
        a.excerpt AS a_excerpt,
        a.article_url AS a_article_url,
        a.canonical_url AS a_canonical_url,
        a.thumbnail_url AS a_thumbnail_url,
        a.published_at AS a_published_at
      FROM channel_deliveries d
      JOIN ingested_articles a ON a.id = d.article_id
      WHERE d.channel_id = ?
        AND (
          (d.status = 'pending' AND d.next_attempt_at <= ?)
          OR (d.status = 'processing' AND d.claim_expires_at <= ?)
        )
        ${breakingClause}
      ORDER BY d.is_breaking DESC, a.published_at DESC, d.id ASC
      LIMIT ?
    `;

    const res = await this.db
      .prepare(sql)
      .bind(channelId, ts, ts, limit)
      .all<DeliveryJoinRow>();

    return (res.results ?? []).map((row) => ({
      delivery: {
        id: row.id,
        channel_id: row.channel_id,
        article_id: row.article_id,
        url_hash: row.url_hash,
        title_hash: row.title_hash,
        guid_hash: row.guid_hash,
        is_breaking: row.is_breaking,
        status: row.status,
        attempt_count: row.attempt_count,
        max_attempts: row.max_attempts,
        next_attempt_at: row.next_attempt_at,
        claimed_by: row.claimed_by,
        claim_expires_at: row.claim_expires_at,
        telegram_message_id: row.telegram_message_id,
        last_error: row.last_error,
        created_at: row.created_at,
        updated_at: row.updated_at,
      },
      article: {
        feedId: row.a_feed_id,
        feedName: row.a_feed_name,
        sourceAttribution: row.a_source_attribution,
        sourceSiteUrl: row.a_source_site_url,
        category: row.a_category,
        title: row.a_title,
        excerpt: row.a_excerpt,
        articleUrl: row.a_article_url,
        canonicalUrl: row.a_canonical_url,
        urlHash: row.url_hash,
        titleHash: row.title_hash,
        guidHash: row.guid_hash,
        publishedAt: row.a_published_at,
        thumbnailUrl: row.a_thumbnail_url,
        isBreaking: row.is_breaking === 1,
      },
    }));
  }

  /**
   * Atomically claims a single pending (or lease-expired) delivery row so
   * overlapping executions can never process the same delivery simultaneously.
   */
  async claimDelivery(
    deliveryId: number,
    claimOwner: string,
    ttlSeconds: number,
    now: Date = new Date(),
  ): Promise<boolean> {
    const ts = nowUtcIso(now);
    const expiresAt = addSecondsIso(now, ttlSeconds);
    const res = await this.db
      .prepare(
        `UPDATE channel_deliveries
         SET status = 'processing',
             claimed_by = ?,
             claim_expires_at = ?,
             updated_at = ?
         WHERE id = ?
           AND (
             (status = 'pending' AND next_attempt_at <= ?)
             OR (status = 'processing' AND claim_expires_at <= ?)
           )`,
      )
      .bind(claimOwner, expiresAt, ts, deliveryId, ts, ts)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async markDeliverySucceeded(
    deliveryId: number,
    claimOwner: string,
    telegramMessageId: number | null,
    now: Date = new Date(),
  ): Promise<boolean> {
    const ts = nowUtcIso(now);
    const res = await this.db
      .prepare(
        `UPDATE channel_deliveries
         SET status = 'delivered',
             telegram_message_id = ?,
             claimed_by = NULL,
             claim_expires_at = NULL,
             last_error = NULL,
             updated_at = ?
         WHERE id = ? AND claimed_by = ?`,
      )
      .bind(telegramMessageId, ts, deliveryId, claimOwner)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async markDeliverySkipped(
    deliveryId: number,
    claimOwner: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const ts = nowUtcIso(now);
    const res = await this.db
      .prepare(
        `UPDATE channel_deliveries
         SET status = 'skipped',
             claimed_by = NULL,
             claim_expires_at = NULL,
             last_error = ?,
             updated_at = ?
         WHERE id = ? AND claimed_by = ?`,
      )
      .bind(reason.slice(0, 300), ts, deliveryId, claimOwner)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async markDeliveryFailedOrRetry(
    deliveryId: number,
    claimOwner: string,
    currentAttempts: number,
    maxAttempts: number,
    errorMessage: string,
    retryable: boolean,
    now: Date = new Date(),
  ): Promise<{ finalStatus: 'pending' | 'failed'; attemptCount: number }> {
    const ts = nowUtcIso(now);
    const nextAttempts = currentAttempts + 1;
    const shouldRetry = retryable && nextAttempts < maxAttempts;
    const finalStatus: 'pending' | 'failed' = shouldRetry ? 'pending' : 'failed';
    // Bounded exponential backoff: 2m, 4m, 8m, 16m, capped at 60m
    const backoffSeconds = Math.min(120 * 2 ** Math.min(nextAttempts - 1, 5), 3600);
    const nextAttemptAt = shouldRetry ? addSecondsIso(now, backoffSeconds) : ts;

    await this.db
      .prepare(
        `UPDATE channel_deliveries
         SET status = ?,
             attempt_count = ?,
             next_attempt_at = ?,
             claimed_by = NULL,
             claim_expires_at = NULL,
             last_error = ?,
             updated_at = ?
         WHERE id = ? AND claimed_by = ?`,
      )
      .bind(
        finalStatus,
        nextAttempts,
        nextAttemptAt,
        errorMessage.slice(0, 300),
        ts,
        deliveryId,
        claimOwner,
      )
      .run();

    return { finalStatus, attemptCount: nextAttempts };
  }

  // ==================== PUBLISHED ARTICLES & DEDUP ====================

  async isDuplicateForChannel(
    channelId: string,
    urlHash: string,
    titleHash: string,
    guidHash: string | null,
  ): Promise<boolean> {
    const row = guidHash
      ? await this.db
          .prepare(
            `SELECT id FROM published_articles
             WHERE channel_id = ? AND (url_hash = ? OR title_hash = ? OR guid_hash = ?)
             LIMIT 1`,
          )
          .bind(channelId, urlHash, titleHash, guidHash)
          .first<{ id: number }>()
      : await this.db
          .prepare(
            `SELECT id FROM published_articles
             WHERE channel_id = ? AND (url_hash = ? OR title_hash = ?)
             LIMIT 1`,
          )
          .bind(channelId, urlHash, titleHash)
          .first<{ id: number }>();

    return Boolean(row);
  }

  async countPublishedToday(channelId: string, now: Date = new Date()): Promise<number> {
    const dayStart = startOfUtcDayIso(now);
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM published_articles
         WHERE channel_id = ? AND status = 'published' AND published_at >= ?`,
      )
      .bind(channelId, dayStart)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async recordArticle(input: {
    channelId: string;
    feedId: number | null;
    urlHash: string;
    titleHash: string;
    guidHash: string | null;
    canonicalUrl: string;
    title: string;
    category: string;
    sourceName: string;
    telegramMessageId: number | null;
    isBreaking: boolean;
    status: 'published' | 'seeded' | 'failed';
  }, now: Date = new Date()): Promise<boolean> {
    const res = await this.db
      .prepare(
        `INSERT OR IGNORE INTO published_articles (
          channel_id, feed_id, url_hash, title_hash, guid_hash,
          canonical_url, title, category, source_name,
          telegram_message_id, is_breaking, status, published_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.channelId,
        input.feedId,
        input.urlHash,
        input.titleHash,
        input.guidHash,
        input.canonicalUrl,
        input.title.slice(0, 300),
        input.category,
        input.sourceName,
        input.telegramMessageId,
        input.isBreaking ? 1 : 0,
        input.status,
        nowUtcIso(now),
      )
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ==================== DISTRIBUTED CRON LOCK ====================

  async acquireCronLock(
    lockName: string,
    ownerId: string,
    ttlSeconds: number,
    now: Date = new Date(),
  ): Promise<boolean> {
    const ts = nowUtcIso(now);
    const expiresAt = addSecondsIso(now, ttlSeconds);

    // 1. Try inserting a fresh lock
    const insertRes = await this.db
      .prepare(
        `INSERT OR IGNORE INTO cron_locks (lock_name, owner_id, acquired_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(lockName, ownerId, ts, expiresAt)
      .run();

    if ((insertRes.meta?.changes ?? 0) > 0) {
      return true;
    }

    // 2. Otherwise atomically steal lock ONLY if expired
    const updateRes = await this.db
      .prepare(
        `UPDATE cron_locks
         SET owner_id = ?, acquired_at = ?, expires_at = ?
         WHERE lock_name = ? AND expires_at <= ?`,
      )
      .bind(ownerId, ts, expiresAt, lockName, ts)
      .run();

    return (updateRes.meta?.changes ?? 0) > 0;
  }

  async releaseCronLock(lockName: string, ownerId: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM cron_locks WHERE lock_name = ? AND owner_id = ?')
      .bind(lockName, ownerId)
      .run();
  }

  // ==================== SETTINGS, LOGS & RETENTION ====================

  async getSetting(key: string, fallback: string): Promise<string> {
    const row = await this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .bind(key)
      .first<{ value: string }>();
    return row?.value ?? fallback;
  }

  async setSetting(key: string, value: string, now: Date = new Date()): Promise<void> {
    const ts = nowUtcIso(now);
    await this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(key, value, ts)
      .run();
  }

  async logOperationalEvent(
    eventType: string,
    summary: string,
    channelId: string | null = null,
    feedId: number | null = null,
    now: Date = new Date(),
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO operational_logs (event_type, channel_id, feed_id, summary, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(eventType, channelId, feedId, summary.slice(0, 400), nowUtcIso(now))
      .run();
  }

  async pruneExpiredData(retentionDays?: number, now: Date = new Date()): Promise<number> {
    const configuredDays = retentionDays ?? Number.parseInt(
      await this.getSetting('retention_days', String(DEFAULT_RETENTION_DAYS)),
      10,
    );
    const safeDays = Number.isFinite(configuredDays) && configuredDays >= 1 ? configuredDays : DEFAULT_RETENTION_DAYS;
    const cutoff = new Date(now.getTime() - safeDays * 86_400_000).toISOString();

    const resArticles = await this.db
      .prepare('DELETE FROM published_articles WHERE published_at < ?')
      .bind(cutoff)
      .run();
    const resDeliveries = await this.db
      .prepare(
        `DELETE FROM channel_deliveries
         WHERE status IN ('delivered', 'failed', 'skipped') AND updated_at < ?`,
      )
      .bind(cutoff)
      .run();
    const resIngested = await this.db
      .prepare(
        `DELETE FROM ingested_articles
         WHERE ingested_at < ?
           AND id NOT IN (
             SELECT article_id FROM channel_deliveries WHERE status IN ('pending', 'processing')
           )`,
      )
      .bind(cutoff)
      .run();
    const resLogs = await this.db
      .prepare('DELETE FROM operational_logs WHERE created_at < ?')
      .bind(cutoff)
      .run();

    return (
      (resArticles.meta?.changes ?? 0) +
      (resDeliveries.meta?.changes ?? 0) +
      (resIngested.meta?.changes ?? 0) +
      (resLogs.meta?.changes ?? 0)
    );
  }

  async getSystemStats(): Promise<{
    channelsTotal: number;
    channelsActive: number;
    feedsTotal: number;
    feedsEnabled: number;
    articlesStored: number;
  }> {
    const [ch, fd, art] = await Promise.all([
      this.db
        .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN enabled = 1 AND paused = 0 THEN 1 ELSE 0 END) AS active FROM channels')
        .first<{ total: number; active: number | null }>(),
      this.db
        .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS active FROM feeds')
        .first<{ total: number; active: number | null }>(),
      this.db
        .prepare('SELECT COUNT(*) AS total FROM published_articles')
        .first<{ total: number }>(),
    ]);

    return {
      channelsTotal: Number(ch?.total ?? 0),
      channelsActive: Number(ch?.active ?? 0),
      feedsTotal: Number(fd?.total ?? 0),
      feedsEnabled: Number(fd?.active ?? 0),
      articlesStored: Number(art?.total ?? 0),
    };
  }
}

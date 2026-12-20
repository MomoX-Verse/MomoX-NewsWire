/**
 * In-memory D1Database test harness for Vitest (zero native dependencies).
 * Enforces UNIQUE constraints, atomic cron locks, durable ingested articles,
 * per-feed baselines, and atomic per-delivery lease claims.
 */

import type {
  ChannelDeliveryRecord,
  ChannelRecord,
  FeedRecord,
  IngestedArticleRecord,
} from '../../src/types';

interface PublishedRow {
  id: number;
  channel_id: string;
  feed_id: number | null;
  url_hash: string;
  title_hash: string;
  guid_hash: string | null;
  canonical_url: string;
  title: string;
  category: string;
  source_name: string;
  telegram_message_id: number | null;
  is_breaking: number;
  status: 'published' | 'seeded' | 'failed';
  published_at: string;
}

interface CronLockRow {
  lock_name: string;
  owner_id: string;
  acquired_at: string;
  expires_at: string;
}

interface OperationalLogRow {
  id: number;
  event_type: string;
  channel_id: string | null;
  feed_id: number | null;
  summary: string;
  created_at: string;
}

interface BaselineRow {
  channel_id: string;
  feed_id: number;
  seeded_at: string;
  seeded_count: number;
}

export class InMemoryD1Database {
  channels = new Map<string, ChannelRecord>();
  feeds = new Map<number, FeedRecord>();
  ingested: IngestedArticleRecord[] = [];
  baselines = new Map<string, BaselineRow>(); // key: `${channel_id}::${feed_id}`
  deliveries: ChannelDeliveryRecord[] = [];
  published: PublishedRow[] = [];
  locks = new Map<string, CronLockRow>();
  settings = new Map<string, { key: string; value: string; updated_at: string }>();
  logs: OperationalLogRow[] = [];

  private nextFeedId = 1;
  private nextIngestedId = 1;
  private nextDeliveryId = 1;
  private nextArticleId = 1;
  private nextLogId = 1;

  prepare(query: string) {
    const db = this;
    const normalizedSql = query.replace(/\s+/g, ' ').trim();
    let params: unknown[] = [];

    const stmt = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        const res = await stmt.all<T>();
        return res.results[0] ?? null;
      },
      async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta: Record<string, unknown> }> {
        const rows = db.executeSelect(normalizedSql, params) as T[];
        return { results: rows, success: true, meta: {} };
      },
      async run(): Promise<{ success: boolean; meta: { changes: number } }> {
        const changes = db.executeWrite(normalizedSql, params);
        return { success: true, meta: { changes } };
      },
    };

    return stmt;
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }

  private executeSelect(sql: string, params: unknown[]): unknown[] {
    if (sql.startsWith('SELECT * FROM channels WHERE enabled = 1 AND paused = 0')) {
      return Array.from(this.channels.values())
        .filter((c) => c.enabled === 1 && c.paused === 0)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
    }
    if (sql.startsWith('SELECT * FROM channels WHERE channel_id = ?')) {
      const ch = this.channels.get(String(params[0]));
      return ch ? [{ ...ch }] : [];
    }
    if (sql.startsWith('SELECT * FROM channels ORDER BY')) {
      return Array.from(this.channels.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
    }
    if (sql.startsWith('SELECT * FROM feeds WHERE id = ?')) {
      const f = this.feeds.get(Number(params[0]));
      return f ? [{ ...f }] : [];
    }
    if (sql.startsWith('SELECT * FROM feeds WHERE feed_url = ?')) {
      const target = String(params[0]);
      const match = Array.from(this.feeds.values()).find((f) => f.feed_url === target);
      return match ? [{ ...match }] : [];
    }
    if (sql.startsWith('SELECT * FROM feeds WHERE enabled = 1 AND (next_retry_after IS NULL')) {
      const nowIso = String(params[0]);
      const limit = Number(params[1]);
      return Array.from(this.feeds.values())
        .filter((f) => f.enabled === 1 && (f.next_retry_after === null || f.next_retry_after <= nowIso))
        .sort((a, b) => {
          const cmp = (a.last_fetched_at ?? '1970-01-01T00:00:00.000Z').localeCompare(
            b.last_fetched_at ?? '1970-01-01T00:00:00.000Z',
          );
          return cmp !== 0 ? cmp : a.id - b.id;
        })
        .slice(0, limit);
    }
    if (sql.startsWith('SELECT * FROM feeds WHERE enabled = 1 AND category IN (')) {
      const limit = Number(params[params.length - 1]);
      const nowIso = String(params[params.length - 2]);
      const cats = new Set(params.slice(0, params.length - 2).map((c) => String(c).toLowerCase()));
      return Array.from(this.feeds.values())
        .filter(
          (f) =>
            f.enabled === 1 &&
            cats.has(f.category.toLowerCase()) &&
            (f.next_retry_after === null || f.next_retry_after <= nowIso),
        )
        .sort((a, b) => {
          const cmp = (a.last_fetched_at ?? '1970-01-01T00:00:00.000Z').localeCompare(
            b.last_fetched_at ?? '1970-01-01T00:00:00.000Z',
          );
          return cmp !== 0 ? cmp : a.id - b.id;
        })
        .slice(0, limit);
    }
    if (sql.startsWith('SELECT id FROM feeds WHERE enabled = 1 AND category IN (')) {
      const cats = new Set(params.map((c) => String(c).toLowerCase()));
      return Array.from(this.feeds.values())
        .filter((f) => f.enabled === 1 && cats.has(f.category.toLowerCase()))
        .sort((a, b) => a.id - b.id)
        .map((f) => ({ id: f.id }));
    }
    if (sql.startsWith('SELECT id FROM feeds WHERE enabled = 1 ORDER BY id ASC')) {
      return Array.from(this.feeds.values())
        .filter((f) => f.enabled === 1)
        .sort((a, b) => a.id - b.id)
        .map((f) => ({ id: f.id }));
    }
    if (sql.startsWith('SELECT * FROM feeds')) {
      let list = Array.from(this.feeds.values());
      let pIdx = 0;
      if (sql.includes('category = ?')) {
        const cat = String(params[pIdx++]).toLowerCase();
        list = list.filter((f) => f.category.toLowerCase() === cat);
      }
      if (sql.includes('enabled = 1')) {
        list = list.filter((f) => f.enabled === 1);
      }
      return list.sort((a, b) => a.category.localeCompare(b.category) || a.id - b.id);
    }
    if (sql.startsWith('SELECT * FROM ingested_articles WHERE feed_id = ? AND url_hash = ?')) {
      const feedId = Number(params[0]);
      const urlHash = String(params[1]);
      const hit = this.ingested.find((a) => a.feed_id === feedId && a.url_hash === urlHash);
      return hit ? [{ ...hit }] : [];
    }
    if (sql.startsWith('SELECT * FROM ingested_articles WHERE feed_id = ? ORDER BY published_at DESC LIMIT ?')) {
      const feedId = Number(params[0]);
      const limit = Number(params[1]);
      return this.ingested
        .filter((a) => a.feed_id === feedId)
        .sort((a, b) => b.published_at.localeCompare(a.published_at))
        .slice(0, limit)
        .map((a) => ({ ...a }));
    }
    if (sql.startsWith('SELECT feed_id FROM channel_feed_baselines WHERE channel_id = ?')) {
      const channelId = String(params[0]);
      return Array.from(this.baselines.values())
        .filter((b) => b.channel_id === channelId)
        .map((b) => ({ feed_id: b.feed_id }));
    }
    if (sql.includes('FROM channel_deliveries d JOIN ingested_articles a ON a.id = d.article_id')) {
      const channelId = String(params[0]);
      const ts1 = String(params[1]);
      const ts2 = String(params[2]);
      const limit = Number(params[3]);
      const breakingOnly = sql.includes('AND d.is_breaking = 1');

      const joined = this.deliveries
        .filter((d) => {
          if (d.channel_id !== channelId) return false;
          if (breakingOnly && d.is_breaking !== 1) return false;
          const pendingDue = d.status === 'pending' && d.next_attempt_at <= ts1;
          const claimExpired =
            d.status === 'processing' && d.claim_expires_at !== null && d.claim_expires_at <= ts2;
          return pendingDue || claimExpired;
        })
        .map((d) => {
          const a = this.ingested.find((art) => art.id === d.article_id);
          if (!a) return null;
          return {
            ...d,
            a_feed_id: a.feed_id,
            a_feed_name: a.feed_name,
            a_source_attribution: a.source_attribution,
            a_source_site_url: a.source_site_url,
            a_category: a.category,
            a_title: a.title,
            a_excerpt: a.excerpt,
            a_article_url: a.article_url,
            a_canonical_url: a.canonical_url,
            a_thumbnail_url: a.thumbnail_url,
            a_published_at: a.published_at,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((x, y) => {
          if (x.is_breaking !== y.is_breaking) return y.is_breaking - x.is_breaking;
          const pubCmp = y.a_published_at.localeCompare(x.a_published_at);
          return pubCmp !== 0 ? pubCmp : x.id - y.id;
        })
        .slice(0, limit);

      return joined;
    }
    if (sql.startsWith('SELECT id FROM published_articles WHERE channel_id = ?')) {
      const channelId = String(params[0]);
      const urlHash = String(params[1]);
      const titleHash = String(params[2]);
      const guidHash = params[3] !== undefined ? String(params[3]) : null;
      const hit = this.published.find(
        (r) =>
          r.channel_id === channelId &&
          (r.url_hash === urlHash || r.title_hash === titleHash || (guidHash !== null && r.guid_hash === guidHash)),
      );
      return hit ? [{ id: hit.id }] : [];
    }
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM published_articles')) {
      const channelId = String(params[0]);
      const dayStart = String(params[1]);
      const cnt = this.published.filter(
        (r) => r.channel_id === channelId && r.status === 'published' && r.published_at >= dayStart,
      ).length;
      return [{ cnt }];
    }
    if (sql.startsWith('SELECT value FROM settings WHERE key = ?')) {
      const row = this.settings.get(String(params[0]));
      return row ? [{ value: row.value }] : [];
    }
    if (sql.includes('FROM channels') && sql.includes('COUNT(*) AS total')) {
      const all = Array.from(this.channels.values());
      return [{ total: all.length, active: all.filter((c) => c.enabled === 1 && c.paused === 0).length }];
    }
    if (sql.includes('FROM feeds') && sql.includes('COUNT(*) AS total')) {
      const all = Array.from(this.feeds.values());
      return [{ total: all.length, active: all.filter((f) => f.enabled === 1).length }];
    }
    if (sql.includes('FROM published_articles') && sql.includes('COUNT(*) AS total')) {
      return [{ total: this.published.length }];
    }

    throw new Error(`MockD1 unhandled SELECT: ${sql}`);
  }

  private executeWrite(sql: string, params: unknown[]): number {
    if (sql.startsWith('INSERT INTO channels')) {
      const [channel_id, title, categories_json, breaking_keywords_json, branding_interval_hours, created_at, updated_at] = params;
      this.channels.set(String(channel_id), {
        channel_id: String(channel_id),
        title: String(title),
        enabled: 1,
        paused: 0,
        categories_json: String(categories_json),
        include_keywords_json: '[]',
        exclude_keywords_json: '[]',
        breaking_keywords_json: String(breaking_keywords_json),
        interval_minutes: 15,
        max_posts_per_run: 3,
        max_posts_per_day: 30,
        quiet_hours_start: null,
        quiet_hours_end: null,
        template: 'default',
        enable_thumbnails: 1,
        enable_breaking_alerts: 1,
        branding_enabled: 1,
        branding_interval_hours: Number(branding_interval_hours),
        last_branding_sent_at: null,
        last_run_at: null,
        seeded_at: null,
        created_at: String(created_at),
        updated_at: String(updated_at),
      });
      return 1;
    }
    if (sql.startsWith('UPDATE channels SET ')) {
      const channelId = String(params[params.length - 1]);
      const ch = this.channels.get(channelId);
      if (!ch) return 0;
      const setPart = sql.slice('UPDATE channels SET '.length, sql.indexOf(' WHERE channel_id = ?'));
      const cols = setPart.split(',').map((s) => s.trim().split('=')[0]!.trim());
      let pIdx = 0;
      for (const col of cols) {
        if (col === 'enabled' && setPart.includes('enabled = 1')) {
          ch.enabled = 1;
        } else {
          (ch as unknown as Record<string, unknown>)[col] = params[pIdx++];
        }
      }
      return 1;
    }
    if (sql.startsWith('DELETE FROM channel_deliveries WHERE channel_id = ?')) {
      const chId = String(params[0]);
      const before = this.deliveries.length;
      this.deliveries = this.deliveries.filter((d) => d.channel_id !== chId);
      return before - this.deliveries.length;
    }
    if (sql.startsWith('DELETE FROM channel_feed_baselines WHERE channel_id = ?')) {
      const chId = String(params[0]);
      let removed = 0;
      for (const [key, row] of this.baselines.entries()) {
        if (row.channel_id === chId) {
          this.baselines.delete(key);
          removed += 1;
        }
      }
      return removed;
    }
    if (sql.startsWith('DELETE FROM published_articles WHERE channel_id = ?')) {
      const chId = String(params[0]);
      const before = this.published.length;
      this.published = this.published.filter((r) => r.channel_id !== chId);
      return before - this.published.length;
    }
    if (sql.startsWith('DELETE FROM operational_logs WHERE channel_id = ?')) {
      const chId = String(params[0]);
      const before = this.logs.length;
      this.logs = this.logs.filter((r) => r.channel_id !== chId);
      return before - this.logs.length;
    }
    if (sql.startsWith('DELETE FROM channels WHERE channel_id = ?')) {
      return this.channels.delete(String(params[0])) ? 1 : 0;
    }
    if (sql.startsWith('INSERT INTO feeds')) {
      const [slug, name, category, feed_url, site_url, format, attribution, is_builtin, created_at, updated_at] = params;
      const id = this.nextFeedId++;
      this.feeds.set(id, {
        id,
        slug: String(slug),
        name: String(name),
        category: String(category),
        feed_url: String(feed_url),
        site_url: String(site_url),
        format: String(format) as 'rss' | 'atom',
        language: 'en',
        attribution: String(attribution),
        enabled: 1,
        is_builtin: Number(is_builtin),
        etag: null,
        last_modified: null,
        last_fetched_at: null,
        last_success_at: null,
        consecutive_failures: 0,
        next_retry_after: null,
        last_error: null,
        created_at: String(created_at),
        updated_at: String(updated_at),
      });
      return 1;
    }
    if (sql.startsWith('DELETE FROM feeds WHERE id = ?')) {
      return this.feeds.delete(Number(params[0])) ? 1 : 0;
    }
    if (sql.startsWith('UPDATE feeds SET enabled = ?')) {
      const feed = this.feeds.get(Number(params[2]));
      if (!feed) return 0;
      feed.enabled = Number(params[0]);
      feed.consecutive_failures = 0;
      feed.next_retry_after = null;
      feed.updated_at = String(params[1]);
      return 1;
    }
    if (sql.startsWith('UPDATE feeds SET etag = COALESCE')) {
      const feed = this.feeds.get(Number(params[5]));
      if (!feed) return 0;
      if (params[0] !== null) feed.etag = String(params[0]);
      if (params[1] !== null) feed.last_modified = String(params[1]);
      feed.last_fetched_at = String(params[2]);
      feed.last_success_at = String(params[3]);
      feed.consecutive_failures = 0;
      feed.next_retry_after = null;
      feed.last_error = null;
      feed.updated_at = String(params[4]);
      return 1;
    }
    if (sql.startsWith('UPDATE feeds SET last_fetched_at = ?, consecutive_failures = ?')) {
      const feed = this.feeds.get(Number(params[5]));
      if (!feed) return 0;
      feed.last_fetched_at = String(params[0]);
      feed.consecutive_failures = Number(params[1]);
      feed.next_retry_after = String(params[2]);
      feed.last_error = String(params[3]);
      feed.updated_at = String(params[4]);
      return 1;
    }
    if (sql.startsWith('INSERT OR IGNORE INTO ingested_articles')) {
      const [
        feed_id, feed_name, source_attribution, source_site_url, category,
        title, excerpt, article_url, canonical_url,
        url_hash, title_hash, guid_hash, thumbnail_url,
        published_at, ingested_at,
      ] = params;
      const dup = this.ingested.some(
        (a) => a.feed_id === Number(feed_id) && a.url_hash === String(url_hash),
      );
      if (dup) return 0;
      this.ingested.push({
        id: this.nextIngestedId++,
        feed_id: Number(feed_id),
        feed_name: String(feed_name),
        source_attribution: String(source_attribution),
        source_site_url: String(source_site_url),
        category: String(category),
        title: String(title),
        excerpt: String(excerpt),
        article_url: String(article_url),
        canonical_url: String(canonical_url),
        url_hash: String(url_hash),
        title_hash: String(title_hash),
        guid_hash: guid_hash === null ? null : String(guid_hash),
        thumbnail_url: thumbnail_url === null ? null : String(thumbnail_url),
        published_at: String(published_at),
        ingested_at: String(ingested_at),
      });
      return 1;
    }
    if (sql.startsWith('INSERT OR IGNORE INTO channel_feed_baselines')) {
      const [channel_id, feed_id, seeded_at, seeded_count] = params;
      const key = `${String(channel_id)}::${Number(feed_id)}`;
      if (this.baselines.has(key)) return 0;
      this.baselines.set(key, {
        channel_id: String(channel_id),
        feed_id: Number(feed_id),
        seeded_at: String(seeded_at),
        seeded_count: Number(seeded_count),
      });
      return 1;
    }
    if (sql.startsWith('INSERT OR IGNORE INTO channel_deliveries')) {
      const [
        channel_id, article_id, url_hash, title_hash, guid_hash,
        is_breaking, max_attempts, next_attempt_at, created_at, updated_at,
      ] = params;
      const dup = this.deliveries.some(
        (d) =>
          d.channel_id === String(channel_id) &&
          (d.url_hash === String(url_hash) || d.title_hash === String(title_hash)),
      );
      if (dup) return 0;
      this.deliveries.push({
        id: this.nextDeliveryId++,
        channel_id: String(channel_id),
        article_id: Number(article_id),
        url_hash: String(url_hash),
        title_hash: String(title_hash),
        guid_hash: guid_hash === null ? null : String(guid_hash),
        is_breaking: Number(is_breaking),
        status: 'pending',
        attempt_count: 0,
        max_attempts: Number(max_attempts),
        next_attempt_at: String(next_attempt_at),
        claimed_by: null,
        claim_expires_at: null,
        telegram_message_id: null,
        last_error: null,
        created_at: String(created_at),
        updated_at: String(updated_at),
      });
      return 1;
    }
    if (sql.startsWith("UPDATE channel_deliveries SET status = 'processing'")) {
      const [claimed_by, claim_expires_at, updated_at, id, ts1, ts2] = params;
      const row = this.deliveries.find((d) => d.id === Number(id));
      if (!row) return 0;
      const eligible =
        (row.status === 'pending' && row.next_attempt_at <= String(ts1)) ||
        (row.status === 'processing' && row.claim_expires_at !== null && row.claim_expires_at <= String(ts2));
      if (!eligible) return 0;
      row.status = 'processing';
      row.claimed_by = String(claimed_by);
      row.claim_expires_at = String(claim_expires_at);
      row.updated_at = String(updated_at);
      return 1;
    }
    if (sql.startsWith("UPDATE channel_deliveries SET status = 'delivered'")) {
      const [telegram_message_id, updated_at, id, claimed_by] = params;
      const row = this.deliveries.find((d) => d.id === Number(id) && d.claimed_by === String(claimed_by));
      if (!row) return 0;
      row.status = 'delivered';
      row.telegram_message_id = telegram_message_id === null ? null : Number(telegram_message_id);
      row.claimed_by = null;
      row.claim_expires_at = null;
      row.last_error = null;
      row.updated_at = String(updated_at);
      return 1;
    }
    if (sql.startsWith("UPDATE channel_deliveries SET status = 'skipped'")) {
      const [reason, updated_at, id, claimed_by] = params;
      const row = this.deliveries.find((d) => d.id === Number(id) && d.claimed_by === String(claimed_by));
      if (!row) return 0;
      row.status = 'skipped';
      row.claimed_by = null;
      row.claim_expires_at = null;
      row.last_error = String(reason);
      row.updated_at = String(updated_at);
      return 1;
    }
    if (sql.startsWith('UPDATE channel_deliveries SET status = ?, attempt_count = ?')) {
      const [status, attempt_count, next_attempt_at, last_error, updated_at, id, claimed_by] = params;
      const row = this.deliveries.find((d) => d.id === Number(id) && d.claimed_by === String(claimed_by));
      if (!row) return 0;
      row.status = String(status) as ChannelDeliveryRecord['status'];
      row.attempt_count = Number(attempt_count);
      row.next_attempt_at = String(next_attempt_at);
      row.claimed_by = null;
      row.claim_expires_at = null;
      row.last_error = String(last_error);
      row.updated_at = String(updated_at);
      return 1;
    }
    if (sql.startsWith('INSERT OR IGNORE INTO published_articles')) {
      const [
        channel_id, feed_id, url_hash, title_hash, guid_hash,
        canonical_url, title, category, source_name,
        telegram_message_id, is_breaking, status, published_at,
      ] = params;
      const dup = this.published.some(
        (r) =>
          r.channel_id === String(channel_id) &&
          (r.url_hash === String(url_hash) || r.title_hash === String(title_hash)),
      );
      if (dup) return 0;
      this.published.push({
        id: this.nextArticleId++,
        channel_id: String(channel_id),
        feed_id: feed_id === null ? null : Number(feed_id),
        url_hash: String(url_hash),
        title_hash: String(title_hash),
        guid_hash: guid_hash === null ? null : String(guid_hash),
        canonical_url: String(canonical_url),
        title: String(title),
        category: String(category),
        source_name: String(source_name),
        telegram_message_id: telegram_message_id === null ? null : Number(telegram_message_id),
        is_breaking: Number(is_breaking),
        status: String(status) as 'published' | 'seeded' | 'failed',
        published_at: String(published_at),
      });
      return 1;
    }
    if (sql.startsWith('INSERT OR IGNORE INTO cron_locks')) {
      const [lock_name, owner_id, acquired_at, expires_at] = params;
      const key = String(lock_name);
      if (this.locks.has(key)) return 0;
      this.locks.set(key, {
        lock_name: key,
        owner_id: String(owner_id),
        acquired_at: String(acquired_at),
        expires_at: String(expires_at),
      });
      return 1;
    }
    if (sql.startsWith('UPDATE cron_locks SET owner_id = ?')) {
      const [owner_id, acquired_at, expires_at, lock_name, nowIso] = params;
      const existing = this.locks.get(String(lock_name));
      if (!existing || existing.expires_at > String(nowIso)) return 0;
      this.locks.set(String(lock_name), {
        lock_name: String(lock_name),
        owner_id: String(owner_id),
        acquired_at: String(acquired_at),
        expires_at: String(expires_at),
      });
      return 1;
    }
    if (sql.startsWith('DELETE FROM cron_locks WHERE lock_name = ? AND owner_id = ?')) {
      const existing = this.locks.get(String(params[0]));
      if (existing && existing.owner_id === String(params[1])) {
        this.locks.delete(String(params[0]));
        return 1;
      }
      return 0;
    }
    if (sql.startsWith('INSERT INTO settings')) {
      const [key, value, updated_at] = params;
      this.settings.set(String(key), { key: String(key), value: String(value), updated_at: String(updated_at) });
      return 1;
    }
    if (sql.startsWith('INSERT INTO operational_logs')) {
      const [event_type, channel_id, feed_id, summary, created_at] = params;
      this.logs.push({
        id: this.nextLogId++,
        event_type: String(event_type),
        channel_id: channel_id === null ? null : String(channel_id),
        feed_id: feed_id === null ? null : Number(feed_id),
        summary: String(summary),
        created_at: String(created_at),
      });
      return 1;
    }
    if (sql.startsWith('DELETE FROM published_articles WHERE published_at < ?')) {
      const cutoff = String(params[0]);
      const before = this.published.length;
      this.published = this.published.filter((r) => r.published_at >= cutoff);
      return before - this.published.length;
    }
    if (sql.startsWith("DELETE FROM channel_deliveries WHERE status IN ('delivered', 'failed', 'skipped') AND updated_at < ?")) {
      const cutoff = String(params[0]);
      const before = this.deliveries.length;
      this.deliveries = this.deliveries.filter(
        (d) => !(d.status !== 'pending' && d.status !== 'processing' && d.updated_at < cutoff),
      );
      return before - this.deliveries.length;
    }
    if (sql.startsWith('DELETE FROM ingested_articles WHERE ingested_at < ?')) {
      const cutoff = String(params[0]);
      const activeIds = new Set(
        this.deliveries
          .filter((d) => d.status === 'pending' || d.status === 'processing')
          .map((d) => d.article_id),
      );
      const before = this.ingested.length;
      this.ingested = this.ingested.filter((a) => a.ingested_at >= cutoff || activeIds.has(a.id));
      return before - this.ingested.length;
    }
    if (sql.startsWith('DELETE FROM operational_logs WHERE created_at < ?')) {
      const cutoff = String(params[0]);
      const before = this.logs.length;
      this.logs = this.logs.filter((r) => r.created_at >= cutoff);
      return before - this.logs.length;
    }

    throw new Error(`MockD1 unhandled WRITE: ${sql}`);
  }
}

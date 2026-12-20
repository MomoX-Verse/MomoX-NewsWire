-- =============================================================================
-- MomoX NewsWire v1.1 — Durable Article Ingestion, Per-Channel Delivery Queue,
-- and Per-Feed Baseline Tracking Migration
-- Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)
-- License: MIT
--
-- Backward-compatible with v1.0:
--   - Preserves all existing channels, feeds, ETags/Last-Modified, branding
--     timestamps, settings, operational_logs, and published_articles history.
--   - Additive schema only (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS).
--   - Backfills channel_feed_baselines for already-seeded v1.0 channels so they
--     are not re-seeded or flooded on upgrade.
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Durable Ingested Articles Store
-- Persisted BEFORE advancing feed ETag / Last-Modified validators so articles
-- are never lost on HTTP 304, quiet hours, interval skips, or Worker restarts.
CREATE TABLE IF NOT EXISTS ingested_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_id INTEGER NOT NULL,
  feed_name TEXT NOT NULL,
  source_attribution TEXT NOT NULL,
  source_site_url TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  article_url TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  url_hash TEXT NOT NULL,
  title_hash TEXT NOT NULL,
  guid_hash TEXT DEFAULT NULL,
  thumbnail_url TEXT DEFAULT NULL,
  published_at TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE CASCADE,
  UNIQUE (feed_id, url_hash)
);

CREATE INDEX IF NOT EXISTS idx_ingested_category_pub ON ingested_articles (category, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_ingested_retention ON ingested_articles (ingested_at);

-- 2. Per-Channel, Per-Feed Baseline Tracking
-- Prevents historical article floods across multi-batch feed rotation and when
-- new feeds are added to already-established channels.
CREATE TABLE IF NOT EXISTS channel_feed_baselines (
  channel_id TEXT NOT NULL,
  feed_id INTEGER NOT NULL,
  seeded_at TEXT NOT NULL,
  seeded_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, feed_id),
  FOREIGN KEY (channel_id) REFERENCES channels(channel_id) ON DELETE CASCADE,
  FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cfb_channel ON channel_feed_baselines (channel_id);

-- 3. Durable Per-Channel Delivery Queue with Lease Claims & Bounded Retries
CREATE TABLE IF NOT EXISTS channel_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  article_id INTEGER NOT NULL,
  url_hash TEXT NOT NULL,
  title_hash TEXT NOT NULL,
  guid_hash TEXT DEFAULT NULL,
  is_breaking INTEGER NOT NULL DEFAULT 0 CHECK (is_breaking IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'delivered', 'failed', 'skipped')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TEXT NOT NULL,
  claimed_by TEXT DEFAULT NULL,
  claim_expires_at TEXT DEFAULT NULL,
  telegram_message_id INTEGER DEFAULT NULL,
  last_error TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (channel_id) REFERENCES channels(channel_id) ON DELETE CASCADE,
  FOREIGN KEY (article_id) REFERENCES ingested_articles(id) ON DELETE CASCADE,
  UNIQUE (channel_id, url_hash),
  UNIQUE (channel_id, title_hash)
);

CREATE INDEX IF NOT EXISTS idx_deliveries_due ON channel_deliveries (channel_id, status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_claim ON channel_deliveries (status, claim_expires_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_retention ON channel_deliveries (updated_at);

-- 4. Backward-Compatible Backfill for Existing Seeded v1.0 Channels
-- Preserves established channels' baseline state for currently enabled feeds
-- matching their subscribed categories without losing any history.
INSERT OR IGNORE INTO channel_feed_baselines (channel_id, feed_id, seeded_at, seeded_count)
SELECT c.channel_id, f.id, c.seeded_at, 0
FROM channels c
JOIN feeds f ON f.enabled = 1
WHERE c.seeded_at IS NOT NULL
  AND (
    lower(c.categories_json) LIKE '%"all"%'
    OR lower(c.categories_json) LIKE '%"' || lower(f.category) || '"%'
  );

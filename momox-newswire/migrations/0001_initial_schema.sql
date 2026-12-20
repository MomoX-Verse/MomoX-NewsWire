-- =============================================================================
-- MomoX NewsWire v1.0 — Initial D1 Database Schema
-- Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)
-- License: MIT
-- All timestamps are stored as UTC ISO-8601 strings (YYYY-MM-DDTHH:MM:SS.sssZ).
-- Minimal data storage only: no user tracking, analytics, or personal chat logs.
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Configured Telegram Channels (independent settings per channel)
CREATE TABLE IF NOT EXISTS channels (
  channel_id TEXT PRIMARY KEY,                      -- Telegram chat_id (e.g. "-1001234567890" or "@mychannel")
  title TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  categories_json TEXT NOT NULL DEFAULT '["world","tech"]',
  include_keywords_json TEXT NOT NULL DEFAULT '[]',
  exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
  breaking_keywords_json TEXT NOT NULL DEFAULT '["breaking","urgent","just in","alert","flash"]',
  interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK (interval_minutes >= 5 AND interval_minutes <= 1440),
  max_posts_per_run INTEGER NOT NULL DEFAULT 3 CHECK (max_posts_per_run >= 1 AND max_posts_per_run <= 20),
  max_posts_per_day INTEGER NOT NULL DEFAULT 30 CHECK (max_posts_per_day >= 1 AND max_posts_per_day <= 200),
  quiet_hours_start TEXT DEFAULT NULL,              -- UTC "HH:MM" or NULL
  quiet_hours_end TEXT DEFAULT NULL,                -- UTC "HH:MM" or NULL
  template TEXT NOT NULL DEFAULT 'default',         -- 'default', 'compact', 'detailed', or custom template string
  enable_thumbnails INTEGER NOT NULL DEFAULT 1 CHECK (enable_thumbnails IN (0, 1)),
  enable_breaking_alerts INTEGER NOT NULL DEFAULT 1 CHECK (enable_breaking_alerts IN (0, 1)),
  branding_enabled INTEGER NOT NULL DEFAULT 1 CHECK (branding_enabled IN (0, 1)),
  branding_interval_hours INTEGER NOT NULL DEFAULT 72 CHECK (branding_interval_hours >= 24 AND branding_interval_hours <= 720),
  last_branding_sent_at TEXT DEFAULT NULL,          -- UTC ISO-8601; enforces 1 branding message per 72h persistently
  last_run_at TEXT DEFAULT NULL,                    -- UTC ISO-8601
  seeded_at TEXT DEFAULT NULL,                      -- NULL until initial baseline seeding completes (prevents flood)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. RSS/Atom Feed Sources (preconfigured catalogue + custom admin-managed feeds)
CREATE TABLE IF NOT EXISTS feeds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  feed_url TEXT UNIQUE NOT NULL,
  site_url TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'rss' CHECK (format IN ('rss', 'atom')),
  language TEXT NOT NULL DEFAULT 'en',
  attribution TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
  etag TEXT DEFAULT NULL,
  last_modified TEXT DEFAULT NULL,
  last_fetched_at TEXT DEFAULT NULL,
  last_success_at TEXT DEFAULT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  next_retry_after TEXT DEFAULT NULL,
  last_error TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feeds_category_enabled ON feeds (category, enabled);

-- 3. Persistent Publishing History & Multi-Layer Deduplication
CREATE TABLE IF NOT EXISTS published_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  feed_id INTEGER DEFAULT NULL,
  url_hash TEXT NOT NULL,                           -- SHA-256 of canonicalized article URL
  title_hash TEXT NOT NULL,                         -- SHA-256 of normalized headline (catches cross-feed duplicates)
  guid_hash TEXT DEFAULT NULL,                      -- SHA-256 of feed item GUID if present
  canonical_url TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  source_name TEXT NOT NULL,
  telegram_message_id INTEGER DEFAULT NULL,
  is_breaking INTEGER NOT NULL DEFAULT 0 CHECK (is_breaking IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'seeded', 'failed')),
  published_at TEXT NOT NULL,                       -- UTC ISO-8601 when processed/sent
  FOREIGN KEY (channel_id) REFERENCES channels(channel_id) ON DELETE CASCADE,
  FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE SET NULL,
  UNIQUE (channel_id, url_hash),
  UNIQUE (channel_id, title_hash)
);

CREATE INDEX IF NOT EXISTS idx_published_channel_date ON published_articles (channel_id, status, published_at);
CREATE INDEX IF NOT EXISTS idx_published_retention ON published_articles (published_at);

-- 4. Distributed Cron Execution Lease Lock (prevents concurrent cron collisions)
CREATE TABLE IF NOT EXISTS cron_locks (
  lock_name TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- 5. Global Runtime Settings (retention days, max article age, etc.)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 6. Minimal Operational Audit Log (no user messages or secrets; auto-pruned by retention)
CREATE TABLE IF NOT EXISTS operational_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  channel_id TEXT DEFAULT NULL,
  feed_id INTEGER DEFAULT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_operational_logs_created ON operational_logs (created_at);

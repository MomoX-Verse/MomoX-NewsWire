# Changelog — MomoX NewsWire

**Brand:** MomoX Verse | **Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama) | **License:** MIT

---

## [1.1.0] — 2026-12-20

### Fixed — Publishing Engine Reliability & Fairness
- **Durable D1 Article Ingestion & Per-Channel Delivery Queue (Priority 1):**
  - Added `ingested_articles` and `channel_deliveries` tables via backward-compatible migration `0003_durable_delivery_and_baselines.sql`.
  - Parsed RSS/Atom articles are now persisted to `ingested_articles` and routed into per-channel `channel_deliveries` **before** advancing feed `etag` / `last_modified` validators.
  - Unpublished articles now survive Worker restarts, HTTP 304 Not Modified responses, channel interval skips, quiet hours, `max_posts_per_run` / `max_posts_per_day` caps, and transient Telegram failures.
  - Added atomic per-delivery lease claiming (`claimDelivery` with `claim_expires_at`) so concurrent or overlapping executions cannot process the same pending delivery simultaneously.
  - Added bounded exponential retry backoff (`attempt_count` up to `max_attempts = 5`) for retryable Telegram errors, while preserving cross-feed deduplication (`UNIQUE(channel_id, url_hash)` and `UNIQUE(channel_id, title_hash)`).
- **Fair Feed Rotation for `"all"` Category Subscriptions (Priority 2):**
  - Replaced static `category, id` ordering for `"all"` category channels with `listDueFeeds(categories | null, maxFeeds, now)` ordered by `COALESCE(last_fetched_at, '1970-01-01T00:00:00.000Z') ASC, id ASC` with `next_retry_after` eligibility.
  - Guarantees every enabled feed across the 27-feed catalogue receives fair processing time even when `MAX_FEEDS_PER_RUN` is lower than total enabled feeds.
- **Per-Feed Baseline Initialization Tracking (Priority 3):**
  - Added `channel_feed_baselines` table tracking `(channel_id, feed_id)` initialization independently.
  - Channels are no longer marked `seeded_at` prematurely after the first partial batch; initialization completes only once all applicable enabled feeds for that channel are baselined.
  - Newly added feeds or newly subscribed categories on established channels are baselined per feed without flooding Telegram with historical stories.

### Added — Regression Tests & Upgrade Safety
- Added `tests/v11-regressions.test.ts` verifying all 8 v1.1 regression scenarios (HTTP 304 durability, `max_posts_per_run` spillover, 27-feed fair rotation with `MAX_FEEDS_PER_RUN=15`, multi-batch baseline seeding, post-baseline normal publishing, cross-feed deduplication, failed Telegram send recovery, and concurrent delivery claim exclusion).
- Verified backward-compatible migration `0001 -> 0002 -> 0003` against real SQLite with existing v1.0 channel data, ETags, branding timestamps, and publishing history preserved intact.

### Known Limitations (Documented)
- **Ambiguous Telegram Delivery Outcomes (At-Least-Once Semantics):** Telegram's Bot API `sendMessage` / `sendPhoto` endpoints do not support client-provided idempotency keys. If a network timeout or Worker termination occurs *after* Telegram accepts and posts a message but *before* the Worker receives the HTTP response and records `delivered` in D1, the delivery lease will eventually expire and be retried—creating a small risk of a duplicate post under mid-flight network drops.

---

## [1.0.0] — 2026-12-20
- Initial open-source release of MomoX NewsWire on Cloudflare Workers, D1, Cron Triggers, TypeScript, and Telegram Bot API.

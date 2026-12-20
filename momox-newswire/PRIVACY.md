# Privacy Policy — MomoX NewsWire v1.1

**Effective Date:** December 20, 2026  
**Project:** MomoX NewsWire v1.1 (MomoX Verse)  
**Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama)

MomoX NewsWire is a self-hosted, serverless RSS/Atom-to-Telegram publishing bot built with strict **data minimization** and **privacy-by-design** principles.

---

## 1. Data We Store (Minimal Operational Data Only)

When you deploy MomoX NewsWire to your own Cloudflare account, your Cloudflare D1 database stores **only** the operational state required to publish news reliably:

| Table | Purpose | Personal Data? |
| :--- | :--- | :--- |
| `channels` | Telegram channel IDs, category/keyword preferences, limits, quiet hours, and `last_branding_sent_at` UTC timestamp | No personal user data |
| `feeds` | Public RSS/Atom feed URLs, ETag/Last-Modified headers, and fetch health counters | No |
| `ingested_articles` | Durably cached public RSS/Atom headlines, short excerpts, canonical URLs, and hashes prior to delivery | No |
| `channel_feed_baselines` | Per-channel, per-feed baseline initialization timestamps preventing historical floods | No |
| `channel_deliveries` | Per-channel pending delivery status, bounded retry counters, and lease claims | No |
| `published_articles` | SHA-256 hashes of canonical article URLs, normalized titles, GUIDs, article titles, canonical URLs, and Telegram message IDs for deduplication | No |
| `cron_locks` | Distributed lock lease ID and UTC expiration timestamp | No |
| `settings` | Global retention days and max article age settings | No |
| `operational_logs` | Non-personal system events (e.g., baseline seeding, branding sent) | No |

## 2. Data We Never Collect

MomoX NewsWire **does not**:
- Collect, store, or analyze channel subscriber lists, usernames, phone numbers, or message histories.
- Store incoming Telegram messages from unauthorized users.
- Include third-party analytics, telemetry, tracking pixels, or external reporting endpoints.
- Hardcode or log Bot API tokens, webhook secrets, or authorization credentials (all logs pass through `redactSecrets()`).

## 3. Infrastructure & Sub-Processors (Self-Hosted)

Because MomoX NewsWire is self-hosted, **you** act as the sole data controller:
- **Cloudflare Workers & D1:** Executes the bot and stores operational state inside your own Cloudflare account.
- **Telegram Bot API:** Delivers formatted messages to channels where you explicitly add the bot as an administrator.
- **Public RSS/Atom Publishers:** Contacted via standard HTTP GET requests with no user identifiers.

## 4. Data Retention, Cleanup & Deletion Controls

- **Automatic Retention Pruning:** By default, `published_articles`, completed `channel_deliveries`, unreferenced `ingested_articles`, and `operational_logs` older than **30 days** are automatically deleted during scheduled runs.
- **Configure Retention:** Admins can adjust retention between 1 and 365 days via `/retention <days>`.
- **Immediate Cleanup:** Admins can run `/cleanup` at any time to prune expired records immediately.
- **Full Channel Deletion:** Admins can permanently erase a channel's configuration, pending deliveries, baselines, publishing history, and logs via `/deletechannel <channel_id> confirm`.
- **Full Instance Teardown:** Deleting the Cloudflare Worker and D1 database removes 100% of stored operational data.

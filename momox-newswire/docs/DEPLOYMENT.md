# Deployment & Upgrade Guide — MomoX NewsWire v1.1

**Brand:** MomoX Verse | **Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama)

This guide covers both **fresh v1.1 deployments** and **zero-downtime upgrades from v1.0 to v1.1**.

---

## Official Links

- **Cloudflare Dashboard:** [https://dash.cloudflare.com/](https://dash.cloudflare.com/)
- **Cloudflare Workers Docs:** [https://developers.cloudflare.com/workers/](https://developers.cloudflare.com/workers/)
- **Cloudflare D1 Docs:** [https://developers.cloudflare.com/d1/](https://developers.cloudflare.com/d1/)
- **Cloudflare Cron Triggers Docs:** [https://developers.cloudflare.com/workers/configuration/cron-triggers/](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- **Telegram BotFather:** [https://t.me/BotFather](https://t.me/BotFather)
- **Telegram Bot API Reference:** [https://core.telegram.org/bots/api](https://core.telegram.org/bots/api)
- **Node.js LTS:** [https://nodejs.org/](https://nodejs.org/)

---

## Upgrading from v1.0 to v1.1 (Zero Data Loss)

Migration `0003_durable_delivery_and_baselines.sql` is **strictly additive and backward-compatible**. It preserves all existing channels, custom settings, feed ETags/Last-Modified headers, 72-hour branding timestamps, and `published_articles` history, and automatically backfills `channel_feed_baselines` for already-seeded channels.

1. Keep your existing `database_id` in `wrangler.toml` and your existing Cloudflare Worker secrets (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `ADMIN_USER_IDS`).
2. Install dependencies and verify locally:
   ```bash
   npm install
   npm run typecheck
   npm test
   ```
3. Apply the additive v1.1 D1 migration to your remote database:
   ```bash
   npm run db:migrate:remote
   ```
4. Deploy the updated v1.1 Worker:
   ```bash
   npm run deploy
   ```
5. Verify via `curl -s "https://<YOUR-WORKER-URL>/health"` (`"version":"1.1.0"`) and `/status` in Telegram.

---

## Fresh v1.1 Deployment

### Manual Prerequisites (3 Minutes)
1. **Create a Bot:** Message [@BotFather](https://t.me/BotFather), run `/newbot`, and save your Bot Token.
2. **Get Your Numeric User ID:** Message [@userinfobot](https://t.me/userinfobot) to get your numeric `ADMIN_USER_IDS` value.
3. **Add Bot to Channel:** Add your bot as a Telegram Channel Administrator with **Post Messages** enabled.

### Option A: One-Command Guided Setup
```bash
npm run setup
```

### Option B: Step-by-Step Manual Setup
```bash
# 1. Install & authenticate
npm install
npx wrangler login

# 2. Create D1 database and paste database_id into wrangler.toml
npx wrangler d1 create momox_newswire_db

# 3. Apply all D1 migrations (0001 schema, 0002 verified feeds, 0003 v1.1 durable queue & baselines)
npm run db:migrate:remote

# 4. Set encrypted Worker secrets (generate webhook secret via `openssl rand -hex 32`)
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ADMIN_USER_IDS

# 5. Deploy Worker + 15-minute Cron Trigger
npm run deploy

# 6. Register Telegram Webhook
curl -s "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://<YOUR-WORKER-URL>/webhook/telegram",
    "secret_token": "<WEBHOOK_SECRET>",
    "allowed_updates": ["message"]
  }'
```

### Post-Deployment Verification
- `curl -s "https://<YOUR-WORKER-URL>/health"` → confirms `"ok":true` and `"version":"1.1.0"`.
- Send `/start` to your bot in private chat → confirms admin auth & webhook secret.
- Run `/setup @yourchannel My News` and `/testpost @yourchannel`.
- Note: For channels subscribed to `all` (27 feeds) with `MAX_FEEDS_PER_RUN=15`, initial per-feed baseline seeding spans 2 cron runs (no historical stories posted), after which new stories publish automatically.

---

## Rollback & Teardown

```bash
# Roll back Worker deployment immediately (v1.0 remains schema-compatible with additive 0003 tables)
npx wrangler deployments list
npx wrangler rollback

# Full teardown (removes Worker and all D1 data)
npx wrangler delete
npx wrangler d1 delete momox_newswire_db
```

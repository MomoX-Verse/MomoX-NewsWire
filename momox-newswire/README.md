# ⚡ MomoX NewsWire v1.1

**Production-ready, serverless, open-source RSS/Atom-to-Telegram automated news publisher built for Cloudflare Workers, D1, and Cron Triggers.**

- **Brand:** MomoX Verse
- **Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama)
- **License:** [MIT License](./LICENSE) *(software only — third-party news remains the property of respective publishers; see [TERMS.md](./TERMS.md))*
- **Stack:** TypeScript · [Cloudflare Workers](https://workers.cloudflare.com/) · [Cloudflare D1](https://developers.cloudflare.com/d1/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Telegram Bot API](https://core.telegram.org/bots/api)
- **Cost:** 100% Free-Tier friendly — zero paid APIs, zero AI dependencies, zero R2, zero external servers.

---

## Key Features

- **Multi-Channel Publishing:** Run unlimited independent Telegram channels from a single Worker with per-channel categories, keyword filters, intervals, daily/run limits, quiet hours, templates, thumbnails, and pause/resume controls.
- **Durable D1 Ingestion & Per-Channel Delivery Queue (v1.1):** Parsed articles are durably persisted to D1 (`ingested_articles` + `channel_deliveries`) **before** advancing feed `ETag` / `Last-Modified` validators. Unpublished items survive Worker restarts, HTTP 304 responses, channel intervals, quiet hours, rate caps, and transient Telegram failures, with atomic per-delivery lease claims preventing concurrent duplicate processing.
- **Fair Feed Rotation (v1.1):** Uses `last_fetched_at`-ordered fair rotation (with retry backoff eligibility) for both specific categories and `"all"`, ensuring every feed across the 27-feed catalogue is processed evenly within Cloudflare subrequest limits.
- **Per-Feed Baseline Flood Prevention (v1.1):** Tracks baseline initialization per `(channel_id, feed_id)` in `channel_feed_baselines`. Multi-batch initializations and newly added feeds never flood Telegram with historical stories, and channel initialization is marked complete only once all applicable feeds are baselined.
- **27 Preconfigured, Verified RSS/Atom Feeds:** Ready out of the box across **9 categories** (`india`, `world`, `tech`, `business`, `science`, `sports`, `entertainment`, `gaming`, `crypto`) with source attribution and original links (`config/feeds.catalogue.json`), plus easy custom feed management via Telegram commands.
- **Multi-Layer Deduplication:** Canonical URL normalization (strips `utm_*`, `fbclid`, `gclid`, fragments), SHA-256 URL + normalized headline + GUID hashing, and `UNIQUE` constraints in D1 prevent cross-feed and restart duplicates.
- **Automated 72-Hour Branding Message:** Sends one silent, non-intrusive branding message every 72 hours per channel, persistently tracked in D1 (`channels.last_branding_sent_at`):
  > ⚡ Powered by MomoX Verse | MomoX NewsWire | Owner: [@Its_MomoSama](https://t.me/Its_MomoSama)
  Enabled by default, configurable (`/branding <channel_id> on|off|hours N|status`), and documented in [BRANDING.md](./BRANDING.md).
- **Security & Privacy First:** Admin-only commands (`ADMIN_USER_IDS`), constant-time Telegram webhook secret verification (`X-Telegram-Bot-Api-Secret-Token`), channel admin permission checks (`getChatMember`), SSRF protection blocking private/internal IPs & unsafe redirects, 2 MB feed byte caps, secret redaction in logs, zero user tracking, and built-in data retention & deletion controls.

---

## Quick Start (5 Minutes)

1. **Create a Telegram Bot:** Open [@BotFather](https://t.me/BotFather) on Telegram, run `/newbot`, and save your Bot Token.
2. **Create a Cloudflare Account:** Sign up or log in at the [Cloudflare Dashboard](https://dash.cloudflare.com/).
3. **Run One-Command Guided Setup:**
   ```bash
   npm run setup
   ```
   Upgrading from v1.0? Simply run `npm run db:migrate:remote && npm run deploy` — see **[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)** for full instructions and rollback steps.

---

## Admin Telegram Commands

All commands are restricted strictly to user IDs listed in the `ADMIN_USER_IDS` Worker secret.

| Command | Description |
| :--- | :--- |
| `/start`, `/help` | Show version, branding, and command reference |
| `/setup <channel_id> [title]` | Verify bot admin post permissions and register a channel |
| `/channels` | List all configured channels and their status |
| `/pause <channel_id>` / `/resume <channel_id>` | Pause or resume automated publishing for a channel |
| `/categories <channel_id> <cat1,cat2\|all>` | Set subscribed categories (`india`, `world`, `tech`, `business`, `science`, `sports`, `entertainment`, `gaming`, `crypto`, or `all`) |
| `/keywords <channel_id> <include\|exclude\|breaking\|clear> [kw1,kw2]` | Configure keyword filters and breaking-news triggers |
| `/interval <channel_id> <minutes>` | Set minimum publishing interval per channel (`5`–`1440`) |
| `/limits <channel_id> <per_run> <per_day>` | Configure per-run (`1`–`20`) and daily UTC (`1`–`200`) post limits |
| `/quiet <channel_id> <HH:MM-HH:MM\|off>` | Configure UTC quiet hours (supports overnight windows like `22:00-06:00`) |
| `/template <channel_id> <default\|compact\|detailed\|custom>` | Choose a preset or supply a custom HTML template |
| `/thumbnails <channel_id> <on\|off>` | Enable/disable article thumbnails (with automatic text fallback) |
| `/branding <channel_id> <on\|off\|hours N\|status>` | Control or inspect the 72-hour MomoX Verse branding message |
| `/feeds [category]` | List active RSS/Atom feeds |
| `/addfeed <category> <Name> \| <feed_url> \| [site_url]` | SSRF-validate, live-probe, and add a custom RSS/Atom feed |
| `/togglefeed <feed_id>` / `/removefeed <feed_id>` | Enable/disable or permanently remove a feed |
| `/status [channel_id]` | View system health or detailed per-channel metrics |
| `/testpost <channel_id> [category]` | Send a formatted test post to verify permissions and template |
| `/runnow` | Manually trigger a bounded publish cycle (respecting cron lock) |
| `/retention <days>` / `/cleanup` | Configure history retention (`1`–`365` days) or prune immediately |
| `/deletechannel <channel_id> confirm` | Permanently delete a channel and all its history |

---

## Known Limitations

- **Ambiguous Telegram Delivery Outcomes (At-Least-Once Delivery):** Telegram's Bot API does not provide client-side idempotency keys for `sendMessage` or `sendPhoto`. If a network timeout, connection reset, or Worker isolate termination occurs *after* Telegram has delivered a post to a channel but *before* the Worker receives the response and updates D1, the delivery's processing lease (`DELIVERY_CLAIM_TTL_SECONDS = 180s`) will expire and a subsequent run may retry the send, potentially creating a duplicate message in that edge case.
- **Cloudflare Workers Free-Tier Subrequest Limits:** Each cron run is bounded by `MAX_FEEDS_PER_RUN` (default `15`) and per-channel `max_posts_per_run` to stay well inside Cloudflare's subrequest budget. With 27 feeds enabled, full catalogue rotation completes across 2 consecutive cron cycles.
- **RSS/Atom Publisher Terms:** Publishers occasionally change feed URLs, rate-limit cloud IPs, or enforce non-commercial RSS terms. Operators are responsible for feed compliance (see [TERMS.md](./TERMS.md)).

---

## Local Verification & Testing

```bash
npm install
npm run typecheck      # Strict TypeScript check
npm test               # Run full Vitest suite (v1.0 + v1.1 regression tests)
npm run verify:feeds   # Optional: live-check all 27 catalogue feeds
```

## Documentation & Policies

- [Changelog (v1.1.0)](./CHANGELOG.md)
- [Deployment & v1.0 → v1.1 Upgrade Guide](./docs/DEPLOYMENT.md)
- [Troubleshooting Guide](./docs/TROUBLESHOOTING.md)
- [Branding Policy](./BRANDING.md)
- [Privacy Policy](./PRIVACY.md)
- [Terms, Copyright & Acceptable-Use Policy](./TERMS.md)
- [MIT License](./LICENSE)

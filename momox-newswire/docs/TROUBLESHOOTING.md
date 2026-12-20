# Troubleshooting Guide — MomoX NewsWire v1.0

**Brand:** MomoX Verse | **Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama)

---

## 1. Bot Does Not Reply to Admin Commands

- **Check Webhook Secret (401 Unauthorized):**
  Run `curl -s "https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo"`. If `last_error_message` shows `401 Unauthorized`, the `secret_token` passed to `setWebhook` does not match your `TELEGRAM_WEBHOOK_SECRET` Worker secret. Re-run `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` and `setWebhook` with the exact same value.
- **Check `ADMIN_USER_IDS`:**
  Only numeric Telegram user IDs listed in `ADMIN_USER_IDS` (comma-separated, no `@` symbols or spaces) are authorized. Verify your numeric ID via [@userinfobot](https://t.me/userinfobot).
- **Inspect Live Logs:**
  ```bash
  npx wrangler tail
  ```
  All secrets are automatically redacted in logs.

## 2. `/setup` Fails with Channel Permission Error

- Ensure you added the bot to the channel as an **Administrator** (not just a subscriber) with **Post Messages** enabled.
- For **public channels**, use `@channelusername` (including `@`).
- For **private channels**, use the full numeric ID starting with `-100` (e.g., `-1001234567890`).

## 3. No Articles Posted After First `/runnow` or First Cron

- **Expected Behavior (Flood Prevention):** On a channel's first run (`seeded_at IS NULL`), MomoX NewsWire intentionally marks currently visible feed items as `seeded` in D1 so your channel is not flooded with old news.
- Subsequent cron runs (every 15 minutes) will publish all newly arriving articles automatically.
- Use `/status <channel_id>` to check:
  - Is the channel `Paused`? → Run `/resume <channel_id>`.
  - Is it inside UTC **Quiet Hours**? → Check `/quiet <channel_id> off` or adjust UTC window.
  - Has it reached `max_posts_per_day`? → Adjust via `/limits <channel_id> <per_run> <per_day>`.

## 4. Telegram API Errors (400 / 403 / 429)

- **429 Too Many Requests:** Handled automatically with bounded `retry_after` backoff and inter-message pacing. If frequent, reduce `max_posts_per_run` via `/limits`.
- **403 Forbidden:** The bot was removed from the channel or lost Post Messages permission. Re-grant admin permissions in Telegram.
- **400 Bad Request (Image/Photo Failed):** MomoX NewsWire automatically falls back to sending a clean HTML text message if a publisher's thumbnail URL is broken or unsupported. You can also disable thumbnails per channel with `/thumbnails <channel_id> off`.

## 5. Custom Feed Rejected by `/addfeed`

- **Blocked URL / SSRF Guard:** `localhost`, private IPv4/IPv6 ranges (`127.0.0.1`, `10.x`, `192.168.x`, `169.254.x`, `::1`), non-HTTP(S) schemes, embedded credentials, and redirects to private hosts are intentionally blocked for security.
- **Feed Verification Failed:** Confirm the URL returns valid RSS 2.0 or Atom 1.0 XML under 2 MB within 10 seconds.

## 6. D1 Migration or Binding Errors

- **`database_id` placeholder error:** Make sure you replaced `REPLACE_WITH_YOUR_D1_DATABASE_ID` in `wrangler.toml` with the UUID from `npx wrangler d1 create momox_newswire_db`.
- **`no such table: channels`:** Apply remote migrations with `npm run db:migrate:remote`.

## 7. 72-Hour Branding Message Questions

- Check status anytime with `/branding <channel_id> status`.
- Branding is persisted via `channels.last_branding_sent_at` in D1, so redeployments will never reset the 72-hour timer.
- To adjust or disable per channel: `/branding <channel_id> hours 72` or `/branding <channel_id> off`.

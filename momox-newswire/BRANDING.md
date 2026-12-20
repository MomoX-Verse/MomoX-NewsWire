# Branding Policy — MomoX NewsWire v1.0

**Brand:** MomoX Verse  
**Product:** MomoX NewsWire v1.0  
**Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama)  
**License:** MIT License (`LICENSE`)

---

## 1. Automated 72-Hour Channel Branding Message

MomoX NewsWire includes a built-in, transparent, low-frequency branding footer message designed to credit the open-source project without disrupting readers:

> ⚡ Powered by MomoX Verse | MomoX NewsWire | Owner: [@Its_MomoSama](https://t.me/Its_MomoSama)

### Exact HTML Sent to Telegram
```html
⚡ Powered by MomoX Verse | MomoX NewsWire | Owner: <a href="https://t.me/Its_MomoSama">@Its_MomoSama</a>
```

### Operational Guarantees
- **Frequency:** Sent at most **once every 72 hours** per active channel by default.
- **Persistent Tracking:** The exact UTC timestamp of the last branding message is persisted in Cloudflare D1 (`channels.last_branding_sent_at`), preventing duplicate sends across Worker restarts, redeployments, or repeated cron runs.
- **Silent & Respectful:** Sent with `disable_notification: true` and `disable_web_page_preview: true`, and automatically deferred during configured UTC quiet hours.
- **Enabled by Default & Configurable:** Admins can inspect, adjust, or toggle it per channel at any time using Telegram commands:
  - `/branding <channel_id> status` — View current state, interval, and last sent UTC timestamp.
  - `/branding <channel_id> hours <24..720>` — Change the interval (default `72`).
  - `/branding <channel_id> off` — Disable automated branding for a channel.
  - `/branding <channel_id> on` — Re-enable automated branding for a channel.

## 2. Attribution & Open-Source Fork Guidelines

- Under the **MIT License**, you are free to self-host, modify, and redistribute MomoX NewsWire while retaining the copyright and license notices in `LICENSE`.
- Keeping the 72-hour branding message enabled is appreciated as a way to support ongoing open-source maintenance by **MomoX Verse** ([@Its_MomoSama](https://t.me/Its_MomoSama)).
- If you publish a derivative or fork, clearly distinguish your project name from official MomoX Verse releases and do not imply official endorsement without written permission from [@Its_MomoSama](https://t.me/Its_MomoSama).

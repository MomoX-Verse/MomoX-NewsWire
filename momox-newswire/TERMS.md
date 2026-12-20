# Terms of Use, Acceptable-Use Policy, Copyright Policy & Disclaimer

**Project:** MomoX NewsWire v1.0  
**Brand:** MomoX Verse | **Owner:** [@Its_MomoSama](https://t.me/Its_MomoSama)  
**Software License:** MIT License (`LICENSE`)

---

## 1. Software License vs. Third-Party News Rights

It is essential to distinguish between two separate sets of rights:

1. **MomoX NewsWire Software (MIT License):** The TypeScript source code, D1 migrations, scripts, and documentation in this repository are open-source and licensed under the MIT License (`LICENSE`).
2. **Third-Party News Content (Publisher Copyrights):** Every headline, excerpt, thumbnail image, and article fetched from an RSS/Atom feed belongs **exclusively to its respective publisher or rights holder**. Nothing in this repository grants you a license to republish full articles, remove attribution, or violate any publisher's Terms of Service.

## 2. Copyright & Publisher-Respect Policy

MomoX NewsWire is architected to respect publisher rights and syndication standards:
- **Headlines & Short Permitted Excerpts Only:** Excerpts are automatically stripped of markup and capped at **280 characters**.
- **Mandatory Attribution & Original Links:** Default templates always include the publisher's name, source website link, and a direct link to the original article.
- **No Paywall Bypassing or Full-Article Scraping:** MomoX NewsWire only consumes official, publicly exposed RSS/Atom syndication XML feeds. It never scrapes full web pages or bypasses paywalls, login walls, or robots restrictions.
- **Operator Responsibility:** Before enabling any feed (preconfigured or custom) in a public or commercial Telegram channel, **you** are responsible for verifying that your usage complies with that publisher's RSS Terms of Use (for example, some publishers restrict RSS feeds to personal or non-commercial use). Remove or disable any feed immediately via `/removefeed <id>` or `/togglefeed <id>` upon a publisher's request.

## 3. Acceptable-Use Policy (AUP)

By deploying or operating MomoX NewsWire, you agree **not** to use it to:
- Distribute spam, misinformation, defamatory content, malware links, or unlawful material.
- Violate Telegram's Terms of Service, Bot API rules, or Cloudflare's Acceptable Use Policy.
- Probe, scan, or attack internal networks or third-party servers (the software enforces SSRF protections, response size caps, and rate limiting by design).
- Circumvent publisher paywalls, copyright notices, or robots/rate-limit rules.

## 4. Disclaimer of Warranties & Limitation of Liability

MomoX NewsWire is provided **"AS IS"**, without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, uptime, feed availability, or non-infringement. Neither **MomoX Verse** nor **@Its_MomoSama** is responsible for the accuracy, legality, or availability of third-party RSS/Atom feeds, nor for any damages, channel bans, API limits, or copyright claims resulting from your deployment or configuration of this software.

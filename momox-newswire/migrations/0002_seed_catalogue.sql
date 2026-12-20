-- =============================================================================
-- MomoX NewsWire v1.0 — Seed Verified RSS/Atom Feed Catalogue (27 Feeds)
-- Idempotent: safe to re-run without duplicating or overwriting custom edits.
-- =============================================================================

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('retention_days', '30', '2026-12-20T00:00:00.000Z'),
  ('max_article_age_hours', '24', '2026-12-20T00:00:00.000Z'),
  ('default_branding_interval_hours', '72', '2026-12-20T00:00:00.000Z');

INSERT OR IGNORE INTO feeds (slug, name, category, feed_url, site_url, format, language, attribution, enabled, is_builtin, created_at, updated_at) VALUES
  -- India
  ('the-hindu-national', 'The Hindu - National', 'india', 'https://www.thehindu.com/news/national/feeder/default.rss', 'https://www.thehindu.com/news/national/', 'rss', 'en', 'The Hindu', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('livemint-news', 'Livemint - News', 'india', 'https://www.livemint.com/rss/news', 'https://www.livemint.com/news', 'rss', 'en', 'Livemint', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('ndtv-india', 'NDTV - India News', 'india', 'https://feeds.feedburner.com/ndtvnews-india-news', 'https://www.ndtv.com/india', 'rss', 'en', 'NDTV', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- World
  ('bbc-world', 'BBC News - World', 'world', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'https://www.bbc.com/news/world', 'rss', 'en', 'BBC News', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('aljazeera-world', 'Al Jazeera - News', 'world', 'https://www.aljazeera.com/xml/rss/all.xml', 'https://www.aljazeera.com/', 'rss', 'en', 'Al Jazeera', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('npr-world', 'NPR - World', 'world', 'https://feeds.npr.org/1004/rss.xml', 'https://www.npr.org/sections/world/', 'rss', 'en', 'NPR', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Tech
  ('techcrunch', 'TechCrunch', 'tech', 'https://techcrunch.com/feed/', 'https://techcrunch.com/', 'rss', 'en', 'TechCrunch', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('the-verge', 'The Verge', 'tech', 'https://www.theverge.com/rss/index.xml', 'https://www.theverge.com/', 'atom', 'en', 'The Verge', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('wired', 'Wired', 'tech', 'https://www.wired.com/feed/rss', 'https://www.wired.com/', 'rss', 'en', 'WIRED', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Business
  ('bbc-business', 'BBC News - Business', 'business', 'https://feeds.bbci.co.uk/news/business/rss.xml', 'https://www.bbc.com/news/business', 'rss', 'en', 'BBC News', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('livemint-markets', 'Livemint - Markets', 'business', 'https://www.livemint.com/rss/markets', 'https://www.livemint.com/market', 'rss', 'en', 'Livemint', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('the-hindu-business', 'The Hindu - Business', 'business', 'https://www.thehindu.com/business/feeder/default.rss', 'https://www.thehindu.com/business/', 'rss', 'en', 'The Hindu', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Science
  ('bbc-science', 'BBC News - Science & Environment', 'science', 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml', 'https://www.bbc.com/news/science_and_environment', 'rss', 'en', 'BBC News', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('sciencedaily-top', 'ScienceDaily - Top Science', 'science', 'https://www.sciencedaily.com/rss/top/science.xml', 'https://www.sciencedaily.com/', 'rss', 'en', 'ScienceDaily', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('the-hindu-science', 'The Hindu - Science', 'science', 'https://www.thehindu.com/sci-tech/science/feeder/default.rss', 'https://www.thehindu.com/sci-tech/science/', 'rss', 'en', 'The Hindu', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Sports
  ('bbc-sport', 'BBC Sport', 'sports', 'https://feeds.bbci.co.uk/sport/rss.xml', 'https://www.bbc.com/sport', 'rss', 'en', 'BBC Sport', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('espn-top', 'ESPN Top Headlines', 'sports', 'https://www.espn.com/espn/rss/news', 'https://www.espn.com/', 'rss', 'en', 'ESPN', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('the-hindu-sport', 'The Hindu - Sport', 'sports', 'https://www.thehindu.com/sport/feeder/default.rss', 'https://www.thehindu.com/sport/', 'rss', 'en', 'The Hindu', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Entertainment
  ('bbc-entertainment', 'BBC News - Entertainment & Arts', 'entertainment', 'https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml', 'https://www.bbc.com/news/entertainment_and_arts', 'rss', 'en', 'BBC News', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('variety', 'Variety', 'entertainment', 'https://variety.com/feed/', 'https://variety.com/', 'rss', 'en', 'Variety', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('hollywood-reporter', 'The Hollywood Reporter', 'entertainment', 'https://www.hollywoodreporter.com/feed/', 'https://www.hollywoodreporter.com/', 'rss', 'en', 'The Hollywood Reporter', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Gaming
  ('ign-all', 'IGN All', 'gaming', 'https://feeds.feedburner.com/ign/all', 'https://www.ign.com/', 'rss', 'en', 'IGN', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('polygon', 'Polygon', 'gaming', 'https://www.polygon.com/rss/index.xml', 'https://www.polygon.com/', 'rss', 'en', 'Polygon', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('kotaku', 'Kotaku', 'gaming', 'https://kotaku.com/rss', 'https://kotaku.com/', 'rss', 'en', 'Kotaku', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),

  -- Crypto
  ('cointelegraph', 'Cointelegraph', 'crypto', 'https://cointelegraph.com/rss', 'https://cointelegraph.com/', 'rss', 'en', 'Cointelegraph', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('decrypt', 'Decrypt', 'crypto', 'https://decrypt.co/feed', 'https://decrypt.co/', 'rss', 'en', 'Decrypt', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'),
  ('the-block', 'The Block', 'crypto', 'https://www.theblock.co/rss.xml', 'https://www.theblock.co/', 'rss', 'en', 'The Block', 1, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');

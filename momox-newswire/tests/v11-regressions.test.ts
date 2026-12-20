/**
 * MomoX NewsWire v1.1 — Comprehensive Regression Test Suite
 * Verifies all 8 required v1.1 reliability & architecture fixes:
 *  1. Channel becoming due later still receives previously fetched articles after HTTP 304.
 *  2. Articles exceeding max_posts_per_run remain pending and are eventually delivered.
 *  3. All 27 feeds are eventually fetched with MAX_FEEDS_PER_RUN=15 (fair rotation).
 *  4. Initial baseline seeding works across multiple batches without publishing historical stories.
 *  5. New articles arriving after baseline completion are published normally.
 *  6. Cross-feed duplicate stories are still suppressed.
 *  7. Failed Telegram sends remain recoverable on subsequent runs.
 *  8. Concurrent executions cannot process the same pending delivery simultaneously.
 */

import { describe, expect, it } from 'vitest';
import { BUILTIN_CATEGORIES } from '../src/constants';
import { NewsWireRepository } from '../src/db/repository';
import { runPublishCycle } from '../src/engine/publisher';
import { TelegramClient } from '../src/telegram/client';
import type { Env } from '../src/types';
import { Logger } from '../src/utils/logger';
import { InMemoryD1Database } from './helpers/mockD1';

function buildRss(items: Array<{ title: string; link: string; pubDate: string; desc?: string }>): string {
  const xmlItems = items
    .map(
      (i) => `
    <item>
      <title><![CDATA[${i.title}]]></title>
      <link>${i.link}</link>
      <pubDate>${i.pubDate}</pubDate>
      <description><![CDATA[${i.desc ?? 'Short permitted excerpt.'}]]></description>
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>${xmlItems}</channel></rss>`;
}

function makeEnv(db: InMemoryD1Database): Env {
  return {
    DB: db.asD1(),
    TELEGRAM_BOT_TOKEN: '123456789:TEST_TOKEN_SECRET_VALUE_ABCDEF',
    TELEGRAM_WEBHOOK_SECRET: 'webhook-secret-test-value-123456',
    ADMIN_USER_IDS: '999999',
    MAX_FEEDS_PER_RUN: '15',
    LOG_LEVEL: 'error',
  };
}

function createRecordingTelegram(
  botToken: string,
  handler?: (method: string, body: Record<string, unknown>, callNum: number) => Promise<Response> | Response,
) {
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  let msgId = 1000;
  let callNum = 0;

  const fetchImpl: typeof fetch = async (input, init) => {
    callNum += 1;
    const method = String(input).split('/').pop()!;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ method, body });
    if (handler) {
      return handler(method, body, callNum);
    }
    return Response.json({ ok: true, result: { message_id: ++msgId } });
  };

  const client = new TelegramClient({ botToken, fetchImpl, maxRetries: 0 });
  return { client, sent };
}

describe('MomoX NewsWire v1.1 Regression Suite', () => {
  it('1. delivers previously fetched articles to a channel that becomes due later even after HTTP 304', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');
    const { client: telegram, sent } = createRecordingTelegram(env.TELEGRAM_BOT_TOKEN);

    const feed = await repo.addFeed({
      slug: 'tech-one',
      name: 'Tech One',
      category: 'tech',
      feedUrl: 'https://tech1.example.com/rss.xml',
      siteUrl: 'https://tech1.example.com/',
      format: 'rss',
      attribution: 'Tech One',
    });

    const t0 = new Date('2026-12-20T10:00:00Z');
    await repo.upsertChannel('-1001001', 'Slow Interval Channel', t0);
    await repo.updateChannelField('-1001001', {
      categories_json: JSON.stringify(['tech']),
      interval_minutes: 60,
      branding_enabled: 0,
      seeded_at: t0.toISOString(),
      last_run_at: t0.toISOString(),
    });
    await repo.markFeedBaselinedForChannel('-1001001', feed.id, 0, t0);

    // T+15m: Channel is NOT due yet (interval is 60m), but feed returns HTTP 200 with ETag + new article
    const t15 = new Date('2026-12-20T10:15:00Z');
    const fetchT15: typeof fetch = async () =>
      new Response(
        buildRss([
          {
            title: 'Durable Story Fetched Before Channel Due',
            link: 'https://tech1.example.com/durable-story',
            pubDate: 'Sun, 20 Dec 2026 10:10:00 GMT',
          },
        ]),
        { status: 200, headers: { etag: '"etag-v2"' } },
      );

    const run1 = await runPublishCycle(env, repo, telegram, logger, {
      now: t15,
      fetchImpl: fetchT15,
      interMessageDelayMs: 0,
    });
    expect(run1.articlesEnqueued).toBe(1);
    expect(run1.articlesPublished).toBe(0);
    expect(sent).toHaveLength(0);

    // T+60m: Channel IS now due, and feed returns HTTP 304 Not Modified!
    const t60 = new Date('2026-12-20T11:00:00Z');
    const fetchT60: typeof fetch = async (_input, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      expect(headers?.['If-None-Match']).toBe('"etag-v2"');
      return new Response(null, { status: 304, headers: { etag: '"etag-v2"' } });
    };

    const run2 = await runPublishCycle(env, repo, telegram, logger, {
      now: t60,
      fetchImpl: fetchT60,
      interMessageDelayMs: 0,
    });

    expect(run2.articlesPublished).toBe(1);
    expect(sent).toHaveLength(1);
    expect(String(sent[0]!.body.text)).toContain('Durable Story Fetched Before Channel Due');
  });

  it('2. keeps articles exceeding max_posts_per_run pending and delivers them on subsequent runs', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');
    const { client: telegram, sent } = createRecordingTelegram(env.TELEGRAM_BOT_TOKEN);

    const feed = await repo.addFeed({
      slug: 'world-one',
      name: 'World One',
      category: 'world',
      feedUrl: 'https://world1.example.com/rss.xml',
      siteUrl: 'https://world1.example.com/',
      format: 'rss',
      attribution: 'World One',
    });

    const t0 = new Date('2026-12-20T10:00:00Z');
    await repo.upsertChannel('-1001002', 'Rate Limited Channel', t0);
    await repo.updateChannelField('-1001002', {
      categories_json: JSON.stringify(['world']),
      interval_minutes: 15,
      max_posts_per_run: 2,
      max_posts_per_day: 20,
      branding_enabled: 0,
      seeded_at: t0.toISOString(),
    });
    await repo.markFeedBaselinedForChannel('-1001002', feed.id, 0, t0);

    // 5 articles arrive in one feed fetch; max_posts_per_run = 2
    const t1 = new Date('2026-12-20T10:20:00Z');
    const fiveItemsRss = buildRss([
      { title: 'Story 1', link: 'https://world1.example.com/1', pubDate: 'Sun, 20 Dec 2026 10:15:00 GMT' },
      { title: 'Story 2', link: 'https://world1.example.com/2', pubDate: 'Sun, 20 Dec 2026 10:14:00 GMT' },
      { title: 'Story 3', link: 'https://world1.example.com/3', pubDate: 'Sun, 20 Dec 2026 10:13:00 GMT' },
      { title: 'Story 4', link: 'https://world1.example.com/4', pubDate: 'Sun, 20 Dec 2026 10:12:00 GMT' },
      { title: 'Story 5', link: 'https://world1.example.com/5', pubDate: 'Sun, 20 Dec 2026 10:11:00 GMT' },
    ]);

    const run1 = await runPublishCycle(env, repo, telegram, logger, {
      now: t1,
      fetchImpl: async () => new Response(fiveItemsRss, { status: 200, headers: { etag: '"batch1"' } }),
      interMessageDelayMs: 0,
    });
    expect(run1.articlesEnqueued).toBe(5);
    expect(run1.articlesPublished).toBe(2);

    // Run 2 (+15m) with HTTP 304 -> delivers next 2
    const t2 = new Date('2026-12-20T10:35:00Z');
    const run2 = await runPublishCycle(env, repo, telegram, logger, {
      now: t2,
      fetchImpl: async () => new Response(null, { status: 304 }),
      interMessageDelayMs: 0,
    });
    expect(run2.articlesPublished).toBe(2);

    // Run 3 (+30m) with HTTP 304 -> delivers final 1
    const t3 = new Date('2026-12-20T10:50:00Z');
    const run3 = await runPublishCycle(env, repo, telegram, logger, {
      now: t3,
      fetchImpl: async () => new Response(null, { status: 304 }),
      interMessageDelayMs: 0,
    });
    expect(run3.articlesPublished).toBe(1);
    expect(sent).toHaveLength(5);
  });

  it('3, 4 & 5. fairly rotates all 27 feeds with MAX_FEEDS_PER_RUN=15, completes multi-batch baseline without historical flood, then publishes new articles normally', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');
    const { client: telegram, sent } = createRecordingTelegram(env.TELEGRAM_BOT_TOKEN);

    // Seed 27 feeds across all 9 categories (3 per category)
    let idx = 0;
    for (const cat of BUILTIN_CATEGORIES) {
      for (let n = 1; n <= 3; n++) {
        idx += 1;
        await repo.addFeed({
          slug: `${cat}-feed-${n}`,
          name: `${cat.toUpperCase()} Feed ${n}`,
          category: cat,
          feedUrl: `https://feed-${idx}.example.com/rss.xml`,
          siteUrl: `https://feed-${idx}.example.com/`,
          format: 'rss',
          attribution: `${cat.toUpperCase()} Feed ${n}`,
        });
      }
    }
    expect(db.feeds.size).toBe(27);

    // Channel subscribed to "all"
    const t0 = new Date('2026-12-20T10:00:00Z');
    await repo.upsertChannel('-1001003', 'All Categories Wire', t0);
    await repo.updateChannelField('-1001003', {
      categories_json: JSON.stringify(['all']),
      branding_enabled: 0,
    });

    const fetchedFeedUrls = new Set<string>();
    let publishNewOnFeed27 = false;

    const feedFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedFeedUrls.add(url);
      const idMatch = /feed-(\d+)\.example\.com/.exec(url);
      const feedNum = Number(idMatch?.[1] ?? 0);

      const items = [
        {
          title: `Historical Story From Feed ${feedNum}`,
          link: `https://feed-${feedNum}.example.com/historical`,
          pubDate: 'Sun, 20 Dec 2026 09:00:00 GMT',
        },
      ];

      if (publishNewOnFeed27 && feedNum === 27) {
        items.unshift({
          title: 'Brand New Post-Baseline Story From Feed 27',
          link: 'https://feed-27.example.com/brand-new-story',
          pubDate: 'Sun, 20 Dec 2026 10:35:00 GMT',
        });
      }

      return new Response(buildRss(items), { status: 200 });
    };

    // RUN 1 (T+0m): Fetches first 15 feeds -> seeds 15 historical stories, channel NOT yet fully seeded
    const run1 = await runPublishCycle(env, repo, telegram, logger, {
      now: t0,
      fetchImpl: feedFetch,
      interMessageDelayMs: 0,
      maxFeedsPerRun: 15,
    });
    expect(run1.feedsFetched).toBe(15);
    expect(run1.articlesSeeded).toBe(15);
    expect(run1.articlesPublished).toBe(0);
    expect((await repo.getChannel('-1001003'))!.seededAt).toBeNull();
    expect(sent).toHaveLength(0);

    // RUN 2 (T+15m): Fair rotation fetches remaining 12 feeds (16..27) + 3 oldest (1..3) -> all 27 fetched & baselined!
    const t15 = new Date('2026-12-20T10:15:00Z');
    const run2 = await runPublishCycle(env, repo, telegram, logger, {
      now: t15,
      fetchImpl: feedFetch,
      interMessageDelayMs: 0,
      maxFeedsPerRun: 15,
    });
    expect(run2.feedsFetched).toBe(15);
    expect(fetchedFeedUrls.size).toBe(27); // Every single one of 27 feeds was fetched!
    expect(run2.articlesSeeded).toBe(12); // Feeds 16..27 seeded without flooding
    expect(run2.articlesPublished).toBe(0);
    expect((await repo.getChannel('-1001003'))!.seededAt).not.toBeNull();
    expect(sent).toHaveLength(0);

    // RUN 3 & 4: A brand-new article arrives on Feed 27 after baseline completion -> published normally!
    publishNewOnFeed27 = true;
    const t30 = new Date('2026-12-20T10:30:00Z');
    await runPublishCycle(env, repo, telegram, logger, {
      now: t30,
      fetchImpl: feedFetch,
      interMessageDelayMs: 0,
      maxFeedsPerRun: 15,
    });
    const t45 = new Date('2026-12-20T10:45:00Z');
    await runPublishCycle(env, repo, telegram, logger, {
      now: t45,
      fetchImpl: feedFetch,
      interMessageDelayMs: 0,
      maxFeedsPerRun: 15,
    });

    expect(sent).toHaveLength(1);
    expect(String(sent[0]!.body.text)).toContain('Brand New Post-Baseline Story From Feed 27');
  });

  it('6. suppresses cross-feed duplicate stories across durable ingestion and delivery', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');
    const { client: telegram, sent } = createRecordingTelegram(env.TELEGRAM_BOT_TOKEN);

    const f1 = await repo.addFeed({
      slug: 'dup-a',
      name: 'Source A',
      category: 'science',
      feedUrl: 'https://sci-a.example.com/rss.xml',
      siteUrl: 'https://sci-a.example.com/',
      format: 'rss',
      attribution: 'Source A',
    });
    const f2 = await repo.addFeed({
      slug: 'dup-b',
      name: 'Source B',
      category: 'science',
      feedUrl: 'https://sci-b.example.com/rss.xml',
      siteUrl: 'https://sci-b.example.com/',
      format: 'rss',
      attribution: 'Source B',
    });

    const t0 = new Date('2026-12-20T10:00:00Z');
    await repo.upsertChannel('-1001004', 'Science Wire', t0);
    await repo.updateChannelField('-1001004', {
      categories_json: JSON.stringify(['science']),
      branding_enabled: 0,
      seeded_at: t0.toISOString(),
    });
    await repo.markFeedBaselinedForChannel('-1001004', f1.id, 0, t0);
    await repo.markFeedBaselinedForChannel('-1001004', f2.id, 0, t0);

    const feedFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('sci-a')) {
        return new Response(
          buildRss([
            {
              title: 'Telescope Discovers Water Vapor on Distant Exoplanet!',
              link: 'https://sci-a.example.com/exoplanet-water?utm_source=feed',
              pubDate: 'Sun, 20 Dec 2026 10:10:00 GMT',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(
        buildRss([
          {
            title: 'Telescope Discovers Water Vapor on Distant Exoplanet',
            link: 'https://sci-b.example.com/different-url-same-headline',
            pubDate: 'Sun, 20 Dec 2026 10:11:00 GMT',
          },
        ]),
        { status: 200 },
      );
    };

    const run = await runPublishCycle(env, repo, telegram, logger, {
      now: new Date('2026-12-20T10:20:00Z'),
      fetchImpl: feedFetch,
      interMessageDelayMs: 0,
    });

    expect(run.articlesEnqueued).toBe(1);
    expect(run.articlesPublished).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('7. keeps failed Telegram sends pending with backoff and recovers on a later run', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');

    let shouldFailTelegram = true;
    const { client: telegram, sent } = createRecordingTelegram(env.TELEGRAM_BOT_TOKEN, (_method, _body) => {
      if (shouldFailTelegram) {
        return Response.json({ ok: false, error_code: 502, description: 'Bad Gateway' }, { status: 502 });
      }
      return Response.json({ ok: true, result: { message_id: 2026 } });
    });

    const feed = await repo.addFeed({
      slug: 'crypto-one',
      name: 'Crypto One',
      category: 'crypto',
      feedUrl: 'https://crypto1.example.com/rss.xml',
      siteUrl: 'https://crypto1.example.com/',
      format: 'rss',
      attribution: 'Crypto One',
    });

    const t0 = new Date('2026-12-20T10:00:00Z');
    await repo.upsertChannel('-1001005', 'Crypto Wire', t0);
    await repo.updateChannelField('-1001005', {
      categories_json: JSON.stringify(['crypto']),
      branding_enabled: 0,
      seeded_at: t0.toISOString(),
    });
    await repo.markFeedBaselinedForChannel('-1001005', feed.id, 0, t0);

    // Run 1: Telegram returns 502 -> delivery stays pending with attempt_count=1 and backoff
    const t1 = new Date('2026-12-20T10:20:00Z');
    const run1 = await runPublishCycle(env, repo, telegram, logger, {
      now: t1,
      fetchImpl: async () =>
        new Response(
          buildRss([
            {
              title: 'Recoverable Crypto Market Update',
              link: 'https://crypto1.example.com/update-1',
              pubDate: 'Sun, 20 Dec 2026 10:15:00 GMT',
            },
          ]),
          { status: 200, headers: { etag: '"c1"' } },
        ),
      interMessageDelayMs: 0,
    });

    expect(run1.articlesPublished).toBe(0);
    expect(run1.deliveriesFailed).toBe(1);
    expect(db.deliveries[0]!.status).toBe('pending');
    expect(db.deliveries[0]!.attempt_count).toBe(1);

    // Run 2 (+20m): Telegram recovers & feed returns 304 -> pending delivery succeeds!
    shouldFailTelegram = false;
    const t2 = new Date('2026-12-20T10:40:00Z');
    const run2 = await runPublishCycle(env, repo, telegram, logger, {
      now: t2,
      fetchImpl: async () => new Response(null, { status: 304 }),
      interMessageDelayMs: 0,
    });

    expect(run2.articlesPublished).toBe(1);
    expect(db.deliveries[0]!.status).toBe('delivered');
    expect(db.deliveries[0]!.telegram_message_id).toBe(2026);
    expect(sent).toHaveLength(2); // 1 failed attempt + 1 recovered attempt
  });

  it('8. prevents concurrent executions from processing the same pending delivery simultaneously', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');

    let telegramSendCount = 0;
    const { client: telegram } = createRecordingTelegram(env.TELEGRAM_BOT_TOKEN, async () => {
      telegramSendCount += 1;
      // Introduce async delay so both concurrent workers overlap during send
      await new Promise((r) => setTimeout(r, 25));
      return Response.json({ ok: true, result: { message_id: 3000 + telegramSendCount } });
    });

    const feed = await repo.addFeed({
      slug: 'gaming-one',
      name: 'Gaming One',
      category: 'gaming',
      feedUrl: 'https://gaming1.example.com/rss.xml',
      siteUrl: 'https://gaming1.example.com/',
      format: 'rss',
      attribution: 'Gaming One',
    });

    const t0 = new Date('2026-12-20T10:00:00Z');
    await repo.upsertChannel('-1001006', 'Gaming Wire', t0);
    await repo.updateChannelField('-1001006', {
      categories_json: JSON.stringify(['gaming']),
      branding_enabled: 0,
      seeded_at: t0.toISOString(),
    });
    await repo.markFeedBaselinedForChannel('-1001006', feed.id, 0, t0);

    // Pre-enqueue 1 pending delivery directly
    const ingested = await repo.upsertIngestedArticle(
      {
        feedId: feed.id,
        feedName: feed.name,
        sourceAttribution: feed.attribution,
        sourceSiteUrl: feed.site_url,
        category: 'gaming',
        title: 'Concurrent Claim Guard Test Story',
        excerpt: 'Must only be delivered once.',
        articleUrl: 'https://gaming1.example.com/concurrent',
        canonicalUrl: 'https://gaming1.example.com/concurrent',
        urlHash: 'hash-url-concurrent',
        titleHash: 'hash-title-concurrent',
        guidHash: null,
        publishedAt: '2026-12-20T10:10:00.000Z',
        thumbnailUrl: null,
        isBreaking: false,
      },
      t0,
    );
    await repo.enqueueDelivery(
      {
        channelId: '-1001006',
        articleId: ingested.id,
        urlHash: ingested.url_hash,
        titleHash: ingested.title_hash,
        guidHash: null,
        isBreaking: false,
      },
      t0,
    );

    // Launch two overlapping runs simultaneously (bypassing cron_lock to directly test per-delivery claim atomicity)
    const t1 = new Date('2026-12-20T10:20:00Z');
    const [r1, r2] = await Promise.all([
      runPublishCycle(env, repo, telegram, logger, {
        now: t1,
        fetchImpl: async () => new Response(null, { status: 304 }),
        interMessageDelayMs: 0,
        skipCronLock: true,
      }),
      runPublishCycle(env, repo, telegram, logger, {
        now: t1,
        fetchImpl: async () => new Response(null, { status: 304 }),
        interMessageDelayMs: 0,
        skipCronLock: true,
      }),
    ]);

    expect(r1.articlesPublished + r2.articlesPublished).toBe(1);
    expect(telegramSendCount).toBe(1);
    expect(db.deliveries[0]!.status).toBe('delivered');
  });
});

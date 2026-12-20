import { describe, expect, it } from 'vitest';
import { BRANDING_MESSAGE_HTML, CRON_LOCK_NAME } from '../src/constants';
import { NewsWireRepository } from '../src/db/repository';
import { runPublishCycle } from '../src/engine/publisher';
import { TelegramClient } from '../src/telegram/client';
import type { Env } from '../src/types';
import { Logger } from '../src/utils/logger';
import { InMemoryD1Database } from './helpers/mockD1';

function buildRss(items: Array<{ title: string; link: string; pubDate: string; desc?: string; thumb?: string }>): string {
  const xmlItems = items
    .map(
      (i) => `
    <item>
      <title><![CDATA[${i.title}]]></title>
      <link>${i.link}</link>
      <pubDate>${i.pubDate}</pubDate>
      <description><![CDATA[${i.desc ?? 'Short summary.'}]]></description>
      ${i.thumb ? `<media:thumbnail url="${i.thumb}" />` : ''}
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Test Feed</title>${xmlItems}</channel></rss>`;
}

function makeEnv(db: InMemoryD1Database): Env {
  return {
    DB: db.asD1(),
    TELEGRAM_BOT_TOKEN: '123456789:TEST_TOKEN_SECRET_VALUE_ABCDEF',
    TELEGRAM_WEBHOOK_SECRET: 'webhook-secret-test-value-123456',
    ADMIN_USER_IDS: '999999',
    LOG_LEVEL: 'error',
  };
}

describe('Publishing Engine End-to-End', () => {
  it('seeds baseline on first deployment (no flood), deduplicates cross-feed stories, falls back on broken thumbnail, and enforces 72h branding', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');

    // Add 2 tech feeds that publish overlapping stories
    await repo.addFeed({
      slug: 'feed-a',
      name: 'Tech Source A',
      category: 'tech',
      feedUrl: 'https://source-a.example.com/rss.xml',
      siteUrl: 'https://source-a.example.com/',
      format: 'rss',
      attribution: 'Tech Source A',
    });
    await repo.addFeed({
      slug: 'feed-b',
      name: 'Tech Source B',
      category: 'tech',
      feedUrl: 'https://source-b.example.com/rss.xml',
      siteUrl: 'https://source-b.example.com/',
      format: 'rss',
      attribution: 'Tech Source B',
    });

    await repo.upsertChannel('-100111222333', 'MomoX Tech Wire', new Date('2026-12-20T00:00:00Z'));
    await repo.updateChannelField('-100111222333', { categories_json: JSON.stringify(['tech']) });

    const sentPayloads: Array<{ method: string; body: Record<string, unknown> }> = [];
    let msgId = 100;

    const telegramFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = url.split('/').pop()!;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sentPayloads.push({ method, body });

      // Simulate broken image URL on sendPhoto so fallback to sendMessage is exercised
      if (method === 'sendPhoto') {
        return Response.json({ ok: false, error_code: 400, description: 'Bad Request: wrong file identifier/HTTP URL specified' });
      }
      return Response.json({ ok: true, result: { message_id: ++msgId } });
    };

    const telegram = new TelegramClient({
      botToken: env.TELEGRAM_BOT_TOKEN,
      fetchImpl: telegramFetch,
      maxRetries: 0,
    });

    // RUN 1 (T+0h): First deployment -> should SEED 1 old article without flooding Telegram
    const t0 = new Date('2026-12-20T10:00:00Z');
    const rssT0 = buildRss([
      {
        title: 'Old Story Before Launch',
        link: 'https://source-a.example.com/old-story',
        pubDate: 'Sun, 20 Dec 2026 09:00:00 GMT',
      },
    ]);
    const feedFetchT0: typeof fetch = async () => new Response(rssT0, { status: 200 });

    const run1 = await runPublishCycle(env, repo, telegram, logger, {
      now: t0,
      fetchImpl: feedFetchT0,
      interMessageDelayMs: 0,
    });

    expect(run1.articlesSeeded).toBe(1);
    expect(run1.articlesPublished).toBe(0);
    expect(sentPayloads).toHaveLength(0);

    // RUN 2 (T+1h): New story appears in BOTH feeds (cross-feed duplicate) with broken thumbnail
    const t1 = new Date('2026-12-20T11:00:00Z');
    const feedFetchT1: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('source-a')) {
        return new Response(
          buildRss([
            {
              title: 'Old Story Before Launch',
              link: 'https://source-a.example.com/old-story',
              pubDate: 'Sun, 20 Dec 2026 09:00:00 GMT',
            },
            {
              title: 'Breaking: Open-Source Satellite Launches Successfully!',
              link: 'https://source-a.example.com/sat-launch?utm_source=x',
              pubDate: 'Sun, 20 Dec 2026 10:47:00 GMT',
              thumb: 'https://cdn.example.com/broken.jpg',
            },
          ]),
          { status: 200 },
        );
      }
      // Feed B has the exact same headline under a different URL -> must be deduplicated!
      return new Response(
        buildRss([
          {
            title: 'Breaking: Open-Source Satellite Launches Successfully',
            link: 'https://source-b.example.com/duplicate-sat-story',
            pubDate: 'Sun, 20 Dec 2026 10:46:00 GMT',
          },
        ]),
        { status: 200 },
      );
    };

    const run2 = await runPublishCycle(env, repo, telegram, logger, {
      now: t1,
      fetchImpl: feedFetchT1,
      interMessageDelayMs: 0,
    });

    expect(run2.articlesPublished).toBe(1);
    expect(run2.brandingMessagesSent).toBe(1);
    // Verify sendPhoto was attempted, failed, fell back to sendMessage, AND branding message was sent once
    expect(sentPayloads.some((p) => p.method === 'sendPhoto')).toBe(true);
    const messages = sentPayloads.filter((p) => p.method === 'sendMessage');
    expect(messages).toHaveLength(2);
    expect(String(messages[0]!.body.text)).toContain('🚨 <b>BREAKING</b>');
    expect(String(messages[1]!.body.text)).toBe(BRANDING_MESSAGE_HTML);

    // RUN 3 (T+24h): Within 72h window -> branding MUST NOT be sent again
    const t24 = new Date(t1.getTime() + 24 * 3_600_000);
    const run3 = await runPublishCycle(env, repo, telegram, logger, {
      now: t24,
      fetchImpl: feedFetchT1,
      interMessageDelayMs: 0,
    });
    expect(run3.articlesPublished).toBe(0);
    expect(run3.brandingMessagesSent).toBe(0);

    // RUN 4 (T+72h): Exactly 72h after last branding -> branding MUST be sent once again
    const t72 = new Date(t1.getTime() + 72 * 3_600_000);
    const run4 = await runPublishCycle(env, repo, telegram, logger, {
      now: t72,
      fetchImpl: feedFetchT1,
      interMessageDelayMs: 0,
    });
    expect(run4.brandingMessagesSent).toBe(1);
  });

  it('prevents concurrent cron execution via distributed D1 lock', async () => {
    const db = new InMemoryD1Database();
    const env = makeEnv(db);
    const repo = new NewsWireRepository(env.DB);
    const logger = new Logger('error');
    const telegram = new TelegramClient({ botToken: env.TELEGRAM_BOT_TOKEN });

    const now = new Date('2026-12-20T12:00:00Z');
    const acquired = await repo.acquireCronLock(CRON_LOCK_NAME, 'other-worker-run', 240, now);
    expect(acquired).toBe(true);

    const summary = await runPublishCycle(env, repo, telegram, logger, { now });
    expect(summary.skippedDueToLock).toBe(true);

    // Once lock expires, a new run can acquire it cleanly
    const afterExpiry = new Date(now.getTime() + 300_000);
    const summary2 = await runPublishCycle(env, repo, telegram, logger, { now: afterExpiry });
    expect(summary2.skippedDueToLock).toBe(false);
  });
});

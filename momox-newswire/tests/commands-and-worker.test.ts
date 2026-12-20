import { describe, expect, it } from 'vitest';
import { NewsWireRepository } from '../src/db/repository';
import worker from '../src/index';
import { TelegramClient } from '../src/telegram/client';
import { handleTelegramUpdate } from '../src/telegram/commands';
import type { Env, TelegramUpdate } from '../src/types';
import { Logger } from '../src/utils/logger';
import { InMemoryD1Database } from './helpers/mockD1';

function createTestContext() {
  const db = new InMemoryD1Database();
  const env: Env = {
    DB: db.asD1(),
    TELEGRAM_BOT_TOKEN: '123456789:TEST_TOKEN_SECRET_VALUE_ABCDEF',
    TELEGRAM_WEBHOOK_SECRET: 'super-secret-webhook-token-999',
    ADMIN_USER_IDS: '111111,222222',
    LOG_LEVEL: 'error',
  };
  const repo = new NewsWireRepository(env.DB);
  const logger = new Logger('error');
  const replies: string[] = [];

  const mockTgFetch: typeof fetch = async (input, init) => {
    const method = String(input).split('/').pop();
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (method === 'getMe') {
      return Response.json({ ok: true, result: { id: 777, username: 'MomoXNewsWireBot' } });
    }
    if (method === 'getChatMember') {
      const chatId = String(body.chat_id);
      if (chatId === '@denied_channel') {
        return Response.json({ ok: true, result: { status: 'member' } });
      }
      return Response.json({ ok: true, result: { status: 'administrator', can_post_messages: true } });
    }
    if (method === 'sendMessage') {
      replies.push(String(body.text ?? ''));
      return Response.json({ ok: true, result: { message_id: 501 } });
    }
    return Response.json({ ok: true, result: {} });
  };

  const telegram = new TelegramClient({
    botToken: env.TELEGRAM_BOT_TOKEN,
    fetchImpl: mockTgFetch,
    maxRetries: 0,
  });

  return { db, env, repo, logger, telegram, replies };
}

function makeUpdate(userId: number, text: string): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 10,
      from: { id: userId, first_name: 'Tester' },
      chat: { id: userId, type: 'private' },
      date: 1797770000,
      text,
    },
  };
}

describe('Worker HTTP Endpoints & Webhook Security', () => {
  it('returns healthy JSON on GET /health without exposing secrets', async () => {
    const { env } = createTestContext();
    const res = await worker.fetch(new Request('https://worker.example.com/health'), env, {} as ExecutionContext);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.brand).toBe('MomoX Verse');
    expect(body.owner).toBe('@Its_MomoSama');
    expect(JSON.stringify(body)).not.toContain(env.TELEGRAM_BOT_TOKEN);
  });

  it('rejects POST /webhook/telegram with missing or invalid secret token', async () => {
    const { env } = createTestContext();
    const req = new Request('https://worker.example.com/webhook/telegram', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret' },
      body: JSON.stringify(makeUpdate(111111, '/status')),
    });
    const res = await worker.fetch(req, env, {} as ExecutionContext);
    expect(res.status).toBe(401);
  });
});

describe('Admin-Only Telegram Commands', () => {
  it('blocks unauthorized users from executing admin commands', async () => {
    const { env, repo, telegram, logger, replies } = createTestContext();
    const res = await handleTelegramUpdate(makeUpdate(999888, '/status'), env, repo, telegram, logger);
    expect(res.status).toBe('unauthorized');
    expect(replies[0]).toContain('Access Denied');
  });

  it('verifies channel admin permissions on /setup and configures settings & deletion', async () => {
    const { env, repo, telegram, logger, replies } = createTestContext();

    // Denied channel fails cleanly
    const denied = await handleTelegramUpdate(makeUpdate(111111, '/setup @denied_channel Test'), env, repo, telegram, logger);
    expect(denied.status).toBe('permission_denied');

    // Authorized channel succeeds
    const ok = await handleTelegramUpdate(makeUpdate(111111, '/setup @momox_news MomoX News'), env, repo, telegram, logger);
    expect(ok.status).toBe('ok');

    // Configure categories, quiet hours, branding, pause, and delete
    await handleTelegramUpdate(makeUpdate(111111, '/categories @momox_news india,tech,crypto'), env, repo, telegram, logger);
    await handleTelegramUpdate(makeUpdate(111111, '/quiet @momox_news 22:00-06:00'), env, repo, telegram, logger);
    await handleTelegramUpdate(makeUpdate(111111, '/branding @momox_news hours 72'), env, repo, telegram, logger);
    await handleTelegramUpdate(makeUpdate(111111, '/pause @momox_news'), env, repo, telegram, logger);

    const ch = await repo.getChannel('@momox_news');
    expect(ch).not.toBeNull();
    expect(ch!.categories).toEqual(['india', 'tech', 'crypto']);
    expect(ch!.quietHoursStart).toBe('22:00');
    expect(ch!.quietHoursEnd).toBe('06:00');
    expect(ch!.paused).toBe(true);

    // Block SSRF feed in /addfeed
    const ssrfRes = await handleTelegramUpdate(
      makeUpdate(111111, '/addfeed tech Internal | http://127.0.0.1/rss.xml'),
      env,
      repo,
      telegram,
      logger,
    );
    expect(ssrfRes.status).toBe('blocked_url');

    // Delete channel permanently
    const delRes = await handleTelegramUpdate(
      makeUpdate(111111, '/deletechannel @momox_news confirm'),
      env,
      repo,
      telegram,
      logger,
    );
    expect(delRes.status).toBe('ok');
    expect(await repo.getChannel('@momox_news')).toBeNull();
    expect(replies.length).toBeGreaterThan(5);
  });
});

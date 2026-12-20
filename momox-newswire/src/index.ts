/**
 * MomoX NewsWire v1.0 — Cloudflare Worker Entrypoint
 * Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)
 * License: MIT
 */

import { APP_NAME, APP_VERSION, BRAND_NAME, DEFAULT_TELEGRAM_TIMEOUT_MS, OWNER_HANDLE, OWNER_URL } from './constants';
import { NewsWireRepository } from './db/repository';
import { runPublishCycle } from './engine/publisher';
import { TelegramClient } from './telegram/client';
import { handleTelegramUpdate } from './telegram/commands';
import type { Env, TelegramUpdate } from './types';
import { Logger } from './utils/logger';
import { timingSafeEqual } from './utils/url';

function createRuntime(env: Env) {
  const logger = new Logger(env.LOG_LEVEL ?? 'info', [
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_WEBHOOK_SECRET,
  ]);
  const repo = new NewsWireRepository(env.DB);
  const timeoutMs =
    Number.parseInt(env.TELEGRAM_TIMEOUT_MS ?? String(DEFAULT_TELEGRAM_TIMEOUT_MS), 10) ||
    DEFAULT_TELEGRAM_TIMEOUT_MS;
  const telegram = new TelegramClient({
    botToken: env.TELEGRAM_BOT_TOKEN,
    timeoutMs,
  });
  return { logger, repo, telegram };
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Health check endpoint (exposes zero secrets or user data)
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return Response.json({
        ok: true,
        app: env.APP_NAME ?? APP_NAME,
        version: env.APP_VERSION ?? APP_VERSION,
        brand: env.BRAND_NAME ?? BRAND_NAME,
        owner: env.OWNER_HANDLE ?? OWNER_HANDLE,
        ownerUrl: env.OWNER_URL ?? OWNER_URL,
        timestampUtc: new Date().toISOString(),
      });
    }

    // Telegram Webhook Endpoint
    if (request.method === 'POST' && url.pathname === '/webhook/telegram') {
      const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET ?? '';
      const providedSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';

      if (!expectedSecret || !timingSafeEqual(expectedSecret, providedSecret)) {
        return new Response('Unauthorized', { status: 401 });
      }

      let update: TelegramUpdate;
      try {
        update = (await request.json()) as TelegramUpdate;
      } catch {
        return new Response('Bad Request', { status: 400 });
      }

      const { logger, repo, telegram } = createRuntime(env);
      await handleTelegramUpdate(update, env, repo, telegram, logger);
      return Response.json({ ok: true });
    }

    return new Response('Not Found', { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const { logger, repo, telegram } = createRuntime(env);
    ctx.waitUntil(
      runPublishCycle(env, repo, telegram, logger).catch((err) => {
        logger.error('Fatal error in scheduled cron execution', {
          error: err instanceof Error ? err.message : String(err),
        });
      }),
    );
  },
};

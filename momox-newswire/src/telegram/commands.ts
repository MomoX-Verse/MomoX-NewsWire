/**
 * MomoX NewsWire v1.0 — Admin-Only Telegram Command Router
 * Strictly restricts all commands to ADMIN_USER_IDS. Stores no personal user messages.
 */

import {
  APP_NAME,
  APP_VERSION,
  BRAND_NAME,
  BRANDING_MESSAGE_HTML,
  BUILTIN_CATEGORIES,
  DEFAULT_BREAKING_KEYWORDS,
  OWNER_HANDLE,
  OWNER_URL,
  TEMPLATE_PRESETS,
} from '../constants';
import type { NewsWireRepository } from '../db/repository';
import { runPublishCycle } from '../engine/publisher';
import { fetchFeedSafe } from '../rss/fetcher';
import type { Env, TelegramUpdate } from '../types';
import { escapeTelegramHtml } from '../utils/html';
import type { Logger } from '../utils/logger';
import { formatUtcForPost, isValidUtcHHMM } from '../utils/time';
import { validateExternalUrl } from '../utils/url';
import type { TelegramClient } from './client';
import { formatArticleForTelegram } from './formatter';

export function parseAdminUserIds(raw: string | undefined): Set<number> {
  const ids = new Set<number>();
  if (!raw) return ids;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (/^\d+$/.test(trimmed)) {
      ids.add(Number.parseInt(trimmed, 10));
    }
  }
  return ids;
}

function makeSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'custom-feed'}-${Date.now().toString(36).slice(-4)}`;
}

function parseListArg(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

export async function handleTelegramUpdate(
  update: TelegramUpdate,
  env: Env,
  repo: NewsWireRepository,
  telegram: TelegramClient,
  logger: Logger,
  fetchImpl?: typeof fetch,
): Promise<{ handled: boolean; status: string }> {
  const message = update.message;
  if (!message || !message.text || !message.from) {
    return { handled: false, status: 'ignored_non_command' };
  }

  const text = message.text.trim();
  if (!text.startsWith('/')) {
    return { handled: false, status: 'ignored_non_command' };
  }

  const adminIds = parseAdminUserIds(env.ADMIN_USER_IDS);
  const senderId = message.from.id;
  const chatId = message.chat.id;

  // Strict admin authorization check — never process or persist non-admin commands
  if (!adminIds.has(senderId)) {
    logger.warn('Rejected unauthorized admin command attempt', {
      senderId,
      chatType: message.chat.type,
    });
    if (message.chat.type === 'private') {
      await telegram.sendMessage({
        chatId,
        text: `⛔ <b>Access Denied</b>\nThis bot is restricted to authorized administrators of <b>${escapeTelegramHtml(APP_NAME)}</b>.`,
        disableWebPagePreview: true,
      });
    }
    return { handled: true, status: 'unauthorized' };
  }

  const parts = text.split(/\s+/);
  const rawCmd = parts[0]!.split('@')[0]!.toLowerCase();
  const args = parts.slice(1);
  const rawArgs = text.slice(parts[0]!.length).trim();

  const reply = async (html: string): Promise<void> => {
    await telegram.sendMessage({
      chatId,
      text: html,
      disableWebPagePreview: true,
    });
  };

  try {
    switch (rawCmd) {
      case '/start':
      case '/help': {
        await reply(
          [
            `⚡ <b>${escapeTelegramHtml(APP_NAME)} v${escapeTelegramHtml(APP_VERSION)}</b>`,
            `<i>${escapeTelegramHtml(BRAND_NAME)} | Owner: <a href="${OWNER_URL}">${escapeTelegramHtml(OWNER_HANDLE)}</a></i>`,
            '',
            '<b>Channel Management</b>',
            '• <code>/setup &lt;channel_id&gt; [title]</code> — Bind &amp; verify channel',
            '• <code>/channels</code> — List configured channels',
            '• <code>/pause &lt;channel_id&gt;</code> / <code>/resume &lt;channel_id&gt;</code>',
            '• <code>/categories &lt;channel_id&gt; &lt;cat1,cat2|all&gt;</code>',
            '• <code>/keywords &lt;channel_id&gt; &lt;include|exclude|breaking|clear&gt; [kw1,kw2]</code>',
            '• <code>/interval &lt;channel_id&gt; &lt;minutes&gt;</code> (5–1440)',
            '• <code>/limits &lt;channel_id&gt; &lt;per_run&gt; &lt;per_day&gt;</code>',
            '• <code>/quiet &lt;channel_id&gt; &lt;HH:MM-HH:MM|off&gt;</code> (UTC)',
            '• <code>/template &lt;channel_id&gt; &lt;default|compact|detailed|custom&gt;</code>',
            '• <code>/thumbnails &lt;channel_id&gt; &lt;on|off&gt;</code>',
            '• <code>/branding &lt;channel_id&gt; &lt;on|off|hours N|status&gt;</code>',
            '• <code>/testpost &lt;channel_id&gt; [category]</code> — Send live test post',
            '• <code>/deletechannel &lt;channel_id&gt; confirm</code> — Delete channel &amp; history',
            '',
            '<b>Feeds &amp; Operations</b>',
            '• <code>/feeds [category]</code> — List verified &amp; custom feeds',
            '• <code>/addfeed &lt;category&gt; &lt;name&gt; | &lt;feed_url&gt; | [site_url]</code>',
            '• <code>/togglefeed &lt;feed_id&gt;</code> / <code>/removefeed &lt;feed_id&gt;</code>',
            '• <code>/status [channel_id]</code> — Health &amp; stats',
            '• <code>/runnow</code> — Trigger a bounded publish cycle',
            '• <code>/retention &lt;days&gt;</code> / <code>/cleanup</code> — Data retention controls',
          ].join('\n'),
        );
        return { handled: true, status: 'ok' };
      }

      case '/setup': {
        const channelId = args[0];
        if (!channelId) {
          await reply('Usage: <code>/setup &lt;channel_id or @username&gt; [Title]</code>');
          return { handled: true, status: 'bad_args' };
        }
        const title = args.slice(1).join(' ') || channelId;
        const perm = await telegram.verifyChannelPostPermission(channelId);
        if (!perm.allowed) {
          await reply(
            `❌ <b>Channel permission check failed</b>\nChannel: <code>${escapeTelegramHtml(channelId)}</code>\nReason: ${escapeTelegramHtml(perm.reason ?? 'Unauthorized')}\n\nAdd this bot as an Administrator with <b>Post Messages</b> enabled, then run <code>/setup</code> again.`,
          );
          return { handled: true, status: 'permission_denied' };
        }

        const ch = await repo.upsertChannel(channelId, title);
        await reply(
          [
            `✅ <b>Channel configured</b>`,
            `• ID: <code>${escapeTelegramHtml(ch.channelId)}</code>`,
            `• Title: ${escapeTelegramHtml(ch.title)}`,
            `• Categories: <code>${escapeTelegramHtml(ch.categories.join(', '))}</code>`,
            `• Interval: ${ch.intervalMinutes} min | Limits: ${ch.maxPostsPerRun}/run, ${ch.maxPostsPerDay}/day`,
            `• 72h Branding: ${ch.brandingEnabled ? 'ON' : 'OFF'} (every ${ch.brandingIntervalHours}h)`,
            '',
            'ℹ️ <i>First cron run will baseline-seed existing items without flooding your channel.</i>',
          ].join('\n'),
        );
        return { handled: true, status: 'ok' };
      }

      case '/channels': {
        const channels = await repo.listChannels(false);
        if (channels.length === 0) {
          await reply('No channels configured yet. Use <code>/setup &lt;channel_id&gt; [title]</code> to add one.');
          return { handled: true, status: 'ok' };
        }
        const lines = channels.map((ch) => {
          const state = ch.paused ? '⏸ Paused' : ch.enabled ? '🟢 Active' : '🔴 Disabled';
          return `• <b>${escapeTelegramHtml(ch.title)}</b> (<code>${escapeTelegramHtml(ch.channelId)}</code>) — ${state}\n  Cats: <code>${escapeTelegramHtml(ch.categories.join(', '))}</code> | Int: ${ch.intervalMinutes}m | Brand: ${ch.brandingEnabled ? `${ch.brandingIntervalHours}h` : 'OFF'}`;
        });
        await reply(`<b>Configured Channels (${channels.length})</b>\n\n${lines.join('\n\n')}`);
        return { handled: true, status: 'ok' };
      }

      case '/feeds': {
        const category = args[0]?.toLowerCase();
        const feeds = await repo.listFeeds(category, false);
        if (feeds.length === 0) {
          await reply(
            category
              ? `No feeds found for category <code>${escapeTelegramHtml(category)}</code>.\nBuilt-in categories: <code>${BUILTIN_CATEGORIES.join(', ')}</code>`
              : 'No feeds found in database.',
          );
          return { handled: true, status: 'ok' };
        }
        const lines = feeds.slice(0, 35).map(
          (f) =>
            `${f.enabled ? '🟢' : '⚪'} <code>#${f.id}</code> [${escapeTelegramHtml(f.category)}] <b>${escapeTelegramHtml(f.name)}</b> (${f.format.toUpperCase()})` +
            (f.consecutive_failures > 0 ? ` ⚠️ fail:${f.consecutive_failures}` : ''),
        );
        await reply(`<b>RSS/Atom Feeds (${feeds.length})</b>\n\n${lines.join('\n')}`);
        return { handled: true, status: 'ok' };
      }

      case '/addfeed': {
        // Syntax: /addfeed <category> <name> | <feed_url> | [site_url]
        const firstSpace = rawArgs.indexOf(' ');
        if (firstSpace === -1) {
          await reply('Usage: <code>/addfeed &lt;category&gt; &lt;Name&gt; | &lt;feed_url&gt; | [site_url]</code>');
          return { handled: true, status: 'bad_args' };
        }
        const category = rawArgs.slice(0, firstSpace).trim().toLowerCase();
        const rest = rawArgs.slice(firstSpace + 1).trim();
        const segments = rest.split('|').map((s) => s.trim());
        const name = segments[0];
        const feedUrl = segments[1];
        const siteUrlRaw = segments[2];

        if (!category || !name || !feedUrl) {
          await reply('Usage: <code>/addfeed &lt;category&gt; &lt;Name&gt; | &lt;feed_url&gt; | [site_url]</code>');
          return { handled: true, status: 'bad_args' };
        }

        const feedCheck = validateExternalUrl(feedUrl);
        if (!feedCheck.valid || !feedCheck.url) {
          await reply(`❌ <b>Invalid or blocked feed URL:</b> ${escapeTelegramHtml(feedCheck.reason ?? 'rejected')}`);
          return { handled: true, status: 'blocked_url' };
        }

        const siteUrl = siteUrlRaw || `${feedCheck.url.protocol}//${feedCheck.url.host}/`;
        const siteCheck = validateExternalUrl(siteUrl);
        if (!siteCheck.valid) {
          await reply(`❌ <b>Invalid site URL:</b> ${escapeTelegramHtml(siteCheck.reason ?? 'rejected')}`);
          return { handled: true, status: 'blocked_url' };
        }

        // Probe the feed live before saving
        const probe = await fetchFeedSafe(feedUrl, { maxRetries: 1, fetchImpl });
        if (!probe.ok || !probe.parsed) {
          await reply(`❌ <b>Feed verification failed:</b> ${escapeTelegramHtml(probe.error ?? 'Could not parse RSS/Atom')}`);
          return { handled: true, status: 'probe_failed' };
        }

        const format = probe.parsed.format === 'atom' ? 'atom' : 'rss';
        const added = await repo.addFeed({
          slug: makeSlug(name),
          name,
          category,
          feedUrl: feedCheck.url.toString(),
          siteUrl: siteCheck.url!.toString(),
          format,
          attribution: name,
          isBuiltin: false,
        });

        await reply(
          `✅ <b>Feed added (#${added.id})</b>\n• Name: ${escapeTelegramHtml(added.name)}\n• Category: <code>${escapeTelegramHtml(added.category)}</code>\n• Format: ${added.format.toUpperCase()} (${probe.parsed.items.length} items detected)`,
        );
        return { handled: true, status: 'ok' };
      }

      case '/removefeed': {
        const feedId = Number.parseInt(args[0] ?? '', 10);
        if (!Number.isFinite(feedId)) {
          await reply('Usage: <code>/removefeed &lt;feed_id&gt;</code>');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.removeFeed(feedId);
        await reply(ok ? `🗑 Feed <code>#${feedId}</code> removed.` : `❌ Feed <code>#${feedId}</code> not found.`);
        return { handled: true, status: 'ok' };
      }

      case '/togglefeed': {
        const feedId = Number.parseInt(args[0] ?? '', 10);
        if (!Number.isFinite(feedId)) {
          await reply('Usage: <code>/togglefeed &lt;feed_id&gt;</code>');
          return { handled: true, status: 'bad_args' };
        }
        const feed = await repo.toggleFeed(feedId);
        if (!feed) {
          await reply(`❌ Feed <code>#${feedId}</code> not found.`);
          return { handled: true, status: 'not_found' };
        }
        await reply(`${feed.enabled ? '🟢 Enabled' : '⚪ Disabled'} feed <code>#${feed.id}</code> (${escapeTelegramHtml(feed.name)}).`);
        return { handled: true, status: 'ok' };
      }

      case '/categories': {
        const [channelId, rawCats] = args;
        if (!channelId || !rawCats) {
          await reply(
            `Usage: <code>/categories &lt;channel_id&gt; &lt;cat1,cat2|all&gt;</code>\nAvailable: <code>${BUILTIN_CATEGORIES.join(', ')}, all</code>`,
          );
          return { handled: true, status: 'bad_args' };
        }
        const cats = parseListArg(rawCats);
        if (cats.length === 0) {
          await reply('❌ Provide at least one category.');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.updateChannelField(channelId, { categories_json: JSON.stringify(cats) });
        await reply(
          ok
            ? `✅ Categories for <code>${escapeTelegramHtml(channelId)}</code> set to: <code>${escapeTelegramHtml(cats.join(', '))}</code>`
            : `❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`,
        );
        return { handled: true, status: 'ok' };
      }

      case '/keywords': {
        const [channelId, mode] = args;
        const kwRaw = args.slice(2).join(' ');
        if (!channelId || !mode || !['include', 'exclude', 'breaking', 'clear'].includes(mode.toLowerCase())) {
          await reply(
            'Usage: <code>/keywords &lt;channel_id&gt; &lt;include|exclude|breaking|clear&gt; [kw1,kw2,...]</code>',
          );
          return { handled: true, status: 'bad_args' };
        }
        const normalizedMode = mode.toLowerCase();
        const kws = parseListArg(kwRaw);
        let ok = false;
        if (normalizedMode === 'clear') {
          ok = await repo.updateChannelField(channelId, {
            include_keywords_json: '[]',
            exclude_keywords_json: '[]',
            breaking_keywords_json: JSON.stringify(DEFAULT_BREAKING_KEYWORDS),
          });
        } else if (normalizedMode === 'include') {
          ok = await repo.updateChannelField(channelId, { include_keywords_json: JSON.stringify(kws) });
        } else if (normalizedMode === 'exclude') {
          ok = await repo.updateChannelField(channelId, { exclude_keywords_json: JSON.stringify(kws) });
        } else if (normalizedMode === 'breaking') {
          ok = await repo.updateChannelField(channelId, { breaking_keywords_json: JSON.stringify(kws) });
        }

        await reply(
          ok
            ? `✅ Updated <b>${normalizedMode}</b> keywords for <code>${escapeTelegramHtml(channelId)}</code>.`
            : `❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`,
        );
        return { handled: true, status: 'ok' };
      }

      case '/interval': {
        const [channelId, minsStr] = args;
        const mins = Number.parseInt(minsStr ?? '', 10);
        if (!channelId || !Number.isFinite(mins) || mins < 5 || mins > 1440) {
          await reply('Usage: <code>/interval &lt;channel_id&gt; &lt;5..1440&gt;</code> (minutes)');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.updateChannelField(channelId, { interval_minutes: mins });
        await reply(
          ok
            ? `✅ Interval for <code>${escapeTelegramHtml(channelId)}</code> set to <b>${mins} minutes</b>.`
            : `❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`,
        );
        return { handled: true, status: 'ok' };
      }

      case '/limits': {
        const [channelId, perRunStr, perDayStr] = args;
        const perRun = Number.parseInt(perRunStr ?? '', 10);
        const perDay = Number.parseInt(perDayStr ?? '', 10);
        if (
          !channelId ||
          !Number.isFinite(perRun) ||
          !Number.isFinite(perDay) ||
          perRun < 1 ||
          perRun > 20 ||
          perDay < 1 ||
          perDay > 200
        ) {
          await reply('Usage: <code>/limits &lt;channel_id&gt; &lt;per_run 1..20&gt; &lt;per_day 1..200&gt;</code>');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.updateChannelField(channelId, {
          max_posts_per_run: perRun,
          max_posts_per_day: perDay,
        });
        await reply(
          ok
            ? `✅ Limits for <code>${escapeTelegramHtml(channelId)}</code>: <b>${perRun}/run</b>, <b>${perDay}/day</b>.`
            : `❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`,
        );
        return { handled: true, status: 'ok' };
      }

      case '/quiet': {
        const [channelId, windowArg] = args;
        if (!channelId || !windowArg) {
          await reply('Usage: <code>/quiet &lt;channel_id&gt; &lt;HH:MM-HH:MM|off&gt;</code> (UTC)');
          return { handled: true, status: 'bad_args' };
        }
        if (windowArg.toLowerCase() === 'off') {
          const ok = await repo.updateChannelField(channelId, {
            quiet_hours_start: null,
            quiet_hours_end: null,
          });
          await reply(ok ? `✅ Quiet hours disabled for <code>${escapeTelegramHtml(channelId)}</code>.` : '❌ Channel not found.');
          return { handled: true, status: 'ok' };
        }
        const [start, end] = windowArg.split('-');
        if (!start || !end || !isValidUtcHHMM(start) || !isValidUtcHHMM(end)) {
          await reply('❌ Invalid UTC window. Example: <code>/quiet -100123456 22:00-06:00</code>');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.updateChannelField(channelId, {
          quiet_hours_start: start,
          quiet_hours_end: end,
        });
        await reply(
          ok
            ? `✅ Quiet hours for <code>${escapeTelegramHtml(channelId)}</code> set to <b>${start}–${end} UTC</b>.`
            : '❌ Channel not found.',
        );
        return { handled: true, status: 'ok' };
      }

      case '/template': {
        const channelId = args[0];
        const templateBody = rawArgs.slice((channelId ?? '').length).trim();
        if (!channelId || !templateBody) {
          await reply(
            `Usage: <code>/template &lt;channel_id&gt; &lt;default|compact|detailed|custom&gt;</code>\nPresets: <code>${Object.keys(TEMPLATE_PRESETS).join(', ')}</code>`,
          );
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.updateChannelField(channelId, { template: templateBody.slice(0, 1000) });
        await reply(
          ok
            ? `✅ Template updated for <code>${escapeTelegramHtml(channelId)}</code>.`
            : '❌ Channel not found.',
        );
        return { handled: true, status: 'ok' };
      }

      case '/thumbnails': {
        const [channelId, toggle] = args;
        if (!channelId || !toggle || !['on', 'off'].includes(toggle.toLowerCase())) {
          await reply('Usage: <code>/thumbnails &lt;channel_id&gt; &lt;on|off&gt;</code>');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.updateChannelField(channelId, {
          enable_thumbnails: toggle.toLowerCase() === 'on' ? 1 : 0,
        });
        await reply(
          ok
            ? `✅ Thumbnails <b>${toggle.toUpperCase()}</b> for <code>${escapeTelegramHtml(channelId)}</code>.`
            : '❌ Channel not found.',
        );
        return { handled: true, status: 'ok' };
      }

      case '/branding': {
        const [channelId, action, value] = args;
        if (!channelId || !action) {
          await reply('Usage: <code>/branding &lt;channel_id&gt; &lt;on|off|hours N|status&gt;</code>');
          return { handled: true, status: 'bad_args' };
        }
        const ch = await repo.getChannel(channelId);
        if (!ch) {
          await reply(`❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`);
          return { handled: true, status: 'not_found' };
        }
        const act = action.toLowerCase();
        if (act === 'status') {
          await reply(
            [
              `⚡ <b>Branding Status for ${escapeTelegramHtml(ch.title)}</b>`,
              `• Enabled: ${ch.brandingEnabled ? 'ON' : 'OFF'}`,
              `• Interval: Every ${ch.brandingIntervalHours} hours`,
              `• Last sent: ${ch.lastBrandingSentAt ? formatUtcForPost(ch.lastBrandingSentAt) : 'Never'}`,
              `• Message preview:\n${BRANDING_MESSAGE_HTML}`,
            ].join('\n'),
          );
          return { handled: true, status: 'ok' };
        }
        if (act === 'on' || act === 'off') {
          await repo.updateChannelField(channelId, { branding_enabled: act === 'on' ? 1 : 0 });
          await reply(`✅ Branding message turned <b>${act.toUpperCase()}</b> for <code>${escapeTelegramHtml(channelId)}</code>.`);
          return { handled: true, status: 'ok' };
        }
        if (act === 'hours') {
          const hrs = Number.parseInt(value ?? '', 10);
          if (!Number.isFinite(hrs) || hrs < 24 || hrs > 720) {
            await reply('❌ Hours must be between 24 and 720 (default: 72).');
            return { handled: true, status: 'bad_args' };
          }
          await repo.updateChannelField(channelId, { branding_interval_hours: hrs });
          await reply(`✅ Branding interval set to <b>${hrs} hours</b> for <code>${escapeTelegramHtml(channelId)}</code>.`);
          return { handled: true, status: 'ok' };
        }
        await reply('Usage: <code>/branding &lt;channel_id&gt; &lt;on|off|hours N|status&gt;</code>');
        return { handled: true, status: 'bad_args' };
      }

      case '/pause':
      case '/resume': {
        const channelId = args[0];
        if (!channelId) {
          await reply(`Usage: <code>${rawCmd} &lt;channel_id&gt;</code>`);
          return { handled: true, status: 'bad_args' };
        }
        const paused = rawCmd === '/pause' ? 1 : 0;
        const ok = await repo.updateChannelField(channelId, { paused });
        await reply(
          ok
            ? `${paused ? '⏸ Paused' : '▶️ Resumed'} publishing for <code>${escapeTelegramHtml(channelId)}</code>.`
            : '❌ Channel not found.',
        );
        return { handled: true, status: 'ok' };
      }

      case '/status': {
        const channelId = args[0];
        if (channelId) {
          const ch = await repo.getChannel(channelId);
          if (!ch) {
            await reply(`❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`);
            return { handled: true, status: 'not_found' };
          }
          const todayCount = await repo.countPublishedToday(channelId);
          await reply(
            [
              `📊 <b>Channel Status: ${escapeTelegramHtml(ch.title)}</b>`,
              `• ID: <code>${escapeTelegramHtml(ch.channelId)}</code>`,
              `• State: ${ch.paused ? '⏸ Paused' : '🟢 Active'} | Seeded: ${ch.seededAt ? 'Yes' : 'Pending'}`,
              `• Categories: <code>${escapeTelegramHtml(ch.categories.join(', '))}</code>`,
              `• Posted today (UTC): ${todayCount} / ${ch.maxPostsPerDay} (max ${ch.maxPostsPerRun}/run)`,
              `• Quiet hours (UTC): ${ch.quietHoursStart && ch.quietHoursEnd ? `${ch.quietHoursStart}–${ch.quietHoursEnd}` : 'Off'}`,
              `• Thumbnails: ${ch.enableThumbnails ? 'ON' : 'OFF'} | Breaking: ${ch.enableBreakingAlerts ? 'ON' : 'OFF'}`,
              `• Branding: ${ch.brandingEnabled ? `ON (${ch.brandingIntervalHours}h)` : 'OFF'} | Last: ${ch.lastBrandingSentAt ? formatUtcForPost(ch.lastBrandingSentAt) : 'Never'}`,
              `• Last run: ${ch.lastRunAt ? formatUtcForPost(ch.lastRunAt) : 'Never'}`,
            ].join('\n'),
          );
          return { handled: true, status: 'ok' };
        }

        const stats = await repo.getSystemStats();
        const retentionDays = await repo.getSetting('retention_days', '30');
        await reply(
          [
            `📊 <b>${escapeTelegramHtml(APP_NAME)} v${escapeTelegramHtml(APP_VERSION)} Status</b>`,
            `• Channels: ${stats.channelsActive} active / ${stats.channelsTotal} total`,
            `• Feeds: ${stats.feedsEnabled} enabled / ${stats.feedsTotal} total`,
            `• History records: ${stats.articlesStored} (retention: ${retentionDays}d)`,
            `• Server time: ${formatUtcForPost(new Date().toISOString())}`,
          ].join('\n'),
        );
        return { handled: true, status: 'ok' };
      }

      case '/testpost': {
        const [channelId, catOverride] = args;
        if (!channelId) {
          await reply('Usage: <code>/testpost &lt;channel_id&gt; [category]</code>');
          return { handled: true, status: 'bad_args' };
        }
        const ch = await repo.getChannel(channelId);
        if (!ch) {
          await reply(`❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found. Run <code>/setup</code> first.`);
          return { handled: true, status: 'not_found' };
        }

        const cat = (catOverride ?? ch.categories[0] ?? 'world').toLowerCase();
        const sampleFormatted = formatArticleForTelegram(
          {
            feedId: 0,
            feedName: APP_NAME,
            sourceAttribution: BRAND_NAME,
            sourceSiteUrl: OWNER_URL,
            category: cat,
            title: `${APP_NAME} Test Broadcast — Channel Verified`,
            excerpt: 'This is a test post confirming bot permissions, HTML formatting, and template rendering.',
            articleUrl: OWNER_URL,
            canonicalUrl: OWNER_URL,
            urlHash: 'test',
            titleHash: 'test',
            guidHash: null,
            publishedAt: new Date().toISOString(),
            thumbnailUrl: null,
            isBreaking: false,
          },
          ch.template,
          ch.enableBreakingAlerts,
        );

        const res = await telegram.sendMessage({
          chatId: ch.channelId,
          text: sampleFormatted.messageHtml,
          disableWebPagePreview: true,
        });

        await reply(
          res.ok
            ? `✅ Test post sent to <code>${escapeTelegramHtml(ch.channelId)}</code> (message #${res.messageId}).`
            : `❌ Test post failed: ${escapeTelegramHtml(res.error ?? 'Unknown error')}`,
        );
        return { handled: true, status: res.ok ? 'ok' : 'send_failed' };
      }

      case '/runnow': {
        const summary = await runPublishCycle(env, repo, telegram, logger, { fetchImpl });
        if (summary.skippedDueToLock) {
          await reply('⏳ Another publish cycle is already running. Try again shortly.');
          return { handled: true, status: 'locked' };
        }
        await reply(
          [
            '✅ <b>Manual Publish Cycle Complete</b>',
            `• Feeds fetched: ${summary.feedsFetched} (failed: ${summary.feedsFailed})`,
            `• Channels processed: ${summary.channelsProcessed}`,
            `• Articles published: ${summary.articlesPublished}`,
            `• Baseline seeded: ${summary.articlesSeeded}`,
            `• Branding sent: ${summary.brandingMessagesSent}`,
          ].join('\n'),
        );
        return { handled: true, status: 'ok' };
      }

      case '/retention': {
        const days = Number.parseInt(args[0] ?? '', 10);
        if (!Number.isFinite(days) || days < 1 || days > 365) {
          await reply('Usage: <code>/retention &lt;1..365&gt;</code> (days)');
          return { handled: true, status: 'bad_args' };
        }
        await repo.setSetting('retention_days', String(days));
        await reply(`✅ Data retention set to <b>${days} days</b>.`);
        return { handled: true, status: 'ok' };
      }

      case '/cleanup': {
        const pruned = await repo.pruneExpiredData();
        await reply(`🧹 Cleanup complete: removed <b>${pruned}</b> expired history/log records.`);
        return { handled: true, status: 'ok' };
      }

      case '/deletechannel': {
        const [channelId, confirm] = args;
        if (!channelId || confirm !== 'confirm') {
          await reply('Usage: <code>/deletechannel &lt;channel_id&gt; confirm</code>\nThis permanently deletes the channel configuration and its publishing history.');
          return { handled: true, status: 'bad_args' };
        }
        const ok = await repo.deleteChannel(channelId);
        await reply(
          ok
            ? `🗑 Permanently deleted channel <code>${escapeTelegramHtml(channelId)}</code> and all associated history.`
            : `❌ Channel <code>${escapeTelegramHtml(channelId)}</code> not found.`,
        );
        return { handled: true, status: 'ok' };
      }

      default: {
        await reply('Unknown command. Send <code>/help</code> to see all available admin commands.');
        return { handled: true, status: 'unknown_command' };
      }
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error('Admin command execution error', { command: rawCmd, error: errMsg });
    await reply('❌ Command failed due to an internal error. Check Worker logs for details.');
    return { handled: true, status: 'error' };
  }
}

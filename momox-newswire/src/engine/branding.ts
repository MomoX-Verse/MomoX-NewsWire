/**
 * MomoX NewsWire v1.0 — 72-Hour Automated Branding Publisher
 * Automatically sends ONE branding message every 72 hours (configurable) per channel,
 * persistently tracked in Cloudflare D1 (`channels.last_branding_sent_at`).
 */

import { BRANDING_MESSAGE_HTML } from '../constants';
import type { NewsWireRepository } from '../db/repository';
import type { TelegramClient } from '../telegram/client';
import type { ChannelConfig } from '../types';
import type { Logger } from '../utils/logger';
import { isBrandingDue, isWithinQuietHours, nowUtcIso } from '../utils/time';

export interface BrandingAttemptResult {
  sent: boolean;
  skippedReason?: string;
  error?: string;
}

/**
 * Evaluates and sends the periodic MomoX Verse branding message for a single channel.
 * Guarantees at most ONE message per `brandingIntervalHours` (default 72h), surviving
 * worker restarts and repeated cron invocations via D1 persistence.
 */
export async function maybeSendBrandingMessage(
  channel: ChannelConfig,
  repo: NewsWireRepository,
  telegram: TelegramClient,
  logger: Logger,
  now: Date = new Date(),
): Promise<BrandingAttemptResult> {
  if (!channel.brandingEnabled) {
    return { sent: false, skippedReason: 'disabled' };
  }

  if (channel.paused || !channel.enabled) {
    return { sent: false, skippedReason: 'channel_inactive' };
  }

  if (isWithinQuietHours(channel.quietHoursStart, channel.quietHoursEnd, now)) {
    return { sent: false, skippedReason: 'quiet_hours' };
  }

  if (!isBrandingDue(channel.lastBrandingSentAt, channel.brandingIntervalHours, now)) {
    return { sent: false, skippedReason: 'not_due_yet' };
  }

  const sendRes = await telegram.sendMessage({
    chatId: channel.channelId,
    text: BRANDING_MESSAGE_HTML,
    disableWebPagePreview: true,
    disableNotification: true,
  });

  if (!sendRes.ok) {
    logger.warn('Branding message failed', {
      channelId: channel.channelId,
      error: sendRes.error,
      errorCode: sendRes.errorCode,
    });
    return { sent: false, error: sendRes.error };
  }

  const ts = nowUtcIso(now);
  await repo.updateChannelField(channel.channelId, { last_branding_sent_at: ts }, now);
  await repo.logOperationalEvent(
    'branding_sent',
    `Sent periodic branding message (interval ${channel.brandingIntervalHours}h)`,
    channel.channelId,
    null,
    now,
  );

  logger.info('Branding message sent', {
    channelId: channel.channelId,
    messageId: sendRes.messageId,
    intervalHours: channel.brandingIntervalHours,
  });

  return { sent: true };
}

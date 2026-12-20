/**
 * MomoX NewsWire v1.1 — Core Automated Publishing Orchestrator
 *
 * Upgraded v1.1 Architecture:
 * 1. Fair feed rotation via last_fetched_at ordering across both specific categories and "all".
 * 2. Durable D1 ingestion BEFORE advancing feed ETag/Last-Modified validators.
 * 3. Per-channel, per-feed baseline tracking (no premature channel-wide completion;
 *    multi-batch initialization and newly added feeds never flood established channels).
 * 4. Durable per-channel pending delivery queue (`channel_deliveries`) with atomic
 *    claim leases, cross-feed deduplication, bounded retries, quiet hours, and limits.
 */

import {
  CRON_LOCK_NAME,
  CRON_LOCK_TTL_SECONDS,
  DEFAULT_FEED_TIMEOUT_MS,
  DEFAULT_MAX_ARTICLE_AGE_HOURS,
  DEFAULT_MAX_DELIVERY_ATTEMPTS,
  DELIVERY_CLAIM_TTL_SECONDS,
} from '../constants';
import { mapIngestedToEnriched, type NewsWireRepository } from '../db/repository';
import { fetchFeedSafe } from '../rss/fetcher';
import type { TelegramClient } from '../telegram/client';
import { formatArticleForTelegram } from '../telegram/formatter';
import type { ChannelConfig, Env, FeedRecord, IngestedArticleRecord, RunSummary } from '../types';
import type { Logger } from '../utils/logger';
import { isIntervalDue, isWithinQuietHours, nowUtcIso } from '../utils/time';
import { maybeSendBrandingMessage } from './branding';
import { enrichFeedItem, isArticleTooOld, matchesChannelFilters } from './filter';

export interface PublisherOptions {
  now?: Date;
  fetchImpl?: typeof fetch;
  interMessageDelayMs?: number;
  maxFeedsPerRun?: number;
  /** Internal test hook: bypasses cron_locks check to test per-delivery claim concurrency directly. */
  skipCronLock?: boolean;
}

interface FetchedFeedBatch {
  feed: FeedRecord;
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
  persistedArticles: IngestedArticleRecord[];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;

  async function runNext(): Promise<void> {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current]!);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runNext());
  await Promise.all(workers);
  return results;
}

function channelSubscribesToCategory(channel: ChannelConfig, category: string): boolean {
  const catLower = category.toLowerCase();
  return channel.categories.some((c) => {
    const normalized = c.toLowerCase();
    return normalized === 'all' || normalized === catLower;
  });
}

function isRetryableTelegramError(errorCode?: number): boolean {
  if (errorCode === 401 || errorCode === 403 || errorCode === 400) return false;
  return true;
}

export async function runPublishCycle(
  env: Env,
  repo: NewsWireRepository,
  telegram: TelegramClient,
  logger: Logger,
  options: PublisherOptions = {},
): Promise<RunSummary> {
  const now = options.now ?? new Date();
  const startedAt = nowUtcIso(now);
  const runId = crypto.randomUUID();

  const summary: RunSummary = {
    runId,
    startedAt,
    finishedAt: startedAt,
    skippedDueToLock: false,
    feedsFetched: 0,
    feedsFailed: 0,
    channelsProcessed: 0,
    articlesEnqueued: 0,
    articlesPublished: 0,
    articlesSeeded: 0,
    deliveriesFailed: 0,
    brandingMessagesSent: 0,
    prunedRecords: 0,
  };

  // 1. Acquire distributed D1 lease lock to prevent overlapping cron executions
  if (!options.skipCronLock) {
    const lockAcquired = await repo.acquireCronLock(
      CRON_LOCK_NAME,
      runId,
      CRON_LOCK_TTL_SECONDS,
      now,
    );
    if (!lockAcquired) {
      logger.warn('Skipping publish cycle: another cron run holds the active lock', { runId });
      summary.skippedDueToLock = true;
      summary.finishedAt = nowUtcIso(new Date());
      return summary;
    }
  }

  try {
    const activeChannels = await repo.listChannels(true);
    if (activeChannels.length === 0) {
      logger.info('No active channels configured; skipping feed fetch', { runId });
      summary.prunedRecords = await repo.pruneExpiredData(undefined, now);
      summary.finishedAt = nowUtcIso(new Date());
      return summary;
    }

    // Load per-channel baseline sets once for this run
    const baselinesByChannel = new Map<string, Set<number>>();
    for (const ch of activeChannels) {
      baselinesByChannel.set(ch.channelId, await repo.listBaselinedFeedIds(ch.channelId));
    }

    // Determine which categories are needed across all active channels
    const neededCategoriesSet = new Set<string>();
    let wantsAll = false;
    for (const ch of activeChannels) {
      for (const cat of ch.categories) {
        if (cat.toLowerCase() === 'all') {
          wantsAll = true;
        } else {
          neededCategoriesSet.add(cat.toLowerCase());
        }
      }
    }

    const maxFeedsPerRun =
      options.maxFeedsPerRun ??
      Math.min(Math.max(Number.parseInt(env.MAX_FEEDS_PER_RUN ?? '15', 10) || 15, 1), 30);
    const feedTimeoutMs =
      Number.parseInt(env.FEED_FETCH_TIMEOUT_MS ?? String(DEFAULT_FEED_TIMEOUT_MS), 10) ||
      DEFAULT_FEED_TIMEOUT_MS;
    const maxArticleAgeHours =
      Number.parseInt(
        await repo.getSetting(
          'max_article_age_hours',
          env.DEFAULT_MAX_ARTICLE_AGE_HOURS ?? String(DEFAULT_MAX_ARTICLE_AGE_HOURS),
        ),
        10,
      ) || DEFAULT_MAX_ARTICLE_AGE_HOURS;

    // 2. Fair last-fetch-based rotation for BOTH "all" and specific category subsets
    const dueFeeds: FeedRecord[] = await repo.listDueFeeds(
      wantsAll ? null : Array.from(neededCategoriesSet),
      maxFeedsPerRun,
      now,
    );

    // 3. Fetch due feeds with bounded concurrency (4 concurrent fetches) and
    //    durably persist parsed articles to `ingested_articles` BEFORE advancing validators.
    const fetchedBatches: FetchedFeedBatch[] = [];

    await mapWithConcurrency(dueFeeds, 4, async (feed) => {
      try {
        const outcome = await fetchFeedSafe(feed.feed_url, {
          etag: feed.etag,
          lastModified: feed.last_modified,
          timeoutMs: feedTimeoutMs,
          fetchImpl: options.fetchImpl,
        });

        if (!outcome.ok) {
          summary.feedsFailed += 1;
          await repo.recordFeedFetchFailure(
            feed.id,
            feed.consecutive_failures,
            outcome.error ?? 'Unknown fetch error',
            now,
          );
          logger.warn('Feed fetch failed', {
            feedId: feed.id,
            slug: feed.slug,
            error: outcome.error,
          });
          return;
        }

        const persistedArticles: IngestedArticleRecord[] = [];
        if (!outcome.notModified && outcome.parsed && outcome.parsed.items.length > 0) {
          for (const item of outcome.parsed.items) {
            const enriched = await enrichFeedItem(feed, item, now);
            const persisted = await repo.upsertIngestedArticle(enriched, now);
            persistedArticles.push(persisted);
          }
        }

        fetchedBatches.push({
          feed,
          notModified: Boolean(outcome.notModified),
          etag: outcome.etag ?? null,
          lastModified: outcome.lastModified ?? null,
          persistedArticles,
        });
      } catch (err) {
        summary.feedsFailed += 1;
        const message = err instanceof Error ? err.message : String(err);
        await repo.recordFeedFetchFailure(feed.id, feed.consecutive_failures, message, now);
        logger.error('Unexpected feed processing error', { feedId: feed.id, error: message });
      }
    });

    // 4. Deterministically seed unbaselined (channel, feed) pairs and enqueue new deliveries
    //    in newest-first order (preferring articles with thumbnails on timestamp ties).
    const enqueueCandidates: Array<{ feed: FeedRecord; row: IngestedArticleRecord }> = [];

    for (const batch of fetchedBatches) {
      const { feed, notModified, persistedArticles } = batch;

      for (const channel of activeChannels) {
        if (!channelSubscribesToCategory(channel, feed.category)) continue;

        const baselinedSet = baselinesByChannel.get(channel.channelId)!;
        if (!baselinedSet.has(feed.id)) {
          const itemsToSeed = notModified
            ? await repo.listIngestedArticlesForFeed(feed.id)
            : persistedArticles;

          let feedSeeded = 0;
          for (const row of itemsToSeed) {
            const enriched = mapIngestedToEnriched(row);
            const filterRes = matchesChannelFilters(enriched, channel);
            if (!filterRes.matched) continue;

            const inserted = await repo.recordArticle(
              {
                channelId: channel.channelId,
                feedId: feed.id,
                urlHash: row.url_hash,
                titleHash: row.title_hash,
                guidHash: row.guid_hash,
                canonicalUrl: row.canonical_url,
                title: row.title,
                category: row.category,
                sourceName: row.source_attribution,
                telegramMessageId: null,
                isBreaking: filterRes.isBreaking,
                status: 'seeded',
              },
              now,
            );
            if (inserted) feedSeeded += 1;
          }

          await repo.markFeedBaselinedForChannel(channel.channelId, feed.id, feedSeeded, now);
          baselinedSet.add(feed.id);
          summary.articlesSeeded += feedSeeded;
        }
      }

      for (const row of persistedArticles) {
        enqueueCandidates.push({ feed, row });
      }
    }

    // Sort newest-first; on equal timestamp, prefer articles with a thumbnail URL
    enqueueCandidates.sort((a, b) => {
      const timeDiff = Date.parse(b.row.published_at) - Date.parse(a.row.published_at);
      if (timeDiff !== 0) return timeDiff;
      const aThumb = a.row.thumbnail_url ? 1 : 0;
      const bThumb = b.row.thumbnail_url ? 1 : 0;
      return bThumb - aThumb;
    });

    for (const { feed, row } of enqueueCandidates) {
      if (isArticleTooOld(row.published_at, maxArticleAgeHours, now)) continue;
      const enriched = mapIngestedToEnriched(row);

      for (const channel of activeChannels) {
        if (!channelSubscribesToCategory(channel, feed.category)) continue;
        // Only enqueue for feeds that were ALREADY baselined before/for this channel
        const filterRes = matchesChannelFilters(enriched, channel);
        if (!filterRes.matched) continue;

        const isDup = await repo.isDuplicateForChannel(
          channel.channelId,
          row.url_hash,
          row.title_hash,
          row.guid_hash,
        );
        if (isDup) continue;

        const enqueued = await repo.enqueueDelivery(
          {
            channelId: channel.channelId,
            articleId: row.id,
            urlHash: row.url_hash,
            titleHash: row.title_hash,
            guidHash: row.guid_hash,
            isBreaking: filterRes.isBreaking,
            maxAttempts: DEFAULT_MAX_DELIVERY_ATTEMPTS,
          },
          now,
        );
        if (enqueued) {
          summary.articlesEnqueued += 1;
        }
      }
    }

    // Advance feed ETag / Last-Modified / last_fetched_at ONLY AFTER durable writes succeed
    for (const batch of fetchedBatches) {
      summary.feedsFetched += 1;
      await repo.recordFeedFetchSuccess(batch.feed.id, batch.etag, batch.lastModified, now);
    }

    // 5. Process pending durable deliveries & baseline completion for each active channel
    const interDelay = options.interMessageDelayMs ?? 350;

    for (const channel of activeChannels) {
      summary.channelsProcessed += 1;
      try {
        const channelResult = await processChannelDeliveries({
          channel,
          runId,
          baselinedFeedIds: baselinesByChannel.get(channel.channelId) ?? new Set<number>(),
          interMessageDelayMs: interDelay,
          repo,
          telegram,
          logger,
          now,
        });
        summary.articlesPublished += channelResult.published;
        summary.deliveriesFailed += channelResult.failed;
        if (channelResult.brandingSent) {
          summary.brandingMessagesSent += 1;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error('Channel processing failed', {
          channelId: channel.channelId,
          error: message,
        });
      }
    }

    // 6. Prune expired history, completed deliveries, ingested articles & operational logs
    summary.prunedRecords = await repo.pruneExpiredData(undefined, now);
    summary.finishedAt = nowUtcIso(new Date());

    logger.info('Publish cycle complete', {
      runId: summary.runId,
      feedsFetched: summary.feedsFetched,
      feedsFailed: summary.feedsFailed,
      channelsProcessed: summary.channelsProcessed,
      articlesEnqueued: summary.articlesEnqueued,
      articlesPublished: summary.articlesPublished,
      articlesSeeded: summary.articlesSeeded,
      deliveriesFailed: summary.deliveriesFailed,
      brandingMessagesSent: summary.brandingMessagesSent,
      prunedRecords: summary.prunedRecords,
    });

    return summary;
  } finally {
    if (!options.skipCronLock) {
      await repo.releaseCronLock(CRON_LOCK_NAME, runId);
    }
  }
}

async function processChannelDeliveries(ctx: {
  channel: ChannelConfig;
  runId: string;
  baselinedFeedIds: Set<number>;
  interMessageDelayMs: number;
  repo: NewsWireRepository;
  telegram: TelegramClient;
  logger: Logger;
  now: Date;
}): Promise<{ published: number; failed: number; brandingSent: boolean }> {
  const { channel, runId, baselinedFeedIds, repo, telegram, logger, now } = ctx;
  let published = 0;
  let failed = 0;

  // Check if all applicable enabled feeds for this channel have been initialized.
  // Do NOT mark `channels.seeded_at` complete until EVERY applicable feed is baselined.
  const wantsAll = channel.categories.some((c) => c.toLowerCase() === 'all');
  const applicableFeedIds = await repo.listEnabledFeedIdsForCategories(
    wantsAll ? null : channel.categories,
  );
  const allFeedsBaselined =
    applicableFeedIds.length > 0 && applicableFeedIds.every((id) => baselinedFeedIds.has(id));

  if (!channel.seededAt) {
    if (allFeedsBaselined) {
      const ts = nowUtcIso(now);
      await repo.updateChannelField(channel.channelId, { seeded_at: ts, last_run_at: ts }, now);
      await repo.logOperationalEvent(
        'channel_seeded',
        `Completed per-feed baseline initialization across all ${applicableFeedIds.length} applicable feeds`,
        channel.channelId,
        null,
        now,
      );
      logger.info('Channel baseline initialization complete', {
        channelId: channel.channelId,
        applicableFeeds: applicableFeedIds.length,
      });
    }
    // Wait until full baseline initialization finishes before delivering or sending branding
    return { published: 0, failed: 0, brandingSent: false };
  }

  // Respect per-channel publishing interval
  if (!isIntervalDue(channel.lastRunAt, channel.intervalMinutes, now)) {
    return { published: 0, failed: 0, brandingSent: false };
  }

  const inQuietHours = isWithinQuietHours(channel.quietHoursStart, channel.quietHoursEnd, now);
  const publishedToday = await repo.countPublishedToday(channel.channelId, now);
  const remainingDaily = Math.max(0, channel.maxPostsPerDay - publishedToday);
  const maxThisRun = Math.min(channel.maxPostsPerRun, remainingDaily);

  if (maxThisRun > 0) {
    const dueDeliveries = await repo.listDuePendingDeliveries(
      channel.channelId,
      maxThisRun * 3,
      inQuietHours,
      now,
    );

    for (const item of dueDeliveries) {
      if (published >= maxThisRun) break;

      const { delivery, article } = item;

      // Atomically claim delivery lease before sending to Telegram
      const claimed = await repo.claimDelivery(
        delivery.id,
        runId,
        DELIVERY_CLAIM_TTL_SECONDS,
        now,
      );
      if (!claimed) {
        continue;
      }

      // Final cross-feed deduplication guard against published_articles
      const alreadyPublished = await repo.isDuplicateForChannel(
        channel.channelId,
        article.urlHash,
        article.titleHash,
        article.guidHash,
      );
      if (alreadyPublished) {
        await repo.markDeliverySkipped(delivery.id, runId, 'Duplicate already in published_articles', now);
        continue;
      }

      const formatted = formatArticleForTelegram(
        article,
        channel.template,
        channel.enableBreakingAlerts,
      );

      const sendRes =
        channel.enableThumbnails && article.thumbnailUrl
          ? await telegram.sendPhotoWithFallback({
              chatId: channel.channelId,
              photoUrl: article.thumbnailUrl,
              caption: formatted.captionHtml,
              fallbackText: formatted.messageHtml,
              disableNotification: !article.isBreaking && inQuietHours,
            })
          : await telegram.sendMessage({
              chatId: channel.channelId,
              text: formatted.messageHtml,
              disableWebPagePreview: false,
              disableNotification: !article.isBreaking && inQuietHours,
            });

      if (sendRes.ok) {
        published += 1;
        await repo.markDeliverySucceeded(delivery.id, runId, sendRes.messageId ?? null, now);
        await repo.recordArticle(
          {
            channelId: channel.channelId,
            feedId: article.feedId,
            urlHash: article.urlHash,
            titleHash: article.titleHash,
            guidHash: article.guidHash,
            canonicalUrl: article.canonicalUrl,
            title: article.title,
            category: article.category,
            sourceName: article.sourceAttribution,
            telegramMessageId: sendRes.messageId ?? null,
            isBreaking: article.isBreaking,
            status: 'published',
          },
          now,
        );
      } else {
        failed += 1;
        const retryable = isRetryableTelegramError(sendRes.errorCode);
        const outcome = await repo.markDeliveryFailedOrRetry(
          delivery.id,
          runId,
          delivery.attempt_count,
          delivery.max_attempts,
          sendRes.error ?? 'Telegram delivery failed',
          retryable,
          now,
        );
        logger.warn('Failed to publish article to Telegram', {
          channelId: channel.channelId,
          deliveryId: delivery.id,
          feedId: article.feedId,
          attemptCount: outcome.attemptCount,
          nextStatus: outcome.finalStatus,
          error: sendRes.error,
          errorCode: sendRes.errorCode,
        });

        if (sendRes.errorCode === 401 || sendRes.errorCode === 403) {
          break;
        }
      }

      if (published < maxThisRun && ctx.interMessageDelayMs > 0) {
        await new Promise((r) => setTimeout(r, ctx.interMessageDelayMs));
      }
    }
  }

  await repo.updateChannelField(channel.channelId, { last_run_at: nowUtcIso(now) }, now);

  // Check 72-hour automated branding cadence
  const brandingResult = await maybeSendBrandingMessage(channel, repo, telegram, logger, now);

  return {
    published,
    failed,
    brandingSent: brandingResult.sent,
  };
}

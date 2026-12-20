/**
 * MomoX NewsWire v1.0 — Article Enrichment, Keyword Filtering & Breaking News Detection
 */

import type { ChannelConfig, EnrichedArticle, FeedRecord, ParsedFeedItem } from '../types';
import { nowUtcIso } from '../utils/time';
import { canonicalizeUrl, normalizeTitleForDedup, sha256Hex } from '../utils/url';

export function containsAnyKeyword(text: string, keywords: string[]): boolean {
  if (keywords.length === 0) return false;
  const lower = text.toLowerCase();
  return keywords.some((kw) => {
    const clean = kw.trim().toLowerCase();
    return clean.length > 0 && lower.includes(clean);
  });
}

export function isArticleTooOld(
  publishedAtIso: string,
  maxAgeHours: number,
  now: Date = new Date(),
): boolean {
  const pubMs = Date.parse(publishedAtIso);
  if (Number.isNaN(pubMs)) return false;
  return now.getTime() - pubMs > maxAgeHours * 3_600_000;
}

export async function enrichFeedItem(
  feed: FeedRecord,
  item: ParsedFeedItem,
  now: Date = new Date(),
): Promise<EnrichedArticle> {
  const canonicalUrl = canonicalizeUrl(item.link);
  const normalizedTitle = normalizeTitleForDedup(item.title);
  const [urlHash, titleHash, guidHash] = await Promise.all([
    sha256Hex(canonicalUrl),
    sha256Hex(normalizedTitle || item.title.toLowerCase()),
    item.guid ? sha256Hex(item.guid.trim()) : Promise.resolve(null),
  ]);

  return {
    feedId: feed.id,
    feedName: feed.name,
    sourceAttribution: feed.attribution,
    sourceSiteUrl: feed.site_url,
    category: feed.category.toLowerCase(),
    title: item.title,
    excerpt: item.excerpt,
    articleUrl: item.link,
    canonicalUrl,
    urlHash,
    titleHash,
    guidHash,
    publishedAt: item.publishedAt ?? nowUtcIso(now),
    thumbnailUrl: item.thumbnailUrl,
    isBreaking: false,
  };
}

export function matchesChannelFilters(
  article: EnrichedArticle,
  channel: ChannelConfig,
): { matched: boolean; isBreaking: boolean } {
  // 1. Category subscription check
  const subscribed = channel.categories.map((c) => c.toLowerCase());
  if (!subscribed.includes('all') && !subscribed.includes(article.category.toLowerCase())) {
    return { matched: false, isBreaking: false };
  }

  const searchable = `${article.title} ${article.excerpt}`;

  // 2. Exclude keywords always win
  if (channel.excludeKeywords.length > 0 && containsAnyKeyword(searchable, channel.excludeKeywords)) {
    return { matched: false, isBreaking: false };
  }

  // 3. Include keywords (if configured, at least one must match)
  if (channel.includeKeywords.length > 0 && !containsAnyKeyword(searchable, channel.includeKeywords)) {
    return { matched: false, isBreaking: false };
  }

  // 4. Breaking news detection
  const isBreaking =
    channel.enableBreakingAlerts &&
    channel.breakingKeywords.length > 0 &&
    containsAnyKeyword(searchable, channel.breakingKeywords);

  return { matched: true, isBreaking };
}

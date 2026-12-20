/**
 * MomoX NewsWire v1.0 — Telegram HTML Message Formatter
 * Renders configurable templates with safe HTML escaping, source attribution,
 * original article links, breaking badges, and strict Telegram length limits.
 */

import {
  CATEGORY_EMOJI,
  TELEGRAM_MAX_CAPTION_LENGTH,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TEMPLATE_PRESETS,
} from '../constants';
import type { EnrichedArticle } from '../types';
import { escapeTelegramHtml, truncateTelegramHtml } from '../utils/html';
import { formatUtcForPost } from '../utils/time';

export interface FormattedPost {
  messageHtml: string;
  captionHtml: string;
}

export function resolveTemplate(templateSetting: string): string {
  const key = templateSetting.trim().toLowerCase();
  if (key in TEMPLATE_PRESETS) {
    return TEMPLATE_PRESETS[key]!;
  }
  return templateSetting.trim() || TEMPLATE_PRESETS.default!;
}

/**
 * Formats an article using the channel's configured template.
 * All dynamic fields are safely HTML-escaped before interpolation.
 */
export function formatArticleForTelegram(
  article: EnrichedArticle,
  templateSetting: string,
  enableBreakingAlerts: boolean,
): FormattedPost {
  const template = resolveTemplate(templateSetting);
  const categoryKey = article.category.toLowerCase();
  const categoryEmoji = CATEGORY_EMOJI[categoryKey] ?? '📰';
  const categoryLabel = categoryKey.toUpperCase();
  const breakingBadge = article.isBreaking && enableBreakingAlerts ? '🚨 <b>BREAKING</b> | ' : '';

  const tokens: Record<string, string> = {
    '{breaking_badge}': breakingBadge,
    '{category}': escapeTelegramHtml(categoryLabel),
    '{category_emoji}': categoryEmoji,
    '{title}': escapeTelegramHtml(article.title),
    '{excerpt}': escapeTelegramHtml(article.excerpt),
    '{source_name}': escapeTelegramHtml(article.sourceAttribution),
    '{source_url}': escapeTelegramHtml(article.sourceSiteUrl),
    '{article_url}': escapeTelegramHtml(article.articleUrl),
    '{published_at}': escapeTelegramHtml(formatUtcForPost(article.publishedAt)),
  };

  let rendered = template;
  for (const [placeholder, value] of Object.entries(tokens)) {
    rendered = rendered.split(placeholder).join(value);
  }

  // Collapse excessive blank lines when excerpt is empty
  rendered = rendered.replace(/\n{3,}/g, '\n\n').trim();

  return {
    messageHtml: truncateTelegramHtml(rendered, TELEGRAM_MAX_MESSAGE_LENGTH),
    captionHtml: truncateTelegramHtml(rendered, TELEGRAM_MAX_CAPTION_LENGTH),
  };
}

/**
 * MomoX NewsWire v1.0 — Fault-Tolerant Zero-Dependency RSS 2.0 & Atom 1.0 Parser
 * Designed for Cloudflare Workers: handles CDATA, namespaces, malformed feeds,
 * empty feeds, and extracts permitted headlines, short excerpts, links, and thumbnails.
 */

import { MAX_EXCERPT_LENGTH } from '../constants';
import type { ParsedFeedItem } from '../types';
import { decodeHtmlEntities, stripHtmlToPlainText, truncatePlainText } from '../utils/html';
import { parseFeedDate } from '../utils/time';
import { validateExternalUrl } from '../utils/url';

export interface ParsedFeedResult {
  format: 'rss' | 'atom' | 'unknown';
  title: string | null;
  items: ParsedFeedItem[];
}

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function extractTagContent(block: string, tagNames: string[]): string | null {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const match = regex.exec(block);
    if (match && match[1] !== undefined) {
      const value = unwrapCdata(match[1]).trim();
      if (value.length > 0) return value;
    }
  }
  return null;
}

function extractAllTagContents(block: string, tagName: string): string[] {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'gi');
  const results: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(block)) !== null) {
    if (match[1]) {
      const text = stripHtmlToPlainText(unwrapCdata(match[1]));
      if (text) results.push(text);
    }
  }
  return results;
}

function extractAttribute(tagText: string, attrName: string): string | null {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = regex.exec(tagText);
  if (!match) return null;
  const val = match[1] ?? match[2] ?? '';
  return decodeHtmlEntities(val).trim() || null;
}

function extractAtomLink(entryBlock: string): string | null {
  const linkTags = entryBlock.match(/<link\b[^>]*>/gi) ?? [];
  let fallback: string | null = null;

  for (const tag of linkTags) {
    const href = extractAttribute(tag, 'href');
    if (!href) continue;
    const rel = (extractAttribute(tag, 'rel') ?? 'alternate').toLowerCase();
    const type = (extractAttribute(tag, 'type') ?? '').toLowerCase();
    if (rel === 'alternate' && (!type || type.includes('html'))) {
      return href;
    }
    if (!fallback && rel !== 'self' && rel !== 'enclosure') {
      fallback = href;
    }
  }
  return fallback;
}

function isLikelyImageUrl(url: string): boolean {
  const check = validateExternalUrl(url);
  if (!check.valid || !check.url) return false;
  const path = check.url.pathname.toLowerCase();
  if (/\.(svg|ico)$/i.test(path)) return false; // Telegram sendPhoto rejects SVG/ICO
  return true;
}

function extractThumbnailUrl(block: string, rawDescription: string | null): string | null {
  // 1. <media:thumbnail url="..."> or <media:content url="..." medium="image">
  const mediaTags = block.match(/<media:(?:thumbnail|content)\b[^>]*>/gi) ?? [];
  for (const tag of mediaTags) {
    const url = extractAttribute(tag, 'url');
    const medium = (extractAttribute(tag, 'medium') ?? '').toLowerCase();
    const type = (extractAttribute(tag, 'type') ?? '').toLowerCase();
    if (url && (!medium || medium === 'image') && (!type || type.startsWith('image/'))) {
      if (isLikelyImageUrl(url)) return url;
    }
  }

  // 2. <enclosure url="..." type="image/...">
  const enclosureTags = block.match(/<enclosure\b[^>]*>/gi) ?? [];
  for (const tag of enclosureTags) {
    const url = extractAttribute(tag, 'url');
    const type = (extractAttribute(tag, 'type') ?? '').toLowerCase();
    if (url && type.startsWith('image/') && isLikelyImageUrl(url)) {
      return url;
    }
  }

  // 3. Atom <link rel="enclosure" type="image/..." href="...">
  const linkTags = block.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    const rel = (extractAttribute(tag, 'rel') ?? '').toLowerCase();
    const type = (extractAttribute(tag, 'type') ?? '').toLowerCase();
    const href = extractAttribute(tag, 'href');
    if (rel === 'enclosure' && type.startsWith('image/') && href && isLikelyImageUrl(href)) {
      return href;
    }
  }

  // 4. First valid <img src="..."> inside description/summary HTML
  if (rawDescription) {
    const imgMatch = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(rawDescription);
    const src = imgMatch ? decodeHtmlEntities(imgMatch[1] ?? imgMatch[2] ?? '').trim() : null;
    if (src && isLikelyImageUrl(src)) {
      return src;
    }
  }

  return null;
}

function resolveArticleUrl(rawLink: string | null, baseFeedUrl?: string): string | null {
  if (!rawLink) return null;
  const cleaned = decodeHtmlEntities(rawLink).trim();
  if (!cleaned) return null;
  try {
    const resolved = baseFeedUrl ? new URL(cleaned, baseFeedUrl).toString() : cleaned;
    const check = validateExternalUrl(resolved);
    return check.valid && check.url ? check.url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Parses an RSS 2.0 or Atom 1.0 XML string into normalized items.
 * Never throws on malformed XML — returns valid items extracted safely.
 */
export function parseFeedXml(
  xml: string,
  baseFeedUrl?: string,
  now: Date = new Date(),
): ParsedFeedResult {
  if (!xml || typeof xml !== 'string') {
    return { format: 'unknown', title: null, items: [] };
  }

  const trimmed = xml.trim();
  if (!trimmed) {
    return { format: 'unknown', title: null, items: [] };
  }

  const isAtom = /<feed(?:\s[^>]*)?>/i.test(trimmed) && !/<rss(?:\s[^>]*)?>/i.test(trimmed);
  const isRss = /<rss(?:\s[^>]*)?>/i.test(trimmed) || /<channel(?:\s[^>]*)?>/i.test(trimmed) || /<item(?:\s[^>]*)?>/i.test(trimmed);

  if (!isAtom && !isRss) {
    return { format: 'unknown', title: null, items: [] };
  }

  const items: ParsedFeedItem[] = [];

  if (isAtom) {
    const feedHeader = trimmed.split(/<entry(?:\s[^>]*)?>/i)[0] ?? '';
    const feedTitle = extractTagContent(feedHeader, ['title']);
    const entryMatches = trimmed.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) ?? [];

    for (const entry of entryMatches.slice(0, 50)) {
      const rawTitle = extractTagContent(entry, ['title']);
      const title = rawTitle ? stripHtmlToPlainText(rawTitle) : '';
      const link = resolveArticleUrl(extractAtomLink(entry), baseFeedUrl);
      if (!title || !link) continue;

      const guid = extractTagContent(entry, ['id']);
      const rawSummary = extractTagContent(entry, ['summary', 'content']);
      const excerpt = rawSummary
        ? truncatePlainText(stripHtmlToPlainText(rawSummary), MAX_EXCERPT_LENGTH)
        : '';
      const rawDate = extractTagContent(entry, ['published', 'updated']);
      const publishedAt = parseFeedDate(rawDate, now);
      const thumbnailUrl = extractThumbnailUrl(entry, rawSummary);

      const categoryTags = entry.match(/<category\b[^>]*>/gi) ?? [];
      const categories = categoryTags
        .map((t) => extractAttribute(t, 'label') ?? extractAttribute(t, 'term'))
        .filter((v): v is string => Boolean(v));

      items.push({
        title,
        link,
        guid,
        excerpt,
        publishedAt,
        thumbnailUrl,
        categories,
      });
    }

    return {
      format: 'atom',
      title: feedTitle ? stripHtmlToPlainText(feedTitle) : null,
      items,
    };
  }

  // RSS 2.0 / RDF
  const channelHeader = trimmed.split(/<item(?:\s[^>]*)?>/i)[0] ?? '';
  const feedTitle = extractTagContent(channelHeader, ['title']);
  const itemMatches = trimmed.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? [];

  for (const item of itemMatches.slice(0, 50)) {
    const rawTitle = extractTagContent(item, ['title']);
    const title = rawTitle ? stripHtmlToPlainText(rawTitle) : '';
    const rawLink = extractTagContent(item, ['link']) ?? extractAtomLink(item);
    const link = resolveArticleUrl(rawLink, baseFeedUrl);
    if (!title || !link) continue;

    const guid = extractTagContent(item, ['guid']);
    const rawDesc = extractTagContent(item, ['description', 'content:encoded', 'summary']);
    const excerpt = rawDesc
      ? truncatePlainText(stripHtmlToPlainText(rawDesc), MAX_EXCERPT_LENGTH)
      : '';
    const rawDate = extractTagContent(item, ['pubDate', 'dc:date', 'published', 'updated']);
    const publishedAt = parseFeedDate(rawDate, now);
    const thumbnailUrl = extractThumbnailUrl(item, rawDesc);
    const categories = extractAllTagContents(item, 'category');

    items.push({
      title,
      link,
      guid,
      excerpt,
      publishedAt,
      thumbnailUrl,
      categories,
    });
  }

  return {
    format: 'rss',
    title: feedTitle ? stripHtmlToPlainText(feedTitle) : null,
    items,
  };
}

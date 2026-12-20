/**
 * MomoX NewsWire v1.0 — Safe HTML Sanitization, Entity Decoding & Telegram Escaping
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  inr: '₹',
};

/**
 * Decodes HTML/XML named and numeric entities safely (single pass to prevent double-unescaping attacks).
 */
export function decodeHtmlEntities(text: string): string {
  if (!text) return '';
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    const mapped = NAMED_ENTITIES[entity.toLowerCase()];
    return mapped !== undefined ? mapped : match;
  });
}

/**
 * Strips all HTML tags, scripts, styles, and control chars from untrusted RSS/Atom text.
 */
export function stripHtmlToPlainText(raw: string): string {
  if (!raw) return '';
  const withoutScripts = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const withoutTags = withoutScripts.replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(withoutTags);
  return decoded
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Escapes plain text for safe inclusion inside Telegram HTML parse_mode messages.
 */
export function escapeTelegramHtml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Truncates plain text cleanly at a word boundary without cutting mid-word where possible.
 */
export function truncatePlainText(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  if (maxLength <= 3) return text.slice(0, maxLength);

  const slice = text.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > maxLength * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

/**
 * Safely truncates a Telegram HTML string to `maxLength` characters while closing
 * any open inline tags (<b>, <i>, <a>, <code>) so Telegram never rejects with
 * "can't parse entities".
 */
export function truncateTelegramHtml(html: string, maxLength: number): string {
  if (html.length <= maxLength) return html;

  const openTags: string[] = [];
  let result = '';
  let i = 0;
  // Reserve space for ellipsis + closing tags
  const safeLimit = Math.max(16, maxLength - 32);

  while (i < html.length && result.length < safeLimit) {
    if (html[i] === '<') {
      const closeIdx = html.indexOf('>', i);
      if (closeIdx === -1) break;
      const tagToken = html.slice(i, closeIdx + 1);
      if (result.length + tagToken.length > safeLimit) break;

      const closingMatch = /^<\/([a-zA-Z0-9]+)\s*>$/.exec(tagToken);
      const openingMatch = /^<([a-zA-Z0-9]+)(\s[^>]*)?>$/.exec(tagToken);
      if (closingMatch) {
        const tagName = closingMatch[1]!.toLowerCase();
        const idx = openTags.lastIndexOf(tagName);
        if (idx !== -1) openTags.splice(idx, 1);
      } else if (openingMatch && !tagToken.endsWith('/>')) {
        openTags.push(openingMatch[1]!.toLowerCase());
      }
      result += tagToken;
      i = closeIdx + 1;
    } else if (html[i] === '&') {
      const semiIdx = html.indexOf(';', i);
      if (semiIdx !== -1 && semiIdx - i <= 10) {
        const entity = html.slice(i, semiIdx + 1);
        if (result.length + entity.length > safeLimit) break;
        result += entity;
        i = semiIdx + 1;
      } else {
        result += html[i];
        i += 1;
      }
    } else {
      result += html[i];
      i += 1;
    }
  }

  result = result.trimEnd() + '…';
  while (openTags.length > 0) {
    const tag = openTags.pop()!;
    result += `</${tag}>`;
  }
  return result.slice(0, maxLength);
}

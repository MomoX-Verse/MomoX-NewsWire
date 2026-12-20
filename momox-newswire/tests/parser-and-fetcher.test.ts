import { describe, expect, it } from 'vitest';
import { fetchFeedSafe } from '../src/rss/fetcher';
import { parseFeedXml } from '../src/rss/parser';

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Example World News</title>
    <item>
      <title><![CDATA[Breaking: Global Summit Reaches Climate Deal &amp; Funding Pact]]></title>
      <link>https://news.example.com/climate-deal?utm_source=rss</link>
      <guid>story-001</guid>
      <pubDate>Sun, 20 Dec 2026 12:00:00 GMT</pubDate>
      <description><![CDATA[<p>Leaders agreed on a <b>historic</b> accord. <script>evil()</script></p>]]></description>
      <media:thumbnail url="https://cdn.example.com/thumb.jpg" />
    </item>
    <item>
      <title>Blocked Local Link Item</title>
      <link>http://127.0.0.1/secret</link>
      <description>Should be skipped</description>
    </item>
  </channel>
</rss>`;

const SAMPLE_ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Tech Atom Feed</title>
  <entry>
    <id>tag:tech.example.com,2026:101</id>
    <title>New Open-Source Chip Architecture Announced</title>
    <link rel="alternate" type="text/html" href="https://tech.example.com/posts/chip-2026"/>
    <link rel="enclosure" type="image/png" href="https://tech.example.com/img/chip.png"/>
    <published>2026-12-20T11:30:00Z</published>
    <summary type="html">&lt;p&gt;Open-source silicon hits new efficiency record.&lt;/p&gt;</summary>
  </entry>
</feed>`;

describe('RSS 2.0 & Atom 1.0 Parser', () => {
  it('parses RSS 2.0 with CDATA, thumbnails, HTML sanitization, and skips unsafe links', () => {
    const res = parseFeedXml(SAMPLE_RSS, 'https://news.example.com/rss.xml', new Date('2026-12-20T14:00:00Z'));
    expect(res.format).toBe('rss');
    expect(res.items).toHaveLength(1);
    const item = res.items[0]!;
    expect(item.title).toBe('Breaking: Global Summit Reaches Climate Deal & Funding Pact');
    expect(item.excerpt).toBe('Leaders agreed on a historic accord.');
    expect(item.thumbnailUrl).toBe('https://cdn.example.com/thumb.jpg');
    expect(item.publishedAt).toBe('2026-12-20T12:00:00.000Z');
  });

  it('parses Atom 1.0 feeds accurately', () => {
    const res = parseFeedXml(SAMPLE_ATOM, 'https://tech.example.com/atom.xml', new Date('2026-12-20T14:00:00Z'));
    expect(res.format).toBe('atom');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.link).toBe('https://tech.example.com/posts/chip-2026');
    expect(res.items[0]!.thumbnailUrl).toBe('https://tech.example.com/img/chip.png');
  });

  it('handles empty or malformed feeds without throwing', () => {
    expect(parseFeedXml('')).toEqual({ format: 'unknown', title: null, items: [] });
    expect(parseFeedXml('<html><body>Not a feed</body></html>').format).toBe('unknown');
    expect(parseFeedXml('<rss><channel><item><title>No Link</title></item></channel></rss>').items).toHaveLength(0);
  });
});

describe('Safe RSS/Atom HTTP Fetcher', () => {
  it('blocks private IP URLs before issuing any network request', async () => {
    let called = false;
    const mockFetch: typeof fetch = async () => {
      called = true;
      return new Response(SAMPLE_RSS, { status: 200 });
    };
    const res = await fetchFeedSafe('http://169.254.169.254/latest/meta-data/', { fetchImpl: mockFetch });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Blocked URL');
    expect(called).toBe(false);
  });

  it('blocks unsafe redirects to internal hosts', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1/internal.xml' },
      });
    const res = await fetchFeedSafe('https://news.example.com/rss.xml', { fetchImpl: mockFetch, maxRetries: 0 });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Unsafe redirect blocked');
  });

  it('enforces maximum response byte limit', async () => {
    const hugeBody = '<rss><channel>' + 'x'.repeat(2048) + '</channel></rss>';
    const mockFetch: typeof fetch = async () => new Response(hugeBody, { status: 200 });
    const res = await fetchFeedSafe('https://news.example.com/rss.xml', {
      fetchImpl: mockFetch,
      maxBytes: 512,
      maxRetries: 0,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('maximum size limit');
  });

  it('supports 304 Not Modified responses', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(null, { status: 304, headers: { etag: '"v1"' } });
    const res = await fetchFeedSafe('https://news.example.com/rss.xml', {
      etag: '"v1"',
      fetchImpl: mockFetch,
    });
    expect(res.ok).toBe(true);
    expect(res.notModified).toBe(true);
  });
});

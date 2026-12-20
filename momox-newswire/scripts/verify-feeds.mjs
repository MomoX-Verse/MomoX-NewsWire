#!/usr/bin/env node
/**
 * MomoX NewsWire v1.0 — Feed Catalogue Live Verification CLI
 * Checks all feeds in config/feeds.catalogue.json for HTTP 200 and valid RSS/Atom structure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cataloguePath = path.resolve(__dirname, '../config/feeds.catalogue.json');
const catalogue = JSON.parse(fs.readFileSync(cataloguePath, 'utf8'));

const USER_AGENT = 'MomoX NewsWire/1.0.0 (+https://t.me/Its_MomoSama; RSS/Atom Verifier)';
let passed = 0;
let failed = 0;

console.log(`Verifying ${catalogue.feeds.length} feeds from config/feeds.catalogue.json...\n`);

for (const feed of catalogue.feeds) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(feed.feed_url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
      },
      signal: controller.signal,
    });
    const text = await res.text();
    const looksValid = /<(rss|feed|channel)\b/i.test(text);
    if (res.ok && looksValid) {
      console.log(`OK   [${feed.category.padEnd(13)}] ${feed.name} (${res.status}, ${text.length} chars)`);
      passed += 1;
    } else {
      console.error(`FAIL [${feed.category.padEnd(13)}] ${feed.name} -> HTTP ${res.status}, validXml=${looksValid}`);
      failed += 1;
    }
  } catch (err) {
    console.error(`FAIL [${feed.category.padEnd(13)}] ${feed.name} -> ${err.message}`);
    failed += 1;
  } finally {
    clearTimeout(timer);
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed out of ${catalogue.feeds.length}.`);
process.exit(failed > 0 ? 1 : 0);

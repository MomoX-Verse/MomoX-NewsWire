#!/usr/bin/env bash
# =============================================================================
# MomoX NewsWire v1.0 — Beginner-Friendly One-Command Setup Helper
# Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)
# License: MIT
# =============================================================================
set -euo pipefail

echo "⚡ MomoX NewsWire v1.0 — Guided Cloudflare Workers + D1 Setup"
echo "   Brand: MomoX Verse | Owner: @Its_MomoSama (https://t.me/Its_MomoSama)"
echo ""

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "❌ Node.js (>=18.17) and npm are required. Install from https://nodejs.org/"
  exit 1
fi

echo "1/6 Installing dependencies..."
npm ci || npm install

echo "2/6 Checking Cloudflare Wrangler login..."
if ! npx wrangler whoami >/dev/null 2>&1; then
  echo "   Opening Cloudflare login..."
  npx wrangler login
fi

echo "3/6 Creating D1 database (if not already configured in wrangler.toml)..."
if grep -q "REPLACE_WITH_YOUR_D1_DATABASE_ID" wrangler.toml; then
  echo "   Creating Cloudflare D1 database 'momox_newswire_db'..."
  DB_OUTPUT=$(npx wrangler d1 create momox_newswire_db)
  echo "$DB_OUTPUT"
  DB_ID=$(echo "$DB_OUTPUT" | grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -n 1 || true)
  if [ -n "$DB_ID" ]; then
    sed -i.bak "s/REPLACE_WITH_YOUR_D1_DATABASE_ID/$DB_ID/g" wrangler.toml && rm -f wrangler.toml.bak
    echo "   ✅ Updated wrangler.toml with database_id: $DB_ID"
  else
    echo "   ⚠️ Could not auto-detect database_id. Copy it from above into wrangler.toml, then re-run."
    exit 1
  fi
else
  echo "   ✅ wrangler.toml already has a database_id."
fi

echo "4/6 Applying D1 schema & verified feed catalogue migrations (remote)..."
npx wrangler d1 migrations apply momox_newswire_db --remote

echo "5/6 Setting required Worker secrets (never stored in files)..."
echo "   → Enter TELEGRAM_BOT_TOKEN (from https://t.me/BotFather):"
npx wrangler secret put TELEGRAM_BOT_TOKEN

echo "   → Enter TELEGRAM_WEBHOOK_SECRET (e.g. output of 'openssl rand -hex 32'):"
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET

echo "   → Enter ADMIN_USER_IDS (comma-separated numeric Telegram user IDs):"
npx wrangler secret put ADMIN_USER_IDS

echo "6/6 Deploying MomoX NewsWire to Cloudflare Workers..."
npx wrangler deploy

echo ""
echo "✅ Deployment complete!"
echo "Next manual step: Register your Telegram webhook (replace WORKER_URL, BOT_TOKEN, and WEBHOOK_SECRET):"
echo '  curl -s "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \'
echo '    -H "Content-Type: application/json" \'
echo '    -d '\''{"url":"https://<YOUR-WORKER-URL>/webhook/telegram","secret_token":"<WEBHOOK_SECRET>","allowed_updates":["message"]}'\'''
echo ""
echo "Then add your bot as Admin (with Post Messages) to your Telegram channel and send /setup <channel_id> to your bot!"

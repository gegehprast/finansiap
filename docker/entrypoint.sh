#!/bin/sh
# Apply database migrations, then start the app.
# Compose only starts this container once Postgres reports healthy.
set -e

echo "📦 Applying database migrations..."
bunx drizzle-kit migrate

echo "🚀 Starting Finansiap..."
exec bun src/main.ts

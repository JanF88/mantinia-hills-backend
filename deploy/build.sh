#!/usr/bin/env bash
# Gemeinsamer Build für Cloudflare Pages, Netlify und lokal → Ergebnis in admin/dist.
# Braucht die Umgebungsvariable WIDGET_WEBHOOK_KEY (siehe deploy/DEPLOY.md).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "→ Widget-Loader generieren …"
node deploy/widget-build.mjs

echo "→ Abhängigkeiten + Build der Verwaltung …"
npm ci --prefix admin --no-audit --no-fund
npm run build --prefix admin
echo "✓ Build fertig: admin/dist"

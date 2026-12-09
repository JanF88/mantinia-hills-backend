# Deployment (clients.mantinia-hills.com)

Die Verwaltung und die Widget-Loader (`/widget/de.js` usw.) sind ein statisches
Build aus diesem Repository. Alle Daten liegen bei Supabase – das Hosting liefert
nur Dateien aus.

**Ziel (Phase 0 des Umbauplans):** Hosting über **Cloudflare Pages** (empfohlen)
oder **Netlify**, beide bauen kostenlos aus einem privaten Repository. GitHub Pages
läuft nur noch bis zum Umzug.

## Build (für alle Anbieter gleich)

| Einstellung | Wert |
|---|---|
| Build-Befehl | `bash deploy/build.sh` |
| Ausgabeordner | `admin/dist` |
| Node-Version | 22 (aus `.node-version`, bei Netlify zusätzlich `netlify.toml`) |
| Umgebungsvariable | `WIDGET_WEBHOOK_KEY` = Spam-Schutz-Schlüssel der Website-Endpunkte |
| SPA-Fallback | `admin/public/_redirects` (`/* /index.html 200`), echte Dateien haben Vorrang |

`WIDGET_WEBHOOK_KEY` steht nie im Repository. Der Build bricht ab, wenn er fehlt.
Derselbe Wert muss im Supabase-Secret `ANFRAGE_WEBHOOK_KEY` stehen; dort sind
mehrere Schlüssel kommagetrennt erlaubt (für den Wechsel: `NEU,ALT`).

Nach dem Umzug deployt jeder Push auf `main` automatisch; Pull Requests bekommen
eine Vorschau-URL.

## Umzug Schritt für Schritt

Reihenfolge einhalten, sonst sind Verwaltung oder Buchungs-Widget kurz offline.

1. **Neuen Schlüssel erzeugen** (Jan, im Terminal): `openssl rand -hex 24`
2. **Supabase-Secret setzen** (Jan): Dashboard → Edge Functions → Secrets →
   `ANFRAGE_WEBHOOK_KEY` = `NEU,ALT`. ALT ist der bisherige Schlüssel (steht im
   ausgelieferten `widget/de.js` hinter `key=`); er bleibt vorerst gültig, damit die
   laufende Website weiter bucht.
3. **Funktionen deployen** (Claude, nach Freigabe): `anfrage-webhook`, `direkt-buchen`
   lesen den Schlüssel dann nur noch aus dem Secret.
4. **Projekt anlegen** (Jan): Cloudflare → Workers & Pages → Create → Pages →
   „Connect to Git“ → Repository `JanF88/mantinia-hills-backend`, Branch `main`,
   Werte aus der Tabelle oben, Umgebungsvariable `WIDGET_WEBHOOK_KEY` = NEU.
   (Netlify: „Add new site“ → „Import from Git“, Rest steht in `netlify.toml`.)
5. **Vorschau prüfen** auf der `*.pages.dev`- bzw. `*.netlify.app`-Adresse:
   Login, Deep-Link (z. B. `/heute` neu laden), `/widget/de.js` wird ausgeliefert.
6. **Domain umstellen** (Jan): im Projekt „Custom domain“ `clients.mantinia-hills.com`
   hinzufügen, dann bei Hostinger den CNAME `clients` von `janf88.github.io` auf die
   angezeigte Adresse ändern. Nach der Umstellung erneut prüfen (Schritt 5 auf der
   echten Domain, dazu eine Buchungsanfrage auf der Website).
7. **Aufräumen** (Jan): GitHub → Settings → Pages abschalten; Branch `gh-pages`
   löschen; Repository auf privat stellen (Settings → General → Danger Zone →
   „Change repository visibility“); Supabase-Secret auf nur `NEU` kürzen;
   Zapier-Zaps deaktivieren.
8. Claude: `deploy/deploy-pages.sh` löschen.

Erst nach Schritt 6 das Repository privat stellen: GitHub Pages funktioniert mit
einem kostenlosen Konto nur bei öffentlichen Repositories.

## Übergang: Deploy über GitHub Pages

Bis Schritt 6 läuft das alte Skript weiter, jetzt mit Schlüssel aus der Umgebung:

```bash
WIDGET_WEBHOOK_KEY=… ./deploy/deploy-pages.sh
```

## Einbindung des Widgets auf der Website

Im HTML-Element der Onepage-Seite (einmalig, danach aktualisiert sich das Widget
mit jedem Deploy):

```html
<div id="fa-slot"></div>
<script src="https://clients.mantinia-hills.com/widget/de.js" defer></script>
```

Die Loader werden bei jedem Build aus `widget/Mantinia-XX-neu.html` erzeugt
(`deploy/widget-build.mjs`). Nicht von Hand bearbeiten.

## Buchungsstrecke mit Stripe (Phase 2)

Reihenfolge, Stripe-Einrichtung und Testabnahme: siehe `deploy/PHASE2.md`.
Die Verwaltung erst deployen, wenn beide Migrationen und die neuen Functions live sind.

## Prüfen nach jedem Deploy

- https://clients.mantinia-hills.com lädt und zeigt den Login.
- Ein Deep-Link wie https://clients.mantinia-hills.com/heute funktioniert nach dem Neuladen.
- `curl -s https://clients.mantinia-hills.com/widget/de.js | head -c 200` liefert den Loader.
- In Supabase (Authentication → URL Configuration) ist die Site-URL
  `https://clients.mantinia-hills.com`.

## Historisch

Früher lief das Hosting über Hostinger (FTP-Upload, `deploy.sh`, Zugangsdaten in
`deploy/.env.deploy`, nicht im Repository). Der Weg ist nicht mehr der Standard.

# Phase 2: Buchungsstrecke mit Stripe einsetzen

Stand: alles gebaut und lokal geprüft, **nichts live**. Jeder Schritt unten braucht Jans Freigabe.
Die alte Website und die alte Anfrage-Strecke laufen währenddessen unverändert weiter
(Abschaltung erst in Phase 4).

## 1. Stripe einrichten (Kunde oder Jan, im Testmodus)

Die Schlüssel kommen **nie** per Mail oder Chat, sondern direkt in Supabase:
Dashboard → Project Settings → Edge Functions → Secrets.

| Secret | Woher |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe → Entwickler → API-Schlüssel → Geheimer Schlüssel (`sk_test_…`) |
| `STRIPE_WEBHOOK_SECRET` | Stripe → Entwickler → Webhooks → Endpunkt (siehe unten) → Signaturgeheimnis (`whsec_…`) |

Webhook-Endpunkt in Stripe anlegen:

- URL: `https://fiicnznmxbahfnansckp.supabase.co/functions/v1/stripe-webhook`
- Ereignisse:
  - `checkout.session.completed`
  - `checkout.session.expired`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `charge.refunded`

Zahlungsarten (Stripe → Einstellungen → Zahlungsmethoden): Karte, Apple Pay, Google Pay,
PayPal aktivieren. **Verzögerte Zahlarten (SEPA-Lastschrift, Überweisung, Klarna Rechnung)
ausschalten**: Sie bestätigen erst nach Tagen. Das System kann damit umgehen (die Reservierung
wird dann 5 Tage gehalten), es verkompliziert aber den Ablauf ohne Nutzen.

Branding (Stripe → Einstellungen → Branding): Logo und Farbe von Mantinia Hills, damit
die Bezahlseite vertraut aussieht.

Solange `STRIPE_SECRET_KEY` fehlt, antwortet `buchung-starten` mit „Online-Buchung gerade
nicht möglich“ (503). Es kann also nichts Halbes passieren.

## 2. Datenbank (Migrationen, nur ergänzend)

Reihenfolge einhalten, jede Datei einzeln:

1. `supabase/migrations/20261209000001_buchungsstrecke_stripe_status.sql`
   (neuer Status `reserviert`; muss vor Datei 2 festgeschrieben sein)
2. `supabase/migrations/20261209000002_buchungsstrecke_stripe.sql`
   (Spalten, Tabellen `zahlungen`, `stripe_ereignisse`, `sperrzeiten`, neue Einstellungen,
   SQL-Funktionen der Verfügbarkeit, Cron-Jobs)

Es wird nichts gelöscht oder umgeschrieben. Neue Einstellungen werden nur angelegt,
wenn es den Schlüssel noch nicht gibt. Cron-Änderungen: `ical-sync` alle 15 statt 60 Minuten,
neu `restzahlung-taeglich` (07:15 UTC) und `abschluss-taeglich` (01:05 UTC),
`reservierung-ablauf` kennt zusätzlich den Status `reserviert`.

## 3. Edge Functions

Neue Funktionen mit den benötigten `_shared`-Dateien deployen:

| Function | verify_jwt | Zugriff |
|---|---|---|
| `buchung-starten` | aus | öffentlich (Website) |
| `stripe-webhook` | aus | Stripe-Signatur |
| `rest-bezahlen` | aus | öffentlich (Link aus der Mail, Token) |
| `restzahlung` | aus | Cron-Schlüssel oder Service-Key |
| `stornieren` | aus | angemeldete Nutzer (Prüfung im Code) |
| `buchung-eintragen` | aus | angemeldete Nutzer (Prüfung im Code) |

Geänderte Funktionen: `belegung`, `ical`, `ical-sync`, `preise` (gleiche Antwortform wie
bisher, das alte Widget läuft weiter).

## 4. Verwaltung

Nach Migrationen und Functions die Verwaltung neu bauen und deployen (siehe DEPLOY.md).
Vorher deployt, würde sie Spalten und Funktionen ansprechen, die es noch nicht gibt.

## 5. Einstellungen prüfen (Verwaltung → Einstellungen)

- **Buchungsregeln und Zahlung:** Mindestaufenthalt 5, Vorlauf 1, max. 6 Personen,
  Restzahlung 14 Tage vor Anreise, Verkäufer „Thomas und Christian Mayer“.
- **Hinweise an (E-Mail):** Adresse für Betreiber-Hinweise (leer = Hauspostfach).
- **Anbieterdaten:** IBAN und Bank für Giro-Code und Überweisungen.
- **Links:** AGB, Erfolgs- und Abbruchseite. Die Seiten entstehen in Phase 3.

## 6. Testmodus-Abnahme

Stripe-Testkarten: `4242 4242 4242 4242` (erfolgreich), `4000 0000 0000 9995` (abgelehnt),
beliebiges Datum in der Zukunft, beliebige Prüfziffer.

1. Buchung mit Anreise in mehr als 14 Tagen → Anzahlung 30 %, Status „Gebucht“,
   Anzahlungsrechnung als PDF, Mail an Gast und Betreiber.
2. Buchung mit Anreise in weniger als 14 Tagen → voller Betrag, Status „Bezahlt“.
3. Bezahlseite abbrechen → Zeitraum ist sofort wieder frei.
4. Zwei Browser, gleicher Zeitraum → nur einer kommt zur Bezahlseite.
5. Restzahlung: in der Datenbank `rest_faellig_am` einer Testbuchung auf heute setzen,
   `restzahlung` auslösen, Link bezahlen → Status „Bezahlt“, Abschlussrechnung.
6. Storno in der Verwaltung → Stornorechnung, Erstattung erscheint in Stripe.
7. Telefonbuchung eintragen, Zahlung erfassen → Status „Gebucht“, keine zweite Rechnungsnummer.
8. Sperrzeit im Kalender → Zeitraum auf der Website nicht buchbar.

Testbuchungen danach **nicht löschen** (Rechnungsnummern bleiben lückenlos), sondern
stornieren. Sie bleiben als Testdaten erkennbar (Name z. B. „Test Testmodus“).

## Rückmeldung der Bezahlseiten an die Website (für Phase 3)

Die Website-Seiten aus den Einstellungen bekommen diese Parameter:

| Seite | Parameter | Bedeutung |
|---|---|---|
| Erfolg | `session_id=cs_…` | Buchung bezahlt (Anzahlung oder voll) |
| Erfolg | `art=rest&session_id=…` | Restzahlung bezahlt |
| Erfolg | `art=rest&bereits=1` | Rest war schon bezahlt |
| Abbruch | `grund=abgebrochen` | Gast hat die Bezahlseite verlassen, Zeitraum frei |
| Abbruch | `grund=rest_abgebrochen` | Restzahlung abgebrochen, Link bleibt gültig |
| Abbruch | `grund=link_ungueltig` / `nicht_offen` / `technik` | Link falsch, nichts offen, technischer Fehler |

`buchung-starten` erwartet `POST` (JSON) mit
`{ anreise, abreise, personen, vorname, nachname, email, telefon, agb: true, seite?, website: "" }`
(`website` ist das Honeypot-Feld und muss leer bleiben) und antwortet mit
`{ checkout_url, art, betrag_jetzt, gesamt, rest, rest_faellig_am, reserviert_bis }` oder
`{ fehler, code }`.

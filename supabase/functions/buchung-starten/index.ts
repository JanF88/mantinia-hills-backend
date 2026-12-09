// buchung-starten (ersetzt direkt-buchen) — öffentlich, verify_jwt=false.
//
// POST JSON { anreise, abreise, personen, vorname, nachname, email, telefon, agb: true, seite? }
//   → Regeln prüfen (Mindestnächte, Vorlauf ab morgen in Europe/Athens, Personen)
//   → Preis serverseitig rechnen, Zahlplan (Anzahlung oder 100 %)
//   → atomar prüfen + als „reserviert“ anlegen (reserviert_bis = jetzt + 30 Min.)
//   → Stripe-Checkout-Sitzung, Antwort { checkout_url, … }
// Fehler: { fehler: "<deutsche Meldung>", code } mit HTTP 400/409/503/500.
// Alle Zahlen kommen aus der Tabelle einstellungen.

import {
  cent, datumDE, fehlerText, heuteAthen, istIsoDatum, json, ladeEinstellungen, serviceClient, textAus, zahlAus,
} from "../_shared/basis.ts";
import { berechnePreis, type PreisEinstellungen, pruefeRegeln, zahlplan } from "../_shared/preis.ts";
import { checkoutErstellen, stripeEingerichtet } from "../_shared/stripe.ts";
import { reservieren } from "../_shared/verfuegbarkeit.ts";

const EINSTELLUNGEN = [
  "saison_preise", "preis_perioden", "monat_zu_saison", "saison_namen", "personen_schwelle", "endreinigung_eur",
  "mindest_naechte", "vorlauf_tage", "max_personen", "anzahlung_prozent_default", "restzahlung_tage_vorher",
  "reservierung_minuten", "buchung_erfolg_url", "buchung_abbruch_url",
];

const MELDUNG_TECHNIK = "Die Buchung konnte gerade nicht gestartet werden. Bitte versuchen Sie es in ein paar Minuten erneut oder schreiben Sie uns.";

function fehler(status: number, code: string, fehler: string): Response {
  return json(status, { fehler, code });
}

function text(v: unknown, max = 200): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type" } });
  if (req.method !== "POST") return fehler(405, "methode", "Nur POST.");

  let roh: Record<string, unknown>;
  try {
    const t = await req.text();
    if (t.length > 20_000) return fehler(413, "zu_gross", "Anfrage zu groß.");
    roh = JSON.parse(t);
  } catch {
    return fehler(400, "format", "Ungültige Anfrage.");
  }

  // Honigtopf-Feld: echte Gäste sehen es nicht und lassen es leer.
  if (text(roh.website)) return fehler(400, "format", "Ungültige Anfrage.");

  const anreise = text(roh.anreise, 10);
  const abreise = text(roh.abreise, 10);
  const personen = Number(roh.personen);
  const vorname = text(roh.vorname, 80);
  const nachname = text(roh.nachname, 80);
  const email = text(roh.email, 160).toLowerCase();
  const telefon = text(roh.telefon, 40);
  const agb = roh.agb === true;

  if (!istIsoDatum(anreise) || !istIsoDatum(abreise)) return fehler(400, "datum", "Bitte wählen Sie An- und Abreise.");
  if (!vorname || !nachname) return fehler(400, "name", "Bitte geben Sie Vor- und Nachnamen an.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return fehler(400, "email", "Bitte geben Sie eine gültige E-Mail-Adresse an.");
  if (telefon.replace(/[^\d]/g, "").length < 6) return fehler(400, "telefon", "Bitte geben Sie eine Telefonnummer an, unter der wir Sie erreichen.");
  if (!agb) return fehler(400, "agb", "Bitte bestätigen Sie die AGB und die Stornobedingungen.");

  const db = serviceClient();
  try {
    const e = await ladeEinstellungen(db, EINSTELLUNGEN);
    const heute = heuteAthen();
    const regelFehler = pruefeRegeln({
      mindest_naechte: zahlAus(e, "mindest_naechte"),
      vorlauf_tage: zahlAus(e, "vorlauf_tage"),
      max_personen: zahlAus(e, "max_personen"),
    }, anreise, abreise, personen, heute);
    if (regelFehler) return fehler(400, "regel", regelFehler);

    if (!stripeEingerichtet()) {
      console.error("buchung-starten: STRIPE_SECRET_KEY fehlt");
      return fehler(503, "stripe", "Die Online-Buchung ist gerade nicht verfügbar. Bitte schreiben Sie uns, wir helfen Ihnen gern weiter.");
    }

    // Nicht mehr als zwei gleichzeitig laufende Reservierungen je E-Mail (Schutz vor Blockieren des Kalenders).
    const { count } = await db.from("buchungen").select("id", { count: "exact", head: true })
      .eq("email", email).eq("status", "reserviert").gt("reserviert_bis", new Date().toISOString());
    if ((count ?? 0) >= 2) return fehler(429, "zu_viele", "Für diese E-Mail-Adresse laufen bereits Buchungen. Bitte schließen Sie diese ab oder warten Sie 30 Minuten.");

    const preis = berechnePreis(e as unknown as PreisEinstellungen, anreise, abreise, personen);
    const plan = zahlplan(preis.gesamt, anreise, heute, zahlAus(e, "anzahlung_prozent_default"), zahlAus(e, "restzahlung_tage_vorher"));

    // Stripe verlangt mindestens 30 Minuten bis zum Ablauf; eine Minute Puffer gegen Uhrzeitabweichungen.
    const minuten = Math.max(30, zahlAus(e, "reservierung_minuten"));
    const ablaufMs = Date.now() + minuten * 60_000 + 60_000;
    const reserviertBis = new Date(ablaufMs).toISOString();

    const id = await reservieren(db, {
      status: "reserviert",
      quelle: "direktbuchung",
      vorname, nachname, email, telefon, personen, anreise, abreise,
      endreinigung_eur: preis.endreinigung,
      uebernachtung_eur: preis.uebernachtung,
      gesamtpreis_eur: preis.gesamt,
      saison_aufschluesselung: preis.saisonText,
      positionen: preis.positionen,
      anzahlung_eur: plan.jetzt,
      rest_eur: plan.rest,
      rest_faellig_am: plan.restFaelligAm,
      reserviert_bis: reserviertBis,
      agb_bestaetigt_am: new Date().toISOString(),
      zahlungsart: "stripe",
      seite: text(roh.seite, 300) || null,
      raw_payload: { anreise, abreise, personen, seite: text(roh.seite, 300) || null, agb: true },
    });
    if (!id) return fehler(409, "belegt", "Der gewählte Zeitraum ist leider nicht mehr frei. Bitte wählen Sie andere Daten.");

    const zeitraum = `${datumDE(anreise)} – ${datumDE(abreise)} · ${preis.naechte} Nächte · ${personen} ${personen === 1 ? "Person" : "Personen"}`;
    const erfolg = textAus(e, "buchung_erfolg_url");
    const abbruch = textAus(e, "buchung_abbruch_url");
    let sitzung;
    try {
      sitzung = await checkoutErstellen({
        betragCent: cent(plan.jetzt),
        bezeichnung: plan.art === "voll" ? "Ferienhaus Mantinia Hills – Gesamtbetrag" : `Ferienhaus Mantinia Hills – Anzahlung ${plan.prozent} %`,
        beschreibung: zeitraum,
        email,
        buchungId: id,
        art: plan.art,
        erfolgUrl: `${erfolg}${erfolg.includes("?") ? "&" : "?"}session_id={CHECKOUT_SESSION_ID}`,
        abbruchUrl: `${abbruch}${abbruch.includes("?") ? "&" : "?"}grund=abgebrochen`,
        ablaufUnix: Math.floor(ablaufMs / 1000),
        idempotencyKey: `buchung-${id}`,
      });
    } catch (err) {
      console.error("Stripe-Checkout fehlgeschlagen:", fehlerText(err));
      await db.from("buchungen").update({ status: "abgelehnt", ablehnungsgrund: "zahlung_fehler", reserviert_bis: null })
        .eq("id", id).eq("status", "reserviert");
      return fehler(502, "stripe", MELDUNG_TECHNIK);
    }

    await db.from("buchungen").update({ stripe_checkout_session_id: sitzung.id }).eq("id", id);

    return json(200, {
      checkout_url: sitzung.url,
      art: plan.art,
      betrag_jetzt: plan.jetzt,
      gesamt: preis.gesamt,
      rest: plan.rest,
      rest_faellig_am: plan.restFaelligAm,
      reserviert_bis: reserviertBis,
    });
  } catch (err) {
    console.error("buchung-starten Fehler:", fehlerText(err));
    return fehler(500, "technik", MELDUNG_TECHNIK);
  }
});

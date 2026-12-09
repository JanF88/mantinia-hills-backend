// Direktbuchung von der Website (verify_jwt=false, ?key= wie anfrage-webhook).
//
// „Erst zahlen, dann gebucht" (seit 03.12.2026):
// Payload validieren → Preis SERVERSEITIG neu berechnen (nie dem Client
// vertrauen) → Verfügbarkeit prüfen (eigene Buchungen + aktive Reservierungen
// + Booking/Airbnb, Regel „mind. 1 freier Tag") → Buchung als „bestaetigt" mit
// Reservierungsfrist `reserviert_bis` (45 Min.) anlegen → Angebots-Dokument
// (Rechnungsgrundlage, KEINE Rechnung) → zahlung_url zurückgeben; das Widget
// leitet sofort zu PayPal weiter.
// Erst nach erfolgreicher Zahlung (paypal-zahlung) entstehen Anzahlungs-
// rechnung, Status „angezahlt" und die Bestätigungsmail. Unbezahlte
// Reservierungen schließt der Cron-Job 'reservierung-ablauf' (alle 5 Min.).
//
// Antworten: {status:"ok", zahlung_url, betrag, gesamt, reserviert_bis}
//          | {status:"belegt"} | {status:"fehler", ...}

import { createClient } from "npm:@supabase/supabase-js@2";
import { angebotInhalt, erzeugePdf, pdfLang, type Anbieter, type Position } from "./pdf.ts";

// Spam-Schutz (kein Geheimnis, steht im ausgelieferten Widget): Supabase-Secret
// ANFRAGE_WEBHOOK_KEY, mehrere gültige Schlüssel kommagetrennt (Wechsel: "NEU,ALT").
// Ohne Secret wird jede Anfrage abgelehnt – der Schlüssel steht nicht mehr im Code.
const WEBHOOK_KEYS = (Deno.env.get("ANFRAGE_WEBHOOK_KEY") ?? "").split(",").map((s) => s.trim()).filter((s) => s.length >= 16);
function schluesselOk(k: string | null): boolean {
  if (!WEBHOOK_KEYS.length) console.error("ANFRAGE_WEBHOOK_KEY ist nicht gesetzt");
  return !!k && WEBHOOK_KEYS.includes(k);
}
/** So lange ist der Zeitraum während der Zahlung für den Gast reserviert. */
const RESERVIERUNG_MINUTEN = 45;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

// "28.04.2027" -> "2027-04-28"
function parseGermanDate(v: string | null): string | null {
  if (!v) return null;
  const m = v.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return isNaN(Date.parse(iso)) ? null : iso;
}

function num(v: string | null): number | null {
  if (v == null || v.trim() === "") return null;
  const n = parseFloat(v.replace(",", "."));
  return isNaN(n) ? null : n;
}

// Positionsbezeichnungen fürs Angebots-Dokument (PDF: de/en; gr → en)
const POS = {
  de: {
    uebernachtung: (s: string, n: number, p: number, satz: number) => `Übernachtung ${s}: ${n} ${n === 1 ? "Nacht" : "Nächte"} × ${p} Pers. × ${satz} €`,
    endreinigung: "Endreinigung",
  },
  en: {
    uebernachtung: (s: string, n: number, p: number, satz: number) => `Accommodation ${s}: ${n} ${n === 1 ? "night" : "nights"} × ${p} pers. × ${satz} €`,
    endreinigung: "Final cleaning",
  },
};

/** Saisonpreis-Tabelle am Datum iso (Preisperioden; Fallback saison_preise). */
function saisonPreiseFuer(iso: string, perioden: { ab: string; saison_preise: number[][] }[] | null, fallback: number[][]): number[][] {
  if (!perioden || !perioden.length) return fallback;
  const sortiert = [...perioden].sort((a, b) => a.ab.localeCompare(b.ab));
  let gewaehlt = sortiert[0];
  for (const p of sortiert) { if (p.ab <= iso) gewaehlt = p; else break; }
  return gewaehlt.saison_preise;
}

/** Ganze Tage isoB - isoA. */
function tageZwischen(isoA: string, isoB: string): number {
  return Math.round((Date.parse(isoB) - Date.parse(isoA)) / 86_400_000);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { status: "fehler" });

  const url = new URL(req.url);
  if (!schluesselOk(url.searchParams.get("key"))) return json(403, { status: "fehler" });

  try {
    const text = await req.text();
    if (text.length > 100_000) return json(413, { status: "fehler" });
    const p = new URLSearchParams(text);

    const anreise = parseGermanDate(p.get("anreise"));
    const abreise = parseGermanDate(p.get("abreise"));
    const personen = num(p.get("personen"));
    const email = (p.get("email") ?? "").trim();
    const vorname = (p.get("vorname") ?? "").trim();
    const nachname = (p.get("nachname") ?? "").trim();
    const spracheRoh = (p.get("sprache") ?? "").trim().toLowerCase();
    const sprache = ["de", "en", "gr"].includes(spracheRoh) ? spracheRoh as "de" | "en" | "gr" : "de";

    if (!vorname || !nachname || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
        !anreise || !abreise || abreise <= anreise ||
        !personen || personen < 1 || personen > 12) {
      return json(400, { status: "fehler", error: "ungueltige daten" });
    }
    // Direktbuchung nur für Zukunftstermine
    if (anreise <= new Date().toISOString().slice(0, 10)) {
      return json(400, { status: "fehler", error: "anreise in der vergangenheit" });
    }

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // --- Einstellungen laden ---
    const KEYS = ["saison_preise", "preis_perioden", "monat_zu_saison", "saison_namen", "personen_schwelle",
      "endreinigung_eur", "anbieter", "anzahlung_prozent_default"];
    const { data: eRows, error: eErr } = await supabase.from("einstellungen").select("key,value").in("key", KEYS);
    if (eErr) throw eErr;
    const emap: Record<string, unknown> = {};
    for (const r of eRows ?? []) emap[r.key] = r.value;
    const monatZuSaison = emap.monat_zu_saison as number[];
    const saisonNamen = emap.saison_namen as string[];
    const schwelle = Number(emap.personen_schwelle ?? 5);
    const endreinigung = Number(emap.endreinigung_eur ?? 0);
    const anbieter = emap.anbieter as Anbieter;
    const prozent = Number(emap.anzahlung_prozent_default ?? 30);
    const perioden = emap.preis_perioden as { ab: string; saison_preise: number[][] }[] | null;
    const fallbackPreise = emap.saison_preise as number[][];

    // --- Preis serverseitig berechnen (Mindestpreis: Alleinreisende wie 2 Pers.) ---
    const reduziert = personen >= schwelle;
    const verrechnet = Math.max(2, personen);
    const segmente: { saison: number; naechte: number; satz: number; betrag: number }[] = [];
    let naechte = 0;
    const d = new Date(anreise + "T00:00:00Z");
    const ende = new Date(abreise + "T00:00:00Z");
    while (d < ende) {
      const iso = d.toISOString().slice(0, 10);
      const saison = monatZuSaison[d.getUTCMonth()];
      const satz = saisonPreiseFuer(iso, perioden, fallbackPreise)[saison][reduziert ? 1 : 0];
      const letztes = segmente[segmente.length - 1];
      if (letztes && letztes.saison === saison && letztes.satz === satz) {
        letztes.naechte++; letztes.betrag += satz * verrechnet;
      } else {
        segmente.push({ saison, naechte: 1, satz, betrag: satz * verrechnet });
      }
      naechte++;
      d.setUTCDate(d.getUTCDate() + 1);
    }
    const uebernachtung = segmente.reduce((s, x) => s + x.betrag, 0);
    const gesamt = uebernachtung + endreinigung;

    // --- Verfügbarkeit: eigene verbindliche Buchungen + externe Blockierungen ---
    const { data: eigeneRoh, error: bErr } = await supabase.from("buchungen")
      .select("anreise, abreise, status, reserviert_bis")
      .in("status", ["bestaetigt", "angezahlt", "bezahlt", "abgeschlossen"]);
    if (bErr) throw bErr;
    // Abgelaufene, unbezahlte Reservierungen blockieren nicht (falls der Cron noch nicht lief).
    const jetzt = Date.now();
    const eigene = (eigeneRoh ?? []).filter((b) => !(b.status === "bestaetigt" && b.reserviert_bis && Date.parse(b.reserviert_bis) < jetzt));
    const { data: extern, error: xErr } = await supabase.from("ical_blockierungen").select("von, bis");
    if (xErr) throw xErr;
    const belegt = [
      ...(eigene ?? []).map((b) => ({ von: b.anreise as string, bis: b.abreise as string })),
      ...(extern ?? []).map((b) => ({ von: b.von as string, bis: b.bis as string })),
    ];
    // Regel wie im Admin: zwischen zwei Buchungen mind. 1 freier Tag.
    const konflikt = belegt.some((b) =>
      !(tageZwischen(abreise, b.von) >= 1 || tageZwischen(b.bis, anreise) >= 1)
    );
    if (konflikt) return json(200, { status: "belegt" });

    // --- Buchung als Reservierung anlegen (wird erst mit Zahlung verbindlich) ---
    const raw: Record<string, string> = {};
    for (const [k, v] of p.entries()) { if (k !== "pdf_base64" && k !== "pdf_dateiname") raw[k] = v; }
    const saisonText = segmente.map((s) => `${saisonNamen[s.saison]}: ${s.naechte} ${s.naechte === 1 ? "Nacht" : "Nächte"} (${s.betrag} €)`).join(" | ");
    const reserviertBis = new Date(Date.now() + RESERVIERUNG_MINUTEN * 60_000).toISOString();

    const { data: buchung, error: insErr } = await supabase.from("buchungen").insert({
      status: "bestaetigt",
      quelle: "direktbuchung",
      vorname, nachname, email, personen, anreise, abreise, sprache,
      endreinigung_eur: endreinigung,
      uebernachtung_eur: uebernachtung,
      gesamtpreis_eur: gesamt,
      saison_aufschluesselung: saisonText,
      fahrzeug_interesse: p.get("fahrzeug_interesse"),
      anfrage_zeitpunkt: p.get("anfrage_zeitpunkt") || new Date().toISOString(),
      seite: p.get("seite"),
      angenommen_am: new Date().toISOString(),
      reserviert_bis: reserviertBis,
      raw_payload: raw,
    }).select().single();
    if (insErr || !buchung) {
      console.error("Buchung-Insert fehlgeschlagen:", insErr?.message);
      return json(500, { status: "fehler" });
    }

    const heute = new Date().toISOString().slice(0, 10);
    const lang = pdfLang(sprache);
    const posT = POS[lang];
    const gastName = `${vorname} ${nachname}`;
    const anzahlung = Math.round(gesamt * prozent) / 100;

    // --- Angebots-Dokument (Rechnungsgrundlage, AN-Nummer; KEINE Rechnung) ---
    const { data: anNummer, error: anErr } = await supabase.rpc("naechste_dokument_nummer", { p_sequenz: "AN" });
    if (anErr || !anNummer) {
      console.error("AN-Nummernfehler:", anErr?.message);
      await supabase.from("buchungen").delete().eq("id", buchung.id);
      return json(500, { status: "fehler" });
    }
    const positionen: Position[] = segmente.map((s) => ({
      bezeichnung: posT.uebernachtung(saisonNamen[s.saison], s.naechte, verrechnet, s.satz),
      menge: 1, einzelpreis: s.betrag, betrag: s.betrag,
    }));
    positionen.push({ bezeichnung: posT.endreinigung, menge: 1, einzelpreis: endreinigung, betrag: endreinigung });

    try {
      const angebotPdfBytes = await erzeugePdf(angebotInhalt({
        gastName, gastEmail: email, nummer: anNummer as string, datumISO: heute,
        anreiseISO: anreise, abreiseISO: abreise, naechte, personen,
        positionen, gesamt, anbieter, lang,
      }));
      const anPfad = `${buchung.id}/${anNummer}.pdf`;
      await supabase.storage.from("dokumente").upload(anPfad, angebotPdfBytes, { contentType: "application/pdf", upsert: true });
      const { error: docErr } = await supabase.from("dokumente").insert({
        buchung_id: buchung.id, typ: "angebot", nummer: anNummer, datum: heute,
        positionen, gesamt,
        meta: { auto: true, direktbuchung: true, sofortzahlung: true, anzahlung_prozent: prozent, anzahlung_betrag: anzahlung },
        pdf_path: anPfad,
      });
      if (docErr) throw docErr;
    } catch (err) {
      console.error("Angebots-Dokument fehlgeschlagen:", err instanceof Error ? err.message : String(err));
      await supabase.from("buchungen").delete().eq("id", buchung.id);
      return json(500, { status: "fehler" });
    }

    const zahlungUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/paypal-zahlung?token=${buchung.zahlung_token}`;
    return json(200, {
      status: "ok", betrag: anzahlung, gesamt, prozent,
      zahlung_token: buchung.zahlung_token, zahlung_url: zahlungUrl, reserviert_bis: reserviertBis,
    });
  } catch (err) {
    console.error("direkt-buchen Fehler:", err instanceof Error ? err.message : String(err));
    return json(500, { status: "fehler" });
  }
});

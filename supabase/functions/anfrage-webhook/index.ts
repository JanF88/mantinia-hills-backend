// Öffentlicher Webhook für Buchungsanfragen vom Website-Widget (mantinia-hills.com).
// Nimmt denselben form-encoded Payload entgegen, den das Widget an Zapier sendet.
//
// Der ?key=-Parameter ist reiner Spam-Schutz (siehe WEBHOOK_KEYS).
//
// Sofortangebot (seit 03.12.2026): Ist der Zeitraum frei und weit genug in der
// Zukunft, erstellt die Funktion sofort das Angebot (Preis SERVERSEITIG, PDF,
// AN-Nummer, Status angebot_erstellt, Annahme-Token) und mailt es dem Gast mit
// „Angebot annehmen"-Button — derselbe Weg wie ein Angebot aus der App, also
// greifen Erinnerungen (angebot-erinnerung) und Ablauf (angebot-ablauf) wie
// gewohnt. Sonst bleibt die Anfrage „neu" und der Eigentümer bearbeitet sie.
// Abschaltbar über die Einstellung `sofortangebot_aktiv` (false).
// Die Mails laufen im Hintergrund (EdgeRuntime.waitUntil), damit das Widget
// nicht auf den SMTP-Versand warten muss.

import { createClient } from "npm:@supabase/supabase-js@2";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { erzeugePdf, pdfLang, sofortAngebotInhalt, type Anbieter, type Position } from "./pdf.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

// Spam-Schutz (kein Geheimnis, steht im ausgelieferten Widget): Supabase-Secret
// ANFRAGE_WEBHOOK_KEY, mehrere gültige Schlüssel kommagetrennt (Wechsel: "NEU,ALT").
// Ohne Secret wird jede Anfrage abgelehnt – der Schlüssel steht nicht mehr im Code.
const WEBHOOK_KEYS = (Deno.env.get("ANFRAGE_WEBHOOK_KEY") ?? "").split(",").map((s) => s.trim()).filter((s) => s.length >= 16);
function schluesselOk(k: string | null): boolean {
  if (!WEBHOOK_KEYS.length) console.error("ANFRAGE_WEBHOOK_KEY ist nicht gesetzt");
  return !!k && WEBHOOK_KEYS.includes(k);
}
const APP_BASE = "https://clients.mantinia-hills.com";
/** Kürzere Vorlaufzeit → kein Automatismus, der Eigentümer entscheidet selbst. */
const MIN_VORLAUF_TAGE = 2;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// "28.04.2027" -> "2027-04-28"
function parseGermanDate(v: string | null): string | null {
  if (!v) return null;
  const m = v.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return isNaN(Date.parse(iso)) ? null : iso;
}

/** Betreff mail-sicher: DE-Umlaute transliterieren, sonst RFC-2047 (UTF-8/Base64). */
function betreffAsciiSicher(s: string): string {
  const ascii = s
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss").replace(/[–—]/g, "-");
  if (/^[\x20-\x7E]*$/.test(ascii)) return ascii;
  return "=?UTF-8?B?" + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + "?=";
}

function num(v: string | null): number | null {
  if (v == null || v.trim() === "") return null;
  const n = parseFloat(v.replace(",", "."));
  return isNaN(n) ? null : n;
}

function bytesZuBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function ersetzePlatzhalter(text: string, werte: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (voll, name) => (name in werte ? werte[name] : voll));
}
function textZuMailHtml(text: string): string {
  return text.replace(/\r\n/g, "\n").split(/\n{2,}/)
    .map((a) => `<p>${escapeHtml(a.trim()).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

type Sprache = "de" | "en" | "gr";

/** Datum für Mailtexte: de/gr TT.MM.JJJJ, en TT/MM/JJJJ (wie angebot-erinnerung). */
function fmtDatum(iso: string, s: Sprache): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return s === "en" ? `${d}/${m}/${y}` : `${d}.${m}.${y}`;
}
function plusTage(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Ganze Tage isoB - isoA. */
function tageZwischen(isoA: string, isoB: string): number {
  return Math.round((Date.parse(isoB) - Date.parse(isoA)) / 86_400_000);
}

// Fallback, falls die Vorlage in der DB fehlt (Standard: admin/src/lib/mailVorlagen.ts).
const ANGEBOT_VORLAGE_DE = {
  betreff: "Ihr Angebot {nummer} - Ferienhaus Mantinia Hills",
  text: `Guten Tag {vorname} {nachname},

vielen Dank für Ihre Anfrage. Im Anhang finden Sie Ihr persönliches Angebot für Ihren Aufenthalt vom **{anreise}** bis **{abreise}**.

Das Angebot ist gültig bis {gueltig_bis}. Mit einem Klick auf den Button nehmen Sie das Angebot verbindlich an – Sie erhalten dann umgehend die Anzahlungsrechnung per E-Mail.

{button}

Bei Fragen sind wir jederzeit gern für Sie da.

Herzliche Grüße
Ihr Team vom Ferienhaus Mantinia Hills`,
};

const BUTTON_TXT: Record<Sprache, { label: string; agb: string; fallback: string }> = {
  de: {
    label: "Angebot annehmen",
    agb: 'Mit der Annahme akzeptieren Sie unsere <a href="https://mantinia-hills.com/agb" target="_blank" style="color:#681318">Buchungs- und Stornobedingungen</a>.',
    fallback: "Falls der Button nicht funktioniert, kopieren Sie bitte diesen Link in Ihren Browser:",
  },
  en: {
    label: "Accept offer",
    agb: 'By accepting you agree to our <a href="https://mantinia-hills.com/agb-eng" target="_blank" style="color:#681318">booking and cancellation terms</a>.',
    fallback: "If the button does not work, please copy this link into your browser:",
  },
  gr: {
    label: "Αποδοχή προσφοράς",
    agb: 'Με την αποδοχή αποδέχεστε τους <a href="https://mantinia-hills.com/agb-eng" target="_blank" style="color:#681318">όρους κράτησης και ακύρωσης</a> (στα αγγλικά).',
    fallback: "Αν το κουμπί δεν λειτουργεί, αντιγράψτε αυτόν τον σύνδεσμο στον browser σας:",
  },
};

function annahmeButtonHtml(token: string, s: Sprache): string {
  const t = BUTTON_TXT[s];
  const url = `${APP_BASE}/angebot-annehmen?token=${token}&lang=${s}`;
  return `<table cellpadding="0" cellspacing="0" border="0" style="margin:22px 0"><tr><td style="border-radius:8px;background:#681318">
<a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;color:#fff;font-weight:bold;font-size:15px;text-decoration:none;font-family:Arial,Helvetica,sans-serif">${escapeHtml(t.label)}</a>
</td></tr></table>
<p style="font-size:12.5px;color:#666;margin:0 0 10px">${t.agb}</p>
<p style="font-size:13px;color:#666">${t.fallback}<br><a href="${url}">${url}</a></p>`;
}

/** Signatur wie mailRahmen() in admin/src/lib/mail.ts. */
function mailRahmen(inhaltHtml: string, a: Anbieter & { telefon?: string; email?: string; web?: string }): string {
  const web = String(a.web ?? "").replace(/^https?:\/\//, "");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#2c2c2a;line-height:1.55">
${inhaltHtml}
<table cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border-top:1px solid #e2ddd6;padding-top:16px;font-family:Arial,Helvetica,sans-serif;">
  <tr><td style="padding:0 0 8px 0;">
    <a href="https://${web}" target="_blank" style="text-decoration:none;">
      <img src="${APP_BASE}/logo-email.png" width="200" height="50" alt="${a.name}" style="display:block;border:0;">
    </a>
  </td></tr>
  <tr><td style="font-size:13px;color:#2c2c2a;">
    <span style="font-weight:bold;color:#681318;">${a.name}</span><br>
    <span style="color:#666;font-size:12px;">${a.inhaber} · ${a.strasse}, ${a.ort}, ${a.land}</span><br>
    <span style="color:#681318;font-weight:bold;">T</span> ${a.telefon ?? ""}
    &nbsp;·&nbsp; <span style="color:#681318;font-weight:bold;">M</span> <a href="mailto:${a.email ?? ""}" style="color:#2c2c2a;text-decoration:none;">${a.email ?? ""}</a>
    &nbsp;·&nbsp; <a href="https://${web}" style="color:#681318;">${a.web ?? ""}</a>
  </td></tr>
</table>
</div>`;
}

// Positionsbezeichnungen (PDF: de/en; gr → en) — wie admin/src/pdf/texte.ts
const POS = {
  de: {
    uebernachtung: (s: string, n: number, p: number, satz: number) => `Übernachtung ${s}: ${n} ${n === 1 ? "Nacht" : "Nächte"} × ${p} Pers. × ${satz} €`,
    endreinigung: "Endreinigung",
    transfer: (l: string) => `Flughafentransfer (${l})`,
  },
  en: {
    uebernachtung: (s: string, n: number, p: number, satz: number) => `Accommodation ${s}: ${n} ${n === 1 ? "night" : "nights"} × ${p} pers. × ${satz} €`,
    endreinigung: "Final cleaning",
    transfer: (l: string) => `Airport transfer (${l})`,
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

interface SofortErgebnis {
  ok: boolean;
  grund?: string;
  nummer?: string;
  dokId?: string;
  gueltigBis?: string;
  gesamt?: number;
  pdf?: Uint8Array;
  token?: string;
}

type Supa = ReturnType<typeof createClient>;

/**
 * Erstellt (wenn möglich) das Sofortangebot zur frisch angelegten Anfrage.
 * Gibt {ok:false, grund} zurück, wenn die Anfrage manuell bearbeitet werden soll.
 */
async function erstelleSofortangebot(supabase: Supa, a: {
  id: string; vorname: string; nachname: string; email: string; personen: number;
  anreise: string; abreise: string; sprache: Sprache; transferLabel: string | null; transferEur: number | null;
}): Promise<SofortErgebnis> {
  const KEYS = ["sofortangebot_aktiv", "saison_preise", "preis_perioden", "monat_zu_saison", "saison_namen",
    "personen_schwelle", "endreinigung_eur", "anbieter", "angebot_gueltig_tage", "transfer_optionen"];
  const { data: eRows, error: eErr } = await supabase.from("einstellungen").select("key,value").in("key", KEYS);
  if (eErr) throw eErr;
  const emap: Record<string, unknown> = {};
  for (const r of eRows ?? []) emap[r.key as string] = r.value;
  if (emap.sofortangebot_aktiv === false) return { ok: false, grund: "Sofortangebot ist in den Einstellungen ausgeschaltet" };

  const heute = new Date().toISOString().slice(0, 10);
  if (tageZwischen(heute, a.anreise) < MIN_VORLAUF_TAGE) {
    return { ok: false, grund: `Anreise in weniger als ${MIN_VORLAUF_TAGE} Tagen` };
  }

  // Transfer nur mit einem Preis aus den Einstellungen übernehmen (nie dem Client vertrauen).
  const transferOptionen = (emap.transfer_optionen ?? []) as { eur: number; label: string }[];
  const transferEur = a.transferEur && a.transferEur > 0 ? a.transferEur : 0;
  if (transferEur > 0 && !transferOptionen.some((o) => Number(o.eur) === transferEur)) {
    return { ok: false, grund: `Transferpreis ${transferEur} € passt zu keiner Transfer-Option` };
  }

  // --- Verfügbarkeit: verbindliche Buchungen, laufende Reservierungen, Booking/Airbnb ---
  const { data: eigeneRoh, error: bErr } = await supabase.from("buchungen")
    .select("anreise, abreise, status, reserviert_bis")
    .in("status", ["bestaetigt", "angezahlt", "bezahlt", "abgeschlossen"]);
  if (bErr) throw bErr;
  const jetzt = Date.now();
  const eigene = (eigeneRoh ?? []).filter((b) => !(b.status === "bestaetigt" && b.reserviert_bis && Date.parse(b.reserviert_bis as string) < jetzt));
  const { data: extern, error: xErr } = await supabase.from("ical_blockierungen").select("von, bis");
  if (xErr) throw xErr;
  const belegt = [
    ...eigene.map((b) => ({ von: b.anreise as string, bis: b.abreise as string })),
    ...(extern ?? []).map((b) => ({ von: b.von as string, bis: b.bis as string })),
  ];
  // Regel wie im Admin: zwischen zwei Buchungen mind. 1 freier Tag.
  if (belegt.some((b) => !(tageZwischen(a.abreise, b.von) >= 1 || tageZwischen(b.bis, a.anreise) >= 1))) {
    return { ok: false, grund: "Zeitraum ist belegt" };
  }

  // --- Preis serverseitig (Mindestpreis: Alleinreisende wie 2 Pers.) ---
  const monatZuSaison = emap.monat_zu_saison as number[];
  const saisonNamen = emap.saison_namen as string[];
  const fallbackPreise = emap.saison_preise as number[][];
  const perioden = emap.preis_perioden as { ab: string; saison_preise: number[][] }[] | null;
  if (!Array.isArray(monatZuSaison) || !Array.isArray(saisonNamen) || !Array.isArray(fallbackPreise)) {
    return { ok: false, grund: "Preiseinstellungen unvollständig" };
  }
  const schwelle = Number(emap.personen_schwelle ?? 5);
  const endreinigung = Number(emap.endreinigung_eur ?? 0);
  const reduziert = a.personen >= schwelle;
  const verrechnet = Math.max(2, a.personen);
  const segmente: { saison: number; naechte: number; satz: number; betrag: number }[] = [];
  let naechte = 0;
  const d = new Date(a.anreise + "T00:00:00Z");
  const ende = new Date(a.abreise + "T00:00:00Z");
  while (d < ende) {
    const iso = d.toISOString().slice(0, 10);
    const saison = monatZuSaison[d.getUTCMonth()];
    const satz = Number(saisonPreiseFuer(iso, perioden, fallbackPreise)?.[saison]?.[reduziert ? 1 : 0]);
    if (!Number.isFinite(satz) || satz <= 0) return { ok: false, grund: `kein Preis für ${iso} hinterlegt` };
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
  const gesamt = uebernachtung + endreinigung + transferEur;

  const lang = pdfLang(a.sprache);
  const posT = POS[lang];
  const positionen: Position[] = segmente.map((s) => ({
    bezeichnung: posT.uebernachtung(saisonNamen[s.saison], s.naechte, verrechnet, s.satz),
    menge: 1, einzelpreis: s.betrag, betrag: s.betrag,
  }));
  positionen.push({ bezeichnung: posT.endreinigung, menge: 1, einzelpreis: endreinigung, betrag: endreinigung });
  if (transferEur > 0) {
    positionen.push({ bezeichnung: posT.transfer(a.transferLabel ?? ""), menge: 1, einzelpreis: transferEur, betrag: transferEur });
  }

  // Gültigkeit wie im Admin (Einstellung), aber spätestens bis zum Tag vor der Anreise.
  const gueltigTage = Number(emap.angebot_gueltig_tage ?? 14);
  let gueltigBis = plusTage(heute, gueltigTage);
  const vorAnreise = plusTage(a.anreise, -1);
  if (gueltigBis > vorAnreise) gueltigBis = vorAnreise;

  const { data: nummer, error: nErr } = await supabase.rpc("naechste_dokument_nummer", { p_sequenz: "AN" });
  if (nErr || !nummer) throw new Error("AN-Nummer: " + (nErr?.message ?? "leer"));

  const anbieter = emap.anbieter as Anbieter;
  const pdf = await erzeugePdf(sofortAngebotInhalt({
    gastName: `${a.vorname} ${a.nachname}`, gastEmail: a.email, nummer: nummer as string, datumISO: heute,
    gueltigBisISO: gueltigBis, anreiseISO: a.anreise, abreiseISO: a.abreise, naechte, personen: a.personen,
    positionen, gesamt, anbieter, lang,
  }));
  const pfad = `${a.id}/${nummer}.pdf`;
  const { error: upErr } = await supabase.storage.from("dokumente").upload(pfad, pdf, { contentType: "application/pdf", upsert: true });
  if (upErr) throw new Error("PDF-Upload: " + upErr.message);
  const { data: dok, error: docErr } = await supabase.from("dokumente").insert({
    buchung_id: a.id, typ: "angebot", nummer, datum: heute, positionen, gesamt,
    meta: { gueltig_bis: gueltigBis, auto: true, sofortangebot: true },
    pdf_path: pfad,
  }).select("id").single();
  if (docErr || !dok) throw new Error("Dokument: " + (docErr?.message ?? "leer"));

  const token = crypto.randomUUID();
  const saisonText = segmente.map((s) => `${saisonNamen[s.saison]}: ${s.naechte} ${s.naechte === 1 ? "Nacht" : "Nächte"} (${s.betrag} €)`).join(" | ");
  const { error: upBErr } = await supabase.from("buchungen").update({
    status: "angebot_erstellt", annahme_token: token,
    uebernachtung_eur: uebernachtung, endreinigung_eur: endreinigung,
    transfer_eur: transferEur || null, gesamtpreis_eur: gesamt, saison_aufschluesselung: saisonText,
  }).eq("id", a.id).eq("status", "neu");
  if (upBErr) {
    await supabase.from("dokumente").delete().eq("id", dok.id);
    throw new Error("Status-Update: " + upBErr.message);
  }
  return { ok: true, nummer: nummer as string, dokId: dok.id as string, gueltigBis, gesamt, pdf, token };
}

function smtpClient(user: string, pass: string): SMTPClient {
  return new SMTPClient({
    connection: { hostname: Deno.env.get("SMTP_HOST") ?? "smtp.hostinger.com", port: parseInt(Deno.env.get("SMTP_PORT") ?? "465", 10), tls: true, auth: { username: user, password: pass } },
  });
}

async function mitTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return await Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("SMTP-Timeout")), ms))]);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (req.method !== "POST") return json(405, { error: "method not allowed" });

  const url = new URL(req.url);
  if (!schluesselOk(url.searchParams.get("key"))) {
    return json(403, { error: "forbidden" });
  }

  const text = await req.text();
  if (text.length > 100_000) return json(413, { error: "body too large" });
  const p = new URLSearchParams(text);

  const anreise = parseGermanDate(p.get("anreise"));
  const abreise = parseGermanDate(p.get("abreise"));
  const personen = num(p.get("personen"));
  const email = (p.get("email") ?? "").trim();

  const fehler: string[] = [];
  if (!p.get("vorname")?.trim()) fehler.push("vorname fehlt");
  if (!p.get("nachname")?.trim()) fehler.push("nachname fehlt");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fehler.push("email ungueltig");
  if (!anreise) fehler.push("anreise ungueltig (erwartet TT.MM.JJJJ)");
  if (!abreise) fehler.push("abreise ungueltig (erwartet TT.MM.JJJJ)");
  if (anreise && abreise && abreise <= anreise) {
    fehler.push("abreise muss nach anreise liegen");
  }
  if (!personen || personen < 1 || personen > 12) fehler.push("personen ungueltig");
  if (fehler.length) return json(400, { error: fehler });

  const raw: Record<string, string> = {};
  for (const [k, v] of p.entries()) {
    if (k === "pdf_base64" || k === "pdf_dateiname") continue;
    raw[k] = v;
  }

  // Sprache der Anfrage (de/en/gr) — steuert Sprache von Mails/PDFs/Gästeseiten.
  const spracheRoh = (p.get("sprache") ?? "").trim().toLowerCase();
  const sprache = (["de", "en", "gr"].includes(spracheRoh) ? spracheRoh : "de") as Sprache;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Doppel-Submits abfangen: gleiche E-Mail + Zeitraum innerhalb von 15 Minuten
  const { data: existing } = await supabase
    .from("buchungen")
    .select("id")
    .eq("email", email)
    .eq("anreise", anreise)
    .eq("abreise", abreise)
    .gte("created_at", new Date(Date.now() - 15 * 60 * 1000).toISOString())
    .limit(1);
  if (existing && existing.length > 0) {
    return json(200, { ok: true, duplicate: true });
  }

  const vorname = p.get("vorname")!.trim();
  const nachname = p.get("nachname")!.trim();
  const { data: neu, error } = await supabase.from("buchungen").insert({
    status: "neu",
    quelle: "webhook",
    vorname,
    nachname,
    email,
    personen,
    anreise,
    abreise,
    transfer_option: p.get("flughafentransfer"),
    transfer_eur: num(p.get("transfer_eur")),
    endreinigung_eur: num(p.get("endreinigung_eur")),
    uebernachtung_eur: num(p.get("uebernachtung_eur")),
    gesamtpreis_eur: num(p.get("gesamtpreis_eur")),
    saison_aufschluesselung: p.get("saison_aufschluesselung"),
    fahrzeug_interesse: p.get("fahrzeug_interesse"),
    anfrage_zeitpunkt: p.get("anfrage_zeitpunkt") || null,
    seite: p.get("seite"),
    sprache,
    raw_payload: raw,
  }).select("id").single();

  if (error || !neu) {
    console.error("insert failed:", error?.message);
    return json(500, { error: "insert failed" });
  }

  // --- Sofortangebot (Fehler sind nicht fatal: die Anfrage ist gespeichert) ---
  let sofort: SofortErgebnis;
  try {
    sofort = await erstelleSofortangebot(supabase, {
      id: neu.id, vorname, nachname, email, personen: personen!, anreise: anreise!, abreise: abreise!, sprache,
      transferLabel: p.get("flughafentransfer"), transferEur: num(p.get("transfer_eur")),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("Sofortangebot fehlgeschlagen:", msg);
    sofort = { ok: false, grund: "technischer Fehler: " + msg };
  }

  // --- Mails im Hintergrund: erst das Angebot an den Gast, dann die Lead-Mail an den Eigentümer ---
  const mails = (async () => {
    const smtpPass = Deno.env.get("SMTP_PASS");
    if (!smtpPass) return;
    const user = Deno.env.get("SMTP_USER") ?? "info@mantinia-hills.com";
    const from = Deno.env.get("SMTP_FROM") ?? user;
    const fromName = Deno.env.get("SMTP_FROM_NAME") ?? "Ferienhaus Mantinia Hills";

    let angebotStatus = "";
    if (sofort.ok && sofort.pdf && sofort.token && sofort.nummer) {
      try {
        const { data: eRows } = await supabase.from("einstellungen").select("key,value").in("key", ["mail_vorlagen", "anbieter"]);
        const emap: Record<string, unknown> = {};
        for (const r of eRows ?? []) emap[r.key as string] = r.value;
        const vorlagen = (emap.mail_vorlagen ?? {}) as Record<string, { angebot?: { betreff?: string; text?: string } }>;
        const vorlage = { ...ANGEBOT_VORLAGE_DE, ...(vorlagen?.[sprache]?.angebot ?? vorlagen?.de?.angebot ?? {}) };
        const werte = {
          vorname, nachname, nummer: sofort.nummer,
          anreise: fmtDatum(anreise!, sprache), abreise: fmtDatum(abreise!, sprache),
          gueltig_bis: fmtDatum(sofort.gueltigBis!, sprache),
        };
        let html = textZuMailHtml(ersetzePlatzhalter(vorlage.text, werte));
        const block = annahmeButtonHtml(sofort.token, sprache);
        if (html.includes("<p>{button}</p>")) html = html.split("<p>{button}</p>").join(block);
        else if (html.includes("{button}")) html = html.split("{button}").join(block);
        else html += "\n" + block;
        const client = smtpClient(user, smtpPass);
        await mitTimeout(client.send({
          from: `${fromName} <${from}>`,
          to: email,
          subject: betreffAsciiSicher(ersetzePlatzhalter(vorlage.betreff, werte)),
          content: "auto",
          html: mailRahmen(html, emap.anbieter as Anbieter),
          attachments: [{ filename: `${sofort.nummer}_Angebot_Mantinia_Hills.pdf`, encoding: "base64", content: bytesZuBase64(sofort.pdf), contentType: "application/pdf" }],
        }), 25_000);
        await client.close();
        await supabase.from("dokumente").update({ versendet_am: new Date().toISOString() }).eq("id", sofort.dokId!);
        angebotStatus = `automatisch gesendet: ${sofort.nummer} über ${sofort.gesamt} € (gültig bis ${fmtDatum(sofort.gueltigBis!, "de")})`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("Angebots-Mail fehlgeschlagen:", msg);
        angebotStatus = `${sofort.nummer} erstellt, aber Mailversand fehlgeschlagen (${msg}) – bitte in der App „Angebot erneut senden“`;
      }
    } else {
      angebotStatus = `NICHT gesendet – ${sofort.grund ?? "unbekannt"}. Bitte manuell bearbeiten.`;
    }

    // Lead-Mail an den Eigentümer — direkt aus dem Backend, unabhängig von Zapier.
    try {
      const gesamtWidget = p.get("gesamtpreis_eur") ? `${p.get("gesamtpreis_eur")} €` : "–";
      const link = `${APP_BASE}/anfragen/${neu.id}`;
      const inhalt = [
        `Neue Buchungsanfrage über die Website (${sprache.toUpperCase()}):`,
        ``,
        `Gast:      ${vorname} ${nachname}`,
        `E-Mail:    ${email}`,
        `Zeitraum:  ${p.get("anreise")} bis ${p.get("abreise")} (${p.get("naechte") ?? "?"} Nächte)`,
        `Personen:  ${personen}`,
        `Gesamt:    ${gesamtWidget} (laut Widget)`,
        `Transfer:  ${p.get("flughafentransfer") ?? "–"}`,
        `Fahrzeug:  ${p.get("fahrzeug_interesse") ?? "–"}`,
        `Quelle:    ${p.get("seite") ?? "–"}`,
        ``,
        `Sofortangebot: ${angebotStatus}`,
        ``,
        `Direkt zur Anfrage: ${link}`,
      ].join("\n");
      const client = smtpClient(user, smtpPass);
      await mitTimeout(client.send({
        from: `${fromName} <${from}>`,
        to: from,
        subject: betreffAsciiSicher(`Neue Anfrage: ${vorname} ${nachname} (${p.get("anreise")} - ${p.get("abreise")})${sofort.ok ? " - Angebot raus" : ""}`),
        content: inhalt,
      }), 20_000);
      await client.close();
    } catch (err) {
      console.error("Lead-Mail fehlgeschlagen:", err instanceof Error ? err.message : String(err));
    }
  })();

  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(mails);
  else await mails;

  return json(200, { ok: true, sofortangebot: sofort.ok });
});

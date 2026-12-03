// PayPal-Zahlung der ANZAHLUNG (verify_jwt=false; Schutz über den unerratbaren
// zahlung_token der Buchung). Nur die Anzahlung läuft über PayPal (inkl.
// Kartenzahlung als Gast) — die Restzahlung weiterhin per Überweisung.
//
// Zwei Wege:
//  A) Sofortzahlung bei Direktbuchung (seit 03.12.2026, „erst zahlen, dann
//     gebucht"): Buchung steht auf „bestaetigt" mit `reserviert_bis`, es gibt
//     nur das Angebots-Dokument. Betrag = meta.anzahlung_betrag des Angebots.
//     Nach dem Capture entstehen HIER die Anzahlungsrechnung (als „bezahlt")
//     und die Buchungsbestätigung an den Gast.
//  B) Klassisch (Angebot angenommen → Anzahlungsrechnung per Mail): Betrag =
//     jüngste Anzahlungsrechnung; nach dem Capture nur Status + Eigentümer-Mail.
//
//   GET ?token=…                      → Order anlegen, zu PayPal weiterleiten
//   GET ?aktion=zurueck&token=…       → Capture, Status „angezahlt", Mails
//   GET ?aktion=abbruch&token=…&lang= → Abbruch-Seite (mit „erneut versuchen")
//
// Secrets: PAYPAL_SECRET (Pflicht), optional PAYPAL_CLIENT_ID, PAYPAL_API.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { anzahlungInhalt, erzeugePdf, eurPdf, pdfLang, type Anbieter } from "./pdf.ts";

const APP_BASE = "https://clients.mantinia-hills.com";
const PAYPAL_API = Deno.env.get("PAYPAL_API") ?? "https://api-m.paypal.com";
// Live-Client-ID der PayPal-App "Mantinia Hills" (öffentlich; per Env überschreibbar).
const CLIENT_ID = Deno.env.get("PAYPAL_CLIENT_ID") ??
  "BAAOhlDIdwmMKwMCK3vxwKrlS2Sd_1iSZBhCBUcmMfJ9QiobP_5oV9Zt2mpqjn0Tc9ytF5xkZcB6ruVSm0";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

type Sprache = "de" | "en" | "gr";

function weiter(url: string): Response {
  return new Response(null, { status: 303, headers: { ...CORS, Location: url } });
}
function statusSeite(status: string, lang: string, extra = ""): Response {
  return weiter(`${APP_BASE}/zahlung?status=${status}&lang=${encodeURIComponent(lang)}${extra}`);
}

/**
 * PAYPAL_SECRET tolerant auflösen: akzeptiert auch abweichende Namen
 * (z. B. "paypal secret") und entfernt beim Kopieren eingeschleppte
 * Leerzeichen/Zeilenumbrüche (führte real zu 401 bei PayPal).
 */
function findeSecret(): string | undefined {
  const direkt = Deno.env.get("PAYPAL_SECRET");
  if (direkt?.trim()) return direkt.trim();
  const env = Deno.env.toObject();
  const key = Object.keys(env).find((k) => /paypal/i.test(k) && /secret/i.test(k));
  const wert = key ? env[key].trim() : "";
  return wert || undefined;
}

async function paypalToken(secret: string): Promise<string> {
  const res = await fetch(`${PAYPAL_API}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + btoa(`${CLIENT_ID}:${secret}`),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`PayPal-Auth fehlgeschlagen (HTTP ${res.status})`);
  const j = await res.json();
  return j.access_token as string;
}

/** PayPal-Locale je Gastsprache. */
function locale(sprache: string): string {
  return sprache === "en" ? "en-GB" : sprache === "gr" ? "el-GR" : "de-DE";
}

// ---------- Mail-Helfer ----------
function fmtDatum(iso: string, sprache: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return sprache === "de" ? `${d}.${m}.${y}` : `${d}/${m}/${y}`;
}
function bytesZuBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}
function ersetzePlatzhalter(text: string, werte: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (voll, name) => (name in werte ? werte[name] : voll));
}
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function textZuMailHtml(text: string): string {
  return text.replace(/\r\n/g, "\n").split(/\n{2,}/)
    .map((a) => `<p>${escapeHtml(a.trim()).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}
function betreffAsciiSicher(s: string): string {
  const ascii = s
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss").replace(/[–—]/g, "-");
  if (/^[\x20-\x7E]*$/.test(ascii)) return ascii;
  return "=?UTF-8?B?" + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + "?=";
}
function smtpClient(): { client: SMTPClient; from: string } | null {
  const pass = Deno.env.get("SMTP_PASS");
  if (!pass) return null;
  const user = Deno.env.get("SMTP_USER") ?? "info@mantinia-hills.com";
  const from = Deno.env.get("SMTP_FROM") ?? user;
  const client = new SMTPClient({
    connection: { hostname: Deno.env.get("SMTP_HOST") ?? "smtp.hostinger.com", port: parseInt(Deno.env.get("SMTP_PORT") ?? "465", 10), tls: true, auth: { username: user, password: pass } },
  });
  return { client, from };
}
async function sendeMitTimeout(client: SMTPClient, mail: Parameters<SMTPClient["send"]>[0], ms = 25_000) {
  await Promise.race([
    client.send(mail),
    new Promise((_, reject) => setTimeout(() => reject(new Error("SMTP-Timeout")), ms)),
  ]);
  await client.close();
}

// Buchungsbestätigung nach Sofortzahlung (überschreibbar via mail_vorlagen.<sprache>.direktbuchung_bezahlt)
const VORLAGE_BEZAHLT: Record<Sprache, { betreff: string; text: string }> = {
  de: {
    betreff: "Ihre Buchung ist bestätigt: {anreise} bis {abreise}",
    text: `Guten Tag {vorname} {nachname},

vielen Dank für Ihre Buchung! Ihre Anzahlung über **{betrag}** ist bei uns eingegangen. Ihr Aufenthalt vom **{anreise}** bis **{abreise}** ist damit fest für Sie reserviert.

Die Rechnung über die Anzahlung finden Sie im Anhang. Den Restbetrag von **{rest}** zahlen Sie bis spätestens **{rest_faellig}**. Die Abschlussrechnung schicken wir Ihnen rechtzeitig per E-Mail.

Check-in ist ab 15 Uhr, Check-out bis 11 Uhr. Bei Fragen antworten Sie einfach auf diese E-Mail.

Wir freuen uns auf Sie!
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
  en: {
    betreff: "Your booking is confirmed: {anreise} to {abreise}",
    text: `Dear {vorname} {nachname},

thank you for your booking! We have received your deposit of **{betrag}**. Your stay from **{anreise}** to **{abreise}** is now firmly reserved for you.

Please find the deposit invoice attached. The remaining balance of **{rest}** is due by **{rest_faellig}** at the latest. We will send you the final invoice by e-mail in good time.

Check-in is from 3 pm, check-out by 11 am. If you have any questions, simply reply to this e-mail.

We look forward to welcoming you!
Your team at Ferienhaus Mantinia Hills`,
  },
  gr: {
    betreff: "Η κράτησή σας επιβεβαιώθηκε: {anreise} έως {abreise}",
    text: `Αγαπητέ/ή {vorname} {nachname},

σας ευχαριστούμε για την κράτησή σας! Λάβαμε την προκαταβολή σας ύψους **{betrag}**. Η διαμονή σας από **{anreise}** έως **{abreise}** είναι πλέον οριστικά κρατημένη για εσάς.

Στο συνημμένο θα βρείτε το τιμολόγιο της προκαταβολής. Το υπόλοιπο ποσό των **{rest}** είναι πληρωτέο έως **{rest_faellig}**. Το τελικό τιμολόγιο θα σας σταλεί έγκαιρα μέσω e-mail.

Check-in από τις 15:00, check-out έως τις 11:00. Για οποιαδήποτε ερώτηση, απαντήστε απλώς σε αυτό το e-mail.

Ανυπομονούμε να σας καλωσορίσουμε!
Η ομάδα του Ferienhaus Mantinia Hills`,
  },
};

interface BuchungZeile {
  id: string; vorname: string; nachname: string; email: string;
  anreise: string; abreise: string; sprache: string; status: string;
  reserviert_bis: string | null; ablehnungsgrund: string | null;
  gesamtpreis_eur: number | null;
}

/**
 * Nach erfolgreicher Sofortzahlung: Anzahlungsrechnung (als bezahlt) erzeugen,
 * archivieren und mit der Buchungsbestätigung an den Gast senden (BCC Eigentümer).
 * Fehler hier sind für den Gast nicht fatal — die Zahlung ist gebucht.
 */
async function rechnungUndBestaetigung(
  supabase: SupabaseClient, b: BuchungZeile, angebot: { nummer: string; gesamt: number; meta: Record<string, unknown> },
  betrag: number, captureId: string, lang: Sprache,
): Promise<void> {
  const KEYS = ["anbieter", "mail_vorlagen", "restzahlung_faellig_tage", "anzahlung_prozent_default"];
  const { data: eRows } = await supabase.from("einstellungen").select("key,value").in("key", KEYS);
  const emap: Record<string, unknown> = {};
  for (const r of eRows ?? []) emap[r.key] = r.value;
  const anbieter = emap.anbieter as Anbieter;
  const prozent = Number(angebot.meta.anzahlung_prozent ?? emap.anzahlung_prozent_default ?? 30);
  const restTage = Number(emap.restzahlung_faellig_tage ?? 7);

  const heute = new Date().toISOString().slice(0, 10);
  const restD = new Date(`${b.anreise}T12:00:00Z`);
  restD.setUTCDate(restD.getUTCDate() - restTage);
  const restFaelligISO = restD.toISOString().slice(0, 10) < heute ? heute : restD.toISOString().slice(0, 10);
  const gesamt = Number(angebot.gesamt);
  const rest = Math.round((gesamt - betrag) * 100) / 100;

  const { data: reNummer, error: reErr } = await supabase.rpc("naechste_dokument_nummer", { p_sequenz: "RE" });
  if (reErr || !reNummer) throw new Error(`RE-Nummernfehler: ${reErr?.message}`);
  const pdfL = pdfLang(lang);
  const rePdf = await erzeugePdf(anzahlungInhalt({
    gastName: `${b.vorname} ${b.nachname}`, gastEmail: b.email, nummer: reNummer as string, datumISO: heute,
    angebotNummer: angebot.nummer, angebotGesamt: gesamt, anzahlungBetrag: betrag, anzahlungProzent: prozent,
    anreiseISO: b.anreise, abreiseISO: b.abreise, anbieter, lang: pdfL,
    bezahlt: { referenz: captureId, restFaelligISO },
  }));
  const rePfad = `${b.id}/${reNummer}.pdf`;
  await supabase.storage.from("dokumente").upload(rePfad, rePdf, { contentType: "application/pdf", upsert: true });
  const { data: reDoc } = await supabase.from("dokumente").insert({
    buchung_id: b.id, typ: "anzahlungsrechnung", nummer: reNummer, datum: heute,
    positionen: [{ bezeichnung: `Anzahlung ${prozent} % auf Angebot ${angebot.nummer}`, menge: 1, einzelpreis: betrag, betrag }],
    gesamt: betrag,
    meta: { anzahlung_prozent: prozent, angebot_nummer: angebot.nummer, basisbetrag: gesamt, auto: true, direktbuchung: true, bezahlt: true, paypal_capture: captureId },
    pdf_path: rePfad,
  }).select("id").single();

  const smtp = smtpClient();
  if (!smtp) return;
  const vorlagen = emap.mail_vorlagen as Record<string, { direktbuchung_bezahlt?: { betreff?: string; text?: string } }> | undefined;
  const vorlage = { ...VORLAGE_BEZAHLT[lang], ...vorlagen?.[lang]?.direktbuchung_bezahlt };
  const werte = {
    vorname: b.vorname, nachname: b.nachname,
    anreise: fmtDatum(b.anreise, lang), abreise: fmtDatum(b.abreise, lang),
    betrag: eurPdf(betrag), rest: eurPdf(rest), rest_faellig: fmtDatum(restFaelligISO, lang),
    nummer: reNummer as string,
  };
  const fromName = Deno.env.get("SMTP_FROM_NAME") ?? "Ferienhaus Mantinia Hills";
  const logo = "https://clients.mantinia-hills.com/logo-email.png";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#2c2c2a;line-height:1.55">
${textZuMailHtml(ersetzePlatzhalter(vorlage.text, werte))}
<table cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border-top:1px solid #e2ddd6;padding-top:16px">
<tr><td style="padding:0 0 8px 0"><img src="${logo}" width="200" height="50" alt="${anbieter.name}" style="display:block;border:0"></td></tr>
<tr><td style="font-size:13px"><span style="font-weight:bold;color:#681318">${anbieter.name}</span><br>
<span style="color:#666;font-size:12px">${anbieter.inhaber} · ${anbieter.strasse}, ${anbieter.ort}, ${anbieter.land}</span><br>
<span style="color:#681318;font-weight:bold">T</span> ${anbieter.telefon} &nbsp;·&nbsp; <span style="color:#681318;font-weight:bold">M</span> ${anbieter.email} &nbsp;·&nbsp; ${anbieter.web}</td></tr>
</table></div>`;
  await sendeMitTimeout(smtp.client, {
    from: `${fromName} <${smtp.from}>`, to: b.email, bcc: smtp.from,
    subject: betreffAsciiSicher(ersetzePlatzhalter(vorlage.betreff, werte)), content: "auto", html,
    attachments: [{ filename: `${reNummer}_Anzahlung_Mantinia_Hills.pdf`, encoding: "base64", content: bytesZuBase64(rePdf), contentType: "application/pdf" }],
  });
  if (reDoc?.id) await supabase.from("dokumente").update({ versendet_am: new Date().toISOString() }).eq("id", reDoc.id);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET") return new Response("method not allowed", { status: 405, headers: CORS });

  const url = new URL(req.url);
  const aktion = url.searchParams.get("aktion") ?? "start";
  const token = url.searchParams.get("token") ?? "";
  const langParam = url.searchParams.get("lang") ?? "de";

  if (aktion === "abbruch") {
    // Token mitgeben, damit die Seite „erneut versuchen" anbieten kann.
    return statusSeite("abbruch", langParam, /^[0-9a-f-]{36}$/i.test(token) ? `&zt=${token}` : "");
  }
  if (!token) return statusSeite("fehler", langParam);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    const { data: b } = await supabase
      .from("buchungen")
      .select("id, vorname, nachname, email, anreise, abreise, sprache, status, reserviert_bis, ablehnungsgrund, gesamtpreis_eur")
      .eq("zahlung_token", token)
      .maybeSingle<BuchungZeile>();
    if (!b) return statusSeite("fehler", langParam);
    const lang: Sprache = (["de", "en", "gr"].includes(b.sprache) ? b.sprache : "de") as Sprache;

    // Bereits bezahlt/angezahlt? Dann freundlich "schon erledigt" zeigen.
    if (["angezahlt", "bezahlt", "abgeschlossen"].includes(b.status)) {
      return statusSeite("bereits", lang);
    }
    // Reservierung abgelaufen (Cron hat geschlossen oder Frist überschritten)?
    // Vor dem Capture prüfen → es wird nie Geld für einen freigegebenen Termin eingezogen.
    if (b.status === "abgelehnt" && b.ablehnungsgrund === "nicht_bezahlt") return statusSeite("abgelaufen", lang);
    if (b.status !== "bestaetigt") return statusSeite("fehler", lang);
    const sofort = !!b.reserviert_bis;
    // Kleine Kulanz (5 Min.) für Gäste, die gerade im PayPal-Checkout sind.
    if (sofort && Date.parse(b.reserviert_bis!) + 5 * 60_000 < Date.now()) return statusSeite("abgelaufen", lang);

    // Betrag IMMER serverseitig: Sofortzahlung → aus dem Angebots-Dokument,
    // klassisch → jüngste Anzahlungsrechnung.
    let betragZahl = 0;
    let referenz = "";
    let angebot: { nummer: string; gesamt: number; meta: Record<string, unknown> } | null = null;
    if (sofort) {
      const { data: an } = await supabase
        .from("dokumente")
        .select("nummer, gesamt, meta")
        .eq("buchung_id", b.id)
        .eq("typ", "angebot")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!an) return statusSeite("fehler", lang);
      angebot = { nummer: an.nummer, gesamt: Number(an.gesamt), meta: (an.meta ?? {}) as Record<string, unknown> };
      betragZahl = Number(angebot.meta.anzahlung_betrag ?? 0);
      referenz = an.nummer;
    } else {
      const { data: rechnung } = await supabase
        .from("dokumente")
        .select("nummer, gesamt")
        .eq("buchung_id", b.id)
        .eq("typ", "anzahlungsrechnung")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!rechnung) return statusSeite("fehler", lang);
      betragZahl = Number(rechnung.gesamt);
      referenz = rechnung.nummer;
    }
    if (!(betragZahl > 0)) return statusSeite("fehler", lang);
    const betrag = betragZahl.toFixed(2);

    const secret = findeSecret();
    if (!secret) {
      console.error("PAYPAL_SECRET nicht gesetzt");
      return statusSeite("inaktiv", lang);
    }
    const access = await paypalToken(secret);
    const fnBase = `${Deno.env.get("SUPABASE_URL")}/functions/v1/paypal-zahlung`;

    if (aktion === "start") {
      const res = await fetch(`${PAYPAL_API}/v2/checkout/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{
            reference_id: referenz,
            // Bei Sofortzahlung kann der Gast nach Abbruch erneut starten → eindeutige invoice_id je Versuch.
            invoice_id: sofort ? `${referenz}-${Date.now().toString(36)}` : referenz,
            description: `Anzahlung ${referenz} - Ferienhaus Mantinia Hills (${fmtDatum(b.anreise, "de")} - ${fmtDatum(b.abreise, "de")})`,
            amount: { currency_code: "EUR", value: betrag },
          }],
          payment_source: {
            paypal: {
              experience_context: {
                brand_name: "Ferienhaus Mantinia Hills",
                locale: locale(lang),
                user_action: "PAY_NOW",
                shipping_preference: "NO_SHIPPING",
                return_url: `${fnBase}?aktion=zurueck&token=${token}`,
                cancel_url: `${fnBase}?aktion=abbruch&lang=${lang}&token=${token}`,
              },
            },
          },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const order = await res.json();
      if (!res.ok) {
        console.error("Order-Anlage fehlgeschlagen:", JSON.stringify(order).slice(0, 500));
        return statusSeite("fehler", lang);
      }
      const approve = (order.links ?? []).find((l: { rel: string }) => l.rel === "payer-action" || l.rel === "approve");
      if (!approve?.href) {
        console.error("Kein Approval-Link in Order:", JSON.stringify(order).slice(0, 500));
        return statusSeite("fehler", lang);
      }
      return weiter(approve.href as string);
    }

    if (aktion === "zurueck") {
      // PayPal hängt seine Order-ID als zusätzlichen ?token=…-Parameter an die
      // return_url. Unser Buchungs-Token ist der erste `token`-Wert, die
      // PayPal-Order-ID der davon abweichende zweite.
      const paypalOrderId = url.searchParams.getAll("token").find((t) => t !== token) ?? "";
      if (!paypalOrderId) return statusSeite("fehler", lang);

      const capRes = await fetch(`${PAYPAL_API}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(25_000),
      });
      const cap = await capRes.json();
      const bereitsErledigt = cap?.details?.[0]?.issue === "ORDER_ALREADY_CAPTURED";
      if (!capRes.ok && !bereitsErledigt) {
        console.error("Capture fehlgeschlagen:", JSON.stringify(cap).slice(0, 500));
        return statusSeite("fehler", lang);
      }
      if (!bereitsErledigt && cap.status !== "COMPLETED") {
        console.error("Capture nicht COMPLETED:", cap.status);
        return statusSeite("fehler", lang);
      }
      const captureId = cap?.purchase_units?.[0]?.payments?.captures?.[0]?.id ?? paypalOrderId;

      // Buchung auf "angezahlt" (nur aus bestaetigt heraus — idempotent bei Doppel-Redirect).
      const { data: aktualisiert } = await supabase
        .from("buchungen")
        .update({
          status: "angezahlt",
          anzahlung_eingegangen_am: new Date().toISOString(),
          zahlung_referenz: `PayPal ${captureId}`,
          reserviert_bis: null,
        })
        .eq("id", b.id)
        .eq("status", "bestaetigt")
        .select("id");
      const statusGesetzt = (aktualisiert ?? []).length > 0;
      if (!statusGesetzt && !bereitsErledigt) {
        console.error(`ACHTUNG: Zahlung ${captureId} erfasst, aber Buchung ${b.id} war nicht mehr 'bestaetigt'.`);
      }

      // Sofortzahlung: Rechnung + Buchungsbestätigung an den Gast.
      if (sofort && angebot && statusGesetzt) {
        try {
          await rechnungUndBestaetigung(supabase, b, angebot, betragZahl, captureId, lang);
        } catch (err) {
          console.error("Rechnung/Bestätigung fehlgeschlagen:", err instanceof Error ? err.message : String(err));
        }
      }

      // Eigentümer informieren (Fehler hier nicht fatal für den Gast).
      const smtp = !bereitsErledigt ? smtpClient() : null;
      if (smtp) {
        try {
          const pruefen = statusGesetzt ? "" : "\n\n!!! BITTE PRÜFEN: Die Buchung war beim Zahlungseingang nicht mehr offen (Reservierung abgelaufen?). Termin und ggf. Erstattung klären.";
          await sendeMitTimeout(smtp.client, {
            from: `Ferienhaus Mantinia Hills <${smtp.from}>`,
            to: smtp.from,
            subject: `${sofort ? "Neue Buchung bezahlt" : "PayPal-Zahlung eingegangen"}: ${b.vorname} ${b.nachname}, ${fmtDatum(b.anreise, "de")}-${fmtDatum(b.abreise, "de")} (${betrag} EUR)`,
            content: `Die Anzahlung zu ${referenz} wurde per PayPal gezahlt.\n\nGast: ${b.vorname} ${b.nachname} (${b.email})\nZeitraum: ${fmtDatum(b.anreise, "de")} bis ${fmtDatum(b.abreise, "de")}\nAnzahlung: ${betrag} EUR\nPayPal-Referenz: ${captureId}\n\n${sofort ? "Der Gast hat Buchungsbestätigung und Rechnung automatisch erhalten. " : ""}Die Buchung steht jetzt auf "Angezahlt" — es ist nichts weiter zu tun.${pruefen}`,
          }, 20_000);
        } catch (err) {
          console.error("Eigentümer-Mail fehlgeschlagen:", err instanceof Error ? err.message : String(err));
        }
      }
      const gesamt = b.gesamtpreis_eur != null ? `&gesamt=${Number(b.gesamtpreis_eur).toFixed(2)}` : "";
      return statusSeite("ok", lang, `&betrag=${betrag}${gesamt}${sofort ? "&neu=1" : ""}`);
    }

    return statusSeite("fehler", lang);
  } catch (err) {
    console.error("paypal-zahlung Fehler:", err instanceof Error ? err.message : String(err));
    return statusSeite("fehler", langParam);
  }
});

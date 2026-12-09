// buchung-eintragen — nur für angemeldete Nutzer der Verwaltung.
//
// POST { aktion: "vorschau", anreise, abreise, personen, ausnahme? }
//   Preis, Zahlplan und Verfügbarkeit vorab (dieselbe Rechnung wie beim Eintragen).
// POST { aktion: "eintragen", anreise, abreise, personen, vorname, nachname, email, telefon?, notizen?, ausnahme?, mail? }
//   Telefonbuchung mit Zahlung per Überweisung (ohne Stripe): Preis serverseitig,
//   Status „reserviert“ bis zur Anreise, offene Rechnung (Anzahlung oder voll)
//   mit Giro-Code, auf Wunsch per Mail. ausnahme=true überspringt Mindestnächte/Vorlauf.
// POST { aktion: "zahlung_erfassen", buchung_id, art: "anzahlung"|"voll"|"rest", mail? }
//   Überweisung ist eingegangen → Status Gebucht/Bezahlt, Rechnung (Rest) bzw.
//   Verknüpfung mit der bereits verschickten Rechnung, Bestätigung an den Gast.
// POST { aktion: "freigeben", buchung_id }
//   Laufende Reservierung ohne Rechnung freigeben (z. B. Gast bricht am Telefon ab).

import {
  type Anbieter, CORS, datumDE, eur, fehlerText, heuteAthen, istAdmin, istIsoDatum, json, ladeEinstellungen,
  plusTage, serviceClient, zahlAus,
} from "../_shared/basis.ts";
import { alsVersendetMarkieren, rechnungAnlegen } from "../_shared/dokumente.ts";
import { gastMail, vorlageFuer } from "../_shared/mail.ts";
import { anzahlungsrechnung, vollrechnung } from "../_shared/pdf.ts";
import { berechnePreis, type PreisEinstellungen, pruefeRegeln, zahlplan } from "../_shared/preis.ts";
import { checkoutBeenden, stripeEingerichtet } from "../_shared/stripe.ts";
import { reservieren, zeitraumFrei } from "../_shared/verfuegbarkeit.ts";
import { ladeBuchung, mailWerte, zahlungVerbuchen } from "../_shared/zahlung.ts";

const PREIS_KEYS = ["saison_preise", "preis_perioden", "monat_zu_saison", "saison_namen", "personen_schwelle", "endreinigung_eur"];

function text(v: unknown, max = 200): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** Preis, Zahlplan und Zahlungsziel — gemeinsam für Vorschau und Eintragen. */
async function kalkulieren(db: ReturnType<typeof serviceClient>, body: Record<string, unknown>) {
  const anreise = text(body.anreise, 10);
  const abreise = text(body.abreise, 10);
  const personen = Number(body.personen);
  if (!istIsoDatum(anreise) || !istIsoDatum(abreise)) return { ok: false as const, fehler: "Bitte An- und Abreise angeben." };
  const e = await ladeEinstellungen(db, [
    ...PREIS_KEYS, "mindest_naechte", "vorlauf_tage", "max_personen", "anzahlung_prozent_default",
    "restzahlung_tage_vorher", "ueberweisung_frist_tage", "anbieter", "verkaeufer", "mail_texte",
  ]);
  const heute = heuteAthen();
  const ausnahme = body.ausnahme === true;
  const regelFehler = pruefeRegeln({
    mindest_naechte: ausnahme ? 1 : zahlAus(e, "mindest_naechte"),
    vorlauf_tage: ausnahme ? 0 : zahlAus(e, "vorlauf_tage"),
    max_personen: zahlAus(e, "max_personen"),
  }, anreise, abreise, personen, heute);
  if (regelFehler) return { ok: false as const, fehler: regelFehler };

  const preis = berechnePreis(e as unknown as PreisEinstellungen, anreise, abreise, personen);
  const plan = zahlplan(preis.gesamt, anreise, heute, zahlAus(e, "anzahlung_prozent_default"), zahlAus(e, "restzahlung_tage_vorher"));
  const frist = zahlAus(e, "ueberweisung_frist_tage");
  // Zahlbar binnen Frist, spätestens am Tag vor Anreise (nie in der Vergangenheit).
  const kandidat = [plusTage(heute, frist), plusTage(anreise, -1)].sort()[0];
  const zahlbarBis = kandidat < heute ? heute : kandidat;
  return { ok: true as const, e, heute, anreise, abreise, personen, preis, plan, zahlbarBis };
}

async function vorschau(body: Record<string, unknown>): Promise<Response> {
  const db = serviceClient();
  const k = await kalkulieren(db, body);
  if (!k.ok) return json(400, { fehler: k.fehler });
  const frei = await zeitraumFrei(db, k.anreise, k.abreise);
  return json(200, {
    frei, positionen: k.preis.positionen, gesamt: k.preis.gesamt, art: k.plan.art, prozent: k.plan.prozent,
    jetzt: k.plan.jetzt, rest: k.plan.rest, rest_faellig_am: k.plan.restFaelligAm, zahlbar_bis: k.zahlbarBis,
  });
}

async function eintragen(body: Record<string, unknown>): Promise<Response> {
  const db = serviceClient();
  const vorname = text(body.vorname, 80);
  const nachname = text(body.nachname, 80);
  const email = text(body.email, 160).toLowerCase();
  if (!vorname || !nachname) return json(400, { fehler: "Bitte Vor- und Nachnamen angeben." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return json(400, { fehler: "Bitte eine gültige E-Mail-Adresse angeben." });

  const k = await kalkulieren(db, body);
  if (!k.ok) return json(400, { fehler: k.fehler });
  const { e, heute, anreise, abreise, personen, preis, plan, zahlbarBis } = k;

  const id = await reservieren(db, {
    status: "reserviert",
    quelle: "manuell",
    vorname, nachname, email, telefon: text(body.telefon, 40), personen, anreise, abreise,
    endreinigung_eur: preis.endreinigung,
    uebernachtung_eur: preis.uebernachtung,
    gesamtpreis_eur: preis.gesamt,
    saison_aufschluesselung: preis.saisonText,
    positionen: preis.positionen,
    anzahlung_eur: plan.jetzt,
    rest_eur: plan.rest,
    rest_faellig_am: plan.restFaelligAm,
    // Telefonbuchung: Zeitraum bleibt bis zur Anreise gehalten; überfällige Anzahlungen zeigt „Heute“.
    reserviert_bis: `${anreise}T00:00:00Z`,
    zahlungsart: "ueberweisung",
    notizen: text(body.notizen, 2000),
  });
  if (!id) return json(409, { fehler: "Der Zeitraum ist belegt (eigene Buchung, Airbnb/Booking.com, Sperrzeit oder kein freier Tag dazwischen)." });

  const anbieter = e.anbieter as Anbieter;
  const verkaeufer = String(e.verkaeufer ?? anbieter.inhaber);
  const b = (await ladeBuchung(db, id))!;
  const rechnung = plan.art === "anzahlung"
    ? await rechnungAnlegen(db, {
      buchungId: id, typ: "anzahlungsrechnung", datumISO: heute, gesamt: plan.jetzt,
      meta: { art: "anzahlung", anzahlung_prozent: plan.prozent, basisbetrag: preis.gesamt, bezahlt: false, methode: "ueberweisung", zahlbar_bis: zahlbarBis },
      bauen: (nummer) => anzahlungsrechnung({
        b, nummer, datumISO: heute, prozent: plan.prozent, betrag: plan.jetzt, restFaelligAm: plan.restFaelligAm,
        bezahlt: null, zahlbarBis, anbieter, verkaeufer,
      }),
    })
    : await rechnungAnlegen(db, {
      buchungId: id, typ: "abschlussrechnung", datumISO: heute, gesamt: plan.jetzt,
      meta: { art: "voll", basisbetrag: preis.gesamt, bezahlt: false, methode: "ueberweisung", zahlbar_bis: zahlbarBis },
      bauen: (nummer) => vollrechnung({ b, nummer, datumISO: heute, bezahlt: null, zahlbarBis, anbieter, verkaeufer }),
    });

  let mailOk = false;
  if (body.mail !== false) {
    const zahlungText = plan.art === "anzahlung"
      ? `Bitte überweisen Sie die Anzahlung bis zum ${datumDE(zahlbarBis)}. Den Restbetrag von **${eur(plan.rest)}** zahlen Sie ab dem ${datumDE(plan.restFaelligAm!)}; den Zahlungslink schicken wir Ihnen dann per E-Mail.`
      : `Bitte überweisen Sie den Betrag bis zum ${datumDE(zahlbarBis)}.`;
    mailOk = await gastMail({
      an: email, vorlage: vorlageFuer("rechnung_ueberweisung", e.mail_texte), anbieter, verkaeufer,
      werte: mailWerte(b, { betrag: eur(plan.jetzt), zahlung: zahlungText }),
      anhaenge: [{ dateiname: `${rechnung.nummer}_Mantinia_Hills.pdf`, pdf: rechnung.pdf }],
    });
    if (mailOk) await alsVersendetMarkieren(db, rechnung.id);
  }

  return json(200, { ok: true, id, rechnung: rechnung.nummer, art: plan.art, betrag: plan.jetzt, gesamt: preis.gesamt, zahlbar_bis: zahlbarBis, mail_versendet: mailOk });
}

async function zahlungErfassen(body: Record<string, unknown>): Promise<Response> {
  const db = serviceClient();
  const b = await ladeBuchung(db, String(body.buchung_id ?? ""));
  if (!b) return json(404, { fehler: "Buchung nicht gefunden." });
  const art = String(body.art ?? "");
  if (!["anzahlung", "voll", "rest"].includes(art)) return json(400, { fehler: "Unbekannte Zahlungsart." });

  let betrag: number;
  let vorhandeneRechnungId: string | null = null;
  if (art === "rest") {
    if (b.status !== "angezahlt") return json(400, { fehler: "Restzahlung lässt sich nur bei gebuchten Buchungen (Anzahlung da) erfassen." });
    betrag = Number(b.rest_eur ?? 0);
  } else {
    if (b.status !== "reserviert") return json(400, { fehler: "Die Anzahlung lässt sich nur bei reservierten Buchungen erfassen." });
    betrag = art === "voll" ? b.gesamtpreis_eur : Number(b.anzahlung_eur ?? 0);
    // Die beim Eintragen verschickte, noch offene Rechnung verknüpfen statt eine zweite auszustellen.
    const { data: docs } = await db.from("dokumente").select("id, typ, meta").eq("buchung_id", b.id)
      .in("typ", ["anzahlungsrechnung", "abschlussrechnung"]).order("created_at", { ascending: false });
    const offen = (docs ?? []).find((d) => (d.meta as Record<string, unknown>)?.bezahlt === false);
    vorhandeneRechnungId = offen?.id ?? null;
  }
  if (!(betrag > 0)) return json(400, { fehler: "Es ist kein offener Betrag hinterlegt." });

  const r = await zahlungVerbuchen(db, {
    buchungId: b.id, art: art as "anzahlung" | "voll" | "rest", betrag, methode: "ueberweisung",
    vorhandeneRechnungId, mailAnGast: body.mail !== false,
  });
  if (r.status === "klaerung") return json(409, { fehler: r.hinweis });
  return json(200, { ok: true, status: r.status, rechnung: r.rechnungNummer ?? null, betrag });
}

async function freigeben(body: Record<string, unknown>): Promise<Response> {
  const db = serviceClient();
  const b = await ladeBuchung(db, String(body.buchung_id ?? ""));
  if (!b) return json(404, { fehler: "Buchung nicht gefunden." });
  if (b.status !== "reserviert") return json(400, { fehler: "Nur laufende Reservierungen lassen sich freigeben." });
  const { count } = await db.from("dokumente").select("id", { count: "exact", head: true }).eq("buchung_id", b.id)
    .in("typ", ["anzahlungsrechnung", "abschlussrechnung"]);
  if ((count ?? 0) > 0) return json(400, { fehler: "Zu dieser Reservierung gibt es schon eine Rechnung. Bitte über „Stornieren“ absagen (Stornorechnung, ggf. 0 %)." });
  if (b.stripe_checkout_session_id && stripeEingerichtet()) await checkoutBeenden(b.stripe_checkout_session_id);
  await db.from("buchungen").update({ status: "abgelehnt", ablehnungsgrund: "freigegeben", reserviert_bis: null })
    .eq("id", b.id).eq("status", "reserviert");
  return json(200, { ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { fehler: "Nur POST." });
  const db = serviceClient();
  if (!(await istAdmin(db, req))) return json(401, { fehler: "Bitte neu anmelden." });
  try {
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    if (body.aktion === "vorschau") return await vorschau(body);
    if (body.aktion === "eintragen") return await eintragen(body);
    if (body.aktion === "zahlung_erfassen") return await zahlungErfassen(body);
    if (body.aktion === "freigeben") return await freigeben(body);
    return json(400, { fehler: "Unbekannte Aktion." });
  } catch (err) {
    console.error("buchung-eintragen Fehler:", fehlerText(err));
    return json(500, { fehler: `Technischer Fehler: ${fehlerText(err)}` });
  }
});

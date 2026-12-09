// stornieren — nur für angemeldete Nutzer der Verwaltung (Prüfung im Code).
//
// POST { buchung_id, aktion: "vorschau" | "ausfuehren", prozent?: number, mail?: boolean }
//   vorschau   → Gebühr nach Staffel, gezahlte Beträge, Erstattung, Restforderung
//   ausfuehren → Status storniert, Stornorechnung, Erstattung der Differenz über
//                Stripe (Überweisungen: Hinweis zum Zurücküberweisen), Mail an den Gast
// prozent überschreibt die Staffel (Kulanz, z. B. 0). Staffel aus einstellungen.storno_stufen.
//
// Sonderfall „Klärung“: Zahlung ist eingegangen, die Buchung wurde aber nie
// gültig (z. B. Zeitraum inzwischen belegt). Dann nur erstatten, ohne Stornorechnung.

import {
  type Anbieter, CORS, type Db, cent, eur, fehlerText, heuteAthen, istAdmin, json, ladeEinstellungen, runden2,
  serviceClient, tageZwischen,
} from "../_shared/basis.ts";
import { alsVersendetMarkieren, rechnungAnlegen } from "../_shared/dokumente.ts";
import { gastMail, vorlageFuer } from "../_shared/mail.ts";
import { stornorechnung } from "../_shared/pdf.ts";
import { type StornoStufe, stornoProzent } from "../_shared/preis.ts";
import { erstatten, stripeEingerichtet } from "../_shared/stripe.ts";
import { type BuchungZeile, ladeBuchung, mailWerte } from "../_shared/zahlung.ts";

interface ZahlungZeile {
  id: string;
  art: string;
  methode: "stripe" | "ueberweisung";
  betrag: number;
  erstattet_eur: number;
  stripe_payment_intent_id: string | null;
  dokument_id: string | null;
  eingegangen_am: string;
}

const STORNIERBAR = ["reserviert", "angezahlt", "bezahlt"];

async function berechnen(db: Db, b: BuchungZeile, prozentVorgabe: number | null) {
  const e = await ladeEinstellungen(db, ["storno_stufen"]);
  const { data: zRoh } = await db.from("zahlungen").select("*").eq("buchung_id", b.id).order("eingegangen_am", { ascending: false });
  const zahlungen = (zRoh ?? []).map((z) => ({ ...z, betrag: Number(z.betrag), erstattet_eur: Number(z.erstattet_eur) })) as ZahlungZeile[];
  const { data: docs } = await db.from("dokumente").select("id, nummer, typ").eq("buchung_id", b.id)
    .in("typ", ["anzahlungsrechnung", "abschlussrechnung", "stornorechnung"]);
  const rechnungen = (docs ?? []).filter((d) => d.typ !== "stornorechnung");
  const schonStorniert = (docs ?? []).some((d) => d.typ === "stornorechnung");

  // Wiederaufnahme: Status steht schon auf storniert, die Stornorechnung fehlt aber (Abbruch beim ersten Versuch).
  const wiederaufnahme = b.status === "storniert" && !schonStorniert && rechnungen.length > 0;
  const nurErstatten = !wiederaufnahme && (!STORNIERBAR.includes(b.status) || (b.status === "reserviert" && !rechnungen.length));
  const tage = tageZwischen(heuteAthen(), b.anreise);
  const staffel = stornoProzent(tage, (e.storno_stufen ?? []) as StornoStufe[]);
  const prozent = nurErstatten ? 0 : (prozentVorgabe ?? staffel);
  const gebuehr = nurErstatten ? 0 : runden2(b.gesamtpreis_eur * prozent / 100);
  const gezahlt = runden2(zahlungen.reduce((s, z) => s + z.betrag - z.erstattet_eur, 0));
  const erstattung = runden2(Math.max(0, gezahlt - gebuehr));
  const restforderung = runden2(Math.max(0, gebuehr - gezahlt));

  // Erstattung auf die Zahlungen verteilen (jüngste zuerst).
  let offen = erstattung;
  const plan = zahlungen.map((z) => {
    const moeglich = runden2(z.betrag - z.erstattet_eur);
    const anteil = runden2(Math.min(moeglich, offen));
    offen = runden2(offen - anteil);
    return { zahlung: z, betrag: anteil };
  }).filter((p) => p.betrag > 0);

  return {
    tage, staffel, prozent, gebuehr, gezahlt, erstattung, restforderung, plan, zahlungen, nurErstatten, schonStorniert, wiederaufnahme,
    rechnungsnummern: rechnungen.map((d) => d.nummer as string),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { fehler: "Nur POST." });
  const db = serviceClient();
  if (!(await istAdmin(db, req))) return json(401, { fehler: "Bitte neu anmelden." });

  try {
    const body = await req.json().catch(() => ({}));
    const id = String(body.buchung_id ?? "");
    const aktion = body.aktion === "ausfuehren" ? "ausfuehren" : "vorschau";
    const vorgabe = body.prozent === undefined || body.prozent === null || body.prozent === "" ? null : Number(body.prozent);
    if (vorgabe !== null && (!Number.isFinite(vorgabe) || vorgabe < 0 || vorgabe > 100)) {
      return json(400, { fehler: "Der Prozentsatz muss zwischen 0 und 100 liegen." });
    }

    const b = await ladeBuchung(db, id);
    if (!b) return json(404, { fehler: "Buchung nicht gefunden." });
    const r = await berechnen(db, b, vorgabe);
    if (r.nurErstatten && r.gezahlt <= 0) {
      return json(400, { fehler: b.status === "storniert" ? "Diese Buchung ist bereits storniert und vollständig verrechnet." : "Für diese Buchung gibt es nichts zu stornieren oder zu erstatten." });
    }
    if (!r.nurErstatten && r.schonStorniert) return json(400, { fehler: "Zu dieser Buchung gibt es bereits eine Stornorechnung." });

    const vorschau = {
      modus: r.nurErstatten ? "nur_erstatten" : "storno",
      tage_vor_anreise: r.tage,
      prozent_staffel: r.staffel,
      prozent: r.prozent,
      gebuehr: r.gebuehr,
      gezahlt: r.gezahlt,
      erstattung: r.erstattung,
      restforderung: r.restforderung,
      erstattung_stripe: runden2(r.plan.filter((p) => p.zahlung.methode === "stripe").reduce((s, p) => s + p.betrag, 0)),
      erstattung_ueberweisung: runden2(r.plan.filter((p) => p.zahlung.methode === "ueberweisung").reduce((s, p) => s + p.betrag, 0)),
      stripe_bereit: stripeEingerichtet(),
    };
    if (aktion === "vorschau") return json(200, vorschau);

    if (vorschau.erstattung_stripe > 0 && !stripeEingerichtet()) {
      return json(503, { fehler: "Stripe ist nicht eingerichtet, die Erstattung ist so nicht möglich." });
    }

    // 1) Status (nur einmal möglich)
    if (!r.nurErstatten && !r.wiederaufnahme) {
      const { data: gesetzt } = await db.from("buchungen")
        .update({ status: "storniert", storniert_am: new Date().toISOString(), reserviert_bis: null })
        .eq("id", b.id).eq("status", b.status).select("id");
      if (!gesetzt?.length) return json(409, { fehler: "Die Buchung wurde gerade geändert. Bitte Seite neu laden." });
    }

    const e = await ladeEinstellungen(db, ["anbieter", "verkaeufer", "mail_texte"]);
    const anbieter = e.anbieter as Anbieter;
    const verkaeufer = String(e.verkaeufer ?? anbieter.inhaber);
    const heute = heuteAthen();

    // 2) Stornorechnung
    let rechnung = null;
    if (!r.nurErstatten) {
      rechnung = await rechnungAnlegen(db, {
        buchungId: b.id, typ: "stornorechnung", datumISO: heute, gesamt: r.gebuehr,
        meta: {
          storno_prozent: r.prozent, prozent_staffel: r.staffel, tage_vor_anreise: r.tage, basisbetrag: b.gesamtpreis_eur,
          gezahlt: r.gezahlt, erstattung: r.erstattung, restforderung: r.restforderung,
        },
        bauen: (nummer) => stornorechnung({
          b, nummer, datumISO: heute, prozent: r.prozent, tageVorAnreise: r.tage, gebuehr: r.gebuehr, gezahlt: r.gezahlt,
          erstattung: r.erstattung, restforderung: r.restforderung, rechnungsnummern: r.rechnungsnummern, anbieter, verkaeufer,
        }),
      });
    }

    // 3) Erstattungen
    const probleme: string[] = [];
    let erstattetStripe = 0;
    for (const p of r.plan) {
      if (p.zahlung.methode !== "stripe" || !p.zahlung.stripe_payment_intent_id) {
        probleme.push(`${eur(p.betrag)} bitte per Überweisung zurückzahlen (Zahlung vom ${p.zahlung.eingegangen_am.slice(0, 10)}).`);
        continue;
      }
      try {
        await erstatten(p.zahlung.stripe_payment_intent_id, cent(p.betrag), `storno-${p.zahlung.id}-${cent(p.zahlung.erstattet_eur + p.betrag)}`, {
          buchung_id: b.id, grund: r.nurErstatten ? "klaerung" : "storno",
        });
        await db.from("zahlungen").update({ erstattet_eur: runden2(p.zahlung.erstattet_eur + p.betrag) }).eq("id", p.zahlung.id);
        erstattetStripe = runden2(erstattetStripe + p.betrag);
      } catch (err) {
        console.error("Erstattung fehlgeschlagen:", fehlerText(err));
        probleme.push(`Stripe-Erstattung über ${eur(p.betrag)} fehlgeschlagen (${fehlerText(err)}). Bitte im Stripe-Dashboard erstatten.`);
      }
    }
    const { data: alle } = await db.from("zahlungen").select("erstattet_eur").eq("buchung_id", b.id);
    const summe = runden2((alle ?? []).reduce((s, x) => s + Number(x.erstattet_eur), 0));
    await db.from("buchungen").update({
      erstattet_eur: summe,
      klaerung: probleme.length ? probleme.join(" ") : null,
    }).eq("id", b.id);

    // 4) Mail an den Gast
    let mailOk = false;
    if (body.mail !== false && !r.nurErstatten && rechnung) {
      const erstattungText = r.restforderung > 0
        ? `Nach Verrechnung Ihrer Zahlungen ist noch ein Betrag von **${eur(r.restforderung)}** offen. Bitte überweisen Sie ihn wie in der Stornorechnung angegeben.`
        : r.erstattung > 0
        ? `Den Betrag von **${eur(r.erstattung)}** erstatten wir Ihnen auf dem Zahlungsweg, den Sie bei der Buchung genutzt haben. Je nach Bank dauert die Gutschrift einige Tage.`
        : "Es ergibt sich keine Erstattung.";
      mailOk = await gastMail({
        an: b.email, vorlage: vorlageFuer("stornobestaetigung", e.mail_texte), anbieter, verkaeufer,
        werte: mailWerte(b, { prozent: String(r.prozent), gebuehr: eur(r.gebuehr), erstattung: erstattungText }),
        anhaenge: [{ dateiname: `${rechnung.nummer}_Storno_Mantinia_Hills.pdf`, pdf: rechnung.pdf }],
      });
      if (mailOk) await alsVersendetMarkieren(db, rechnung.id);
    }

    return json(200, {
      ok: true,
      ...vorschau,
      rechnung: rechnung?.nummer ?? null,
      erstattet_stripe: erstattetStripe,
      mail_versendet: mailOk,
      probleme,
    });
  } catch (err) {
    console.error("stornieren Fehler:", fehlerText(err));
    return json(500, { fehler: `Technischer Fehler: ${fehlerText(err)}` });
  }
});

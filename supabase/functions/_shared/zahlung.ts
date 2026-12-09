// Zahlungseingang verbuchen — die EINE Stelle für Stripe und Überweisung:
// Zahlung festhalten (jede Checkout-Sitzung nur einmal), Status setzen,
// Rechnung erzeugen, Gast und Betreiber informieren.

import {
  type Anbieter, type Db, datumDE, eur, fehlerText, heuteAthen, icalSyncAnstossen, imHintergrund,
  ladeEinstellungen, runden2,
} from "./basis.ts";
import { alsVersendetMarkieren, type AngelegteRechnung, rechnungAnlegen } from "./dokumente.ts";
import { betreiberMail, gastMail, vorlageFuer } from "./mail.ts";
import { anzahlungsrechnung, type BuchungFuerDokument, type Bezahlt, restrechnung, vollrechnung } from "./pdf.ts";
import type { Position } from "./preis.ts";
import type { ZahlArt } from "./stripe.ts";
import { zeitraumFrei } from "./verfuegbarkeit.ts";

export interface BuchungZeile extends BuchungFuerDokument {
  id: string;
  status: string;
  quelle: string;
  telefon: string | null;
  anzahlung_eur: number | null;
  rest_eur: number | null;
  rest_faellig_am: string | null;
  reserviert_bis: string | null;
  zahlung_token: string | null;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  erstattet_eur: number;
  klaerung: string | null;
}

export const BUCHUNG_SPALTEN =
  "id, status, quelle, vorname, nachname, email, telefon, anreise, abreise, personen, gesamtpreis_eur, positionen, " +
  "anzahlung_eur, rest_eur, rest_faellig_am, reserviert_bis, zahlung_token, stripe_checkout_session_id, " +
  "stripe_payment_intent_id, erstattet_eur, klaerung";

export async function ladeBuchung(db: Db, id: string): Promise<BuchungZeile | null> {
  const { data, error } = await db.from("buchungen").select(BUCHUNG_SPALTEN).eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const b = data as unknown as BuchungZeile;
  b.gesamtpreis_eur = Number(b.gesamtpreis_eur);
  b.erstattet_eur = Number(b.erstattet_eur ?? 0);
  b.positionen = (b.positionen ?? null) as Position[] | null;
  return b;
}

/** Werte für die Platzhalter in Mails. */
export function mailWerte(b: BuchungFuerDokument, extra: Record<string, string> = {}): Record<string, string> {
  const n = Math.round((Date.parse(b.abreise) - Date.parse(b.anreise)) / 86_400_000);
  return {
    vorname: b.vorname,
    nachname: b.nachname,
    anreise: datumDE(b.anreise),
    abreise: datumDE(b.abreise),
    naechte: `${n} ${n === 1 ? "Nacht" : "Nächte"}`,
    personen: `${b.personen} ${b.personen === 1 ? "Person" : "Personen"}`,
    gesamt: eur(Number(b.gesamtpreis_eur)),
    ...extra,
  };
}

export interface ZahlungEingang {
  buchungId: string;
  art: ZahlArt;
  betrag: number;
  methode: "stripe" | "ueberweisung";
  sessionId?: string | null;
  paymentIntent?: string | null;
  /** Bei Überweisung auf eine schon verschickte offene Rechnung: diese verknüpfen statt neu ausstellen. */
  vorhandeneRechnungId?: string | null;
  /** Gast-Mail senden (Standard: ja). */
  mailAnGast?: boolean;
}

export type VerbuchtStatus = "verbucht" | "doppelt" | "in_arbeit" | "klaerung";

export interface Verbucht {
  status: VerbuchtStatus;
  hinweis?: string;
  rechnungNummer?: string;
}

const ZIEL: Record<ZahlArt, { status: string; von: string[] }> = {
  anzahlung: { status: "angezahlt", von: ["reserviert", "abgelehnt"] },
  voll: { status: "bezahlt", von: ["reserviert", "abgelehnt"] },
  rest: { status: "bezahlt", von: ["angezahlt"] },
};

export async function zahlungVerbuchen(db: Db, z: ZahlungEingang): Promise<Verbucht> {
  const b = await ladeBuchung(db, z.buchungId);
  if (!b) throw new Error(`Buchung ${z.buchungId} nicht gefunden`);
  const betrag = runden2(z.betrag);

  // 1) Zahlung festhalten. Bei Stripe ist die Checkout-Sitzung eindeutig →
  //    ein doppelt zugestelltes Ereignis landet hier bei der vorhandenen Zeile.
  let zahlungId: string;
  if (z.sessionId) {
    await db.from("zahlungen").upsert({
      buchung_id: b.id, art: z.art, methode: z.methode, betrag,
      stripe_checkout_session_id: z.sessionId, stripe_payment_intent_id: z.paymentIntent ?? null,
    }, { onConflict: "stripe_checkout_session_id", ignoreDuplicates: true });
    const { data: zr, error } = await db.from("zahlungen").select("id, dokument_id")
      .eq("stripe_checkout_session_id", z.sessionId).single();
    if (error || !zr) throw new Error(`Zahlung nicht gespeichert: ${error?.message}`);
    if (zr.dokument_id) return { status: "doppelt" };
    zahlungId = zr.id;
  } else {
    const { data: zr, error } = await db.from("zahlungen").insert({
      buchung_id: b.id, art: z.art, methode: z.methode, betrag,
    }).select("id").single();
    if (error || !zr) throw new Error(`Zahlung nicht gespeichert: ${error?.message}`);
    zahlungId = zr.id;
  }

  // 2) Sperre, damit zwei gleichzeitige Zustellungen nicht zwei Rechnungen erzeugen.
  const fuenfMinutenAlt = new Date(Date.now() - 5 * 60_000).toISOString();
  const { data: lease } = await db.from("zahlungen")
    .update({ rechnung_lease_am: new Date().toISOString() })
    .eq("id", zahlungId).is("dokument_id", null)
    .or(`rechnung_lease_am.is.null,rechnung_lease_am.lt.${fuenfMinutenAlt}`)
    .select("id");
  if (!lease?.length) return { status: "in_arbeit" };

  const e = await ladeEinstellungen(db, ["anbieter", "verkaeufer", "mail_texte", "anzahlung_prozent_default", "benachrichtigung_email"]);
  const anbieter = e.anbieter as Anbieter;
  const verkaeufer = String(e.verkaeufer ?? anbieter.inhaber);
  const benachrichtigung = String(e.benachrichtigung_email ?? "");
  const gast = `${b.vorname} ${b.nachname}`;
  const zeitraum = `${datumDE(b.anreise)}–${datumDE(b.abreise)}`;

  // 3) Status setzen — nur aus einem passenden Ausgangsstatus.
  const ziel = ZIEL[z.art];
  let klaerung: string | null = null;
  // Fortsetzung nach einem Abbruch (Status schon gesetzt, Rechnung fehlte noch):
  // nur, wenn es für diese Art noch keine andere Zahlung mit Rechnung gibt.
  let fortsetzung = false;
  if (b.status === ziel.status) {
    const { count } = await db.from("zahlungen").select("id", { count: "exact", head: true })
      .eq("buchung_id", b.id).eq("art", z.art).neq("id", zahlungId).not("dokument_id", "is", null);
    fortsetzung = (count ?? 0) === 0;
  }
  if (fortsetzung) {
    // Status passt bereits — weiter mit der Rechnung.
  } else if (!ziel.von.includes(b.status)) {
    klaerung = `Zahlung ${eur(betrag)} (${z.art}) eingegangen, aber die Buchung stand auf „${b.status}“.`;
  } else if (b.status === "abgelehnt" && !(await zeitraumFrei(db, b.anreise, b.abreise, b.id))) {
    klaerung = `Zahlung ${eur(betrag)} eingegangen, aber der Zeitraum ist inzwischen belegt.`;
  }

  const jetzt = new Date().toISOString();
  if (!klaerung && !fortsetzung) {
    const felder: Record<string, unknown> = {
      status: ziel.status,
      reserviert_bis: null,
      zahlungsart: z.methode,
      ablehnungsgrund: null,
    };
    if (z.art === "rest") {
      felder.restzahlung_eingegangen_am = jetzt;
    } else {
      felder.anzahlung_eingegangen_am = jetzt;
      if (z.paymentIntent) felder.stripe_payment_intent_id = z.paymentIntent;
      if (z.art === "voll") felder.restzahlung_eingegangen_am = jetzt;
    }
    const { data: gesetzt } = await db.from("buchungen").update(felder)
      .eq("id", b.id).eq("status", b.status).select("id");
    if (!gesetzt?.length) klaerung = `Zahlung ${eur(betrag)} eingegangen, Status der Buchung hat sich gleichzeitig geändert.`;
  }

  if (klaerung) {
    await db.from("buchungen").update({ klaerung }).eq("id", b.id);
    imHintergrund(betreiberMail(benachrichtigung, `BITTE PRÜFEN: Zahlung zu Buchung ${gast} (${zeitraum})`,
      `${klaerung}\n\nGast: ${gast} (${b.email})\nZeitraum: ${zeitraum}\nBetrag: ${eur(betrag)}\n` +
      `Zahlungsweg: ${z.methode === "stripe" ? `Stripe (${z.paymentIntent ?? z.sessionId ?? "–"})` : "Überweisung"}\n\n` +
      `Bitte in der Verwaltung prüfen und den Betrag ggf. erstatten (Buchung öffnen → Stornieren/Erstatten).`));
    return { status: "klaerung", hinweis: klaerung };
  }

  // 4) Rechnung
  const heute = heuteAthen();
  const bezahlt: Bezahlt = { datumISO: heute, methode: z.methode, referenz: z.paymentIntent ?? null };
  let rechnung: AngelegteRechnung | null = null;
  let rechnungId = z.vorhandeneRechnungId ?? null;
  if (!rechnungId) {
    if (z.art === "anzahlung") {
      const prozent = b.gesamtpreis_eur > 0 ? Math.round((betrag / b.gesamtpreis_eur) * 100) : Number(e.anzahlung_prozent_default);
      rechnung = await rechnungAnlegen(db, {
        buchungId: b.id, typ: "anzahlungsrechnung", datumISO: heute, gesamt: betrag,
        meta: { art: "anzahlung", anzahlung_prozent: prozent, basisbetrag: b.gesamtpreis_eur, bezahlt: true, methode: z.methode, zahlung_id: zahlungId, stripe_payment_intent: z.paymentIntent ?? null },
        bauen: (nummer) => anzahlungsrechnung({ b, nummer, datumISO: heute, prozent, betrag, restFaelligAm: b.rest_faellig_am, bezahlt, anbieter, verkaeufer }),
      });
    } else if (z.art === "voll") {
      rechnung = await rechnungAnlegen(db, {
        buchungId: b.id, typ: "abschlussrechnung", datumISO: heute, gesamt: betrag,
        meta: { art: "voll", basisbetrag: b.gesamtpreis_eur, bezahlt: true, methode: z.methode, zahlung_id: zahlungId, stripe_payment_intent: z.paymentIntent ?? null },
        bauen: (nummer) => vollrechnung({ b, nummer, datumISO: heute, bezahlt, anbieter, verkaeufer }),
      });
    } else {
      const { data: frueher } = await db.from("zahlungen").select("betrag, dokument_id, art")
        .eq("buchung_id", b.id).neq("id", zahlungId).in("art", ["anzahlung"]);
      const anzahlung = runden2((frueher ?? []).reduce((s, x) => s + Number(x.betrag), 0));
      let anzahlungNummer: string | null = null;
      const docId = (frueher ?? []).find((x) => x.dokument_id)?.dokument_id;
      if (docId) {
        const { data: d } = await db.from("dokumente").select("nummer").eq("id", docId).maybeSingle();
        anzahlungNummer = d?.nummer ?? null;
      }
      rechnung = await rechnungAnlegen(db, {
        buchungId: b.id, typ: "abschlussrechnung", datumISO: heute, gesamt: betrag,
        meta: { art: "rest", basisbetrag: b.gesamtpreis_eur, anzahlung, bezahlt: true, methode: z.methode, zahlung_id: zahlungId, stripe_payment_intent: z.paymentIntent ?? null },
        bauen: (nummer) => restrechnung({ b, nummer, datumISO: heute, anzahlung, anzahlungNummer, betrag, bezahlt, anbieter, verkaeufer }),
      });
    }
    rechnungId = rechnung.id;
  }
  await db.from("zahlungen").update({ dokument_id: rechnungId, rechnung_lease_am: null }).eq("id", zahlungId);

  // 5) Mails und Kalender im Hintergrund (Stripe wartet nicht darauf).
  const mailTexte = e.mail_texte;
  const aufgaben: Promise<unknown>[] = [];
  if (z.mailAnGast !== false) {
    const anhaenge = rechnung ? [{ dateiname: `${rechnung.nummer}_Mantinia_Hills.pdf`, pdf: rechnung.pdf }] : [];
    const imAnhang = rechnung ? " Die Rechnung finden Sie im Anhang." : "";
    let zahlungText = "";
    if (z.art === "anzahlung") {
      const rest = runden2(b.gesamtpreis_eur - betrag);
      const faellig = b.rest_faellig_am
        ? ` Den Restbetrag von **${eur(rest)}** zahlen Sie ab dem ${datumDE(b.rest_faellig_am)}; den Zahlungslink schicken wir Ihnen dann per E-Mail.`
        : ` Der Restbetrag von **${eur(rest)}** wird vor Anreise fällig.`;
      zahlungText = `Ihre Anzahlung über **${eur(betrag)}** ist bei uns eingegangen.${faellig}${imAnhang}`;
    } else if (z.art === "voll") {
      zahlungText = `Den vollen Betrag von **${eur(betrag)}** haben wir erhalten, es ist nichts weiter zu zahlen.${imAnhang}`;
    }
    const vorlage = vorlageFuer(z.art === "rest" ? "rest_erhalten" : "buchungsbestaetigung", mailTexte);
    aufgaben.push(gastMail({
      an: b.email, vorlage, anbieter, verkaeufer, anhaenge,
      werte: mailWerte(b, { zahlung: zahlungText, betrag: eur(betrag) }),
    }).then(async (ok) => {
      if (ok && rechnung) await alsVersendetMarkieren(db, rechnung.id);
    }));
  }
  if (z.methode === "stripe") {
    const titel = z.art === "rest" ? "Restzahlung eingegangen" : "Neue Buchung bezahlt";
    aufgaben.push(betreiberMail(benachrichtigung, `${titel}: ${gast}, ${zeitraum} (${eur(betrag)})`,
      `${titel}.\n\nGast: ${gast} (${b.email}${b.telefon ? ", " + b.telefon : ""})\nZeitraum: ${zeitraum}, ${b.personen} Personen\n` +
      `Gesamtpreis: ${eur(b.gesamtpreis_eur)}\nGezahlt: ${eur(betrag)} (${z.art})\n` +
      `${rechnung ? `Rechnung: ${rechnung.nummer}\n` : ""}\nDer Gast hat Bestätigung und Rechnung automatisch erhalten. Es ist nichts weiter zu tun.`));
  }
  if (z.art !== "rest") aufgaben.push(icalSyncAnstossen());
  imHintergrund(Promise.allSettled(aufgaben).then((r) => {
    for (const x of r) if (x.status === "rejected") console.error("Nacharbeit fehlgeschlagen:", fehlerText(x.reason));
  }));

  return { status: "verbucht", rechnungNummer: rechnung?.nummer };
}

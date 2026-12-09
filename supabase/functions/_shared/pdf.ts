// PDF-Dokumente der Buchungsstrecke — die EINE Fassung (statt vier Kopien).
// Nur Deutsch. Verkäufer auf allen Dokumenten: Einstellung „verkaeufer“
// (Thomas und Christian Mayer). Layout wie die bisherigen Rechnungen.
//
// Dokumente: Anzahlungsrechnung, Rechnung (Vollzahlung), Abschlussrechnung
// (Rest), Stornorechnung.

import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";
import QRCode from "npm:qrcode@1.5.4";
import type { Anbieter } from "./basis.ts";
import type { Position } from "./preis.ts";

const BRAND = rgb(0x68 / 255, 0x13 / 255, 0x18 / 255);
const GRAU = rgb(0.42, 0.42, 0.42);
const SCHWARZ = rgb(0.17, 0.17, 0.16);
const LINIE = rgb(0.85, 0.83, 0.8);
const A4 = { breite: 595.28, hoehe: 841.89 };
const RAND = 50;

const zahl = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function eurPdf(n: number): string {
  return zahl.format(n) + " €";
}
function datum(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}
function naechteText(n: number): string {
  return `${n} ${n === 1 ? "Nacht" : "Nächte"}`;
}
function personenText(n: number): string {
  return `${n} ${n === 1 ? "Person" : "Personen"}`;
}

export interface SummenZeile { label: string; betrag: number; fett?: boolean }
export interface Girocode { iban: string; bic: string; empfaenger: string; betrag: number; verwendungszweck: string }

export interface DokumentInhalt {
  titel: string;
  nummer: string;
  datumISO: string;
  empfaenger: { name: string; email: string };
  intro: string[];
  positionen: Position[];
  summen: SummenZeile[];
  hinweise: string[];
  girocode?: Girocode;
  anbieter: Anbieter;
  verkaeufer: string;
}

function epcPayload(g: Girocode): string {
  return [
    "BCD", "002", "1", "SCT",
    g.bic.replace(/\s+/g, ""),
    g.empfaenger.slice(0, 70),
    g.iban.replace(/\s+/g, ""),
    "EUR" + g.betrag.toFixed(2),
    "", "",
    g.verwendungszweck.slice(0, 140),
  ].join("\n");
}

function zeilenUmbruch(text: string, font: PDFFont, groesse: number, maxBreite: number): string[] {
  const zeilen: string[] = [];
  let aktuelle = "";
  for (const wort of text.split(" ")) {
    const test = aktuelle ? aktuelle + " " + wort : wort;
    if (font.widthOfTextAtSize(test, groesse) <= maxBreite) aktuelle = test;
    else {
      if (aktuelle) zeilen.push(aktuelle);
      aktuelle = wort;
    }
  }
  if (aktuelle) zeilen.push(aktuelle);
  return zeilen;
}

function rechtsbuendig(page: PDFPage, text: string, x: number, y: number, font: PDFFont, groesse: number, farbe = SCHWARZ) {
  page.drawText(text, { x: x - font.widthOfTextAtSize(text, groesse), y, size: groesse, font, color: farbe });
}

export async function erzeugePdf(inhalt: DokumentInhalt): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(inhalt.titel);
  doc.setAuthor(inhalt.verkaeufer);
  const page = doc.addPage([A4.breite, A4.hoehe]);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const fett = await doc.embedFont(StandardFonts.HelveticaBold);
  const rechts = A4.breite - RAND;
  const a = inhalt.anbieter;

  let y = A4.hoehe - 60;
  page.drawText(a.name, { x: RAND, y, size: 18, font: fett, color: BRAND });
  y -= 16;
  page.drawText(`${inhalt.verkaeufer} · ${a.strasse}, ${a.ort}, ${a.land}`, { x: RAND, y, size: 8.5, font: normal, color: GRAU });
  y -= 11;
  page.drawText(`${a.telefon} · ${a.email} · ${a.web}`, { x: RAND, y, size: 8.5, font: normal, color: GRAU });
  y -= 14;
  page.drawLine({ start: { x: RAND, y }, end: { x: rechts, y }, thickness: 1.2, color: BRAND });

  y -= 36;
  page.drawText(inhalt.empfaenger.name, { x: RAND, y, size: 11, font: fett, color: SCHWARZ });
  rechtsbuendig(page, inhalt.nummer, rechts, y, fett, 11);
  y -= 14;
  page.drawText(inhalt.empfaenger.email, { x: RAND, y, size: 10, font: normal, color: GRAU });
  rechtsbuendig(page, `Datum: ${datum(inhalt.datumISO)}`, rechts, y, normal, 10, GRAU);

  y -= 44;
  page.drawText(inhalt.titel, { x: RAND, y, size: 15, font: fett, color: SCHWARZ });
  y -= 20;
  for (const zeile of inhalt.intro) {
    for (const teil of zeilenUmbruch(zeile, normal, 10, rechts - RAND)) {
      page.drawText(teil, { x: RAND, y, size: 10, font: normal, color: SCHWARZ });
      y -= 14;
    }
  }

  y -= 12;
  const spalteMenge = 355, spalteEinzel = 455, spalteBetrag = rechts;
  page.drawText("Bezeichnung", { x: RAND, y, size: 9, font: fett, color: GRAU });
  rechtsbuendig(page, "Menge", spalteMenge, y, fett, 9, GRAU);
  rechtsbuendig(page, "Einzelpreis", spalteEinzel, y, fett, 9, GRAU);
  rechtsbuendig(page, "Betrag", spalteBetrag, y, fett, 9, GRAU);
  y -= 6;
  page.drawLine({ start: { x: RAND, y }, end: { x: rechts, y }, thickness: 0.7, color: LINIE });
  y -= 15;

  for (const pos of inhalt.positionen) {
    const zeilen = zeilenUmbruch(pos.bezeichnung, normal, 10, spalteMenge - RAND - 60);
    page.drawText(zeilen[0] ?? "", { x: RAND, y, size: 10, font: normal, color: SCHWARZ });
    rechtsbuendig(page, String(pos.menge), spalteMenge, y, normal, 10);
    rechtsbuendig(page, eurPdf(pos.einzelpreis), spalteEinzel, y, normal, 10);
    rechtsbuendig(page, eurPdf(pos.betrag), spalteBetrag, y, normal, 10);
    y -= 14;
    for (const folge of zeilen.slice(1)) {
      page.drawText(folge, { x: RAND, y, size: 10, font: normal, color: SCHWARZ });
      y -= 14;
    }
    y -= 2;
  }

  y -= 4;
  page.drawLine({ start: { x: RAND, y }, end: { x: rechts, y }, thickness: 0.7, color: LINIE });
  y -= 18;

  for (const zeile of inhalt.summen) {
    const font = zeile.fett ? fett : normal;
    const groesse = zeile.fett ? 12 : 10;
    rechtsbuendig(page, zeile.label, spalteEinzel, y, font, groesse, zeile.fett ? SCHWARZ : GRAU);
    rechtsbuendig(page, eurPdf(zeile.betrag), spalteBetrag, y, font, groesse, zeile.fett ? BRAND : SCHWARZ);
    y -= zeile.fett ? 20 : 16;
  }

  y -= 14;
  for (const hinweis of inhalt.hinweise) {
    for (const teil of zeilenUmbruch(hinweis, normal, 9.5, rechts - RAND)) {
      page.drawText(teil, { x: RAND, y, size: 9.5, font: normal, color: SCHWARZ });
      y -= 13;
    }
    y -= 3;
  }

  const QR = 84;
  if (inhalt.girocode && y - QR > 130) {
    y -= 10;
    const qr = QRCode.create(epcPayload(inhalt.girocode), { errorCorrectionLevel: "M" });
    const n = qr.modules.size;
    const px = QR / n;
    for (let z = 0; z < n; z++) {
      for (let s = 0; s < n; s++) {
        if (!qr.modules.data[z * n + s]) continue;
        page.drawRectangle({ x: RAND + s * px, y: y - (z + 1) * px, width: px + 0.15, height: px + 0.15, color: rgb(0, 0, 0) });
      }
    }
    let ty = y - 14;
    const tx = RAND + QR + 16;
    page.drawText("Bequem zahlen per Banking-App", { x: tx, y: ty, size: 10, font: fett, color: SCHWARZ });
    ty -= 14;
    const giroText = "Giro-Code mit Ihrer Banking-App scannen — Empfänger, IBAN, Betrag und Verwendungszweck werden automatisch übernommen.";
    for (const teil of zeilenUmbruch(giroText, normal, 9, rechts - tx)) {
      page.drawText(teil, { x: tx, y: ty, size: 9, font: normal, color: GRAU });
      ty -= 12;
    }
    y -= QR;
  }

  let fy = 92;
  page.drawLine({ start: { x: RAND, y: fy }, end: { x: rechts, y: fy }, thickness: 0.7, color: LINIE });
  fy -= 14;
  page.drawText(`${a.name} · ${inhalt.verkaeufer} · ${a.strasse}, ${a.ort}, ${a.land}`, { x: RAND, y: fy, size: 8, font: normal, color: GRAU });
  fy -= 11;
  if (a.iban) {
    const bank = `Bankverbindung: ${a.bank ? a.bank + " · " : ""}IBAN ${a.iban}${a.bic ? " · BIC " + a.bic : ""}`;
    page.drawText(bank, { x: RAND, y: fy, size: 8, font: normal, color: GRAU });
  }

  return await doc.save();
}

// ---------------------------------------------------------------------------
// Inhalte
// ---------------------------------------------------------------------------

export interface BuchungFuerDokument {
  vorname: string;
  nachname: string;
  email: string;
  anreise: string;
  abreise: string;
  personen: number;
  gesamtpreis_eur: number;
  positionen: Position[] | null;
}

/** Zahlung, über die eine Rechnung ausgestellt wird. bezahlt=null → offene Rechnung (Überweisung). */
export interface Bezahlt {
  datumISO: string;
  methode: "stripe" | "ueberweisung";
  referenz?: string | null;
}

function zeitraumZeile(b: BuchungFuerDokument): string {
  const n = Math.round((Date.parse(b.abreise) - Date.parse(b.anreise)) / 86_400_000);
  return `Zeitraum: ${datum(b.anreise)} – ${datum(b.abreise)} (${naechteText(n)}) · ${personenText(b.personen)}`;
}

function bezahltZeile(z: Bezahlt): string {
  return z.methode === "stripe" ? `Bezahlt online am ${datum(z.datumISO)}` : `Bezahlt per Überweisung am ${datum(z.datumISO)}`;
}

function bezahltHinweis(z: Bezahlt): string {
  const ref = z.referenz ? ` (Referenz ${z.referenz})` : "";
  return `Zahlung erhalten${ref}. Es ist nichts weiter zu tun.`;
}

function girocodeFuer(a: Anbieter, betrag: number, nummer: string): Girocode | undefined {
  if (!a.iban || betrag <= 0) return undefined;
  return { iban: a.iban, bic: a.bic, empfaenger: a.inhaber || a.name, betrag, verwendungszweck: nummer };
}

function ueberweisenHinweis(a: Anbieter, nummer: string, bis?: string): string {
  const frist = bis ? ` bis spätestens ${datum(bis)}` : "";
  return a.iban
    ? `Bitte überweisen Sie den Betrag${frist} auf das unten angegebene Konto (IBAN ${a.iban}) unter Angabe der Rechnungsnummer ${nummer}.`
    : `Bitte überweisen Sie den Betrag${frist} unter Angabe der Rechnungsnummer ${nummer}.`;
}

function positionenOderSumme(b: BuchungFuerDokument): Position[] {
  if (b.positionen && b.positionen.length) return b.positionen;
  return [{ bezeichnung: "Aufenthalt Ferienhaus Mantinia Hills", menge: 1, einzelpreis: b.gesamtpreis_eur, betrag: b.gesamtpreis_eur }];
}

/** Anzahlungsrechnung: bezahlt (Stripe/Überweisung) oder offen mit Giro-Code. */
export function anzahlungsrechnung(o: {
  b: BuchungFuerDokument; nummer: string; datumISO: string; prozent: number; betrag: number;
  restFaelligAm: string | null; bezahlt: Bezahlt | null; zahlbarBis?: string;
  anbieter: Anbieter; verkaeufer: string;
}): DokumentInhalt {
  const rest = Math.round((o.b.gesamtpreis_eur - o.betrag) * 100) / 100;
  const restText = o.restFaelligAm
    ? `Der Restbetrag von ${eurPdf(rest)} wird am ${datum(o.restFaelligAm)} fällig. Den Zahlungslink schicken wir Ihnen dann per E-Mail.`
    : `Der Restbetrag von ${eurPdf(rest)} wird vor Anreise fällig.`;
  return {
    titel: `Anzahlungsrechnung ${o.nummer}`,
    nummer: `Rechnung ${o.nummer}`,
    datumISO: o.datumISO,
    empfaenger: { name: `${o.b.vorname} ${o.b.nachname}`, email: o.b.email },
    intro: [
      o.bezahlt
        ? "vielen Dank für Ihre Buchung. Ihre Anzahlung haben wir erhalten, Ihr Aufenthalt ist damit fest für Sie gebucht."
        : "vielen Dank für Ihre Buchung. Für Ihren Aufenthalt berechnen wir folgende Anzahlung:",
      zeitraumZeile(o.b),
    ],
    positionen: [{
      bezeichnung: `Anzahlung ${o.prozent} % auf Ihren Aufenthalt ${datum(o.b.anreise)} – ${datum(o.b.abreise)} (Gesamtbetrag ${eurPdf(o.b.gesamtpreis_eur)})`,
      menge: 1, einzelpreis: o.betrag, betrag: o.betrag,
    }],
    summen: [{ label: o.bezahlt ? bezahltZeile(o.bezahlt) : "Zu zahlender Betrag", betrag: o.betrag, fett: true }],
    hinweise: o.bezahlt
      ? [bezahltHinweis(o.bezahlt), restText]
      : [ueberweisenHinweis(o.anbieter, o.nummer, o.zahlbarBis), restText],
    girocode: o.bezahlt ? undefined : girocodeFuer(o.anbieter, o.betrag, o.nummer),
    anbieter: o.anbieter,
    verkaeufer: o.verkaeufer,
  };
}

/** Rechnung über den vollen Betrag (Anreise in weniger als 14 Tagen oder Telefonbuchung). */
export function vollrechnung(o: {
  b: BuchungFuerDokument; nummer: string; datumISO: string; bezahlt: Bezahlt | null; zahlbarBis?: string;
  anbieter: Anbieter; verkaeufer: string;
}): DokumentInhalt {
  const gesamt = o.b.gesamtpreis_eur;
  return {
    titel: `Rechnung ${o.nummer}`,
    nummer: `Rechnung ${o.nummer}`,
    datumISO: o.datumISO,
    empfaenger: { name: `${o.b.vorname} ${o.b.nachname}`, email: o.b.email },
    intro: [
      o.bezahlt
        ? "vielen Dank für Ihre Buchung. Den vollen Betrag haben wir erhalten, Ihr Aufenthalt ist fest für Sie gebucht."
        : "vielen Dank für Ihre Buchung. Für Ihren Aufenthalt berechnen wir:",
      zeitraumZeile(o.b),
    ],
    positionen: positionenOderSumme(o.b),
    summen: [
      { label: "Gesamtbetrag", betrag: gesamt },
      { label: o.bezahlt ? bezahltZeile(o.bezahlt) : "Zu zahlender Betrag", betrag: gesamt, fett: true },
    ],
    hinweise: o.bezahlt
      ? [bezahltHinweis(o.bezahlt), "Wir freuen uns sehr auf Ihren Aufenthalt!"]
      : [ueberweisenHinweis(o.anbieter, o.nummer, o.zahlbarBis), "Wir freuen uns sehr auf Ihren Aufenthalt!"],
    girocode: o.bezahlt ? undefined : girocodeFuer(o.anbieter, gesamt, o.nummer),
    anbieter: o.anbieter,
    verkaeufer: o.verkaeufer,
  };
}

/** Abschlussrechnung über den Restbetrag (nach Zahlung des Rests). */
export function restrechnung(o: {
  b: BuchungFuerDokument; nummer: string; datumISO: string; anzahlung: number; anzahlungNummer: string | null;
  betrag: number; bezahlt: Bezahlt; anbieter: Anbieter; verkaeufer: string;
}): DokumentInhalt {
  return {
    titel: `Abschlussrechnung ${o.nummer}`,
    nummer: `Rechnung ${o.nummer}`,
    datumISO: o.datumISO,
    empfaenger: { name: `${o.b.vorname} ${o.b.nachname}`, email: o.b.email },
    intro: [
      "vielen Dank, Ihren Restbetrag haben wir erhalten. Damit ist Ihr Aufenthalt vollständig bezahlt.",
      zeitraumZeile(o.b),
    ],
    positionen: positionenOderSumme(o.b),
    summen: [
      { label: "Gesamtbetrag", betrag: o.b.gesamtpreis_eur },
      { label: `abzüglich Anzahlung${o.anzahlungNummer ? ` (${o.anzahlungNummer})` : ""}`, betrag: -o.anzahlung },
      { label: bezahltZeile(o.bezahlt), betrag: o.betrag, fett: true },
    ],
    hinweise: [bezahltHinweis(o.bezahlt), "Wir freuen uns sehr auf Ihren Aufenthalt!"],
    anbieter: o.anbieter,
    verkaeufer: o.verkaeufer,
  };
}

/** Stornorechnung: Gebühr nach Staffel, verrechnet mit den Zahlungen. */
export function stornorechnung(o: {
  b: BuchungFuerDokument; nummer: string; datumISO: string; prozent: number; tageVorAnreise: number;
  gebuehr: number; gezahlt: number; erstattung: number; restforderung: number;
  rechnungsnummern: string[]; anbieter: Anbieter; verkaeufer: string;
}): DokumentInhalt {
  const wann = o.tageVorAnreise >= 0 ? `${o.tageVorAnreise} Tage vor Anreise` : "nach dem Anreisetermin";
  const summen: SummenZeile[] = [{ label: "Stornogebühr", betrag: o.gebuehr }];
  const hinweise: string[] = [];
  if (o.gezahlt > 0) {
    summen.push({
      label: `abzüglich erhaltener Zahlungen${o.rechnungsnummern.length ? ` (${o.rechnungsnummern.join(", ")})` : ""}`,
      betrag: -o.gezahlt,
    });
  }
  if (o.restforderung > 0) {
    summen.push({ label: "Zu zahlender Betrag", betrag: o.restforderung, fett: true });
    hinweise.push(ueberweisenHinweis(o.anbieter, o.nummer));
  } else {
    summen.push({ label: "Erstattung an Sie", betrag: o.erstattung, fett: true });
    hinweise.push(o.erstattung > 0
      ? `Den Betrag von ${eurPdf(o.erstattung)} erstatten wir Ihnen auf dem Zahlungsweg, den Sie bei der Buchung genutzt haben. Je nach Bank dauert die Gutschrift einige Tage.`
      : "Es ergibt sich keine Erstattung.");
  }
  hinweise.push("Wir bedauern Ihre Stornierung und würden uns freuen, Sie zu einem anderen Zeitpunkt begrüßen zu dürfen.");
  return {
    titel: `Stornorechnung ${o.nummer}`,
    nummer: `Rechnung ${o.nummer}`,
    datumISO: o.datumISO,
    empfaenger: { name: `${o.b.vorname} ${o.b.nachname}`, email: o.b.email },
    intro: [
      `hiermit bestätigen wir die Stornierung Ihrer Buchung für den Zeitraum ${datum(o.b.anreise)} – ${datum(o.b.abreise)}. Gemäß unseren Stornobedingungen berechnen wir:`,
    ],
    positionen: [{
      bezeichnung: `Stornogebühr ${o.prozent} % (Stornierung ${wann}) auf den Gesamtbetrag von ${eurPdf(o.b.gesamtpreis_eur)}`,
      menge: 1, einzelpreis: o.gebuehr, betrag: o.gebuehr,
    }],
    summen,
    hinweise,
    girocode: o.restforderung > 0 ? girocodeFuer(o.anbieter, o.restforderung, o.nummer) : undefined,
    anbieter: o.anbieter,
    verkaeufer: o.verkaeufer,
  };
}

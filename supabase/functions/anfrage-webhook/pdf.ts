// Serverseitige PDF-Erzeugung (Deno) – Layout-Kern aus direkt-buchen/pdf.ts plus
// sofortAngebotInhalt(). Layout identisch zu admin/src/pdf/*. Sprache de/en (GR→EN,
// da pdf-lib Standard-Helvetica kein Griechisch kann; E-Mail bleibt GR).

import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";
import QRCode from "npm:qrcode@1.5.4";

const BRAND = rgb(0x68 / 255, 0x13 / 255, 0x18 / 255);
const GRAU = rgb(0.42, 0.42, 0.42);
const SCHWARZ = rgb(0.17, 0.17, 0.16);
const LINIE = rgb(0.85, 0.83, 0.8);
const A4 = { breite: 595.28, hoehe: 841.89 };
const RAND = 50;

export type PdfSprache = "de" | "en";
/** GR kann Helvetica nicht darstellen → auf EN abbilden. */
export function pdfLang(s: string): PdfSprache {
  return s === "en" || s === "gr" ? "en" : "de";
}

const zahl = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function eurPdf(n: number): string {
  return zahl.format(n) + " €";
}
export function datumDE(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}
function datumL(iso: string, lang: PdfSprache): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return lang === "de" ? `${d}.${m}.${y}` : `${d}/${m}/${y}`;
}

// --- feste Beschriftungen (Layout) ---
const L = {
  de: {
    datum: "Datum:", bez: "Bezeichnung", menge: "Menge", einzel: "Einzelpreis", betrag: "Betrag",
    giroTitel: "Bequem zahlen per Banking-App",
    giroText: "Giro-Code mit Ihrer Banking-App scannen — Empfänger, IBAN, Betrag und Verwendungszweck werden automatisch übernommen.",
    bank: "Bankverbindung",
  },
  en: {
    datum: "Date:", bez: "Description", menge: "Qty", einzel: "Unit price", betrag: "Amount",
    giroTitel: "Pay easily via your banking app",
    giroText: "Scan the giro code with your banking app — payee, IBAN, amount and reference are filled in automatically.",
    bank: "Bank details",
  },
};

export interface Anbieter {
  name: string; inhaber: string; strasse: string; ort: string; land: string;
  telefon: string; email: string; web: string; iban: string; bic: string; bank: string;
}
export interface Position { bezeichnung: string; menge: number; einzelpreis: number; betrag: number; }
export interface SummenZeile { label: string; betrag: number; fett?: boolean; }
export interface Girocode {
  iban: string; bic: string; empfaenger: string; betrag: number; verwendungszweck: string;
}
export interface DokumentInhalt {
  lang: PdfSprache;
  titel: string; nummer: string; datumDE: string;
  empfaenger: { name: string; email: string };
  intro: string[]; positionen: Position[]; summen: SummenZeile[];
  hinweise: string[]; girocode?: Girocode; anbieter: Anbieter;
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
  const woerter = text.split(" ");
  const zeilen: string[] = [];
  let aktuelle = "";
  for (const wort of woerter) {
    const test = aktuelle ? aktuelle + " " + wort : wort;
    if (font.widthOfTextAtSize(test, groesse) <= maxBreite) aktuelle = test;
    else { if (aktuelle) zeilen.push(aktuelle); aktuelle = wort; }
  }
  if (aktuelle) zeilen.push(aktuelle);
  return zeilen;
}
function rechtsbuendig(page: PDFPage, text: string, x: number, y: number, font: PDFFont, groesse: number, farbe = SCHWARZ) {
  page.drawText(text, { x: x - font.widthOfTextAtSize(text, groesse), y, size: groesse, font, color: farbe });
}

export async function erzeugePdf(inhalt: DokumentInhalt): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4.breite, A4.hoehe]);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const fett = await doc.embedFont(StandardFonts.HelveticaBold);
  const rechts = A4.breite - RAND;
  const a = inhalt.anbieter;
  const t = L[inhalt.lang];

  let y = A4.hoehe - 60;
  page.drawText(a.name, { x: RAND, y, size: 18, font: fett, color: BRAND });
  y -= 16;
  page.drawText(`${a.inhaber} · ${a.strasse}, ${a.ort}, ${a.land}`, { x: RAND, y, size: 8.5, font: normal, color: GRAU });
  y -= 11;
  page.drawText(`${a.telefon} · ${a.email} · ${a.web}`, { x: RAND, y, size: 8.5, font: normal, color: GRAU });
  y -= 14;
  page.drawLine({ start: { x: RAND, y }, end: { x: rechts, y }, thickness: 1.2, color: BRAND });

  y -= 36;
  page.drawText(inhalt.empfaenger.name, { x: RAND, y, size: 11, font: fett, color: SCHWARZ });
  rechtsbuendig(page, inhalt.nummer, rechts, y, fett, 11);
  y -= 14;
  page.drawText(inhalt.empfaenger.email, { x: RAND, y, size: 10, font: normal, color: GRAU });
  rechtsbuendig(page, `${t.datum} ${inhalt.datumDE}`, rechts, y, normal, 10, GRAU);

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
  page.drawText(t.bez, { x: RAND, y, size: 9, font: fett, color: GRAU });
  rechtsbuendig(page, t.menge, spalteMenge, y, fett, 9, GRAU);
  rechtsbuendig(page, t.einzel, spalteEinzel, y, fett, 9, GRAU);
  rechtsbuendig(page, t.betrag, spalteBetrag, y, fett, 9, GRAU);
  y -= 6;
  page.drawLine({ start: { x: RAND, y }, end: { x: rechts, y }, thickness: 0.7, color: LINIE });
  y -= 15;

  for (const pos of inhalt.positionen) {
    const zeilen = zeilenUmbruch(pos.bezeichnung, normal, 10, spalteMenge - RAND - 60);
    page.drawText(zeilen[0], { x: RAND, y, size: 10, font: normal, color: SCHWARZ });
    rechtsbuendig(page, String(pos.menge), spalteMenge, y, normal, 10);
    rechtsbuendig(page, eurPdf(pos.einzelpreis), spalteEinzel, y, normal, 10);
    rechtsbuendig(page, eurPdf(pos.betrag), spalteBetrag, y, normal, 10);
    y -= 14;
    for (const folge of zeilen.slice(1)) { page.drawText(folge, { x: RAND, y, size: 10, font: normal, color: SCHWARZ }); y -= 14; }
    y -= 2;
  }

  y -= 4;
  page.drawLine({ start: { x: RAND, y }, end: { x: rechts, y }, thickness: 0.7, color: LINIE });
  y -= 18;

  for (const zeile of inhalt.summen) {
    const font = zeile.fett ? fett : normal;
    const groesse = zeile.fett ? 12 : 10;
    const farbe = zeile.fett ? BRAND : SCHWARZ;
    rechtsbuendig(page, zeile.label, spalteEinzel, y, font, groesse, zeile.fett ? SCHWARZ : GRAU);
    rechtsbuendig(page, eurPdf(zeile.betrag), spalteBetrag, y, font, groesse, farbe);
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

  const QR_GROESSE = 84;
  if (inhalt.girocode && y - QR_GROESSE > 130) {
    y -= 10;
    const qr = QRCode.create(epcPayload(inhalt.girocode), { errorCorrectionLevel: "M" });
    const module = qr.modules.size;
    const px = QR_GROESSE / module;
    for (let zeile = 0; zeile < module; zeile++) {
      for (let spalte = 0; spalte < module; spalte++) {
        if (!qr.modules.data[zeile * module + spalte]) continue;
        page.drawRectangle({
          x: RAND + spalte * px, y: y - (zeile + 1) * px,
          width: px + 0.15, height: px + 0.15, color: rgb(0, 0, 0),
        });
      }
    }
    let ty = y - 14;
    const tx = RAND + QR_GROESSE + 16;
    page.drawText(t.giroTitel, { x: tx, y: ty, size: 10, font: fett, color: SCHWARZ });
    ty -= 14;
    for (const teil of zeilenUmbruch(t.giroText, normal, 9, rechts - tx)) {
      page.drawText(teil, { x: tx, y: ty, size: 9, font: normal, color: GRAU });
      ty -= 12;
    }
    y -= QR_GROESSE;
  }

  let fy = 92;
  page.drawLine({ start: { x: RAND, y: fy }, end: { x: rechts, y: fy }, thickness: 0.7, color: LINIE });
  fy -= 14;
  page.drawText(`${a.name} · ${a.inhaber} · ${a.strasse}, ${a.ort}, ${a.land}`, { x: RAND, y: fy, size: 8, font: normal, color: GRAU });
  fy -= 11;
  const bank = a.iban ? `${t.bank}: ${a.bank ? a.bank + " · " : ""}IBAN ${a.iban}${a.bic ? " · BIC " + a.bic : ""}` : "";
  if (bank) { page.drawText(bank, { x: RAND, y: fy, size: 8, font: normal, color: GRAU }); fy -= 11; }

  return await doc.save();
}

// --- Sofortangebot auf eine Website-Anfrage (Texte wie admin/src/pdf/texte.ts, Annahme per Button) ---
const TXS = {
  de: {
    titel: (n: string) => `Angebot ${n}`,
    intro: (o: string) => `vielen Dank für Ihre Anfrage. Gerne unterbreiten wir Ihnen folgendes Angebot für Ihren Aufenthalt im ${o}:`,
    zeitraum: (von: string, bis: string, n: number, p: number) => `Zeitraum: ${von} – ${bis} (${n} ${n === 1 ? "Nacht" : "Nächte"}) · ${p} ${p === 1 ? "Person" : "Personen"}`,
    gesamt: "Gesamtbetrag",
    gueltig: (bis: string) => `Dieses Angebot ist freibleibend und gültig bis ${bis}.`,
    annahme: "Zur Annahme genügt ein Klick auf „Angebot annehmen“ in unserer E-Mail. Danach erhalten Sie die Anzahlungsrechnung; mit Eingang der Anzahlung ist Ihre Buchung verbindlich reserviert.",
    agb: (url: string) => `Es gelten unsere Buchungs- und Stornobedingungen (Stornogebühren gestaffelt nach Nähe zur Anreise): ${url}`,
  },
  en: {
    titel: (n: string) => `Offer ${n}`,
    intro: (o: string) => `thank you for your enquiry. We are pleased to offer you the following for your stay at ${o}:`,
    zeitraum: (von: string, bis: string, n: number, p: number) => `Period: ${von} – ${bis} (${n} ${n === 1 ? "night" : "nights"}) · ${p} ${p === 1 ? "person" : "people"}`,
    gesamt: "Total amount",
    gueltig: (bis: string) => `This offer is without obligation and valid until ${bis}.`,
    annahme: "To accept, simply click \"Accept offer\" in our e-mail. You will then receive the deposit invoice; once the deposit is received, your booking is bindingly reserved.",
    agb: (url: string) => `Our booking and cancellation terms apply (cancellation fees staggered by proximity to arrival): ${url}`,
  },
};

/** Inhalt des automatischen Angebots auf eine Website-Anfrage (de/en). */
export function sofortAngebotInhalt(opts: {
  gastName: string; gastEmail: string; nummer: string; datumISO: string; gueltigBisISO: string;
  anreiseISO: string; abreiseISO: string; naechte: number; personen: number;
  positionen: Position[]; gesamt: number; anbieter: Anbieter; lang: PdfSprache;
}): DokumentInhalt {
  const t = TXS[opts.lang];
  return {
    lang: opts.lang,
    titel: t.titel(opts.nummer),
    nummer: t.titel(opts.nummer),
    datumDE: datumL(opts.datumISO, opts.lang),
    empfaenger: { name: opts.gastName, email: opts.gastEmail },
    intro: [
      t.intro(opts.anbieter.name),
      t.zeitraum(datumL(opts.anreiseISO, opts.lang), datumL(opts.abreiseISO, opts.lang), opts.naechte, opts.personen),
    ],
    positionen: opts.positionen,
    summen: [{ label: t.gesamt, betrag: opts.gesamt, fett: true }],
    hinweise: [
      t.gueltig(datumL(opts.gueltigBisISO, opts.lang)),
      t.annahme,
      t.agb(opts.lang === "de" ? "https://mantinia-hills.com/agb" : "https://mantinia-hills.com/agb-eng"),
    ],
    anbieter: opts.anbieter,
  };
}

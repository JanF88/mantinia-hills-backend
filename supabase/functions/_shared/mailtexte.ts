// Standardtexte der Gast-Mails (nur Deutsch) — EINE Quelle für Backend UND
// Verwaltung (admin importiert diese Datei für die Vorbelegung der Textfelder).
// Reine Daten, keine Importe. Überschreibbar in der Einstellung „mail_texte“.

export type VorlageName =
  | "buchungsbestaetigung"
  | "rest_zahlungslink"
  | "rest_erinnerung"
  | "rest_erhalten"
  | "stornobestaetigung"
  | "rechnung_ueberweisung";

export interface Vorlage { betreff: string; text: string }

export const STANDARD_VORLAGEN: Record<VorlageName, Vorlage> = {
  buchungsbestaetigung: {
    betreff: "Ihre Buchung ist bestätigt: {anreise} bis {abreise}",
    text: `Guten Tag {vorname} {nachname},

vielen Dank für Ihre Buchung im Ferienhaus Mantinia Hills! Ihr Aufenthalt vom **{anreise}** bis **{abreise}** ({naechte}, {personen}) ist fest für Sie gebucht.

{zahlung}

Check-in ist ab 15 Uhr, Check-out bis 11 Uhr. Bei Fragen antworten Sie einfach auf diese E-Mail.

Wir freuen uns auf Sie!
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
  rest_zahlungslink: {
    betreff: "Restzahlung für Ihren Aufenthalt ab {anreise}",
    text: `Guten Tag {vorname} {nachname},

bald beginnt Ihr Aufenthalt im Ferienhaus Mantinia Hills (Anreise am **{anreise}**). Offen ist noch der Restbetrag von **{rest}**. Sie können ihn bequem online bezahlen:

{button}

Nach der Zahlung erhalten Sie die Abschlussrechnung per E-Mail.

Herzliche Grüße
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
  rest_erinnerung: {
    betreff: "Erinnerung: Restzahlung für Ihren Aufenthalt ab {anreise}",
    text: `Guten Tag {vorname} {nachname},

Ihr Aufenthalt vom **{anreise}** bis **{abreise}** rückt näher. Der Restbetrag von **{rest}** ist noch offen. Bitte zahlen Sie ihn bis zur Anreise:

{button}

Falls Sie bereits bezahlt haben, betrachten Sie diese E-Mail bitte als gegenstandslos.

Herzliche Grüße
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
  rest_erhalten: {
    betreff: "Restzahlung erhalten: Ihr Aufenthalt ab {anreise}",
    text: `Guten Tag {vorname} {nachname},

vielen Dank, Ihren Restbetrag von **{betrag}** haben wir erhalten. Ihr Aufenthalt vom **{anreise}** bis **{abreise}** ist damit vollständig bezahlt. Die Abschlussrechnung finden Sie im Anhang.

Check-in ist ab 15 Uhr, Check-out bis 11 Uhr. Wir freuen uns auf Sie!

Herzliche Grüße
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
  stornobestaetigung: {
    betreff: "Stornierung Ihrer Buchung {anreise} bis {abreise}",
    text: `Guten Tag {vorname} {nachname},

hiermit bestätigen wir die Stornierung Ihrer Buchung vom **{anreise}** bis **{abreise}**.

Nach unseren Stornobedingungen beträgt die Stornogebühr {prozent} % ({gebuehr}). {erstattung}

Die Stornorechnung finden Sie im Anhang. Wir bedauern Ihre Absage und würden uns freuen, Sie zu einem anderen Zeitpunkt bei uns begrüßen zu dürfen.

Herzliche Grüße
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
  rechnung_ueberweisung: {
    betreff: "Ihre Buchung im Ferienhaus Mantinia Hills: {anreise} bis {abreise}",
    text: `Guten Tag {vorname} {nachname},

vielen Dank für Ihre Buchung im Ferienhaus Mantinia Hills vom **{anreise}** bis **{abreise}** ({naechte}, {personen}).

Im Anhang finden Sie die Rechnung über **{betrag}**. Bitte überweisen Sie den Betrag wie in der Rechnung angegeben. {zahlung}

Bei Fragen antworten Sie einfach auf diese E-Mail.

Herzliche Grüße
Ihr Team vom Ferienhaus Mantinia Hills`,
  },
};

/** Beschreibung für die Verwaltung: wann die Mail rausgeht und welche Platzhalter es gibt. */
export const VORLAGEN_INFO: Record<VorlageName, { label: string; wann: string; platzhalter: string[] }> = {
  buchungsbestaetigung: {
    label: "Buchungsbestätigung",
    wann: "direkt nach der Zahlung (Anzahlung oder voller Betrag), mit Rechnung im Anhang",
    platzhalter: ["vorname", "nachname", "anreise", "abreise", "naechte", "personen", "gesamt", "betrag", "zahlung"],
  },
  rest_zahlungslink: {
    label: "Zahlungslink Restbetrag",
    wann: "automatisch am Fälligkeitstag (Standard 14 Tage vor Anreise)",
    platzhalter: ["vorname", "nachname", "anreise", "abreise", "rest", "button"],
  },
  rest_erinnerung: {
    label: "Erinnerung Restbetrag",
    wann: "einmalig, wenn der Rest einige Tage nach dem Zahlungslink noch offen ist",
    platzhalter: ["vorname", "nachname", "anreise", "abreise", "rest", "button"],
  },
  rest_erhalten: {
    label: "Restzahlung erhalten",
    wann: "nach Eingang des Restbetrags, mit Abschlussrechnung im Anhang",
    platzhalter: ["vorname", "nachname", "anreise", "abreise", "betrag"],
  },
  stornobestaetigung: {
    label: "Stornobestätigung",
    wann: "beim Stornieren in der Verwaltung (optional), mit Stornorechnung im Anhang",
    platzhalter: ["vorname", "nachname", "anreise", "abreise", "prozent", "gebuehr", "erstattung"],
  },
  rechnung_ueberweisung: {
    label: "Telefonbuchung mit Überweisung",
    wann: "beim Eintragen einer Telefonbuchung (optional), mit Rechnung und Giro-Code",
    platzhalter: ["vorname", "nachname", "anreise", "abreise", "naechte", "personen", "betrag", "zahlung"],
  },
};

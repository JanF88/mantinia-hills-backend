export type BuchungStatus =
  | 'neu'
  | 'angebot_erstellt'
  | 'bestaetigt'
  | 'angezahlt'
  | 'bezahlt'
  | 'abgeschlossen'
  | 'storniert'
  | 'abgelehnt'

export type DokumentTyp = 'angebot' | 'anzahlungsrechnung' | 'abschlussrechnung' | 'stornorechnung'
export type AnfrageQuelle = 'webhook' | 'manuell' | 'direktbuchung'

/** Anzeigename je Quelle. */
/** Anzeige-Labels der Absagegründe (inkl. automatischem Ablauf). */
export const ABLEHNUNGSGRUND_LABEL: Record<string, string> = {
  belegt: 'Zeitraum belegt',
  keine_reaktion: 'Gast reagiert nicht',
  preis: 'Preis / zu teuer',
  storniert_durch_gast: 'Gast hat abgesagt',
  abgelaufen: 'Angebot abgelaufen (automatisch)',
  nicht_bezahlt: 'Buchung nicht bezahlt (automatisch)',
  sonstiges: 'Sonstiges',
}

export const QUELLE_LABEL: Record<AnfrageQuelle, string> = {
  webhook: 'Website',
  manuell: 'Manuell',
  direktbuchung: '⚡ Direktbuchung',
}
export type Sprache = 'de' | 'en' | 'gr'

/** Anzeigename je Sprache. */
export const SPRACHE_LABEL: Record<Sprache, string> = { de: 'Deutsch', en: 'English', gr: 'Ελληνικά' }

export interface Buchung {
  id: string
  created_at: string
  updated_at: string
  status: BuchungStatus
  quelle: AnfrageQuelle
  sprache: Sprache
  vorname: string
  nachname: string
  email: string
  telefon: string | null
  personen: number
  anreise: string
  abreise: string
  naechte: number
  transfer_option: string | null
  transfer_eur: number | null
  endreinigung_eur: number | null
  uebernachtung_eur: number | null
  gesamtpreis_eur: number | null
  saison_aufschluesselung: string | null
  fahrzeug_interesse: string | null
  anfrage_zeitpunkt: string | null
  seite: string | null
  notizen: string | null
  angenommen_am: string | null
  anzahlung_eingegangen_am: string | null
  restzahlung_eingegangen_am: string | null
  storniert_am: string | null
  annahme_token: string | null
  /** Wann Erinnerung 1 versendet wurde (3 Tage nach Angebots-Versand). */
  angebot_erinnert_am: string | null
  /** Wann Erinnerung 2 ("letzte Chance", 3 Tage vor Ablauf) versendet wurde. */
  angebot_erinnert2_am: string | null
  /** Unerratbarer Token für den PayPal-Zahlungslink der Anzahlung. */
  zahlung_token: string | null
  /** Zahlungsreferenz bei Online-Zahlung, z. B. "PayPal <Capture-ID>". */
  zahlung_referenz: string | null
  /** Warum abgelehnt? (belegt | keine_reaktion | preis | storniert_durch_gast | abgelaufen | sonstiges) */
  ablehnungsgrund: string | null
  /** Direktbuchung wartet bis zu diesem Zeitpunkt auf die PayPal-Zahlung (danach automatisch geschlossen). */
  reserviert_bis: string | null
  /** Einweg-Token für die Feedback-Seite; null = nicht angefragt oder bereits abgegeben. */
  feedback_token: string | null
  /** Wann die Feedback-Mail versendet wurde (automatisch 2 Tage nach Abreise). */
  feedback_angefragt_am: string | null
}

/** Gäste-Feedback nach dem Aufenthalt (1–5 Sterne + Freitext). */
export interface Feedback {
  id: string
  buchung_id: string
  sterne: number
  text: string | null
  veroeffentlichung_ok: boolean
  erstellt_am: string
}

/** Externe Kalender-Blockierung (Booking/Airbnb via iCal-Import). */
export interface IcalBlockierung {
  id: string
  quelle: string
  uid: string
  von: string
  bis: string
  zusammenfassung: string | null
  importiert_am: string
}

export interface Position {
  bezeichnung: string
  menge: number
  einzelpreis: number
  betrag: number
}

export interface Dokument {
  id: string
  buchung_id: string
  typ: DokumentTyp
  nummer: string
  datum: string
  positionen: Position[]
  gesamt: number
  meta: Record<string, unknown>
  pdf_path: string | null
  created_at: string
  /** Zeitpunkt des erfolgreichen E-Mail-Versands an den Gast; null = nicht versendet. */
  versendet_am: string | null
}

export interface TransferOption {
  label: string
  eur: number
}

export interface StornoStufe {
  min_tage: number
  prozent: number
}

export interface Anbieter {
  name: string
  inhaber: string
  strasse: string
  ort: string
  land: string
  telefon: string
  email: string
  web: string
  iban: string
  bic: string
  bank: string
  /** Link „Bewertung schreiben" (z. B. Google-Unternehmensprofil). Wird nach jedem abgesendeten Feedback angeboten (kein Review Gating). */
  bewertung_url?: string
}

/** Ein Preisstand ab einem Stichtag (zeitabhängige Übernachtungspreise). */
export interface PreisPeriode {
  /** Gültig ab diesem Datum (ISO "YYYY-MM-DD"), einschließlich. */
  ab: string
  /** Saisonpreise wie saison_preise: 9 Saisons × [bis Schwelle, ab Schwelle]. */
  saison_preise: number[][]
}

/** Alle Einstellungs-Keys, geladen aus der Tabelle `einstellungen`. */
export interface Einstellungen {
  /** Legacy-Basis (= früheste Periode); Fallback fürs alte Website-Widget. */
  saison_preise: number[][]
  /** Zeitabhängige Übernachtungspreise, nach `ab` aufsteigend genutzt. */
  preis_perioden: PreisPeriode[]
  monat_zu_saison: number[]
  saison_namen: string[]
  personen_schwelle: number
  endreinigung_eur: number
  transfer_optionen: TransferOption[]
  anzahlung_prozent_default: number
  angebot_gueltig_tage: number
  /** Website-Anfragen bekommen automatisch ein Angebot (Edge Function anfrage-webhook). */
  sofortangebot_aktiv: boolean
  abschlussrechnung_tage_vorher: number
  restzahlung_faellig_tage: number
  storno_stufen: StornoStufe[]
  anbieter: Anbieter
  /** iCal-Feed-URLs der Portale (Import Booking/Airbnb → eigener Kalender). */
  ical_feeds: { booking: string; airbnb: string }
  mail_vorlagen: import('./mailVorlagen').MailVorlagenSprachen
}

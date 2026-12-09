// Gemeinsame Logik für Kalender und Auswertung.
//
// Belegung: Nächte [anreise, abreise) — der Abreisetag zählt nicht als belegt.
// Kalender-Stufen: „Anfrage" = neu, „Reserviert" = Angebot versendet/angenommen,
// „Gebucht" = Anzahlung getätigt (angezahlt/bezahlt/abgeschlossen).
// Für Einnahmen und Kollisionsregeln zählt eine Buchung ab Bestätigung als verbindlich.
//
// Einnahmen: Betrag einer festen Buchung = Gesamt des jüngsten Angebots
// (Fallback: Preis-Snapshot der Anfrage), anteilig nach Nächten auf die
// Monate des Aufenthalts verteilt. Stornogebühren zählen im Monat der
// Stornierung.

import type { Buchung, Dokument } from './types'

export type BelegungsArt = 'anfrage' | 'reserviert' | 'gebucht'

const GEBUCHT: Buchung['status'][] = ['angezahlt', 'bezahlt', 'abgeschlossen']
const RESERVIERT: Buchung['status'][] = ['angebot_erstellt', 'bestaetigt']

export function belegungsArt(b: Buchung): BelegungsArt | null {
  if (GEBUCHT.includes(b.status)) return 'gebucht'
  if (RESERVIERT.includes(b.status)) return 'reserviert'
  // Neue Strecke: Reservierung zählt nur, solange die Frist läuft.
  if (b.status === 'reserviert') return b.reserviert_bis && Date.parse(b.reserviert_bis) > Date.now() ? 'reserviert' : null
  if (b.status === 'neu') return 'anfrage'
  return null
}

/** Verbindlich (blockiert den Zeitraum, zählt als Einnahme): ab Bestätigung. */
export function istVerbindlich(b: Buchung): boolean {
  return b.status === 'bestaetigt' || GEBUCHT.includes(b.status)
}

export function tagISO(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const t = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${t}`
}

/** Buchungen, die einen bestimmten Tag belegen (anreise <= tag < abreise). */
export function buchungenAmTag(buchungen: Buchung[], iso: string): Buchung[] {
  return buchungen.filter((b) => belegungsArt(b) !== null && b.anreise <= iso && iso < b.abreise)
}

/**
 * Abschlussrechnung/Restzahlung fällig: Buchung ist bestätigt oder angezahlt
 * (noch nicht komplett bezahlt), und die Anreise ist höchstens `tageVorher` Tage
 * entfernt (Standard 14 — dann sollte die Abschlussrechnung raus, damit der Gast
 * bis zum Zahlungsziel zahlen kann). Inkl. bereits überfälliger Anreisen.
 */
export function restzahlungFaellig(b: Buchung, tageVorher = 14): boolean {
  if (b.status !== 'bestaetigt' && b.status !== 'angezahlt') return false
  const heute = new Date()
  heute.setHours(0, 0, 0, 0)
  const grenze = new Date(b.anreise + 'T00:00:00')
  grenze.setDate(grenze.getDate() - tageVorher)
  return heute >= grenze
}

/** Ganze Tage zwischen zwei ISO-Daten (isoB - isoA). */
export function tageZwischen(isoA: string, isoB: string): number {
  return Math.round(
    (new Date(isoB + 'T00:00:00').getTime() - new Date(isoA + 'T00:00:00').getTime()) / 86_400_000,
  )
}

/**
 * Kampagnen-Herkunft aus der gespeicherten Seiten-URL einer Website-Anfrage
 * (utm_source/utm_campaign der Facebook-Ads; fbclid ohne Tags = Facebook organisch/untagged).
 */
export function kampagneAus(seite: string | null): string {
  if (!seite) return 'Direkt / unbekannt'
  try {
    const u = new URL(seite)
    const quelle = u.searchParams.get('utm_source')
    const kampagne = u.searchParams.get('utm_campaign')
    if (quelle || kampagne) return `${quelle ?? '?'} · Kampagne ${kampagne ?? '?'}`
    if (u.searchParams.get('fbclid')) return 'Facebook (ohne Kampagnen-Tag)'
    return 'Website direkt'
  } catch {
    return 'Website direkt'
  }
}

/**
 * Kollidiert der Zeitraum einer OFFENEN Anfrage (neu/Angebot) mit fest
 * belegten Zeiträumen — eigenen verbindlichen Buchungen oder externen
 * Booking/Airbnb-Sperren? (Regel: mind. 1 freier Tag Abstand.)
 */
export function belegungsKonflikt(
  b: Buchung,
  alle: Buchung[],
  extern: { von: string; bis: string }[],
  mindestFreieTage = 1,
): boolean {
  if (b.status !== 'neu' && b.status !== 'angebot_erstellt') return false
  if (pruefeZeitraum(alle, b.anreise, b.abreise, b.id, mindestFreieTage).length > 0) return true
  return extern.some((x) => {
    const genugDavor = tageZwischen(b.abreise, x.von) >= mindestFreieTage
    const genugDanach = tageZwischen(x.bis, b.anreise) >= mindestFreieTage
    return !(genugDavor || genugDanach)
  })
}

export interface AbstandsKonflikt {
  frueher: Buchung
  spaeter: Buchung
  freieTage: number
}

/**
 * Regel: zwischen zwei Buchungen muss mindestens 1 freier Tag liegen
 * (freie Nächte = anreise_spaeter − abreise_frueher). Gemeldet werden Paare,
 * bei denen mindestens eine Buchung verbindlich ist.
 */
export function findeAbstandsKonflikte(buchungen: Buchung[], mindestFreieTage = 1): AbstandsKonflikt[] {
  const relevant = buchungen
    .filter((b) => belegungsArt(b) !== null)
    .sort((a, b) => a.anreise.localeCompare(b.anreise))
  const konflikte: AbstandsKonflikt[] = []
  for (let i = 0; i < relevant.length; i++) {
    for (let j = i + 1; j < relevant.length; j++) {
      const frueher = relevant[i]
      const spaeter = relevant[j]
      if (!istVerbindlich(frueher) && !istVerbindlich(spaeter)) continue
      const freieTage = tageZwischen(frueher.abreise, spaeter.anreise)
      if (freieTage < mindestFreieTage) konflikte.push({ frueher, spaeter, freieTage })
    }
  }
  return konflikte
}

/**
 * Prüft, ob ein Zeitraum mit bestehenden verbindlichen Buchungen kollidiert
 * (inkl. Pufferregel). `ignoriereId` schließt die eigene Buchung aus.
 */
export function pruefeZeitraum(
  buchungen: Buchung[],
  anreiseISO: string,
  abreiseISO: string,
  ignoriereId?: string,
  mindestFreieTage = 1,
): Buchung[] {
  return buchungen.filter((b) => {
    if (b.id === ignoriereId) return false
    if (!istVerbindlich(b)) return false
    // genug Abstand, wenn der neue Zeitraum komplett vor oder nach b liegt
    const genugDavor = tageZwischen(abreiseISO, b.anreise) >= mindestFreieTage
    const genugDanach = tageZwischen(b.abreise, anreiseISO) >= mindestFreieTage
    return !(genugDavor || genugDanach)
  })
}

/** Anzahl der Nächte einer Buchung, die in den Monat (jahr, monat0) fallen. */
export function naechteImMonat(b: Buchung, jahr: number, monat0: number): number {
  const monatStart = new Date(jahr, monat0, 1)
  const monatEnde = new Date(jahr, monat0 + 1, 1)
  const von = new Date(Math.max(new Date(b.anreise + 'T00:00:00').getTime(), monatStart.getTime()))
  const bis = new Date(Math.min(new Date(b.abreise + 'T00:00:00').getTime(), monatEnde.getTime()))
  const diff = Math.round((bis.getTime() - von.getTime()) / 86_400_000)
  return Math.max(0, diff)
}

export interface MonatsAuswertung {
  monat0: number
  einnahmen: number
  belegteNaechte: number
  tageImMonat: number
  auslastung: number // 0..1
}

export interface JahresAuswertung {
  monate: MonatsAuswertung[]
  einnahmenGesamt: number
  belegteNaechteGesamt: number
  tageGesamt: number
  auslastungGesamt: number
}

/** Betrag, der für eine verbindliche Buchung als Einnahme zählt. */
export function buchungsBetrag(b: Buchung, angebotProBuchung: Map<string, Dokument>): number {
  const angebot = angebotProBuchung.get(b.id)
  if (angebot) return Number(angebot.gesamt)
  return b.gesamtpreis_eur != null ? Number(b.gesamtpreis_eur) : 0
}

export function jahresAuswertung(
  jahr: number,
  buchungen: Buchung[],
  dokumente: Dokument[],
): JahresAuswertung {
  // Jüngstes Angebot je Buchung (dokumente kommen absteigend sortiert oder nicht — selbst sortieren)
  const angebotProBuchung = new Map<string, Dokument>()
  for (const d of [...dokumente].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (d.typ === 'angebot') angebotProBuchung.set(d.buchung_id, d)
  }
  const stornoProBuchung = new Map<string, Dokument>()
  for (const d of [...dokumente].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (d.typ === 'stornorechnung') stornoProBuchung.set(d.buchung_id, d)
  }

  const monate: MonatsAuswertung[] = []
  for (let m = 0; m < 12; m++) {
    const tageImMonat = new Date(jahr, m + 1, 0).getDate()
    let einnahmen = 0
    let belegteNaechte = 0

    for (const b of buchungen) {
      if (istVerbindlich(b)) {
        const anteil = naechteImMonat(b, jahr, m)
        if (anteil > 0) {
          belegteNaechte += anteil
          const betrag = buchungsBetrag(b, angebotProBuchung)
          einnahmen += (betrag * anteil) / b.naechte
        }
      } else if (b.status === 'storniert' && b.storniert_am) {
        // Stornogebühr zählt im Monat der Stornierung
        const sd = new Date(b.storniert_am)
        if (sd.getFullYear() === jahr && sd.getMonth() === m) {
          const storno = stornoProBuchung.get(b.id)
          if (storno) einnahmen += Number(storno.gesamt)
        }
      }
    }

    monate.push({
      monat0: m,
      einnahmen: Math.round(einnahmen * 100) / 100,
      belegteNaechte,
      tageImMonat,
      auslastung: belegteNaechte / tageImMonat,
    })
  }

  const einnahmenGesamt = Math.round(monate.reduce((s, m) => s + m.einnahmen, 0) * 100) / 100
  const belegteNaechteGesamt = monate.reduce((s, m) => s + m.belegteNaechte, 0)
  const tageGesamt = monate.reduce((s, m) => s + m.tageImMonat, 0)
  return {
    monate,
    einnahmenGesamt,
    belegteNaechteGesamt,
    tageGesamt,
    auslastungGesamt: belegteNaechteGesamt / tageGesamt,
  }
}

export const MONATSNAMEN = [
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
]

// Startseite „Heute“: Was braucht mich jetzt?
// 1) Bitte prüfen   2) Jetzt handeln   3) Läuft gerade   4) Nächste Anreisen
// Jeder Vorgang erscheint in genau EINEM Abschnitt (Priorität von oben nach unten).
// Darunter die Kennzahlen des Jahres als Kachel (Link zur ausführlichen Auswertung).
// Bis zur Umstellung in Phase 4 erscheinen auch Anfragen der alten Strecke.

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { ladeEinstellungen } from '../lib/einstellungen'
import { restzahlungFaellig, tagISO, tageZwischen } from '../lib/statistik'
import { datumDE, eur } from '../lib/format'
import type { Buchung } from '../lib/types'
import StatusBadge from '../components/StatusBadge'
import { istAlteStrecke } from './BuchungDetail'

interface Eintrag {
  buchung: Buchung
  hinweis: string
  warn?: boolean
}

function tageSeit(iso: string | null | undefined): number {
  if (!iso) return 0
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000))
}
const tageText = (n: number) => `${n} ${n === 1 ? 'Tag' : 'Tagen'}`

function Zeile({ e }: { e: Eintrag }) {
  const b = e.buchung
  return (
    <Link to={`/buchungen/${b.id}`} className="heute-zeile">
      <span className="heute-gast">
        <strong>{b.vorname} {b.nachname}</strong>
        <span className="text-klein">{datumDE(b.anreise)} – {datumDE(b.abreise)} · {b.personen} Pers.{b.gesamtpreis_eur != null ? ` · ${eur(b.gesamtpreis_eur)}` : ''}</span>
      </span>
      <span className="heute-rechts">
        <span className="text-hinweis" style={e.warn ? { color: '#b00020', fontWeight: 600 } : undefined}>{e.hinweis}</span>
        <StatusBadge status={b.status} />
      </span>
    </Link>
  )
}

function Abschnitt({ titel, eintraege, leerText }: { titel: string; eintraege: Eintrag[]; leerText?: string }) {
  if (eintraege.length === 0 && !leerText) return null
  return (
    <div className="card">
      <h2 style={{ marginBottom: 10 }}>{titel}{eintraege.length > 0 && <span style={{ color: 'var(--grau)', fontWeight: 400 }}> ({eintraege.length})</span>}</h2>
      {eintraege.length === 0
        ? <p className="text-hinweis" style={{ margin: 0 }}>{leerText}</p>
        : eintraege.map((e) => <Zeile key={e.buchung.id} e={e} />)}
    </div>
  )
}

const FEST = ['angezahlt', 'bezahlt', 'abgeschlossen']

export default function Heute() {
  const [alle, setAlle] = useState<Buchung[]>([])
  const [frist, setFrist] = useState(7)
  const [hinweisTage, setHinweisTage] = useState(3)
  const [tageVorherAlt, setTageVorherAlt] = useState(14)
  const [laedt, setLaedt] = useState(true)
  const [fehler, setFehler] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('buchungen').select('*').then(({ data, error }) => {
      if (error) setFehler('Buchungen konnten nicht geladen werden: ' + error.message)
      setAlle((data as Buchung[]) ?? [])
      setLaedt(false)
    })
    ladeEinstellungen().then((e) => {
      setFrist(e.ueberweisung_frist_tage)
      setHinweisTage(e.rest_hinweis_tage_vor_anreise)
      setTageVorherAlt(e.abschlussrechnung_tage_vorher)
    }).catch(() => { /* Standardwerte */ })
  }, [])

  const { pruefen, handeln, laeuft, anreisen, kennzahlen } = useMemo(() => {
    const heute = tagISO(new Date())
    const jahr = heute.slice(0, 4)
    const pruefen: Eintrag[] = []
    const handeln: Eintrag[] = []
    const laeuft: Eintrag[] = []
    const anreisen: Eintrag[] = []
    const zugeteilt = new Set<string>()
    const nimm = (liste: Eintrag[], e: Eintrag) => { liste.push(e); zugeteilt.add(e.buchung.id) }

    for (const b of alle) {
      if (b.klaerung) nimm(pruefen, { buchung: b, hinweis: b.klaerung.length > 90 ? b.klaerung.slice(0, 88) + ' …' : b.klaerung, warn: true })
    }

    for (const b of alle) {
      if (zugeteilt.has(b.id)) continue
      const bisAnreise = tageZwischen(heute, b.anreise)
      if (istAlteStrecke(b)) {
        // Alte Strecke (bis Phase 4)
        if (b.status === 'neu') {
          nimm(handeln, b.anreise < heute
            ? { buchung: b, hinweis: 'Alte Anfrage, Anreise vorbei: absagen', warn: true }
            : { buchung: b, hinweis: `Alte Anfrage: Angebot erstellen${tageSeit(b.created_at) >= 1 ? ` · seit ${tageText(tageSeit(b.created_at))}` : ''}`, warn: tageSeit(b.created_at) >= 3 })
        } else if (restzahlungFaellig(b, tageVorherAlt)) {
          nimm(handeln, { buchung: b, hinweis: b.status === 'angezahlt' ? 'Abschlussrechnung / Restzahlung (alte Strecke)' : 'Zahlungseingang prüfen (alte Strecke)' })
        }
        continue
      }
      if (b.status === 'reserviert' && b.zahlungsart === 'ueberweisung' && tageSeit(b.created_at) > frist) {
        nimm(handeln, { buchung: b, hinweis: `Überweisung seit ${tageText(tageSeit(b.created_at))} offen: Eingang prüfen oder nachfassen`, warn: true })
      } else if (b.status === 'angezahlt' && Number(b.rest_eur ?? 0) > 0 && bisAnreise <= hinweisTage) {
        nimm(handeln, { buchung: b, hinweis: `Rest ${eur(Number(b.rest_eur))} offen, Anreise ${bisAnreise <= 0 ? 'heute oder vorbei' : `in ${tageText(bisAnreise)}`}`, warn: true })
      }
    }

    for (const b of alle) {
      if (zugeteilt.has(b.id)) continue
      if (b.status === 'reserviert' && b.zahlungsart === 'ueberweisung') {
        nimm(laeuft, { buchung: b, hinweis: `Telefonbuchung · Überweisung offen seit ${tageText(tageSeit(b.created_at))}` })
      } else if (b.status === 'reserviert' && b.reserviert_bis && Date.parse(b.reserviert_bis) > Date.now()) {
        nimm(laeuft, { buchung: b, hinweis: `Gast bezahlt gerade · bis ${new Date(b.reserviert_bis).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` })
      } else if (b.status === 'angebot_erstellt') {
        nimm(laeuft, { buchung: b, hinweis: 'Altes Angebot offen' })
      } else if (b.status === 'bestaetigt') {
        nimm(laeuft, { buchung: b, hinweis: 'Altes Angebot angenommen · Anzahlung ausstehend' })
      } else if (b.status === 'angezahlt' && b.rest_link_gesendet_am && Number(b.rest_eur ?? 0) > 0) {
        nimm(laeuft, { buchung: b, hinweis: `Zahlungslink Rest verschickt${b.rest_erinnert_am ? ' · erinnert' : ''}` })
      }
    }

    for (const b of alle) {
      if (zugeteilt.has(b.id)) continue
      if ((b.status === 'angezahlt' || b.status === 'bezahlt') && b.anreise >= heute) {
        anreisen.push({ buchung: b, hinweis: tageZwischen(heute, b.anreise) === 0 ? 'Anreise heute' : `in ${tageText(tageZwischen(heute, b.anreise))}` })
      }
    }

    const nachAnreise = (a: Eintrag, b: Eintrag) => a.buchung.anreise.localeCompare(b.buchung.anreise)
    handeln.sort(nachAnreise); laeuft.sort(nachAnreise); anreisen.sort(nachAnreise)

    // Kennzahlen des laufenden Jahres (Anreise im Jahr, feste Buchungen)
    const festImJahr = alle.filter((b) => FEST.includes(b.status) && b.anreise.startsWith(jahr))
    const kennzahlen = {
      jahr,
      buchungen: festImJahr.length,
      naechte: festImJahr.reduce((s, b) => s + b.naechte, 0),
      umsatz: festImJahr.reduce((s, b) => s + (Number(b.gesamtpreis_eur) || 0), 0),
      offenRest: alle.filter((b) => b.status === 'angezahlt').reduce((s, b) => s + (Number(b.rest_eur) || 0), 0),
    }
    return { pruefen, handeln, laeuft, anreisen: anreisen.slice(0, 5), kennzahlen }
  }, [alle, frist, hinweisTage, tageVorherAlt])

  if (laedt) return <p className="leer">Wird geladen …</p>

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Heute</h2>
      {fehler && <div className="warnung">{fehler}</div>}
      <Abschnitt titel="Bitte prüfen" eintraege={pruefen} />
      <Abschnitt titel="Jetzt handeln" eintraege={handeln} leerText="Nichts zu tun, alles läuft. ✓" />
      <Abschnitt titel="Läuft gerade" eintraege={laeuft} />
      <Abschnitt titel="Nächste Anreisen" eintraege={anreisen} leerText="Keine festen Buchungen in der Zukunft." />

      <Link to="/auswertung" className="card" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
        <h2 style={{ marginBottom: 10 }}>Auswertung {kennzahlen.jahr} <span className="text-klein" style={{ fontWeight: 400 }}>→ ausführlich</span></h2>
        <div className="kachel-reihe">
          <div className="kachel"><div className="kachel-zahl">{kennzahlen.buchungen}</div><div className="kachel-label">feste Buchungen</div></div>
          <div className="kachel"><div className="kachel-zahl">{kennzahlen.naechte}</div><div className="kachel-label">gebuchte Nächte</div></div>
          <div className="kachel"><div className="kachel-zahl">{eur(kennzahlen.umsatz)}</div><div className="kachel-label">Buchungswert</div></div>
          <div className="kachel"><div className="kachel-zahl">{eur(kennzahlen.offenRest)}</div><div className="kachel-label">offene Restbeträge</div></div>
        </div>
      </Link>
    </>
  )
}

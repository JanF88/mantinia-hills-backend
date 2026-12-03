// Startseite „Heute": beantwortet EINE Frage — was braucht mich jetzt?
// 1) Jetzt handeln   2) Wartet auf Gast   3) Nächste Anreisen
// Jeder Vorgang erscheint in genau EINEM Abschnitt (Priorität von oben nach unten).

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { ladeEinstellungen } from '../lib/einstellungen'
import { autoAbschluss } from '../lib/autoAbschluss'
import { belegungsKonflikt, istVerbindlich, restzahlungFaellig, tagISO } from '../lib/statistik'
import { datumDE, eur } from '../lib/format'
import type { Buchung, IcalBlockierung } from '../lib/types'
import StatusBadge from '../components/StatusBadge'

interface Eintrag {
  buchung: Buchung
  hinweis: string
  /** Überfällig: Hinweis rot hervorheben. */
  warn?: boolean
}

/** Ab so vielen Tagen gilt eine unbearbeitete Anfrage als überfällig. */
const ANFRAGE_UEBERFAELLIG_TAGE = 3
/** Ab so vielen Tagen nach Bestätigung wird eine offene Anzahlung (Überweisung) zum Handlungsfall. */
const ANZAHLUNG_NACHFASSEN_TAGE = 7

function tageSeit(iso: string | null | undefined): number {
  if (!iso) return 0
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000))
}
const tageText = (n: number) => `${n} ${n === 1 ? 'Tag' : 'Tagen'}`

function Zeile({ e }: { e: Eintrag }) {
  const b = e.buchung
  return (
    <Link to={`/anfragen/${b.id}`} className="heute-zeile">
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

function Abschnitt({ titel, eintraege, leerText }: { titel: string; eintraege: Eintrag[]; leerText: string }) {
  return (
    <div className="card">
      <h2 style={{ marginBottom: 10 }}>{titel}{eintraege.length > 0 && <span style={{ color: 'var(--grau)', fontWeight: 400 }}> ({eintraege.length})</span>}</h2>
      {eintraege.length === 0
        ? <p className="text-hinweis" style={{ margin: 0 }}>{leerText}</p>
        : eintraege.map((e) => <Zeile key={e.buchung.id} e={e} />)}
    </div>
  )
}

export default function Heute() {
  const [alle, setAlle] = useState<Buchung[]>([])
  const [extern, setExtern] = useState<IcalBlockierung[]>([])
  const [tageVorher, setTageVorher] = useState(14)
  const [laedt, setLaedt] = useState(true)

  useEffect(() => {
    // Selbstpflegendes Archiv auch hier anstoßen (Startseite wird am häufigsten geöffnet).
    autoAbschluss().then(() => {
      supabase.from('buchungen').select('*').then(({ data }) => {
        setAlle((data as Buchung[]) ?? [])
        setLaedt(false)
      })
    })
    supabase.from('ical_blockierungen').select('*')
      .then(({ data }) => setExtern((data as IcalBlockierung[]) ?? []))
    ladeEinstellungen().then((e) => setTageVorher(e.abschlussrechnung_tage_vorher)).catch(() => { /* Standard */ })
  }, [])

  const { handeln, wartet, anreisen } = useMemo(() => {
    const heuteISO = tagISO(new Date())
    const handeln: Eintrag[] = []
    const wartet: Eintrag[] = []
    const anreisen: Eintrag[] = []
    const zugeteilt = new Set<string>()

    for (const b of alle) {
      // 1) Jetzt handeln — höchste Priorität
      if (b.status === 'neu') {
        const alter = tageSeit(b.created_at)
        if (b.anreise < heuteISO) {
          handeln.push({ buchung: b, hinweis: 'Anreise schon vorbei — absagen', warn: true })
        } else {
          handeln.push({
            buchung: b,
            hinweis: alter >= 1 ? `Angebot erstellen · wartet seit ${tageText(alter)}` : 'Angebot erstellen',
            warn: alter >= ANFRAGE_UEBERFAELLIG_TAGE,
          })
        }
        zugeteilt.add(b.id)
      } else if (b.status === 'bestaetigt' && !b.reserviert_bis
        && tageSeit(b.angenommen_am ?? b.created_at) >= ANZAHLUNG_NACHFASSEN_TAGE) {
        handeln.push({
          buchung: b,
          hinweis: `Anzahlung seit ${tageText(tageSeit(b.angenommen_am ?? b.created_at))} offen — Zahlungseingang prüfen / nachfassen`,
          warn: true,
        })
        zugeteilt.add(b.id)
      } else if (restzahlungFaellig(b, tageVorher)) {
        handeln.push({
          buchung: b,
          hinweis: b.status === 'angezahlt' ? 'Abschlussrechnung / Restzahlung' : 'Zahlungseingang prüfen',
        })
        zugeteilt.add(b.id)
      } else if (b.status === 'angebot_erstellt' && belegungsKonflikt(b, alle, extern)) {
        handeln.push({ buchung: b, hinweis: 'Zeitraum belegt — ablehnen?' })
        zugeteilt.add(b.id)
      }
    }
    for (const b of alle) {
      if (zugeteilt.has(b.id)) continue
      // 2) Wartet auf Gast — alles läuft, der Ball liegt beim Gast
      if (b.status === 'angebot_erstellt') {
        const stand = b.angebot_erinnert2_am ? 'Angebot offen · 2× erinnert'
          : b.angebot_erinnert_am ? 'Angebot offen · erinnert'
          : 'Angebot offen'
        wartet.push({ buchung: b, hinweis: stand })
        zugeteilt.add(b.id)
      } else if (b.status === 'bestaetigt') {
        const hinweis = b.reserviert_bis
          ? `Gast zahlt gerade · reserviert bis ${new Date(b.reserviert_bis).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`
          : `Anzahlung ausstehend · seit ${tageText(tageSeit(b.angenommen_am ?? b.created_at))}`
        wartet.push({ buchung: b, hinweis })
        zugeteilt.add(b.id)
      }
    }
    for (const b of alle) {
      if (zugeteilt.has(b.id)) continue
      // 3) Nächste Anreisen — feste Buchungen, nur Vorfreude
      if (istVerbindlich(b) && b.anreise >= heuteISO) {
        anreisen.push({ buchung: b, hinweis: `Anreise ${datumDE(b.anreise)}` })
      }
    }

    handeln.sort((a, b) => a.buchung.anreise.localeCompare(b.buchung.anreise))
    wartet.sort((a, b) => a.buchung.anreise.localeCompare(b.buchung.anreise))
    anreisen.sort((a, b) => a.buchung.anreise.localeCompare(b.buchung.anreise))
    return { handeln, wartet, anreisen: anreisen.slice(0, 5) }
  }, [alle, extern, tageVorher])

  if (laedt) return <p className="leer">Wird geladen …</p>

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Heute</h2>
      <Abschnitt titel="Jetzt handeln" eintraege={handeln} leerText="Nichts zu tun — alles läuft. ✓" />
      <Abschnitt titel="Wartet auf Gast" eintraege={wartet} leerText="Keine offenen Angebote oder ausstehenden Anzahlungen." />
      <Abschnitt titel="Nächste Anreisen" eintraege={anreisen} leerText="Keine festen Buchungen in der Zukunft." />
      <p className="text-hinweis">
        Alle Vorgänge: <Link to="/anfragen">Anfragen-Liste</Link> · Belegung: <Link to="/kalender">Kalender</Link>
      </p>
    </>
  )
}

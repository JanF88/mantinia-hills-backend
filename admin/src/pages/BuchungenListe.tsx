// Buchungen: Suche + Status-Reiter der neuen Strecke. Alte Datensätze der
// Anfrage-/Angebotsstrecke (neu, angebot_erstellt, bestaetigt, abgelehnt)
// liegen unter „Archiv“ und bleiben dort lesbar.

import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { datumDE, eur, zeitpunktDE } from '../lib/format'
import type { Buchung, BuchungStatus } from '../lib/types'
import StatusBadge from '../components/StatusBadge'

type Reiter = 'reserviert' | 'angezahlt' | 'bezahlt' | 'abgeschlossen' | 'storniert' | 'archiv' | 'alle'

const REITER: { wert: Reiter; label: string }[] = [
  { wert: 'reserviert', label: 'Reserviert' },
  { wert: 'angezahlt', label: 'Gebucht' },
  { wert: 'bezahlt', label: 'Bezahlt' },
  { wert: 'abgeschlossen', label: 'Abgeschlossen' },
  { wert: 'storniert', label: 'Storniert' },
  { wert: 'archiv', label: 'Archiv' },
  { wert: 'alle', label: 'Alle' },
]

export const ARCHIV_STATUS: BuchungStatus[] = ['neu', 'angebot_erstellt', 'bestaetigt', 'abgelehnt']

function passt(b: Buchung, r: Reiter): boolean {
  if (r === 'alle') return true
  if (r === 'archiv') return ARCHIV_STATUS.includes(b.status)
  return b.status === r
}

/** Reservierung, deren Frist abgelaufen ist (der Cron gibt sie in Kürze frei). */
function abgelaufen(b: Buchung): boolean {
  return b.status === 'reserviert' && (!b.reserviert_bis || Date.parse(b.reserviert_bis) <= Date.now())
}

type Sortierung = 'anreise' | 'eingang' | 'name' | 'preis'

export default function BuchungenListe() {
  const [alle, setAlle] = useState<Buchung[]>([])
  const [reiter, setReiter] = useState<Reiter>(() => (sessionStorage.getItem('buchungen-reiter') as Reiter) || 'angezahlt')
  const [suche, setSuche] = useState('')
  const [sortierung, setSortierung] = useState<Sortierung>('anreise')
  const [laedt, setLaedt] = useState(true)
  const [fehler, setFehler] = useState<string | null>(null)
  const navigate = useNavigate()

  useEffect(() => { sessionStorage.setItem('buchungen-reiter', reiter) }, [reiter])

  useEffect(() => {
    supabase.from('buchungen').select('*').then(({ data, error }) => {
      if (error) setFehler('Buchungen konnten nicht geladen werden: ' + error.message)
      setAlle((data as Buchung[]) ?? [])
      setLaedt(false)
    })
  }, [])

  const anzahl = useMemo(() => {
    const m: Partial<Record<Reiter, number>> = {}
    for (const r of REITER) m[r.wert] = alle.filter((b) => passt(b, r.wert)).length
    return m
  }, [alle])

  const liste = useMemo(() => {
    const q = suche.trim().toLowerCase()
    // Bei einer Suche alle Reiter durchsuchen, sonst findet man Gäste nicht, die gerade in einem anderen Reiter stehen.
    const gefiltert = alle.filter((b) => {
      if (q) return `${b.vorname} ${b.nachname} ${b.email} ${b.telefon ?? ''}`.toLowerCase().includes(q)
      return passt(b, reiter)
    })
    return [...gefiltert].sort((a, b) => {
      switch (sortierung) {
        case 'eingang': return b.created_at.localeCompare(a.created_at)
        case 'name': return a.nachname.localeCompare(b.nachname)
        case 'preis': return (Number(b.gesamtpreis_eur) || 0) - (Number(a.gesamtpreis_eur) || 0)
        // Anreise: offene Reiter aufsteigend (nächste zuerst), Vergangenes absteigend.
        default: return ['abgeschlossen', 'storniert', 'archiv', 'alle'].includes(reiter) && !q
          ? b.anreise.localeCompare(a.anreise)
          : a.anreise.localeCompare(b.anreise)
      }
    })
  }, [alle, reiter, suche, sortierung])

  const klaerungen = alle.filter((b) => b.klaerung).length

  function kopf(s: Sortierung, label: string, klasse = '') {
    return (
      <th className={`sortierbar ${klasse}`} onClick={() => setSortierung(s)}>
        {label}{sortierung === s ? ' ▾' : ''}
      </th>
    )
  }

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>Buchungen</h2>
        <button className="btn-primary" onClick={() => navigate('/buchungen/neu')}>+ Buchung eintragen</button>
      </div>

      {fehler && <div className="warnung">{fehler}</div>}
      {klaerungen > 0 && (
        <div className="klaerung">
          <strong>{klaerungen === 1 ? 'Eine Buchung braucht' : `${klaerungen} Buchungen brauchen`} Ihre Prüfung</strong> (mit ⚠ markiert).
        </div>
      )}

      <input
        type="search"
        placeholder="Suche nach Name, E-Mail oder Telefon …"
        value={suche}
        onChange={(e) => setSuche(e.target.value)}
        style={{ marginBottom: 14 }}
      />

      {!suche.trim() && (
        <div className="tabs">
          {REITER.map((r) => (
            <button key={r.wert} className={reiter === r.wert ? 'aktiv' : ''} onClick={() => setReiter(r.wert)}>
              {r.label}{anzahl[r.wert] ? <span style={{ opacity: 0.6 }}> ({anzahl[r.wert]})</span> : null}
            </button>
          ))}
        </div>
      )}

      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              {kopf('name', 'Gast')}
              {kopf('anreise', 'Zeitraum')}
              <th className="rechts">Pers.</th>
              {kopf('preis', 'Gesamt', 'rechts')}
              <th>Status</th>
              {kopf('eingang', 'Eingang', 'nur-desktop')}
            </tr>
          </thead>
          <tbody>
            {liste.map((b) => (
              <tr key={b.id} className="klickbar" onClick={() => navigate(`/buchungen/${b.id}`)}>
                <td>
                  <strong>{b.klaerung ? '⚠ ' : ''}{b.vorname} {b.nachname}</strong>
                  <div className="text-klein">{b.email}</div>
                </td>
                <td>
                  {datumDE(b.anreise)} – {datumDE(b.abreise)}
                  <div className="text-klein">{b.naechte} {b.naechte === 1 ? 'Nacht' : 'Nächte'}</div>
                </td>
                <td className="rechts">{b.personen}</td>
                <td className="rechts">{b.gesamtpreis_eur != null ? eur(b.gesamtpreis_eur) : '–'}</td>
                <td>
                  <StatusBadge status={b.status} />
                  {abgelaufen(b) && <div className="text-klein" style={{ marginTop: 4 }}>Frist abgelaufen</div>}
                  {b.status === 'angezahlt' && b.rest_eur != null && (
                    <div className="text-klein" style={{ marginTop: 4 }}>Rest {eur(Number(b.rest_eur))} ab {datumDE(b.rest_faellig_am)}</div>
                  )}
                </td>
                <td className="nur-desktop text-klein">{zeitpunktDE(b.created_at)}</td>
              </tr>
            ))}
            {!laedt && liste.length === 0 && (
              <tr><td colSpan={6} className="leer">Keine Buchungen gefunden.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {!laedt && <p className="text-klein" style={{ marginTop: 10 }}>{liste.length} von {alle.length} Buchungen angezeigt</p>}
    </>
  )
}

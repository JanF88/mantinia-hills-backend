import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { MONATSNAMEN, belegungsArt, buchungenAmTag, findeAbstandsKonflikte, tagISO } from '../lib/statistik'
import { datumDE, eur } from '../lib/format'
import type { Buchung, IcalBlockierung, Sperrzeit } from '../lib/types'
import StatusBadge from '../components/StatusBadge'

const WOCHENTAGE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']

/** Zuletzt angesehenen Monat aus der Sitzung lesen (Fallback: aktueller Monat). */
function startMonat(): { jahr: number; monat0: number } {
  const heute = new Date()
  const gespeichert = sessionStorage.getItem('kalender-monat')
  const m = gespeichert?.match(/^(\d{4})-(\d{1,2})$/)
  if (m) {
    const jahr = parseInt(m[1], 10)
    const monat0 = parseInt(m[2], 10)
    if (monat0 >= 0 && monat0 <= 11) return { jahr, monat0 }
  }
  return { jahr: heute.getFullYear(), monat0: heute.getMonth() }
}

export default function Kalender() {
  const heute = new Date()
  const start = startMonat()
  const [jahr, setJahr] = useState(start.jahr)
  const [monat0, setMonat0] = useState(start.monat0)
  const [buchungen, setBuchungen] = useState<Buchung[]>([])
  const [extern, setExtern] = useState<IcalBlockierung[]>([])
  const [sperrzeiten, setSperrzeiten] = useState<Sperrzeit[]>([])
  const [neuVon, setNeuVon] = useState('')
  const [neuBis, setNeuBis] = useState('')
  const [neuGrund, setNeuGrund] = useState('')
  const [sperrModus, setSperrModus] = useState(false)
  const [sperrFehler, setSperrFehler] = useState<string | null>(null)
  const [neuLaden, setNeuLaden] = useState(0)
  const navigate = useNavigate()

  // Angesehenen Monat merken, damit „Zum Kalender" nach einem Kontakt-Besuch
  // wieder hier landet (gilt für die aktuelle Browser-Sitzung).
  useEffect(() => {
    sessionStorage.setItem('kalender-monat', `${jahr}-${monat0}`)
  }, [jahr, monat0])

  useEffect(() => {
    // Alle Buchungen mit Berührung des angezeigten Monats (inkl. Überhang aus Nachbarmonaten)
    const von = tagISO(new Date(jahr, monat0 - 1, 1))
    const bis = tagISO(new Date(jahr, monat0 + 2, 1))
    supabase
      .from('buchungen')
      .select('*')
      .lt('anreise', bis)
      .gt('abreise', von)
      .then(({ data }) => setBuchungen((data as Buchung[]) ?? []))
    // Externe Buchungen (Booking/Airbnb aus dem iCal-Import)
    supabase
      .from('ical_blockierungen')
      .select('*')
      .lt('von', bis)
      .gt('bis', von)
      .then(({ data }) => setExtern((data as IcalBlockierung[]) ?? []))
    // Eigene Sperrzeiten (Eigennutzung, Wartung): bis = Tag NACH dem letzten gesperrten Tag
    supabase
      .from('sperrzeiten')
      .select('*')
      .lt('von', bis)
      .gt('bis', von)
      .order('von')
      .then(({ data }) => setSperrzeiten((data as Sperrzeit[]) ?? []))
  }, [jahr, monat0, neuLaden])

  /** Klick auf einen Tag im Sperr-Modus: erst „von“, dann „bis“ (letzter gesperrter Tag). */
  function tagGeklickt(iso: string) {
    if (!sperrModus) return
    if (!neuVon || (neuVon && neuBis)) { setNeuVon(iso); setNeuBis('') }
    else if (iso < neuVon) { setNeuBis(neuVon); setNeuVon(iso) }
    else setNeuBis(iso)
  }

  async function sperrzeitAnlegen() {
    setSperrFehler(null)
    const letzter = neuBis || neuVon
    if (!neuVon) { setSperrFehler('Bitte den ersten gesperrten Tag wählen.'); return }
    const d = new Date(letzter + 'T00:00:00')
    d.setDate(d.getDate() + 1)
    const { error } = await supabase.from('sperrzeiten').insert({ von: neuVon, bis: tagISO(d), grund: neuGrund.trim() || null })
    if (error) { setSperrFehler('Speichern fehlgeschlagen: ' + error.message); return }
    setNeuVon(''); setNeuBis(''); setNeuGrund(''); setSperrModus(false)
    setNeuLaden((n) => n + 1)
  }

  async function sperrzeitEntfernen(s: Sperrzeit) {
    const letzter = new Date(s.bis + 'T00:00:00')
    letzter.setDate(letzter.getDate() - 1)
    if (!window.confirm(`Sperrzeit ${datumDE(s.von)} – ${datumDE(tagISO(letzter))} aufheben? Der Zeitraum ist danach wieder buchbar.`)) return
    const { error } = await supabase.from('sperrzeiten').delete().eq('id', s.id)
    if (error) setSperrFehler('Entfernen fehlgeschlagen: ' + error.message)
    else setNeuLaden((n) => n + 1)
  }

  function blaettern(delta: number) {
    const d = new Date(jahr, monat0 + delta, 1)
    setJahr(d.getFullYear())
    setMonat0(d.getMonth())
  }

  const wochen = useMemo(() => {
    const erster = new Date(jahr, monat0, 1)
    const tageImMonat = new Date(jahr, monat0 + 1, 0).getDate()
    // Montag = 0
    const versatz = (erster.getDay() + 6) % 7
    const zellen: (Date | null)[] = []
    for (let i = 0; i < versatz; i++) zellen.push(null)
    for (let t = 1; t <= tageImMonat; t++) zellen.push(new Date(jahr, monat0, t))
    while (zellen.length % 7 !== 0) zellen.push(null)
    const w: (Date | null)[][] = []
    for (let i = 0; i < zellen.length; i += 7) w.push(zellen.slice(i, i + 7))
    return w
  }, [jahr, monat0])

  const heuteISO = tagISO(heute)

  // Buchungen mit Nächten in diesem Monat, für die Liste unter dem Raster
  const imMonat = useMemo(() => {
    const monatStart = tagISO(new Date(jahr, monat0, 1))
    const monatEnde = tagISO(new Date(jahr, monat0 + 1, 1))
    return buchungen
      .filter((b) => belegungsArt(b) !== null && b.anreise < monatEnde && b.abreise > monatStart)
      .sort((a, b) => a.anreise.localeCompare(b.anreise))
  }, [buchungen, jahr, monat0])

  // Verstöße gegen die Regel „mind. 1 freier Tag zwischen Buchungen"
  const konflikte = useMemo(() => findeAbstandsKonflikte(buchungen), [buchungen])

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <h2 style={{ margin: 0 }}>Belegungskalender</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="btn-klein" onClick={() => blaettern(-1)}>← Vormonat</button>
          <strong style={{ minWidth: 150, textAlign: 'center' }}>{MONATSNAMEN[monat0]} {jahr}</strong>
          <button className="btn-klein" onClick={() => blaettern(1)}>Folgemonat →</button>
          <button className="btn-klein" onClick={() => { setJahr(heute.getFullYear()); setMonat0(heute.getMonth()) }}>Heute</button>
        </div>
      </div>

      {konflikte.length > 0 && (
        <div className="warnung">
          <strong>Zu wenig Abstand zwischen Buchungen</strong> — zwischen zwei Buchungen sollte mindestens 1 freier Tag liegen:
          <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
            {konflikte.map((k, i) => (
              <li key={i}>
                {k.frueher.nachname} (bis {datumDE(k.frueher.abreise)}) → {k.spaeter.nachname} (ab {datumDE(k.spaeter.anreise)}):{' '}
                {k.freieTage < 0 ? 'Überschneidung' : k.freieTage === 0 ? 'kein freier Tag' : `${k.freieTage} freie Tage`}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <div style={{ display: 'flex', gap: 10, alignItems: 'end', flexWrap: 'wrap' }}>
          <div style={{ maxWidth: 170 }}><label>Sperren ab</label><input type="date" value={neuVon} onChange={(e) => setNeuVon(e.target.value)} /></div>
          <div style={{ maxWidth: 170 }}><label>bis einschließlich</label><input type="date" value={neuBis} min={neuVon || undefined} onChange={(e) => setNeuBis(e.target.value)} /></div>
          <div style={{ flex: 1, minWidth: 160 }}><label>Grund (intern)</label><input value={neuGrund} placeholder="z. B. Eigennutzung, Renovierung" onChange={(e) => setNeuGrund(e.target.value)} /></div>
          <button className="btn-primary" onClick={sperrzeitAnlegen} disabled={!neuVon}>Sperrzeit eintragen</button>
          <button className={sperrModus ? 'btn-primary btn-klein' : 'btn-klein'} onClick={() => setSperrModus((m) => !m)}>
            {sperrModus ? 'Tage anklicken … (beenden)' : 'Im Kalender wählen'}
          </button>
        </div>
        <p className="text-klein" style={{ margin: '8px 0 0' }}>
          Gesperrte Tage sind auf der Website nicht buchbar und werden an Booking.com und Airbnb als belegt gemeldet.
        </p>
        {sperrFehler && <div className="warnung">{sperrFehler}</div>}
      </div>

      <div className="card" style={{ padding: 12 }}>
        <div className="kal-grid kal-kopf">
          {WOCHENTAGE.map((w) => <div key={w} className="kal-wtag">{w}</div>)}
        </div>
        {wochen.map((woche, wi) => (
          <div className="kal-grid" key={wi}>
            {woche.map((tag, ti) => {
              if (!tag) return <div key={ti} className="kal-zelle kal-leer" />
              const iso = tagISO(tag)
              const belegt = buchungenAmTag(buchungen, iso)
              const externHeute = extern.filter((x) => x.von <= iso && iso < x.bis)
              const sperreHeute = sperrzeiten.filter((x) => x.von <= iso && iso < x.bis)
              const ausgewaehlt = sperrModus && neuVon && iso >= neuVon && iso <= (neuBis || neuVon)
              return (
                <div
                  key={ti}
                  className={`kal-zelle${iso === heuteISO ? ' kal-heute' : ''}`}
                  style={{ ...(sperrModus ? { cursor: 'crosshair' } : {}), ...(ausgewaehlt ? { outline: '2px solid var(--brand)', outlineOffset: -2 } : {}) }}
                  onClick={() => tagGeklickt(iso)}
                >
                  <div className="kal-tag">{tag.getDate()}</div>
                  {sperreHeute.map((x) => (
                    <div key={x.id} className="kal-belegung kal-sperre" title={`Gesperrt${x.grund ? `: ${x.grund}` : ''}`}>
                      {x.von === iso ? '▸ ' : ''}Gesperrt
                    </div>
                  ))}
                  {externHeute.map((x) => {
                    // Portale exportieren Buchungen UND Sperren/Schließungen —
                    // die Beschriftung des Feeds verrät, was es ist.
                    const z = x.zusammenfassung ?? ''
                    const istSperre = /not available|closed/i.test(z) && !/reserved/i.test(z)
                    const portal = x.quelle === 'booking' ? 'Booking' : x.quelle === 'airbnb' ? 'Airbnb' : x.quelle
                    const label = istSperre ? `${portal} gesperrt` : portal
                    const titel = istSperre
                      ? `${portal}: Zeitraum dort gesperrt/geschlossen (keine Buchung)`
                      : `Buchung über ${x.quelle === 'booking' ? 'Booking.com' : portal}`
                    return (
                      <div
                        key={x.id}
                        className="kal-belegung kal-extern"
                        style={istSperre ? { opacity: 0.55 } : undefined}
                        title={titel}
                      >
                        {x.von === iso ? '▸ ' : ''}{label}
                      </div>
                    )
                  })}
                  {belegt.map((b) => {
                    const art = belegungsArt(b)!
                    const artLabel = art === 'gebucht' ? 'Gebucht' : art === 'reserviert' ? 'Reserviert' : 'Anfrage'
                    return (
                      <div
                        key={b.id}
                        className={`kal-belegung kal-${art}`}
                        title={`${b.vorname} ${b.nachname} · ${b.personen} Pers. · ${artLabel}`}
                        onClick={(ev) => { if (sperrModus) return; ev.stopPropagation(); navigate(`/buchungen/${b.id}`) }}
                      >
                        {b.anreise === iso ? '▸ ' : ''}{b.nachname}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        ))}
        <div style={{ display: 'flex', gap: 18, marginTop: 12, fontSize: 13, color: 'var(--grau)', flexWrap: 'wrap' }}>
          <span><span className="kal-legende kal-gebucht" /> Gebucht / Bezahlt</span>
          <span><span className="kal-legende kal-reserviert" /> Reserviert (Zahlung läuft, Überweisung offen, altes Angebot)</span>
          <span><span className="kal-legende kal-anfrage" /> Alte Anfrage (blockiert nicht)</span>
          <span><span className="kal-legende kal-extern" /> Booking/Airbnb</span>
          <span><span className="kal-legende kal-sperre" /> Sperrzeit</span>
          <span>▸ Anreisetag · Abreisetag zählt nicht</span>
        </div>

        {sperrzeiten.length > 0 && (
          <div className="kal-monatsliste">
            {sperrzeiten.map((x) => {
              const letzter = new Date(x.bis + 'T00:00:00')
              letzter.setDate(letzter.getDate() - 1)
              return (
                <div key={x.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '6px 0' }}>
                  <span><span className="kal-legende kal-sperre" /> <strong>Gesperrt</strong> {datumDE(x.von)} – {datumDE(tagISO(letzter))}{x.grund ? ` · ${x.grund}` : ''}</span>
                  <button className="btn-klein" onClick={() => sperrzeitEntfernen(x)}>Aufheben</button>
                </div>
              )
            })}
          </div>
        )}

        {imMonat.length > 0 && (
          <div className="kal-monatsliste">
            {imMonat.map((b) => (
              <Link key={b.id} to={`/buchungen/${b.id}`}>
                <span>
                  <span className={`kal-legende kal-${belegungsArt(b)}`} />
                  <strong>{b.vorname} {b.nachname}</strong> · {b.personen} Pers. · {b.naechte} {b.naechte === 1 ? 'Nacht' : 'Nächte'}
                </span>
                <span>
                  {b.gesamtpreis_eur != null ? eur(b.gesamtpreis_eur) : '–'} <StatusBadge status={b.status} />
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

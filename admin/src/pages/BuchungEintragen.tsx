// Telefon- oder E-Mail-Buchung eintragen (Zahlung per Überweisung).
// Preis, Zahlplan und Verfügbarkeit rechnet der Server (buchung-eintragen,
// Aktion „vorschau“) — dieselbe Rechnung wie beim späteren Eintragen.

import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { rufeFunktion } from '../lib/backend'
import { datumDE, eur } from '../lib/format'
import type { Position } from '../lib/types'

interface Vorschau {
  frei: boolean
  positionen: Position[]
  gesamt: number
  art: 'anzahlung' | 'voll'
  prozent: number
  jetzt: number
  rest: number
  rest_faellig_am: string | null
  zahlbar_bis: string
}

export default function BuchungEintragen() {
  const navigate = useNavigate()
  const [f, setF] = useState({ anreise: '', abreise: '', personen: '2', vorname: '', nachname: '', email: '', telefon: '', notizen: '' })
  const [ausnahme, setAusnahme] = useState(false)
  const [mail, setMail] = useState(true)
  const [vorschau, setVorschau] = useState<Vorschau | null>(null)
  const [vorschauFehler, setVorschauFehler] = useState<string | null>(null)
  const [laeuft, setLaeuft] = useState(false)
  const [fehler, setFehler] = useState<string | null>(null)

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((alt) => ({ ...alt, [k]: e.target.value }))

  // Vorschau neu holen, sobald Zeitraum, Personen oder Ausnahme sich ändern.
  useEffect(() => {
    setVorschau(null)
    setVorschauFehler(null)
    if (!f.anreise || !f.abreise || !f.personen) return
    const t = setTimeout(() => {
      rufeFunktion<Vorschau>('buchung-eintragen', {
        aktion: 'vorschau', anreise: f.anreise, abreise: f.abreise, personen: Number(f.personen), ausnahme,
      }).then(setVorschau).catch((err) => setVorschauFehler(err instanceof Error ? err.message : String(err)))
    }, 350)
    return () => clearTimeout(t)
  }, [f.anreise, f.abreise, f.personen, ausnahme])

  async function eintragen(e: React.FormEvent) {
    e.preventDefault()
    setLaeuft(true)
    setFehler(null)
    try {
      const r = await rufeFunktion<{ id: string }>('buchung-eintragen', {
        aktion: 'eintragen', ...f, personen: Number(f.personen), ausnahme, mail,
      })
      navigate(`/buchungen/${r.id}`)
    } catch (err) {
      setFehler(err instanceof Error ? err.message : String(err))
      setLaeuft(false)
    }
  }

  const kannEintragen = !!vorschau?.frei && !!f.vorname.trim() && !!f.nachname.trim() && !!f.email.trim() && !laeuft

  return (
    <>
      <p style={{ margin: '0 0 12px' }}><Link to="/buchungen">← Alle Buchungen</Link></p>
      <h2 style={{ marginTop: 0 }}>Buchung eintragen</h2>
      <p className="text-hinweis">
        Für Buchungen per Telefon oder E-Mail. Der Gast bekommt eine Rechnung mit Bankverbindung und Giro-Code und zahlt per Überweisung.
        Der Zeitraum ist ab sofort reserviert. Sobald das Geld da ist, erfassen Sie die Zahlung auf der Buchung.
      </p>

      <form onSubmit={eintragen}>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Zeitraum</h3>
          <div className="zeile">
            <div><label>Anreise</label><input type="date" value={f.anreise} onChange={set('anreise')} required /></div>
            <div><label>Abreise</label><input type="date" value={f.abreise} min={f.anreise || undefined} onChange={set('abreise')} required /></div>
            <div><label>Personen</label><input type="number" min={1} max={20} value={f.personen} onChange={set('personen')} required /></div>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={ausnahme} onChange={(e) => setAusnahme(e.target.checked)} />
            Ausnahme: Mindestaufenthalt und Vorlauf nicht prüfen
          </label>

          {vorschauFehler && <div className="warnung">{vorschauFehler}</div>}
          {vorschau && !vorschau.frei && (
            <div className="warnung">Der Zeitraum ist belegt (eigene Buchung, Airbnb/Booking.com, Sperrzeit oder kein freier Tag dazwischen).</div>
          )}
          {vorschau && (
            <table style={{ marginTop: 14 }}>
              <tbody>
                {vorschau.positionen.map((p, i) => <tr key={i}><td>{p.bezeichnung}</td><td className="rechts">{eur(p.betrag)}</td></tr>)}
                <tr><td><strong>Gesamt</strong></td><td className="rechts"><strong>{eur(vorschau.gesamt)}</strong></td></tr>
                {vorschau.art === 'anzahlung' ? (
                  <>
                    <tr><td>Anzahlung {vorschau.prozent} %, zahlbar bis {datumDE(vorschau.zahlbar_bis)}</td><td className="rechts">{eur(vorschau.jetzt)}</td></tr>
                    <tr><td>Rest, Zahlungslink ab {datumDE(vorschau.rest_faellig_am)}</td><td className="rechts">{eur(vorschau.rest)}</td></tr>
                  </>
                ) : (
                  <tr><td>Voller Betrag (Anreise in weniger als 14 Tagen), zahlbar bis {datumDE(vorschau.zahlbar_bis)}</td><td className="rechts">{eur(vorschau.jetzt)}</td></tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Gast</h3>
          <div className="zeile">
            <div><label>Vorname</label><input value={f.vorname} onChange={set('vorname')} required /></div>
            <div><label>Nachname</label><input value={f.nachname} onChange={set('nachname')} required /></div>
          </div>
          <div className="zeile">
            <div><label>E-Mail</label><input type="email" value={f.email} onChange={set('email')} required /></div>
            <div><label>Telefon</label><input type="tel" value={f.telefon} onChange={set('telefon')} /></div>
          </div>
          <label>Interne Notiz</label>
          <textarea rows={3} value={f.notizen} onChange={set('notizen')} placeholder="Nur für Sie sichtbar" />
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={mail} onChange={(e) => setMail(e.target.checked)} />
            Rechnung sofort per E-Mail an den Gast senden
          </label>
        </div>

        {fehler && <div className="warnung">{fehler}</div>}
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" className="btn-primary" disabled={!kannEintragen}>
            {laeuft ? 'Wird eingetragen …' : 'Buchung eintragen'}
          </button>
          <button type="button" onClick={() => navigate('/buchungen')} disabled={laeuft}>Abbrechen</button>
        </div>
      </form>
    </>
  )
}

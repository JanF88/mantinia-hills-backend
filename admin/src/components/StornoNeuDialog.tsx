// Stornieren über die Edge Function „stornieren“: erst Vorschau (Gebühr nach
// Staffel, Erstattung), dann Ausführen. Gerechnet wird ausschließlich auf dem
// Server, die Oberfläche zeigt nur an.

import { useEffect, useState } from 'react'
import { rufeFunktion, type StornoErgebnis, type StornoVorschau } from '../lib/backend'
import { datumDE, eur } from '../lib/format'
import type { Buchung } from '../lib/types'

interface Props {
  buchung: Buchung
  onSchliessen: () => void
  onFertig: (meldung: string) => void
}

export default function StornoNeuDialog({ buchung, onSchliessen, onFertig }: Props) {
  const [vorschau, setVorschau] = useState<StornoVorschau | null>(null)
  const [prozentText, setProzentText] = useState('')
  const [mail, setMail] = useState(true)
  const [bestaetigt, setBestaetigt] = useState(false)
  const [laeuft, setLaeuft] = useState(false)
  const [fehler, setFehler] = useState<string | null>(null)

  async function vorschauLaden(prozent?: number) {
    setFehler(null)
    try {
      const v = await rufeFunktion<StornoVorschau>('stornieren', {
        buchung_id: buchung.id, aktion: 'vorschau', ...(prozent !== undefined ? { prozent } : {}),
      })
      setVorschau(v)
      if (prozent === undefined) setProzentText(String(v.prozent))
    } catch (err) {
      setFehler(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => { vorschauLaden() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Abweichenden Prozentsatz neu durchrechnen lassen (kurz verzögert beim Tippen).
  useEffect(() => {
    if (!vorschau || vorschau.modus !== 'storno') return
    const p = Number(prozentText.replace(',', '.'))
    if (prozentText === '' || isNaN(p) || p < 0 || p > 100 || p === vorschau.prozent) return
    const t = setTimeout(() => vorschauLaden(p), 400)
    return () => clearTimeout(t)
  }, [prozentText]) // eslint-disable-line react-hooks/exhaustive-deps

  const nurErstatten = vorschau?.modus === 'nur_erstatten'
  const prozentOk = nurErstatten || (prozentText !== '' && Number(prozentText.replace(',', '.')) === vorschau?.prozent)
  const stripeFehlt = !!vorschau && vorschau.erstattung_stripe > 0 && !vorschau.stripe_bereit

  async function ausfuehren() {
    if (!vorschau) return
    setLaeuft(true)
    setFehler(null)
    try {
      const r = await rufeFunktion<StornoErgebnis>('stornieren', {
        buchung_id: buchung.id, aktion: 'ausfuehren', mail,
        ...(nurErstatten ? {} : { prozent: vorschau.prozent }),
      })
      const teile: string[] = []
      teile.push(nurErstatten ? 'Erstattung ausgeführt.' : `Buchung storniert${r.rechnung ? `, Stornorechnung ${r.rechnung}` : ''}.`)
      if (r.erstattet_stripe > 0) teile.push(`${eur(r.erstattet_stripe)} über Stripe erstattet (Gutschrift beim Gast in 5–10 Tagen).`)
      if (r.erstattung_ueberweisung > 0) teile.push(`Bitte ${eur(r.erstattung_ueberweisung)} per Überweisung an den Gast zurückzahlen.`)
      if (r.restforderung > 0) teile.push(`Der Gast schuldet noch ${eur(r.restforderung)} (steht auf der Stornorechnung).`)
      if (!nurErstatten && mail) teile.push(r.mail_versendet ? 'Stornobestätigung per E-Mail versendet.' : 'Achtung: Die E-Mail an den Gast konnte nicht versendet werden.')
      if (r.probleme?.length) teile.push('Bitte prüfen: ' + r.probleme.join(' '))
      onFertig(teile.join(' '))
    } catch (err) {
      setFehler(err instanceof Error ? err.message : String(err))
      setLaeuft(false)
    }
  }

  return (
    <div className="dialog-hintergrund" onClick={() => !laeuft && onSchliessen()}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>{nurErstatten ? 'Zahlung erstatten' : 'Buchung stornieren'}</h2>
        <p className="text-hinweis" style={{ marginTop: 0 }}>
          {buchung.vorname} {buchung.nachname} · {datumDE(buchung.anreise)} – {datumDE(buchung.abreise)}
        </p>

        {!vorschau && !fehler && <p>Wird berechnet …</p>}

        {vorschau && (
          <>
            {nurErstatten ? (
              <p>Für diese Buchung gibt es keine Rechnung, die storniert werden müsste. Die eingegangenen Zahlungen werden vollständig erstattet.</p>
            ) : (
              <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
                <div style={{ maxWidth: 160 }}>
                  <label>Stornogebühr %</label>
                  <input type="number" min={0} max={100} step={1} value={prozentText} onChange={(e) => setProzentText(e.target.value)} />
                </div>
                <p className="text-klein" style={{ margin: '0 0 10px' }}>
                  Laut Staffel {vorschau.prozent_staffel} % ({vorschau.tage_vor_anreise} Tage vor Anreise).
                  {vorschau.prozent !== vorschau.prozent_staffel && ' Sie weichen davon ab.'}
                </p>
              </div>
            )}

            <table style={{ marginTop: 12 }}>
              <tbody>
                {!nurErstatten && <tr><td>Stornogebühr ({vorschau.prozent} % von {eur(Number(buchung.gesamtpreis_eur))})</td><td className="rechts">{eur(vorschau.gebuehr)}</td></tr>}
                <tr><td>Bisher gezahlt</td><td className="rechts">{eur(vorschau.gezahlt)}</td></tr>
                {vorschau.erstattung > 0 && <tr><td><strong>Erstattung an den Gast</strong></td><td className="rechts"><strong>{eur(vorschau.erstattung)}</strong></td></tr>}
                {vorschau.erstattung_stripe > 0 && <tr><td className="text-klein">davon automatisch über Stripe</td><td className="rechts text-klein">{eur(vorschau.erstattung_stripe)}</td></tr>}
                {vorschau.erstattung_ueberweisung > 0 && <tr><td className="text-klein">davon von Ihnen per Überweisung</td><td className="rechts text-klein">{eur(vorschau.erstattung_ueberweisung)}</td></tr>}
                {vorschau.restforderung > 0 && <tr><td><strong>Gast zahlt noch</strong></td><td className="rechts"><strong>{eur(vorschau.restforderung)}</strong></td></tr>}
              </tbody>
            </table>

            {stripeFehlt && <div className="warnung">Stripe ist noch nicht eingerichtet. Die Online-Erstattung ist erst danach möglich.</div>}

            {!nurErstatten && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={mail} onChange={(e) => setMail(e.target.checked)} />
                Stornobestätigung mit Stornorechnung an den Gast senden
              </label>
            )}
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={bestaetigt} onChange={(e) => setBestaetigt(e.target.checked)} />
              {nurErstatten ? 'Ich möchte die Erstattung jetzt auslösen.' : 'Ich möchte die Buchung verbindlich stornieren. Das lässt sich nicht rückgängig machen.'}
            </label>
          </>
        )}

        {fehler && <div className="warnung">{fehler}</div>}

        <div className="dialog-aktionen">
          <button onClick={onSchliessen} disabled={laeuft}>Abbrechen</button>
          <button
            className="btn-primary"
            disabled={laeuft || !vorschau || !bestaetigt || !prozentOk || stripeFehlt}
            onClick={ausfuehren}
          >
            {laeuft ? 'Wird ausgeführt …' : nurErstatten ? 'Erstatten' : 'Stornieren'}
          </button>
        </div>
      </div>
    </div>
  )
}

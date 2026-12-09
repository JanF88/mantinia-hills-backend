// Detailseite einer Buchung der neuen Strecke (Stripe / Telefonbuchung).
// Alle Geldbewegungen laufen über Edge Functions (stornieren, buchung-eintragen),
// nie direkt aus dem Browser. Buchungen der alten Anfrage-/Angebotsstrecke
// (erkennbar an fehlenden Positionen) öffnen bis zur Umstellung in Phase 4
// weiterhin die bisherige Detailseite.

import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { downloadArchiviertesPdf } from '../lib/dokumentService'
import { rufeFunktion } from '../lib/backend'
import { datumDE, eur, zeitpunktDE } from '../lib/format'
import type { Buchung, Dokument, Zahlung } from '../lib/types'
import { ABLEHNUNGSGRUND_LABEL, QUELLE_LABEL } from '../lib/types'
import StatusBadge from '../components/StatusBadge'
import StornoNeuDialog from '../components/StornoNeuDialog'
import AnfrageDetail from './AnfrageDetail'

const TYP_LABEL: Record<string, string> = {
  angebot: 'Angebot',
  anzahlungsrechnung: 'Anzahlungsrechnung',
  abschlussrechnung: 'Abschlussrechnung',
  stornorechnung: 'Stornorechnung',
}
const ART_LABEL: Record<Zahlung['art'], string> = { anzahlung: 'Anzahlung', voll: 'Voller Betrag', rest: 'Restbetrag' }
const METHODE_LABEL: Record<Zahlung['methode'], string> = { stripe: 'Online (Stripe)', ueberweisung: 'Überweisung' }

/** Alte Strecke: ohne gespeicherte Positionen angelegt (Anfrage → Angebot). */
export function istAlteStrecke(b: Buchung): boolean {
  return b.positionen == null
}

export default function BuchungDetail() {
  const { id } = useParams<{ id: string }>()
  const [buchung, setBuchung] = useState<Buchung | null>(null)
  const [nichtGefunden, setNichtGefunden] = useState(false)
  const [dokumente, setDokumente] = useState<Dokument[]>([])
  const [zahlungen, setZahlungen] = useState<Zahlung[]>([])
  const [dialog, setDialog] = useState<'storno' | 'zahlung' | 'freigeben' | null>(null)
  const [laeuft, setLaeuft] = useState(false)
  const [meldung, setMeldung] = useState<string | null>(null)
  const [fehler, setFehler] = useState<string | null>(null)
  const [mailSenden, setMailSenden] = useState(true)
  const [notiz, setNotiz] = useState('')
  const [notizGespeichert, setNotizGespeichert] = useState(false)

  const laden = useCallback(async () => {
    if (!id) return
    const [{ data: b }, { data: d }, { data: z }] = await Promise.all([
      supabase.from('buchungen').select('*').eq('id', id).maybeSingle(),
      supabase.from('dokumente').select('*').eq('buchung_id', id).order('created_at', { ascending: true }),
      supabase.from('zahlungen').select('*').eq('buchung_id', id).order('eingegangen_am', { ascending: true }),
    ])
    if (!b) { setNichtGefunden(true); return }
    setBuchung(b as Buchung)
    setNotiz((b as Buchung).notizen ?? '')
    setDokumente((d as Dokument[]) ?? [])
    setZahlungen((z as Zahlung[]) ?? [])
  }, [id])

  useEffect(() => { laden() }, [laden])

  if (nichtGefunden) return <p className="leer">Buchung nicht gefunden. <Link to="/buchungen">Zur Liste</Link></p>
  if (!buchung) return <p className="leer">Wird geladen …</p>
  if (istAlteStrecke(buchung)) return <AnfrageDetail />

  const b = buchung
  const s = b.status
  const rechnungen = dokumente.filter((d) => d.typ !== 'angebot' && d.typ !== 'stornorechnung')
  const hatStorno = dokumente.some((d) => d.typ === 'stornorechnung')
  const erstRechnung = rechnungen[0] ?? null
  const reservierungLaeuft = s === 'reserviert' && !!b.reserviert_bis && Date.parse(b.reserviert_bis) > Date.now()

  // Welche Zahlung wäre als Nächstes per Überweisung zu erfassen?
  let offeneZahlung: { art: Zahlung['art']; betrag: number } | null = null
  if (s === 'reserviert' && erstRechnung) {
    const art = erstRechnung.typ === 'abschlussrechnung' ? 'voll' : 'anzahlung'
    offeneZahlung = { art, betrag: art === 'voll' ? Number(b.gesamtpreis_eur) : Number(b.anzahlung_eur ?? 0) }
  } else if (s === 'angezahlt' && Number(b.rest_eur ?? 0) > 0) {
    offeneZahlung = { art: 'rest', betrag: Number(b.rest_eur) }
  }

  const kannStornieren = !hatStorno && (s === 'angezahlt' || s === 'bezahlt' || (s === 'reserviert' && rechnungen.length > 0))
  // Erstattung ohne Storno: z. B. Zahlung kam an, obwohl der Zeitraum inzwischen belegt war (Klärungsfall).
  const kannNurErstatten = !kannStornieren && zahlungen.some((z) => z.betrag - z.erstattet_eur > 0.004)
    && (s === 'abgelehnt' || (s === 'reserviert' && rechnungen.length === 0) || !!b.klaerung)
  const kannFreigeben = s === 'reserviert' && rechnungen.length === 0

  async function aktion(body: Record<string, unknown>, erfolg: (r: Record<string, unknown>) => string) {
    setLaeuft(true); setFehler(null); setMeldung(null)
    try {
      const r = await rufeFunktion('buchung-eintragen', body)
      setMeldung(erfolg(r))
      setDialog(null)
      await laden()
    } catch (err) {
      setFehler(err instanceof Error ? err.message : String(err))
    }
    setLaeuft(false)
  }

  async function klaerungErledigt() {
    const { error } = await supabase.from('buchungen').update({ klaerung: null }).eq('id', b.id)
    if (error) setFehler(error.message); else laden()
  }

  async function notizSpeichern() {
    const { error } = await supabase.from('buchungen').update({ notizen: notiz.trim() || null }).eq('id', b.id)
    if (error) setFehler(error.message)
    else { setNotizGespeichert(true); setTimeout(() => setNotizGespeichert(false), 2000) }
  }

  async function pdfLaden(d: Dokument) {
    try { await downloadArchiviertesPdf(d) } catch (err) { setFehler('PDF konnte nicht geladen werden: ' + (err instanceof Error ? err.message : String(err))) }
  }

  // --- Ein Satz zum Stand der Dinge ---
  let stand = ''
  if (s === 'reserviert' && rechnungen.length === 0) {
    stand = reservierungLaeuft
      ? `Der Gast ist gerade im Bezahlvorgang. Reserviert bis ${new Date(b.reserviert_bis!).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr.`
      : 'Die Reservierungsfrist ist abgelaufen. Der Zeitraum wird in Kürze automatisch wieder freigegeben.'
  } else if (s === 'reserviert') {
    stand = `Telefonbuchung: Rechnung ${erstRechnung!.nummer} ist verschickt, die Überweisung steht noch aus. Der Zeitraum bleibt bis zur Anreise reserviert.`
  } else if (s === 'angezahlt') {
    stand = b.rest_link_gesendet_am
      ? `Anzahlung ist da. Zahlungslink für den Rest (${eur(Number(b.rest_eur ?? 0))}) ging am ${zeitpunktDE(b.rest_link_gesendet_am)} raus${b.rest_erinnert_am ? `, Erinnerung am ${zeitpunktDE(b.rest_erinnert_am)}` : ''}.`
      : `Anzahlung ist da. Der Zahlungslink für den Rest (${eur(Number(b.rest_eur ?? 0))}) geht automatisch am ${datumDE(b.rest_faellig_am)} raus.`
  } else if (s === 'bezahlt') {
    stand = 'Vollständig bezahlt. Nach der Abreise wird die Buchung automatisch abgeschlossen.'
  } else if (s === 'abgeschlossen') {
    stand = 'Aufenthalt vorbei, Buchung abgeschlossen.'
  } else if (s === 'storniert') {
    stand = `Storniert am ${zeitpunktDE(b.storniert_am)}.${Number(b.erstattet_eur) > 0 ? ` Erstattet: ${eur(Number(b.erstattet_eur))}.` : ''}`
  } else if (s === 'abgelehnt') {
    stand = `Nicht zustande gekommen: ${ABLEHNUNGSGRUND_LABEL[b.ablehnungsgrund ?? ''] ?? b.ablehnungsgrund ?? 'ohne Angabe'}.`
  }

  return (
    <>
      <p style={{ margin: '0 0 12px' }}><Link to="/buchungen">← Alle Buchungen</Link></p>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>{b.vorname} {b.nachname}</h2>
        <StatusBadge status={s} />
      </div>
      <p className="text-hinweis" style={{ marginTop: 6 }}>{stand}</p>

      {b.klaerung && (
        <div className="klaerung">
          <strong>Bitte prüfen:</strong> {b.klaerung}
          <div style={{ marginTop: 8 }}>
            <button className="btn-klein" onClick={klaerungErledigt}>Als geklärt markieren</button>
          </div>
        </div>
      )}
      {meldung && <div className="hinweis">{meldung}</div>}
      {fehler && <div className="warnung">{fehler}</div>}

      {(offeneZahlung || kannStornieren || kannNurErstatten || kannFreigeben) && (
        <div className="card" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          {offeneZahlung && (
            <button className="btn-primary" onClick={() => { setMailSenden(true); setDialog('zahlung') }}>
              {offeneZahlung.art === 'rest' ? 'Restzahlung per Überweisung erfassen' : 'Zahlungseingang erfassen'}
            </button>
          )}
          {kannFreigeben && <button onClick={() => setDialog('freigeben')}>Reservierung freigeben</button>}
          {kannStornieren && <button className="btn-gefahr" onClick={() => setDialog('storno')}>Stornieren …</button>}
          {kannNurErstatten && <button className="btn-gefahr" onClick={() => setDialog('storno')}>Zahlung erstatten …</button>}
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Aufenthalt</h3>
        <table className="daten-tabelle">
          <tbody>
            <tr><td>Zeitraum</td><td>{datumDE(b.anreise)} – {datumDE(b.abreise)} ({b.naechte} {b.naechte === 1 ? 'Nacht' : 'Nächte'})</td></tr>
            <tr><td>Personen</td><td>{b.personen}</td></tr>
            <tr><td>E-Mail</td><td><a href={`mailto:${b.email}`}>{b.email}</a></td></tr>
            <tr><td>Telefon</td><td>{b.telefon ? <a href={`tel:${b.telefon}`}>{b.telefon}</a> : '–'}</td></tr>
            <tr><td>Eingang</td><td>{zeitpunktDE(b.created_at)} · {QUELLE_LABEL[b.quelle] ?? b.quelle}{b.zahlungsart ? ` · ${b.zahlungsart === 'stripe' ? 'Online-Zahlung' : 'Überweisung'}` : ''}</td></tr>
            <tr><td>AGB bestätigt</td><td>{b.agb_bestaetigt_am ? zeitpunktDE(b.agb_bestaetigt_am) : '–'}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Preis und Zahlplan</h3>
        <table>
          <tbody>
            {(b.positionen ?? []).map((p, i) => (
              <tr key={i}><td>{p.bezeichnung}</td><td className="rechts">{eur(p.betrag)}</td></tr>
            ))}
            <tr><td><strong>Gesamt</strong></td><td className="rechts"><strong>{b.gesamtpreis_eur != null ? eur(b.gesamtpreis_eur) : '–'}</strong></td></tr>
            {b.anzahlung_eur != null && Number(b.rest_eur ?? 0) > 0 && (
              <>
                <tr><td>Anzahlung bei Buchung</td><td className="rechts">{eur(Number(b.anzahlung_eur))}</td></tr>
                <tr><td>Rest, Zahlungslink ab {datumDE(b.rest_faellig_am)}</td><td className="rechts">{eur(Number(b.rest_eur))}</td></tr>
              </>
            )}
            {b.anzahlung_eur != null && Number(b.rest_eur ?? 0) === 0 && (
              <tr><td colSpan={2} className="text-klein">Voller Betrag bei Buchung (Anreise weniger als 14 Tage entfernt).</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Zahlungen</h3>
        {zahlungen.length === 0 ? <p className="text-hinweis" style={{ margin: 0 }}>Noch keine Zahlung eingegangen.</p> : (
          <table>
            <thead><tr><th>Eingang</th><th>Art</th><th>Weg</th><th className="rechts">Betrag</th><th className="rechts">Erstattet</th></tr></thead>
            <tbody>
              {zahlungen.map((z) => (
                <tr key={z.id}>
                  <td>{zeitpunktDE(z.eingegangen_am)}</td>
                  <td>{ART_LABEL[z.art]}</td>
                  <td>{METHODE_LABEL[z.methode]}</td>
                  <td className="rechts">{eur(Number(z.betrag))}</td>
                  <td className="rechts">{Number(z.erstattet_eur) > 0 ? eur(Number(z.erstattet_eur)) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Dokumente</h3>
        {dokumente.length === 0 ? <p className="text-hinweis" style={{ margin: 0 }}>Noch keine Dokumente.</p> : (
          <table>
            <tbody>
              {dokumente.map((d) => (
                <tr key={d.id}>
                  <td>{TYP_LABEL[d.typ] ?? d.typ}{d.meta?.art === 'rest' ? ' (Rest)' : ''}</td>
                  <td>{d.nummer}</td>
                  <td>{datumDE(d.datum)}</td>
                  <td className="rechts">{eur(Number(d.gesamt))}</td>
                  <td className="text-klein">{d.versendet_am ? `versendet ${zeitpunktDE(d.versendet_am)}` : 'nicht versendet'}</td>
                  <td className="rechts">
                    {d.pdf_path ? <button className="btn-klein" onClick={() => pdfLaden(d)}>PDF</button> : <span className="text-klein">PDF fehlt</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Interne Notiz</h3>
        <textarea rows={3} value={notiz} onChange={(e) => setNotiz(e.target.value)} placeholder="Nur für Sie sichtbar, z. B. Ankunftszeit oder Absprachen" />
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
          <button className="btn-klein" onClick={notizSpeichern} disabled={notiz === (b.notizen ?? '')}>Notiz speichern</button>
          {notizGespeichert && <span style={{ color: 'var(--gruen)', fontSize: 13 }}>Gespeichert.</span>}
        </div>
      </div>

      {dialog === 'zahlung' && offeneZahlung && (
        <div className="dialog-hintergrund" onClick={() => !laeuft && setDialog(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h2>{offeneZahlung.art === 'rest' ? 'Restzahlung erfassen' : 'Zahlungseingang erfassen'}</h2>
            <p>
              Ist die Überweisung über <strong>{eur(offeneZahlung.betrag)}</strong> ({ART_LABEL[offeneZahlung.art]}) auf dem Konto eingegangen?
            </p>
            <p className="text-hinweis">
              {offeneZahlung.art === 'rest'
                ? 'Die Buchung wird auf „Bezahlt“ gesetzt, die Abschlussrechnung erstellt.'
                : `Die Buchung wird fest gebucht. Die Rechnung ${erstRechnung?.nummer ?? ''} wird als bezahlt verbucht, es entsteht keine neue Rechnungsnummer.`}
            </p>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={mailSenden} onChange={(e) => setMailSenden(e.target.checked)} />
              {offeneZahlung.art === 'rest' ? 'Gast per E-Mail informieren (mit Abschlussrechnung)' : 'Buchungsbestätigung an den Gast senden'}
            </label>
            {fehler && <div className="warnung">{fehler}</div>}
            <div className="dialog-aktionen">
              <button onClick={() => setDialog(null)} disabled={laeuft}>Abbrechen</button>
              <button className="btn-primary" disabled={laeuft} onClick={() => aktion(
                { aktion: 'zahlung_erfassen', buchung_id: b.id, art: offeneZahlung!.art, mail: mailSenden },
                (r) => `Zahlung über ${eur(Number(r.betrag))} verbucht${r.rechnung ? `, Rechnung ${r.rechnung}` : ''}.`,
              )}>
                {laeuft ? 'Wird verbucht …' : 'Zahlung verbuchen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {dialog === 'freigeben' && (
        <div className="dialog-hintergrund" onClick={() => !laeuft && setDialog(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h2>Reservierung freigeben?</h2>
            <p>Der Zeitraum {datumDE(b.anreise)} – {datumDE(b.abreise)} wird sofort wieder buchbar. Ein noch offener Bezahlvorgang des Gastes wird beendet.</p>
            {fehler && <div className="warnung">{fehler}</div>}
            <div className="dialog-aktionen">
              <button onClick={() => setDialog(null)} disabled={laeuft}>Abbrechen</button>
              <button className="btn-primary" disabled={laeuft} onClick={() => aktion(
                { aktion: 'freigeben', buchung_id: b.id },
                () => 'Reservierung freigegeben, der Zeitraum ist wieder buchbar.',
              )}>
                {laeuft ? 'Wird freigegeben …' : 'Freigeben'}
              </button>
            </div>
          </div>
        </div>
      )}

      {dialog === 'storno' && (
        <StornoNeuDialog
          buchung={b}
          onSchliessen={() => setDialog(null)}
          onFertig={(text) => { setDialog(null); setMeldung(text); laden() }}
        />
      )}
    </>
  )
}

import { useEffect, useState } from 'react'
import { ladeEinstellungen, speichereEinstellung } from '../lib/einstellungen'
import { supabase } from '../lib/supabase'
import { saisonPreiseFuer } from '../lib/preisberechnung'
import { heuteISO } from '../lib/format'
import { MAIL_VORLAGEN_INFO, MAIL_SPRACHEN } from '../lib/mailVorlagen'
import PasswortAendern from '../components/PasswortAendern'
import MailTest from '../components/MailTest'
import Benutzer from './Benutzer'
import type { Einstellungen as EinstellungenTyp } from '../lib/types'
import type { MailVorlagen } from '../lib/mailVorlagen'
import { STANDARD_VORLAGEN, VORLAGEN_INFO, type VorlageName } from '../../../supabase/functions/_shared/mailtexte.ts'

/** Zahlenfeld der Buchungsstrecke (ganze Zahlen). */
function ZahlFeld({ label, wert, onWert, hinweis }: { label: string; wert: number; onWert: (z: number) => void; hinweis?: string }) {
  return (
    <div>
      <label>{label}</label>
      <input type="number" step="1" value={wert} onChange={(ev) => { const z = parseInt(ev.target.value, 10); if (!isNaN(z)) onWert(z) }} />
      {hinweis && <p className="text-klein" style={{ margin: '4px 0 0' }}>{hinweis}</p>}
    </div>
  )
}

export default function Einstellungen() {
  const [e, setE] = useState<EinstellungenTyp | null>(null)
  const [meldung, setMeldung] = useState<string | null>(null)
  const [fehler, setFehler] = useState<string | null>(null)
  const [laedt, setLaedt] = useState(false)
  const [mailSprache, setMailSprache] = useState<'de' | 'en' | 'gr'>('de')
  const [syncStatus, setSyncStatus] = useState<string | null>(null)

  // Export-Schlüssel steht in den Kalender-URLs bei Booking/Airbnb und gibt nur
  // „Belegt"-Zeiträume heraus (die /belegung ohnehin öffentlich zeigt).
  const ICAL_KEY = '015681fdb57dfca7aaf38572f463bbcd'
  const icalExportUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ical?key=${ICAL_KEY}`

  async function jetztSynchronisieren() {
    setSyncStatus('Synchronisiere …')
    try {
      // Login-Token des Admins statt Schlüssel (ical-sync prüft den User).
      const { data: j, error } = await supabase.functions.invoke('ical-sync', { body: {} })
      setSyncStatus(!error
        ? `✓ Booking: ${j?.booking ?? '–'} · Airbnb: ${j?.airbnb ?? '–'}`
        : `✗ Fehler: ${error.message}`)
    } catch (err) {
      setSyncStatus('✗ ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  useEffect(() => {
    ladeEinstellungen().then(setE).catch(() => setFehler('Einstellungen konnten nicht geladen werden.'))
  }, [])

  if (!e) return <p className="leer">{fehler ?? 'Wird geladen …'}</p>

  function set<K extends keyof EinstellungenTyp>(key: K, value: EinstellungenTyp[K]) {
    setE((alt) => (alt ? { ...alt, [key]: value } : alt))
  }

  async function speichern() {
    if (!e) return
    if (e.preis_perioden.some((p) => !p.ab)) {
      setFehler('Bitte für jede Preisperiode ein „gültig ab"-Datum angeben.')
      return
    }
    setLaedt(true)
    setMeldung(null)
    setFehler(null)
    try {
      // saison_preise mit dem heute gültigen Stand synchron halten — so zeigt
      // auch das (noch nicht neu eingebundene) alte Website-Widget aktuelle Preise.
      const zuSpeichern: EinstellungenTyp = { ...e, saison_preise: saisonPreiseFuer(heuteISO(), e) }
      for (const key of Object.keys(zuSpeichern) as (keyof EinstellungenTyp)[]) {
        await speichereEinstellung(key, zuSpeichern[key])
      }
      setE(zuSpeichern)
      setMeldung('Einstellungen gespeichert.')
    } catch (err) {
      setFehler('Speichern fehlgeschlagen: ' + (err instanceof Error ? err.message : String(err)))
    }
    setLaedt(false)
  }

  function periodePreisAendern(pi: number, saison: number, spalte: 0 | 1, wert: string) {
    const p = parseFloat(wert.replace(',', '.'))
    if (isNaN(p)) return
    const perioden = e!.preis_perioden.map((per) => ({ ...per, saison_preise: per.saison_preise.map((r) => [...r]) }))
    perioden[pi].saison_preise[saison][spalte] = p
    set('preis_perioden', perioden)
  }

  function periodeDatumAendern(pi: number, wert: string) {
    const perioden = e!.preis_perioden.map((per) => ({ ...per, saison_preise: per.saison_preise.map((r) => [...r]) }))
    perioden[pi].ab = wert
    set('preis_perioden', perioden)
  }

  function periodeHinzufuegen() {
    const letzte = e!.preis_perioden[e!.preis_perioden.length - 1]
    // Preise der letzten Periode als Startwert kopieren (dann anpassen).
    set('preis_perioden', [...e!.preis_perioden, { ab: '', saison_preise: letzte.saison_preise.map((r) => [...r]) }])
  }

  function periodeEntfernen(pi: number) {
    if (e!.preis_perioden.length <= 1) return
    set('preis_perioden', e!.preis_perioden.filter((_, i) => i !== pi))
  }

  function stufeAendern(index: number, feld: 'min_tage' | 'prozent', wert: string) {
    const z = parseInt(wert, 10)
    if (isNaN(z)) return
    const kopie = e!.storno_stufen.map((s) => ({ ...s }))
    kopie[index][feld] = z
    set('storno_stufen', kopie)
  }

  function anbieterAendern(feld: keyof EinstellungenTyp['anbieter'], wert: string) {
    set('anbieter', { ...e!.anbieter, [feld]: wert })
  }

  /** Eigener Text der neuen Gast-Mails; identisch mit dem Standard = kein eigener Text. */
  function mailTextAendern(name: VorlageName, feld: 'betreff' | 'text', wert: string) {
    const alt = e!.mail_texte?.[name] ?? { betreff: '', text: '' }
    const neu = { ...alt, [feld]: wert === STANDARD_VORLAGEN[name][feld] ? '' : wert }
    const texte = { ...(e!.mail_texte ?? {}) }
    if (!neu.betreff && !neu.text) delete texte[name]
    else texte[name] = neu
    set('mail_texte', texte)
  }

  function mailTextZuruecksetzen(name: VorlageName) {
    const texte = { ...(e!.mail_texte ?? {}) }
    delete texte[name]
    set('mail_texte', texte)
  }

  function vorlageAendern(key: keyof MailVorlagen, feld: 'betreff' | 'text', wert: string) {
    const alle = e!.mail_vorlagen
    const satz = alle[mailSprache]
    set('mail_vorlagen', {
      ...alle,
      [mailSprache]: { ...satz, [key]: { ...satz[key], [feld]: wert } },
    })
  }

  const ibanFehlt = !e.anbieter.iban

  // Index der aktuell gültigen Preisperiode (größtes „ab" <= heute)
  const heuteStr = new Date().toISOString().slice(0, 10)
  const aktivePeriode = e.preis_perioden.reduce((best, per, i) =>
    per.ab && per.ab <= heuteStr && (best === -1 || per.ab >= e.preis_perioden[best].ab) ? i : best, -1)

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Einstellungen</h2>

      <h3 className="gruppe-titel">Preise &amp; Konditionen</h3>
      <details className="card akkordeon">
        <summary>Saisonpreise (€ pro Person und Nacht)</summary>
        <p style={{ fontSize: 13, color: 'var(--grau)', marginTop: 0 }}>
          Preise gelten jeweils <strong>ab</strong> dem angegebenen Datum. Für eine Preisänderung
          (z. B. ab 01.01.2027) unten eine <strong>neue Preisperiode</strong> hinzufügen. Jede Nacht
          wird automatisch mit dem an ihrem Datum gültigen Preis berechnet — auch über den Jahreswechsel.
          Bereits erstellte Angebote bleiben unverändert.
        </p>
        {e.preis_perioden.map((periode, pi) => (
          <div
            key={pi}
            style={{
              borderTop: pi ? '1px solid var(--linie, #e2ddd6)' : 'none',
              paddingTop: pi ? 18 : 0,
              marginTop: pi ? 18 : 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
              <label style={{ margin: 0 }}>Gültig ab</label>
              <input type="date" style={{ maxWidth: 175 }} value={periode.ab} onChange={(ev) => periodeDatumAendern(pi, ev.target.value)} />
              {pi === aktivePeriode && <span className="badge-aktuell">gilt aktuell</span>}
              {e.preis_perioden.length > 1 && (
                <button className="btn-klein" onClick={() => periodeEntfernen(pi)}>Periode entfernen</button>
              )}
            </div>
            <table style={{ maxWidth: 560 }}>
              <thead>
                <tr>
                  <th>Saison</th>
                  <th className="rechts">bis {e.personen_schwelle - 1} Pers.</th>
                  <th className="rechts">ab {e.personen_schwelle} Pers.</th>
                </tr>
              </thead>
              <tbody>
                {e.saison_namen.map((name, s) => (
                  <tr key={s}>
                    <td>{name}</td>
                    <td><input type="number" step="1" style={{ textAlign: 'right' }} value={periode.saison_preise[s][0]} onChange={(ev) => periodePreisAendern(pi, s, 0, ev.target.value)} /></td>
                    <td><input type="number" step="1" style={{ textAlign: 'right' }} value={periode.saison_preise[s][1]} onChange={(ev) => periodePreisAendern(pi, s, 1, ev.target.value)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <button className="btn-klein" style={{ marginTop: 16 }} onClick={periodeHinzufuegen}>+ Preisperiode hinzufügen</button>
      </details>

      <details className="card akkordeon">
        <summary>Nebenkosten &amp; Fristen</summary>
        <div className="zeile">
          <div>
            <label>Endreinigung €</label>
            <input type="number" step="1" value={e.endreinigung_eur}
              onChange={(ev) => { const z = parseFloat(ev.target.value); if (!isNaN(z)) set('endreinigung_eur', z) }} />
          </div>
          <div>
            <label>Anzahlung Standard %</label>
            <input type="number" step="1" value={e.anzahlung_prozent_default}
              onChange={(ev) => { const z = parseFloat(ev.target.value); if (!isNaN(z)) set('anzahlung_prozent_default', z) }} />
          </div>
          <div>
            <label>Angebot gültig (Tage)</label>
            <input type="number" step="1" value={e.angebot_gueltig_tage}
              onChange={(ev) => { const z = parseInt(ev.target.value, 10); if (!isNaN(z)) set('angebot_gueltig_tage', z) }} />
          </div>
        </div>
        <p className="text-klein" style={{ margin: '12px 0 4px' }}><strong>Nur alte Anfrage-Strecke</strong> (bis zur Umstellung der Website):</p>
        <div className="zeile">
          <div>
            <label>Abschlussrechnung fällig (Tage vor Anreise)</label>
            <input type="number" step="1" value={e.abschlussrechnung_tage_vorher}
              onChange={(ev) => { const z = parseInt(ev.target.value, 10); if (!isNaN(z)) set('abschlussrechnung_tage_vorher', z) }} />
          </div>
          <div>
            <label>Restzahlung fällig (Tage vor Anreise)</label>
            <input type="number" step="1" value={e.restzahlung_faellig_tage}
              onChange={(ev) => { const z = parseInt(ev.target.value, 10); if (!isNaN(z)) set('restzahlung_faellig_tage', z) }} />
          </div>
        </div>
        <p style={{ fontSize: 13, color: 'var(--grau)', marginBottom: 0 }}>
          14 / 7 heißt: Die Abschlussrechnung wird 14 Tage vor Anreise fällig (Erinnerung), das Zahlungsziel liegt 7 Tage vor Anreise.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 16 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={e.sofortangebot_aktiv !== false}
            onChange={(ev) => set('sofortangebot_aktiv', ev.target.checked)} />
          <strong>Sofortangebot:</strong> Website-Anfragen automatisch ein Angebot senden
        </label>
        <p style={{ fontSize: 13, color: 'var(--grau)', marginBottom: 0 }}>
          Ist der Zeitraum frei und die Anreise mindestens 2 Tage entfernt, bekommt der Gast sofort das Angebot mit „Angebot annehmen“-Button
          (Preis aus den Einstellungen, Gültigkeit wie oben, höchstens bis zum Tag vor der Anreise). Belegte oder sehr kurzfristige Anfragen bleiben „Neu“
          und landen bei dir. In der Mail „Neue Anfrage“ steht jeweils, ob das Angebot raus ist.
        </p>
      </details>

      <details className="card akkordeon">
        <summary>Buchungsregeln und Zahlung</summary>
        <div className="zeile">
          <ZahlFeld label="Mindestaufenthalt (Nächte)" wert={e.mindest_naechte} onWert={(z) => set('mindest_naechte', z)} />
          <ZahlFeld label="Vorlauf (Tage bis Anreise)" wert={e.vorlauf_tage} onWert={(z) => set('vorlauf_tage', z)} hinweis="1 = frühestens morgen" />
          <ZahlFeld label="Höchstens Personen" wert={e.max_personen} onWert={(z) => set('max_personen', z)} />
        </div>
        <div className="zeile">
          <ZahlFeld label="Restzahlung (Tage vor Anreise)" wert={e.restzahlung_tage_vorher} onWert={(z) => set('restzahlung_tage_vorher', z)}
            hinweis="An diesem Tag geht der Zahlungslink raus. Wer später bucht, zahlt sofort den vollen Betrag." />
          <ZahlFeld label="Erinnerung Rest nach (Tagen)" wert={e.rest_erinnerung_tage} onWert={(z) => set('rest_erinnerung_tage', z)} />
          <ZahlFeld label="Hinweis an Sie (Tage vor Anreise)" wert={e.rest_hinweis_tage_vor_anreise} onWert={(z) => set('rest_hinweis_tage_vor_anreise', z)}
            hinweis="Ist der Rest dann noch offen, bekommen Sie eine E-Mail." />
        </div>
        <div className="zeile">
          <ZahlFeld label="Reservierung beim Bezahlen (Minuten)" wert={e.reservierung_minuten} onWert={(z) => set('reservierung_minuten', z)}
            hinweis="Mindestens 30 (Vorgabe von Stripe)." />
          <ZahlFeld label="Zahlungsziel Überweisung (Tage)" wert={e.ueberweisung_frist_tage} onWert={(z) => set('ueberweisung_frist_tage', z)}
            hinweis="Für Telefonbuchungen, spätestens Tag vor Anreise." />
          <div />
        </div>
        <p className="text-klein">Die Anzahlung in Prozent steht oben unter „Nebenkosten &amp; Fristen“.</p>
        <div className="zeile">
          <div>
            <label>Verkäufer auf allen Dokumenten</label>
            <input value={e.verkaeufer} onChange={(ev) => set('verkaeufer', ev.target.value)} />
          </div>
          <div>
            <label>Hinweise an (E-Mail)</label>
            <input type="email" value={e.benachrichtigung_email} placeholder="leer = Hauspostfach" onChange={(ev) => set('benachrichtigung_email', ev.target.value.trim())} />
          </div>
        </div>
        <div className="zeile">
          <div><label>Link AGB</label><input value={e.agb_url} onChange={(ev) => set('agb_url', ev.target.value.trim())} /></div>
        </div>
        <div className="zeile">
          <div><label>Seite nach erfolgreicher Zahlung</label><input value={e.buchung_erfolg_url} onChange={(ev) => set('buchung_erfolg_url', ev.target.value.trim())} /></div>
          <div><label>Seite nach Abbruch</label><input value={e.buchung_abbruch_url} onChange={(ev) => set('buchung_abbruch_url', ev.target.value.trim())} /></div>
        </div>
      </details>

      <details className="card akkordeon">
        <summary>Storno-Staffel</summary>
        <table style={{ maxWidth: 460 }}>
          <thead>
            <tr><th>Ab Tagen vor Anreise</th><th className="rechts">Gebühr %</th></tr>
          </thead>
          <tbody>
            {e.storno_stufen.map((stufe, i) => (
              <tr key={i}>
                <td><input type="number" step="1" value={stufe.min_tage} onChange={(ev) => stufeAendern(i, 'min_tage', ev.target.value)} /></td>
                <td><input type="number" step="1" style={{ textAlign: 'right' }} value={stufe.prozent} onChange={(ev) => stufeAendern(i, 'prozent', ev.target.value)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ fontSize: 13, color: 'var(--grau)' }}>
          Gelesen von oben nach unten: Es gilt die erste Stufe, deren „ab Tagen" erreicht ist.
          Beispiel: 60 → 20 % heißt „60 Tage oder mehr vor Anreise: 20 %".
        </p>
      </details>

      <h3 className="gruppe-titel">E-Mail-Texte</h3>
      <details className="card akkordeon">
        <summary>E-Mail-Texte der Buchung</summary>
        <p style={{ fontSize: 13, color: 'var(--grau)', marginTop: 0 }}>
          Diese Mails verschickt das System automatisch. Platzhalter in geschweiften Klammern werden beim Versand ersetzt,
          <strong> **Text**</strong> wird fett, eine Leerzeile beginnt einen neuen Absatz. Signatur mit Logo und Kontaktdaten wird automatisch angehängt.
          Solange Sie nichts ändern, gilt der Standardtext.
        </p>
        {(Object.keys(VORLAGEN_INFO) as VorlageName[]).map((name) => {
          const info = VORLAGEN_INFO[name]
          const eigen = e.mail_texte?.[name]
          const betreff = eigen?.betreff || STANDARD_VORLAGEN[name].betreff
          const text = eigen?.text || STANDARD_VORLAGEN[name].text
          return (
            <details key={name} className="unter-akkordeon">
              <summary>{info.label}{eigen ? ' · eigener Text' : ''}</summary>
              <p style={{ fontSize: 12.5, color: 'var(--grau)', margin: '8px 0' }}>
                Wird versendet {info.wann}. Platzhalter: {info.platzhalter.map((p) => `{${p}}`).join(' · ')}
              </p>
              <label>Betreff</label>
              <input value={betreff} onChange={(ev) => mailTextAendern(name, 'betreff', ev.target.value)} />
              <label style={{ marginTop: 8 }}>Text</label>
              <textarea rows={11} value={text} onChange={(ev) => mailTextAendern(name, 'text', ev.target.value)} />
              {eigen && <button className="btn-klein" style={{ marginTop: 8 }} onClick={() => mailTextZuruecksetzen(name)}>Standardtext wiederherstellen</button>}
            </details>
          )
        })}
      </details>

      <details className="card akkordeon">
        <summary>E-Mail-Texte der alten Anfrage-Strecke (bis zur Umstellung)</summary>
        <p style={{ fontSize: 13, color: 'var(--grau)', marginTop: 0 }}>
          Platzhalter in geschweiften Klammern werden beim Versand automatisch ersetzt.
          <strong> **Text**</strong> wird fett dargestellt, eine Leerzeile beginnt einen neuen Absatz.
          Anrede und Grußformel gehören mit in den Text; die Signatur (Logo &amp; Kontaktdaten) wird automatisch angehängt.
          Jede Anfrage erhält die Mails in ihrer Sprache — unten die Sprache wählen und die Texte pflegen.
        </p>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          {MAIL_SPRACHEN.map((sp) => (
            <button
              key={sp.code}
              className={mailSprache === sp.code ? 'btn-primary btn-klein' : 'btn-klein'}
              onClick={() => setMailSprache(sp.code)}
            >
              {sp.label}
            </button>
          ))}
        </div>
        {(Object.keys(MAIL_VORLAGEN_INFO) as (keyof MailVorlagen)[]).map((key) => {
          const info = MAIL_VORLAGEN_INFO[key]
          const vorlage = e.mail_vorlagen[mailSprache][key]
          return (
            <details key={key + mailSprache} className="unter-akkordeon">
              <summary>{info.label}</summary>
              <p style={{ fontSize: 12.5, color: 'var(--grau)', margin: '8px 0' }}>
                Wird versendet {info.wann}. Platzhalter: {info.platzhalter.map((p) => `{${p}}`).join(' · ')}
              </p>
              <label>Betreff</label>
              <input value={vorlage.betreff} onChange={(ev) => vorlageAendern(key, 'betreff', ev.target.value)} />
              <label style={{ marginTop: 8 }}>Text</label>
              <textarea rows={9} value={vorlage.text} onChange={(ev) => vorlageAendern(key, 'text', ev.target.value)} />
            </details>
          )
        })}
      </details>

      <h3 className="gruppe-titel">Konto &amp; Technik</h3>
      <details className="card akkordeon">
        <summary>Anbieterdaten (erscheinen auf allen PDFs){ibanFehlt ? ' — ⚠ IBAN fehlt' : ''}</summary>
        {ibanFehlt && (
          <div className="warnung">Noch keine IBAN hinterlegt — Rechnungen werden ohne Bankverbindung erstellt!</div>
        )}
        <div className="zeile">
          <div><label>Objektname</label><input value={e.anbieter.name} onChange={(ev) => anbieterAendern('name', ev.target.value)} /></div>
          <div><label>Inhaber / Firma</label><input value={e.anbieter.inhaber} onChange={(ev) => anbieterAendern('inhaber', ev.target.value)} /></div>
        </div>
        <div className="zeile">
          <div><label>Straße</label><input value={e.anbieter.strasse} onChange={(ev) => anbieterAendern('strasse', ev.target.value)} /></div>
          <div><label>PLZ / Ort</label><input value={e.anbieter.ort} onChange={(ev) => anbieterAendern('ort', ev.target.value)} /></div>
          <div><label>Land</label><input value={e.anbieter.land} onChange={(ev) => anbieterAendern('land', ev.target.value)} /></div>
        </div>
        <div className="zeile">
          <div><label>Telefon</label><input value={e.anbieter.telefon} onChange={(ev) => anbieterAendern('telefon', ev.target.value)} /></div>
          <div><label>E-Mail</label><input value={e.anbieter.email} onChange={(ev) => anbieterAendern('email', ev.target.value)} /></div>
          <div><label>Web</label><input value={e.anbieter.web} onChange={(ev) => anbieterAendern('web', ev.target.value)} /></div>
        </div>
        <div className="zeile">
          <div><label>Bank</label><input value={e.anbieter.bank} onChange={(ev) => anbieterAendern('bank', ev.target.value)} /></div>
          <div><label>IBAN</label><input value={e.anbieter.iban} onChange={(ev) => anbieterAendern('iban', ev.target.value)} /></div>
          <div><label>BIC</label><input value={e.anbieter.bic} onChange={(ev) => anbieterAendern('bic', ev.target.value)} /></div>
        </div>
        <div className="zeile">
          <div>
            <label>Link „Bewertung schreiben" (Google)</label>
            <input value={e.anbieter.bewertung_url ?? ''} placeholder="https://g.page/r/…/review" onChange={(ev) => anbieterAendern('bewertung_url', ev.target.value.trim())} />
            <p className="text-hinweis" style={{ margin: '4px 0 0' }}>
              Nach dem Absenden des Feedbacks sehen alle Gäste einen Button zu diesem Link (bewusst unabhängig von der Sternezahl, Google verbietet gezieltes Weiterleiten nur zufriedener Gäste). Leer lassen = kein Button.
              Den Link finden Sie im Google-Unternehmensprofil unter „Rezensionen erhalten".
            </p>
          </div>
        </div>
      </details>

      <details className="card akkordeon">
        <summary>Kalender-Sync (Booking / Airbnb)</summary>
        <p style={{ fontSize: 13, color: 'var(--grau)', marginTop: 0 }}>
          Belegungen werden per iCal in <strong>beide Richtungen</strong> abgeglichen: Buchungen von den Portalen
          sperren automatisch euren Website-Kalender (Import läuft alle 15 Minuten), und die Portale können eure
          Direktbuchungen über die Export-URL unten blocken. Hinweis: iCal ist verzögert — die Portale
          aktualisieren nur alle paar Stunden.
        </p>
        <div className="zeile">
          <div>
            <label>Booking.com iCal-URL (Export aus dem Booking-Extranet)</label>
            <input
              placeholder="https://ical.booking.com/v1/export?t=…"
              value={e.ical_feeds.booking}
              onChange={(ev) => set('ical_feeds', { ...e.ical_feeds, booking: ev.target.value.trim() })}
            />
          </div>
        </div>
        <div className="zeile">
          <div>
            <label>Airbnb iCal-URL (Kalender exportieren im Airbnb-Konto)</label>
            <input
              placeholder="https://www.airbnb.com/calendar/ical/….ics"
              value={e.ical_feeds.airbnb}
              onChange={(ev) => set('ical_feeds', { ...e.ical_feeds, airbnb: ev.target.value.trim() })}
            />
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
          <button className="btn-klein" onClick={jetztSynchronisieren}>⟳ Jetzt synchronisieren</button>
          <span style={{ fontSize: 12.5, color: 'var(--grau)' }}>Erst „Alle Einstellungen speichern", dann synchronisieren.</span>
        </div>
        {syncStatus && <p className="hinweis" style={{ marginTop: 10, marginBottom: 0 }}>{syncStatus}</p>}
        <p style={{ fontSize: 13, marginTop: 16, marginBottom: 0 }}>
          <strong>Export-URL für Booking &amp; Airbnb</strong> (dort als „Kalender importieren" eintragen):<br />
          <code style={{ fontSize: 12, wordBreak: 'break-all', userSelect: 'all' }}>{icalExportUrl}</code>
        </p>
      </details>

      <details className="card akkordeon">
        <summary>Benutzerverwaltung</summary>
        <Benutzer />
      </details>

      <details className="card akkordeon">
        <summary>Passwort ändern</summary>
        <PasswortAendern />
      </details>

      <details className="card akkordeon">
        <summary>E-Mail-Versand testen</summary>
        <MailTest einstellungen={e} />
      </details>

      <div className="sticky-speichern">
        <button className="btn-primary" onClick={speichern} disabled={laedt}>
          {laedt ? 'Wird gespeichert …' : 'Alle Einstellungen speichern'}
        </button>
        {meldung && <span style={{ color: 'var(--gruen)', fontWeight: 600 }}>{meldung}</span>}
        {fehler && <span className="fehler" style={{ margin: 0 }}>{fehler}</span>}
        <span className="text-klein">Benutzer, Passwort und Kalender-Sync speichern sofort.</span>
      </div>
    </>
  )
}

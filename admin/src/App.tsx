import { useEffect, useState } from 'react'
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import Login from './pages/Login'
import PasswortNeu from './pages/PasswortNeu'
import AngebotAngenommen from './pages/AngebotAngenommen'
import AngebotBestaetigen from './pages/AngebotBestaetigen'
import FeedbackSeite from './pages/FeedbackSeite'
import ZahlungStatus from './pages/ZahlungStatus'
import Heute from './pages/Heute'
import BuchungenListe from './pages/BuchungenListe'
import BuchungEintragen from './pages/BuchungEintragen'
import BuchungDetail from './pages/BuchungDetail'
import Kalender from './pages/Kalender'
import Auswertung from './pages/Auswertung'
import Einstellungen from './pages/Einstellungen'

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [passwortReset, setPasswortReset] = useState(false)
  const [laedt, setLaedt] = useState(true)
  const [menuOffen, setMenuOffen] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLaedt(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'PASSWORD_RECOVERY') setPasswortReset(true)
      setSession(s)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // Öffentliche Gastseiten (kein Login): Bestätigungsseite (Klick aus der
  // Angebots-Mail) und Dankesseite (nach erfolgter Annahme).
  // Angebot und PayPal-Zahlung gehören zur alten Strecke und bleiben, bis die
  // alte Website in Phase 4 abgeschaltet ist (offene Angebots-Mails verlinken hierher).
  if (window.location.pathname === '/angebot-annehmen') return <AngebotBestaetigen />
  if (window.location.pathname === '/angebot-angenommen') return <AngebotAngenommen />
  if (window.location.pathname === '/feedback') return <FeedbackSeite />
  if (window.location.pathname === '/zahlung') return <ZahlungStatus />

  if (laedt) return null
  if (passwortReset) {
    return <PasswortNeu onFertig={() => { setPasswortReset(false); navigate('/heute') }} />
  }
  if (!session) return <Login />

  async function abmelden() {
    await supabase.auth.signOut()
    navigate('/')
  }

  return (
    <>
      <header className="topbar">
        <h1>Mantinia Hills</h1>
        <button
          className="burger"
          aria-label="Menü"
          aria-expanded={menuOffen}
          onClick={() => setMenuOffen((o) => !o)}
        >
          {menuOffen ? '✕' : '☰'}
        </button>
        <nav className={menuOffen ? 'offen' : ''}>
          <NavLink to="/heute" onClick={() => setMenuOffen(false)} className={({ isActive }) => (isActive ? 'aktiv' : '')}>
            Heute
          </NavLink>
          <NavLink to="/buchungen" onClick={() => setMenuOffen(false)} className={({ isActive }) => (isActive ? 'aktiv' : '')}>
            Buchungen
          </NavLink>
          <NavLink to="/kalender" onClick={() => setMenuOffen(false)} className={({ isActive }) => (isActive ? 'aktiv' : '')}>
            Kalender
          </NavLink>
          <NavLink to="/einstellungen" onClick={() => setMenuOffen(false)} className={({ isActive }) => (isActive ? 'aktiv' : '')}>
            Einstellungen
          </NavLink>
          <button className="btn-klein nav-abmelden" onClick={() => { setMenuOffen(false); abmelden() }}>Abmelden</button>
        </nav>
      </header>
      <main className="container">
        <Routes>
          <Route path="/" element={<Navigate to="/heute" replace />} />
          <Route path="/heute" element={<Heute />} />
          <Route path="/buchungen" element={<BuchungenListe />} />
          <Route path="/buchungen/neu" element={<BuchungEintragen />} />
          <Route path="/buchungen/:id" element={<BuchungDetail />} />
          {/* Alte Links (Benachrichtigungs-Mails, Lesezeichen) */}
          <Route path="/anfragen" element={<Navigate to="/buchungen" replace />} />
          <Route path="/anfragen/neu" element={<Navigate to="/buchungen/neu" replace />} />
          <Route path="/anfragen/:id" element={<BuchungDetail />} />
          <Route path="/kalender" element={<Kalender />} />
          <Route path="/auswertung" element={<Auswertung />} />
          <Route path="/einstellungen" element={<Einstellungen />} />
          <Route path="*" element={<Navigate to="/heute" replace />} />
        </Routes>
      </main>
    </>
  )
}

// Aufrufe der Edge Functions der Buchungsstrecke (stornieren, buchung-eintragen).
// Die Funktionen antworten bei Fehlern mit { fehler: "…" } — diese Meldung
// (deutsch, für Menschen formuliert) wird als Error-Text durchgereicht.

import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'

export async function rufeFunktion<T = Record<string, unknown>>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    let text = error.message
    if (error instanceof FunctionsHttpError) {
      const antwort = await error.context.json().catch(() => null) as { fehler?: string } | null
      if (antwort?.fehler) text = antwort.fehler
    }
    throw new Error(text)
  }
  return data as T
}

export interface StornoVorschau {
  modus: 'storno' | 'nur_erstatten'
  tage_vor_anreise: number
  prozent_staffel: number
  prozent: number
  gebuehr: number
  gezahlt: number
  erstattung: number
  restforderung: number
  erstattung_stripe: number
  erstattung_ueberweisung: number
  stripe_bereit: boolean
}

export interface StornoErgebnis extends StornoVorschau {
  ok: true
  rechnung: string | null
  erstattet_stripe: number
  mail_versendet: boolean
  probleme: string[]
}

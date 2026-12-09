// Verfügbarkeit an EINER Stelle: Die Regeln stehen in den SQL-Funktionen
// belegte_zeitraeume / zeitraum_frei / buchung_reservieren (Migration
// 20261209000002). Diese Datei ist nur die Brücke für die Edge Functions.

import type { Db } from "./basis.ts";

export interface Belegung {
  von: string;
  bis: string;
  /** 'buchung' | 'extern:<quelle>' | 'sperrzeit' */
  art: string;
  buchung_id: string | null;
}

export async function belegteZeitraeume(db: Db, ausser?: string): Promise<Belegung[]> {
  const { data, error } = await db.rpc("belegte_zeitraeume", { p_ausser: ausser ?? null });
  if (error) throw error;
  return (data ?? []) as Belegung[];
}

export async function zeitraumFrei(db: Db, anreise: string, abreise: string, ausser?: string): Promise<boolean> {
  const { data, error } = await db.rpc("zeitraum_frei", { p_anreise: anreise, p_abreise: abreise, p_ausser: ausser ?? null });
  if (error) throw error;
  return data === true;
}

/** Prüft und legt atomar an. Gibt die Buchungs-ID zurück oder null, wenn belegt. */
export async function reservieren(db: Db, daten: Record<string, unknown>): Promise<string | null> {
  const { data, error } = await db.rpc("buchung_reservieren", { p: daten });
  if (error) throw error;
  return (data as string | null) ?? null;
}

// Gemeinsame Grundlagen aller Edge Functions der Buchungsstrecke:
// Antworten, Datum (Zeitzone Europe/Athens), Geld, Einstellungen, Zugriffsschutz.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export type Db = SupabaseClient;

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
};

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

export function weiterleiten(url: string): Response {
  return new Response(null, { status: 303, headers: { ...CORS, Location: url } });
}

export function serviceClient(): Db {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}

export function fehlerText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

// ---------- Datum ----------

/** Heutiges Datum (YYYY-MM-DD) am Ferienhaus, Zeitzone Europe/Athens. */
export function heuteAthen(jetzt = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Athens", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(jetzt);
}

/** ISO-Datum + n Tage (UTC-sicher). */
export function plusTage(iso: string, tage: number): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + tage);
  return d.toISOString().slice(0, 10);
}

/** Ganze Tage von isoA bis isoB (positiv, wenn B später liegt). */
export function tageZwischen(isoA: string, isoB: string): number {
  return Math.round((Date.parse(`${isoB.slice(0, 10)}T12:00:00Z`) - Date.parse(`${isoA.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
}

export function istIsoDatum(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
}

/** "2027-05-12" → "12.05.2027" */
export function datumDE(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}

// ---------- Geld ----------

export function runden2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function cent(eur: number): number {
  return Math.round(eur * 100);
}

const zahl = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 1234.5 → "1.234,50 €" */
export function eur(n: number): string {
  return zahl.format(n) + " €";
}

// ---------- Einstellungen ----------

export async function ladeEinstellungen(db: Db, keys: string[]): Promise<Record<string, unknown>> {
  const { data, error } = await db.from("einstellungen").select("key,value").in("key", keys);
  if (error) throw error;
  const map: Record<string, unknown> = {};
  for (const r of data ?? []) map[r.key] = r.value;
  return map;
}

/** Zahl aus den Einstellungen; fehlt sie, ist das ein Konfigurationsfehler (nie still raten). */
export function zahlAus(e: Record<string, unknown>, key: string): number {
  const n = Number(e[key]);
  if (e[key] === undefined || e[key] === null || !Number.isFinite(n)) {
    throw new Error(`Einstellung „${key}“ fehlt oder ist keine Zahl`);
  }
  return n;
}

export function textAus(e: Record<string, unknown>, key: string): string {
  const v = e[key];
  if (typeof v !== "string" || !v.trim()) throw new Error(`Einstellung „${key}“ fehlt`);
  return v.trim();
}

export interface Anbieter {
  name: string; inhaber: string; strasse: string; ort: string; land: string;
  telefon: string; email: string; web: string; iban: string; bic: string; bank: string;
  bewertung_url?: string;
}

// ---------- Zugriffsschutz ----------

/**
 * Angemeldeter Nutzer der Verwaltung? Der öffentliche anon-/publishable-Key
 * reicht NICHT: Das Token muss role=authenticated tragen und beim Auth-Server
 * zu einem echten Nutzer gehören (Signups sind deaktiviert).
 */
export async function istAdmin(db: Db, req: Request): Promise<boolean> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const teile = jwt.split(".");
  if (teile.length !== 3) return false;
  try {
    const payload = JSON.parse(atob(teile[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (payload.role !== "authenticated") return false;
  } catch {
    return false;
  }
  const { data, error } = await db.auth.getUser(jwt);
  return !error && !!data.user;
}

/** Aufruf durch pg_cron? (?key= gegen den Vault-Schlüssel 'cron_key'). */
export async function istCron(db: Db, req: Request): Promise<boolean> {
  const key = new URL(req.url).searchParams.get("key") ?? "";
  if (!key) return false;
  const { data } = await db.rpc("cron_key_ok", { p_key: key });
  return data === true;
}

/** Interner Aufruf einer anderen Edge Function mit dem Service-Role-Key. */
export function istIntern(req: Request): boolean {
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  return !!service && req.headers.get("Authorization") === `Bearer ${service}`;
}

/** iCal-Abgleich im Hintergrund anstoßen (Fehler sind nicht kritisch). */
export function icalSyncAnstossen(): Promise<void> {
  return fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/ical-sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
    signal: AbortSignal.timeout(30_000),
  }).then(() => undefined).catch((err) => console.error("ical-sync anstoßen fehlgeschlagen:", fehlerText(err)));
}

/** Hintergrundarbeit nach der Antwort (Edge Runtime), sonst normal abwarten. */
export function imHintergrund(p: Promise<unknown>): void {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
  else p.catch((err) => console.error("Hintergrundaufgabe fehlgeschlagen:", fehlerText(err)));
}

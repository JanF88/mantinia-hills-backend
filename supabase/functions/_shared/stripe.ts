// Stripe-Anbindung ohne SDK: REST-Aufrufe (form-encoded) und Prüfung der
// Webhook-Signatur mit WebCrypto. Schlüssel NUR aus den Supabase-Secrets
// STRIPE_SECRET_KEY und STRIPE_WEBHOOK_SECRET, nie aus dem Repository.

const API = "https://api.stripe.com/v1";

export class StripeFehlt extends Error {
  constructor(name: string) {
    super(`Secret ${name} ist nicht gesetzt`);
  }
}

export class StripeFehler extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
  }
}

function geheimerSchluessel(): string {
  const k = (Deno.env.get("STRIPE_SECRET_KEY") ?? "").trim();
  if (!k) throw new StripeFehlt("STRIPE_SECRET_KEY");
  return k;
}

export function stripeEingerichtet(): boolean {
  return !!(Deno.env.get("STRIPE_SECRET_KEY") ?? "").trim();
}

/** true, solange Testschlüssel hinterlegt sind (sk_test_/rk_test_). */
export function stripeTestmodus(): boolean {
  return /^(sk|rk)_test_/.test((Deno.env.get("STRIPE_SECRET_KEY") ?? "").trim());
}

type Wert = string | number | boolean | null | undefined | Wert[] | { [k: string]: Wert };

/** Verschachtelte Objekte im Stripe-Format kodieren: a[b][0][c]=… */
export function formKodieren(obj: Record<string, Wert>): URLSearchParams {
  const out = new URLSearchParams();
  const rein = (prefix: string, v: Wert) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((x, i) => rein(`${prefix}[${i}]`, x));
    else if (typeof v === "object") for (const [k, x] of Object.entries(v)) rein(`${prefix}[${k}]`, x);
    else out.append(prefix, String(v));
  };
  for (const [k, v] of Object.entries(obj)) rein(k, v);
  return out;
}

export async function stripeAufruf<T = Record<string, unknown>>(
  methode: "GET" | "POST",
  pfad: string,
  params?: Record<string, Wert>,
  idempotencyKey?: string,
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${geheimerSchluessel()}` };
  let url = `${API}${pfad}`;
  let body: string | undefined;
  if (params && methode === "GET") url += `?${formKodieren(params)}`;
  if (params && methode === "POST") {
    body = formKodieren(params).toString();
    headers["Content-Type"] = "application/x-www-form-urlencoded";
  }
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(url, { method: methode, headers, body, signal: AbortSignal.timeout(25_000) });
  const daten = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (daten as { error?: { code?: string; message?: string } }).error;
    throw new StripeFehler(res.status, e?.code, `Stripe ${res.status}: ${e?.message ?? "unbekannter Fehler"}`);
  }
  return daten as T;
}

export interface CheckoutSitzung {
  id: string;
  url: string | null;
  status: string;
  payment_status: string;
  payment_intent: string | null;
  amount_total: number | null;
  metadata: Record<string, string>;
  expires_at: number;
}

export type ZahlArt = "anzahlung" | "voll" | "rest";

/**
 * Checkout-Sitzung anlegen. Zahlarten kommen aus den Stripe-Einstellungen
 * (Apple Pay, Google Pay, Karte, PayPal); deshalb KEIN payment_method_types.
 */
export async function checkoutErstellen(o: {
  betragCent: number;
  bezeichnung: string;
  beschreibung: string;
  email: string;
  buchungId: string;
  art: ZahlArt;
  erfolgUrl: string;
  abbruchUrl: string;
  /** Unix-Sekunden; Stripe erlaubt 30 Minuten bis 24 Stunden. */
  ablaufUnix?: number;
  idempotencyKey?: string;
}): Promise<CheckoutSitzung> {
  const meta = { buchung_id: o.buchungId, art: o.art };
  return await stripeAufruf<CheckoutSitzung>("POST", "/checkout/sessions", {
    mode: "payment",
    locale: "de",
    submit_type: o.art === "rest" ? "pay" : "book",
    customer_email: o.email,
    client_reference_id: o.buchungId,
    line_items: [{
      quantity: 1,
      price_data: {
        currency: "eur",
        unit_amount: o.betragCent,
        product_data: { name: o.bezeichnung, description: o.beschreibung },
      },
    }],
    metadata: meta,
    payment_intent_data: { metadata: meta, description: `${o.bezeichnung} – ${o.beschreibung}` },
    expires_at: o.ablaufUnix,
    success_url: o.erfolgUrl,
    cancel_url: o.abbruchUrl,
  }, o.idempotencyKey);
}

export async function checkoutLesen(id: string): Promise<CheckoutSitzung> {
  return await stripeAufruf<CheckoutSitzung>("GET", `/checkout/sessions/${encodeURIComponent(id)}`);
}

/** Offene Sitzung beenden (z. B. alter Restzahlungslink). Fehler werden ignoriert. */
export async function checkoutBeenden(id: string): Promise<void> {
  try {
    await stripeAufruf("POST", `/checkout/sessions/${encodeURIComponent(id)}/expire`);
  } catch {
    // bereits bezahlt oder abgelaufen — nichts zu tun
  }
}

export interface Erstattung {
  id: string;
  amount: number;
  status: string;
}

export async function erstatten(paymentIntent: string, betragCent: number, idempotencyKey: string, meta: Record<string, string>): Promise<Erstattung> {
  return await stripeAufruf<Erstattung>("POST", "/refunds", {
    payment_intent: paymentIntent,
    amount: betragCent,
    reason: "requested_by_customer",
    metadata: meta,
  }, idempotencyKey);
}

// ---------- Webhook-Signatur ----------

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function gleich(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Prüft den Header Stripe-Signature (t=…,v1=…) gegen den Rohtext der Anfrage.
 * Signiert ist "<t>.<rohtext>" mit HMAC-SHA256 und dem Webhook-Secret.
 */
export async function signaturGueltig(rohtext: string, header: string | null, secret: string, toleranzSek = 300, jetztSek = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || !secret) return false;
  let t = "";
  const v1: string[] = [];
  for (const teil of header.split(",")) {
    const [k, v] = teil.trim().split("=", 2);
    if (k === "t") t = v ?? "";
    else if (k === "v1" && v) v1.push(v);
  }
  if (!/^\d+$/.test(t) || !v1.length) return false;
  if (Math.abs(jetztSek - Number(t)) > toleranzSek) return false;
  const schluessel = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const erwartet = hex(await crypto.subtle.sign("HMAC", schluessel, new TextEncoder().encode(`${t}.${rohtext}`)));
  return v1.some((s) => gleich(s, erwartet));
}

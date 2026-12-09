// stripe-webhook (ersetzt paypal-zahlung) — verify_jwt=false, Schutz über die
// Stripe-Signatur (Secret STRIPE_WEBHOOK_SECRET).
//
// Im Stripe-Dashboard als Endpunkt eintragen:
//   https://fiicnznmxbahfnansckp.supabase.co/functions/v1/stripe-webhook
// Ereignisse: checkout.session.completed, checkout.session.expired,
//   checkout.session.async_payment_succeeded, checkout.session.async_payment_failed,
//   charge.refunded
//
// Jedes Ereignis wird nur einmal verarbeitet (Tabelle stripe_ereignisse);
// zusätzlich erzeugt jede Checkout-Sitzung höchstens eine Rechnung (zahlungen).

import { type Db, fehlerText, json, runden2, serviceClient } from "../_shared/basis.ts";
import { signaturGueltig, type ZahlArt } from "../_shared/stripe.ts";
import { zahlungVerbuchen } from "../_shared/zahlung.ts";

interface Ereignis {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

const ARTEN: ZahlArt[] = ["anzahlung", "voll", "rest"];

function metaAus(o: Record<string, unknown>): { buchungId: string; art: ZahlArt } | null {
  const m = (o.metadata ?? {}) as Record<string, string>;
  if (!m.buchung_id || !ARTEN.includes(m.art as ZahlArt)) return null;
  return { buchungId: m.buchung_id, art: m.art as ZahlArt };
}

function idAus(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "id" in v) return String((v as { id: unknown }).id);
  return null;
}

async function verarbeiten(db: Db, ev: Ereignis): Promise<{ buchungId: string | null; ergebnis: string; spaeter?: boolean }> {
  const o = ev.data.object;

  switch (ev.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const m = metaAus(o);
      if (!m) return { buchungId: null, ergebnis: "nicht von uns" };
      if (o.payment_status !== "paid") {
        // Verzögerte Zahlart (z. B. Lastschrift): Zeitraum halten, bis Stripe den Eingang meldet.
        if (m.art !== "rest") {
          await db.from("buchungen").update({ reserviert_bis: new Date(Date.now() + 5 * 86_400_000).toISOString() })
            .eq("id", m.buchungId).eq("status", "reserviert");
        }
        return { buchungId: m.buchungId, ergebnis: "zahlung ausstehend" };
      }
      const r = await zahlungVerbuchen(db, {
        buchungId: m.buchungId,
        art: m.art,
        betrag: runden2(Number(o.amount_total ?? 0) / 100),
        methode: "stripe",
        sessionId: String(o.id),
        paymentIntent: idAus(o.payment_intent),
      });
      // in_arbeit: Eine parallele Zustellung erzeugt gerade die Rechnung. Nicht als erledigt
      // markieren — scheitert sie, verarbeitet Stripes nächste Zustellung das Ereignis.
      return { buchungId: m.buchungId, ergebnis: r.status + (r.rechnungNummer ? ` ${r.rechnungNummer}` : ""), spaeter: r.status === "in_arbeit" };
    }

    case "checkout.session.expired":
    case "checkout.session.async_payment_failed": {
      const m = metaAus(o);
      if (!m) return { buchungId: null, ergebnis: "nicht von uns" };
      if (m.art === "rest") return { buchungId: m.buchungId, ergebnis: "restlink abgelaufen" };
      const { data } = await db.from("buchungen").update({
        status: "abgelehnt",
        ablehnungsgrund: ev.type === "checkout.session.expired" ? "zahlung_abgebrochen" : "zahlung_fehlgeschlagen",
        reserviert_bis: null,
      }).eq("id", m.buchungId).eq("status", "reserviert").eq("stripe_checkout_session_id", String(o.id)).select("id");
      return { buchungId: m.buchungId, ergebnis: data?.length ? "reservierung freigegeben" : "nichts zu tun" };
    }

    case "charge.refunded": {
      const pi = idAus(o.payment_intent);
      if (!pi) return { buchungId: null, ergebnis: "ohne payment_intent" };
      const erstattet = runden2(Number(o.amount_refunded ?? 0) / 100);
      const { data: z } = await db.from("zahlungen").update({ erstattet_eur: erstattet })
        .eq("stripe_payment_intent_id", pi).select("buchung_id");
      const buchungId = z?.[0]?.buchung_id ?? null;
      if (!buchungId) return { buchungId: null, ergebnis: "zahlung unbekannt" };
      const { data: alle } = await db.from("zahlungen").select("erstattet_eur").eq("buchung_id", buchungId);
      const summe = runden2((alle ?? []).reduce((s, x) => s + Number(x.erstattet_eur), 0));
      await db.from("buchungen").update({ erstattet_eur: summe }).eq("id", buchungId);
      return { buchungId, ergebnis: `erstattet ${summe}` };
    }

    default:
      return { buchungId: null, ergebnis: "ignoriert" };
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "nur POST" });

  const secret = (Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "").trim();
  if (!secret) {
    console.error("stripe-webhook: STRIPE_WEBHOOK_SECRET fehlt");
    return json(500, { error: "nicht eingerichtet" });
  }
  const roh = await req.text();
  if (!(await signaturGueltig(roh, req.headers.get("stripe-signature"), secret))) {
    return json(400, { error: "Signatur ungültig" });
  }

  let ev: Ereignis;
  try {
    ev = JSON.parse(roh);
  } catch {
    return json(400, { error: "kein JSON" });
  }

  const db = serviceClient();
  const { data: vorhanden } = await db.from("stripe_ereignisse").select("verarbeitet_am").eq("id", ev.id).maybeSingle();
  if (vorhanden?.verarbeitet_am) return json(200, { ok: true, doppelt: true });
  if (!vorhanden) {
    await db.from("stripe_ereignisse").upsert({ id: ev.id, typ: ev.type }, { onConflict: "id", ignoreDuplicates: true });
  }

  try {
    const r = await verarbeiten(db, ev);
    if (r.spaeter) return json(409, { ok: false, ergebnis: r.ergebnis });
    await db.from("stripe_ereignisse").update({ verarbeitet_am: new Date().toISOString(), buchung_id: r.buchungId, fehler: null })
      .eq("id", ev.id);
    console.log(`stripe-webhook ${ev.type} ${ev.id}: ${r.ergebnis}`);
    return json(200, { ok: true, ergebnis: r.ergebnis });
  } catch (err) {
    const meldung = fehlerText(err);
    console.error(`stripe-webhook ${ev.type} ${ev.id} fehlgeschlagen:`, meldung);
    await db.from("stripe_ereignisse").update({ fehler: meldung.slice(0, 1000) }).eq("id", ev.id);
    return json(500, { error: "Verarbeitung fehlgeschlagen" }); // Stripe stellt erneut zu
  }
});

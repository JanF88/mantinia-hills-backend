// rest-bezahlen — öffentlich, verify_jwt=false. Link aus der Restzahlungs-Mail:
//   GET ?token=<zahlung_token der Buchung>
// Erzeugt bei jedem Klick eine frische Stripe-Checkout-Sitzung über den
// Restbetrag und leitet dorthin weiter. Eine ältere, noch offene
// Restzahlungs-Sitzung wird vorher beendet (keine Doppelzahlung).
// Edge Functions dürfen kein HTML ausliefern, deshalb führen Hinweise auf die
// Erfolgs-/Abbruchseite der Website (Parameter art/grund).

import { cent, datumDE, fehlerText, ladeEinstellungen, serviceClient, textAus, weiterleiten } from "../_shared/basis.ts";
import { checkoutBeenden, checkoutErstellen, checkoutLesen, stripeEingerichtet } from "../_shared/stripe.ts";

function mitParam(url: string, param: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${param}`;
}

Deno.serve(async (req) => {
  if (req.method !== "GET") return new Response("nur GET", { status: 405 });
  const token = new URL(req.url).searchParams.get("token") ?? "";
  const db = serviceClient();

  let erfolg = "https://mantinia-hills.com";
  let abbruch = "https://mantinia-hills.com";
  try {
    const e = await ladeEinstellungen(db, ["buchung_erfolg_url", "buchung_abbruch_url"]);
    erfolg = textAus(e, "buchung_erfolg_url");
    abbruch = textAus(e, "buchung_abbruch_url");

    if (!/^[0-9a-f-]{36}$/i.test(token)) return weiterleiten(mitParam(abbruch, "grund=link_ungueltig"));
    const { data: b } = await db.from("buchungen")
      .select("id, status, email, anreise, abreise, rest_eur, stripe_checkout_session_id")
      .eq("zahlung_token", token).maybeSingle();
    if (!b) return weiterleiten(mitParam(abbruch, "grund=link_ungueltig"));
    if (b.status === "bezahlt" || b.status === "abgeschlossen") return weiterleiten(mitParam(erfolg, "art=rest&bereits=1"));
    const rest = Number(b.rest_eur ?? 0);
    if (b.status !== "angezahlt" || !(rest > 0)) return weiterleiten(mitParam(abbruch, "grund=nicht_offen"));
    if (!stripeEingerichtet()) return weiterleiten(mitParam(abbruch, "grund=technik"));

    if (b.stripe_checkout_session_id) {
      try {
        const alt = await checkoutLesen(b.stripe_checkout_session_id);
        if (alt.metadata?.art === "rest" && alt.status === "open") await checkoutBeenden(alt.id);
        if (alt.metadata?.art === "rest" && alt.status === "complete") {
          // Bezahlt, das Stripe-Ereignis ist nur noch unterwegs.
          return weiterleiten(mitParam(erfolg, "art=rest&bereits=1"));
        }
      } catch (err) {
        console.error("Alte Sitzung nicht lesbar:", fehlerText(err));
      }
    }

    const sitzung = await checkoutErstellen({
      betragCent: cent(rest),
      bezeichnung: "Ferienhaus Mantinia Hills – Restbetrag",
      beschreibung: `Aufenthalt ${datumDE(b.anreise)} – ${datumDE(b.abreise)}`,
      email: b.email,
      buchungId: b.id,
      art: "rest",
      erfolgUrl: mitParam(erfolg, "art=rest&session_id={CHECKOUT_SESSION_ID}"),
      abbruchUrl: mitParam(abbruch, "grund=rest_abgebrochen"),
    });
    await db.from("buchungen").update({ stripe_checkout_session_id: sitzung.id }).eq("id", b.id);
    if (!sitzung.url) throw new Error("Stripe lieferte keine URL");
    return weiterleiten(sitzung.url);
  } catch (err) {
    console.error("rest-bezahlen Fehler:", fehlerText(err));
    return weiterleiten(mitParam(abbruch, "grund=technik"));
  }
});

// Öffentlicher Lese-Endpunkt für den Website-Kalender (verify_jwt=false).
// Liefert nur belegte Zeiträume (Datum von/bis) — KEINE Gästedaten.
// Die Regel, was belegt ist, steht an EINER Stelle: SQL-Funktion
// belegte_zeitraeume (eigene Buchungen ab Gebucht, laufende Reservierungen,
// Airbnb/Booking.com aus dem iCal-Import, Sperrzeiten).

import { CORS, fehlerText, serviceClient } from "../_shared/basis.ts";
import { belegteZeitraeume } from "../_shared/verfuegbarkeit.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  try {
    const belegt = (await belegteZeitraeume(serviceClient())).map((z) => ({ von: z.von, bis: z.bis }));
    return new Response(JSON.stringify({ belegt }), {
      status: 200,
      headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
    });
  } catch (err) {
    // Transiente Fehler (Cold-Start etc.) sauber MIT CORS beantworten, damit
    // das Website-Widget seinen Fallback zieht statt an einem rohen 500 zu hängen.
    console.error("belegung Fehler:", fehlerText(err));
    return new Response(JSON.stringify({ error: "Konnte Belegung nicht laden" }), {
      status: 500, headers: { ...CORS, "Content-Type": "application/json" },
    });
  }
});

// iCal-EXPORT: Liefert die eigenen belegten Zeiträume (ab Gebucht, laufende
// Reservierungen) und die Sperrzeiten als Kalender-Feed. Diese URL ist bei
// Booking.com/Airbnb als Import-Kalender eingetragen, damit die Portale
// unsere Direktbuchungen blocken. Belegungen AUS den Portalen werden nicht
// zurückgespielt. verify_jwt=false; ?key= als Schutz. Enthält KEINE Gästedaten.

import { fehlerText, serviceClient } from "../_shared/basis.ts";
import { belegteZeitraeume } from "../_shared/verfuegbarkeit.ts";

// TODO (Jan): Der Fallback-Schlüssel stand im öffentlichen Repository. Neuen Wert
// als Secret ICAL_KEY setzen und die Export-URL bei Airbnb/Booking.com tauschen,
// danach den Fallback entfernen.
const KEY = Deno.env.get("ICAL_KEY") ?? "015681fdb57dfca7aaf38572f463bbcd";

function icsDatum(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.searchParams.get("key") !== KEY) {
    return new Response("forbidden", { status: 403 });
  }

  try {
    const zeitraeume = (await belegteZeitraeume(serviceClient()))
      .filter((z) => z.art === "buchung" || z.art === "sperrzeit");

    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    const zeilen = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Mantinia Hills//Buchungsverwaltung//DE",
      "CALSCALE:GREGORIAN",
    ];
    for (const z of zeitraeume) {
      const uid = z.buchung_id ?? `sperre-${icsDatum(z.von)}-${icsDatum(z.bis)}`;
      zeilen.push(
        "BEGIN:VEVENT",
        `UID:${uid}@clients.mantinia-hills.com`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${icsDatum(z.von)}`,
        `DTEND;VALUE=DATE:${icsDatum(z.bis)}`,
        "SUMMARY:Belegt (Mantinia Hills)",
        "END:VEVENT",
      );
    }
    zeilen.push("END:VCALENDAR");
    return new Response(zeilen.join("\r\n") + "\r\n", {
      status: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Cache-Control": "public, max-age=300",
        "Content-Disposition": 'inline; filename="mantinia-hills.ics"',
      },
    });
  } catch (err) {
    console.error("ical Export Fehler:", fehlerText(err));
    return new Response("error", { status: 500 });
  }
});

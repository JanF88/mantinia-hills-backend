// restzahlung — täglicher Cron (pg_cron 'restzahlung-taeglich', ?key= aus der Vault).
//
// 1) Ab rest_faellig_am (14 Tage vor Anreise): Mail mit Link auf rest-bezahlen.
// 2) rest_erinnerung_tage nach dem Link: einmalige Erinnerung.
// 3) rest_hinweis_tage_vor_anreise vor Anreise noch offen: Hinweis an den Betreiber.
// Alle Fristen aus der Tabelle einstellungen.

import {
  type Anbieter, datumDE, eur, fehlerText, heuteAthen, istCron, istIntern, json, ladeEinstellungen, plusTage,
  serviceClient, tageZwischen, zahlAus,
} from "../_shared/basis.ts";
import { betreiberMail, gastMail, vorlageFuer } from "../_shared/mail.ts";
import { mailWerte } from "../_shared/zahlung.ts";

const SPALTEN = "id, vorname, nachname, email, telefon, anreise, abreise, personen, gesamtpreis_eur, positionen, rest_eur, zahlung_token, rest_link_gesendet_am";

Deno.serve(async (req) => {
  const db = serviceClient();
  if (!(await istCron(db, req)) && !istIntern(req)) return json(403, { error: "forbidden" });

  try {
    const e = await ladeEinstellungen(db, [
      "anbieter", "verkaeufer", "mail_texte", "benachrichtigung_email", "rest_erinnerung_tage", "rest_hinweis_tage_vor_anreise",
    ]);
    const anbieter = e.anbieter as Anbieter;
    const verkaeufer = String(e.verkaeufer ?? anbieter.inhaber);
    const heute = heuteAthen();
    const basis = `${Deno.env.get("SUPABASE_URL")}/functions/v1/rest-bezahlen?token=`;
    const ergebnis = { links: 0, erinnerungen: 0, hinweise: 0, fehler: 0 };

    // 1) Zahlungslinks
    const { data: faellig } = await db.from("buchungen").select(SPALTEN)
      .eq("status", "angezahlt").gt("rest_eur", 0).lte("rest_faellig_am", heute).gte("anreise", heute)
      .is("rest_link_gesendet_am", null);
    for (const b of faellig ?? []) {
      const ok = await gastMail({
        an: b.email, vorlage: vorlageFuer("rest_zahlungslink", e.mail_texte), anbieter, verkaeufer,
        werte: mailWerte(b, { rest: eur(Number(b.rest_eur)) }),
        button: { url: basis + b.zahlung_token, label: "Restbetrag jetzt bezahlen" },
      });
      if (ok) {
        await db.from("buchungen").update({ rest_link_gesendet_am: new Date().toISOString() }).eq("id", b.id);
        ergebnis.links++;
      } else ergebnis.fehler++;
    }

    // 2) Erinnerungen
    const erinnernVor = new Date(Date.now() - zahlAus(e, "rest_erinnerung_tage") * 86_400_000).toISOString();
    const { data: erinnern } = await db.from("buchungen").select(SPALTEN)
      .eq("status", "angezahlt").gt("rest_eur", 0).gte("anreise", heute)
      .lte("rest_link_gesendet_am", erinnernVor).is("rest_erinnert_am", null);
    for (const b of erinnern ?? []) {
      const ok = await gastMail({
        an: b.email, vorlage: vorlageFuer("rest_erinnerung", e.mail_texte), anbieter, verkaeufer,
        werte: mailWerte(b, { rest: eur(Number(b.rest_eur)) }),
        button: { url: basis + b.zahlung_token, label: "Restbetrag jetzt bezahlen" },
      });
      if (ok) {
        await db.from("buchungen").update({ rest_erinnert_am: new Date().toISOString() }).eq("id", b.id);
        ergebnis.erinnerungen++;
      } else ergebnis.fehler++;
    }

    // 3) Hinweis an den Betreiber
    const grenze = plusTage(heute, zahlAus(e, "rest_hinweis_tage_vor_anreise"));
    const { data: offen } = await db.from("buchungen").select(SPALTEN)
      .eq("status", "angezahlt").gt("rest_eur", 0).gte("anreise", heute).lte("anreise", grenze)
      .is("rest_warnung_am", null);
    if (offen?.length) {
      const zeilen = offen.map((b) =>
        `- ${b.vorname} ${b.nachname} (${b.email}${b.telefon ? ", " + b.telefon : ""}): Anreise ${datumDE(b.anreise)} ` +
        `(in ${tageZwischen(heute, b.anreise)} Tagen), offen ${eur(Number(b.rest_eur))}`
      ).join("\n");
      const ok = await betreiberMail(String(e.benachrichtigung_email ?? ""),
        `Restzahlung offen: ${offen.length} ${offen.length === 1 ? "Buchung" : "Buchungen"} kurz vor Anreise`,
        `Bei diesen Buchungen ist der Restbetrag kurz vor der Anreise noch nicht bezahlt:\n\n${zeilen}\n\n` +
        `Der Gast hat Zahlungslink und Erinnerung erhalten. Bitte kurz nachhaken. ` +
        `Kommt das Geld per Überweisung, in der Verwaltung unter Buchungen → „Zahlung erfassen“ eintragen.`);
      if (ok) {
        await db.from("buchungen").update({ rest_warnung_am: new Date().toISOString() }).in("id", offen.map((b) => b.id));
        ergebnis.hinweise = offen.length;
      } else ergebnis.fehler++;
    }

    return json(200, { ok: true, ...ergebnis });
  } catch (err) {
    console.error("restzahlung Fehler:", fehlerText(err));
    return json(500, { error: "fehlgeschlagen" });
  }
});

// Rechnungen anlegen: Nummer (lückenlose RE-Serie) → PDF → Datensatz → Speicher.
// Der Datensatz entsteht VOR dem Upload, damit eine gezogene Nummer nie
// verloren geht; scheitert der Upload, lässt sich das PDF neu erzeugen.

import { type Db, fehlerText } from "./basis.ts";
import { type DokumentInhalt, erzeugePdf } from "./pdf.ts";

export type RechnungTyp = "anzahlungsrechnung" | "abschlussrechnung" | "stornorechnung";

export interface AngelegteRechnung {
  id: string;
  nummer: string;
  pdf: Uint8Array;
  pfad: string | null;
}

export async function rechnungAnlegen(db: Db, o: {
  buchungId: string;
  typ: RechnungTyp;
  datumISO: string;
  meta: Record<string, unknown>;
  bauen: (nummer: string) => DokumentInhalt;
  /** Betrag, der in dokumente.gesamt steht (z. B. Anzahlung, Rest, Stornogebühr). */
  gesamt: number;
}): Promise<AngelegteRechnung> {
  const { data: nummer, error: nErr } = await db.rpc("naechste_dokument_nummer", { p_sequenz: "RE" });
  if (nErr || !nummer) throw new Error(`Rechnungsnummer: ${nErr?.message ?? "keine Nummer"}`);
  const inhalt = o.bauen(nummer as string);
  const pdf = await erzeugePdf(inhalt);
  const pfad = `${o.buchungId}/${nummer}.pdf`;

  const { data: doc, error: dErr } = await db.from("dokumente").insert({
    buchung_id: o.buchungId,
    typ: o.typ,
    nummer,
    datum: o.datumISO,
    positionen: inhalt.positionen,
    gesamt: o.gesamt,
    meta: { ...o.meta, auto: true },
    pdf_path: pfad,
  }).select("id").single();
  if (dErr || !doc) {
    // Nummer ist gezogen, Datensatz fehlt: laut melden, damit die Lücke erklärt werden kann.
    console.error(`ACHTUNG: Rechnungsnummer ${nummer} gezogen, Dokument nicht gespeichert:`, dErr?.message);
    throw new Error(`Dokument ${nummer} nicht gespeichert: ${dErr?.message}`);
  }

  let gespeichert = false;
  for (let versuch = 0; versuch < 2 && !gespeichert; versuch++) {
    const { error } = await db.storage.from("dokumente").upload(pfad, pdf, { contentType: "application/pdf", upsert: true });
    if (!error) gespeichert = true;
    else console.error(`Upload ${pfad} fehlgeschlagen (Versuch ${versuch + 1}):`, fehlerText(error));
  }
  if (!gespeichert) await db.from("dokumente").update({ pdf_path: null }).eq("id", doc.id);

  return { id: doc.id as string, nummer: nummer as string, pdf, pfad: gespeichert ? pfad : null };
}

export async function alsVersendetMarkieren(db: Db, dokumentId: string): Promise<void> {
  await db.from("dokumente").update({ versendet_am: new Date().toISOString() }).eq("id", dokumentId);
}

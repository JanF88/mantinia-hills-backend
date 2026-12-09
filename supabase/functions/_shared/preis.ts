// Preisberechnung, Buchungsregeln, Zahlplan und Stornostaffel — an EINER Stelle.
// Reine Funktionen ohne Datenbank, damit sie testbar bleiben. Alle Zahlen
// kommen aus der Tabelle einstellungen und werden hier nur übergeben.

export interface Position {
  bezeichnung: string;
  menge: number;
  einzelpreis: number;
  betrag: number;
}

export interface PreisEinstellungen {
  saison_preise: number[][];
  preis_perioden?: { ab: string; saison_preise: number[][] }[] | null;
  monat_zu_saison: number[];
  saison_namen: string[];
  personen_schwelle: number;
  endreinigung_eur: number;
}

export interface Preis {
  naechte: number;
  personen: number;
  /** Mindestpreis: Alleinreisende zahlen wie 2 Personen. */
  verrechnetePersonen: number;
  uebernachtung: number;
  endreinigung: number;
  gesamt: number;
  positionen: Position[];
  /** Kurzform für Listen, z. B. "Mai: 5 Nächte (450 €) | Jun: 2 Nächte (200 €)". */
  saisonText: string;
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function tage(isoA: string, isoB: string): number {
  return Math.round((Date.parse(`${isoB}T12:00:00Z`) - Date.parse(`${isoA}T12:00:00Z`)) / 86_400_000);
}

function plus(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function naechteText(n: number): string {
  return `${n} ${n === 1 ? "Nacht" : "Nächte"}`;
}

/** Saisonpreis-Tabelle am Datum iso (Preisperioden; sonst saison_preise). */
function saisonPreiseFuer(iso: string, e: PreisEinstellungen): number[][] {
  const perioden = e.preis_perioden;
  if (!perioden || !perioden.length) return e.saison_preise;
  const sortiert = [...perioden].sort((a, b) => a.ab.localeCompare(b.ab));
  let gewaehlt = sortiert[0];
  for (const p of sortiert) {
    if (p.ab <= iso) gewaehlt = p;
    else break;
  }
  return gewaehlt.saison_preise;
}

/**
 * Preis für den Zeitraum anreise (inkl.) bis abreise (exkl.). Ab der
 * Personenschwelle gilt der reduzierte Satz (Spalte 1), sonst Spalte 0.
 */
export function berechnePreis(e: PreisEinstellungen, anreise: string, abreise: string, personen: number): Preis {
  const reduziert = personen >= Number(e.personen_schwelle);
  const verrechnet = Math.max(2, personen);
  const segmente: { saison: number; naechte: number; satz: number; betrag: number }[] = [];
  let naechte = 0;
  for (let iso = anreise; iso < abreise; iso = plus(iso, 1)) {
    const monat = Number(iso.slice(5, 7)) - 1;
    const saison = e.monat_zu_saison[monat];
    const zeile = saisonPreiseFuer(iso, e)?.[saison];
    const satz = Number(zeile?.[reduziert ? 1 : 0]);
    if (saison === undefined || !Number.isFinite(satz) || satz <= 0) {
      throw new Error(`Kein Preis für ${iso} in den Einstellungen`);
    }
    const letztes = segmente[segmente.length - 1];
    if (letztes && letztes.saison === saison && letztes.satz === satz) {
      letztes.naechte++;
      letztes.betrag += satz * verrechnet;
    } else {
      segmente.push({ saison, naechte: 1, satz, betrag: satz * verrechnet });
    }
    naechte++;
  }
  const endreinigung = Number(e.endreinigung_eur) || 0;
  const uebernachtung = segmente.reduce((s, x) => s + x.betrag, 0);
  const positionen: Position[] = segmente.map((s) => ({
    bezeichnung: `Übernachtung ${e.saison_namen[s.saison] ?? ""}: ${naechteText(s.naechte)} × ${verrechnet} Pers. × ${s.satz} €`,
    menge: 1,
    einzelpreis: r2(s.betrag),
    betrag: r2(s.betrag),
  }));
  if (endreinigung > 0) {
    positionen.push({ bezeichnung: "Endreinigung", menge: 1, einzelpreis: endreinigung, betrag: endreinigung });
  }
  return {
    naechte,
    personen,
    verrechnetePersonen: verrechnet,
    uebernachtung: r2(uebernachtung),
    endreinigung,
    gesamt: r2(uebernachtung + endreinigung),
    positionen,
    saisonText: segmente.map((s) => `${e.saison_namen[s.saison] ?? ""}: ${naechteText(s.naechte)} (${r2(s.betrag)} €)`).join(" | "),
  };
}

export interface Regeln {
  mindest_naechte: number;
  vorlauf_tage: number;
  max_personen: number;
}

/**
 * Prüft die Buchungsregeln. Gibt eine verständliche deutsche Fehlermeldung
 * zurück oder null, wenn alles passt. heute = Datum in Europe/Athens.
 */
export function pruefeRegeln(r: Regeln, anreise: string, abreise: string, personen: number, heute: string): string | null {
  if (!Number.isInteger(personen) || personen < 1 || personen > r.max_personen) {
    return `Bitte geben Sie zwischen 1 und ${r.max_personen} Personen an.`;
  }
  if (!(abreise > anreise)) return "Die Abreise muss nach der Anreise liegen.";
  const fruehestens = plus(heute, r.vorlauf_tage);
  if (anreise < fruehestens) {
    if (r.vorlauf_tage === 1) return "Die Anreise ist frühestens morgen möglich.";
    if (r.vorlauf_tage <= 0) return "Die Anreise darf nicht in der Vergangenheit liegen.";
    const [y, m, d] = fruehestens.split("-");
    return `Die Anreise ist frühestens am ${d}.${m}.${y} möglich.`;
  }
  if (tage(anreise, abreise) < r.mindest_naechte) {
    return `Der Aufenthalt muss mindestens ${r.mindest_naechte} Nächte dauern.`;
  }
  return null;
}

export interface Zahlplan {
  /** anzahlung = Teilbetrag jetzt, Rest später; voll = gesamter Betrag sofort. */
  art: "anzahlung" | "voll";
  prozent: number;
  /** Heute zu zahlen. */
  jetzt: number;
  rest: number;
  /** Ab diesem Tag geht der Zahlungslink für den Rest raus (null bei voll). */
  restFaelligAm: string | null;
}

/**
 * Anzahlung (z. B. 30 %) oder sofort 100 %, wenn die Anreise weniger als
 * restTageVorher Tage entfernt ist. Der Rest wird restTageVorher Tage vor
 * Anreise fällig.
 */
export function zahlplan(gesamt: number, anreise: string, heute: string, prozent: number, restTageVorher: number): Zahlplan {
  if (tage(heute, anreise) < restTageVorher || prozent >= 100) {
    return { art: "voll", prozent: 100, jetzt: r2(gesamt), rest: 0, restFaelligAm: null };
  }
  const jetzt = r2(Math.round(gesamt * prozent) / 100);
  return {
    art: "anzahlung",
    prozent,
    jetzt,
    rest: r2(gesamt - jetzt),
    restFaelligAm: plus(anreise, -restTageVorher),
  };
}

export interface StornoStufe {
  min_tage: number;
  prozent: number;
}

/** Erste Stufe (absteigend nach min_tage), deren min_tage erreicht ist. Nach Anreise → letzte Stufe. */
export function stornoProzent(tageVorAnreise: number, stufen: StornoStufe[]): number {
  const sortiert = [...stufen].sort((a, b) => b.min_tage - a.min_tage);
  for (const s of sortiert) {
    if (tageVorAnreise >= s.min_tage) return s.prozent;
  }
  return sortiert[sortiert.length - 1]?.prozent ?? 100;
}

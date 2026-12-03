// Öffentlicher Endpunkt (verify_jwt=false) für die Bewertungen auf der Website.
// GET → nur Feedback, dem der Gast ausdrücklich zugestimmt hat
// („Mein Feedback darf (mit Vorname) als Referenz veröffentlicht werden.").
// Ausgabe minimal: Vorname, Sterne, Text, Monat des Aufenthalts. Keine IDs,
// keine Nachnamen, keine Kontaktdaten.

import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=600" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET") return json(405, { bewertungen: [] });

  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data, error } = await supabase
      .from("feedback")
      .select("sterne, text, erstellt_am, buchungen(vorname, abreise)")
      .eq("veroeffentlichung_ok", true)
      .not("text", "is", null)
      .order("erstellt_am", { ascending: false })
      .limit(20);
    if (error) throw error;

    // deno-lint-ignore no-explicit-any
    const bewertungen = (data ?? []).map((r: any) => {
      const b = Array.isArray(r.buchungen) ? r.buchungen[0] : r.buchungen;
      const vorname = String(b?.vorname ?? "").trim().split(/\s+/)[0] || "Gast";
      const datum = String(b?.abreise ?? r.erstellt_am ?? "").slice(0, 7); // JJJJ-MM
      return { quelle: "direkt", vorname, sterne: r.sterne, text: String(r.text).trim(), monat: datum };
    }).filter((r) => r.text.length > 0);

    return json(200, { bewertungen });
  } catch (err) {
    console.error("bewertungen Fehler:", err instanceof Error ? err.message : String(err));
    return json(500, { bewertungen: [] });
  }
});

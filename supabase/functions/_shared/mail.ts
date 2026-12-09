// Mailversand der Buchungsstrecke (SMTP über das Hostinger-Postfach) — nur Deutsch.
// Texte: Standard in mailtexte.ts, überschreibbar in der Einstellung „mail_texte“
// ({ <vorlage>: { betreff, text } }). Platzhalter in geschweiften Klammern.

import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { type Anbieter, fehlerText } from "./basis.ts";
import { STANDARD_VORLAGEN, type Vorlage, type VorlageName } from "./mailtexte.ts";

export { STANDARD_VORLAGEN, type Vorlage, type VorlageName };

const LOGO = "https://clients.mantinia-hills.com/logo-email.png";

export function vorlageFuer(name: VorlageName, mailTexte: unknown): Vorlage {
  const eigen = (mailTexte && typeof mailTexte === "object" ? (mailTexte as Record<string, Partial<Vorlage>>)[name] : undefined) ?? {};
  return {
    betreff: eigen.betreff?.trim() ? eigen.betreff : STANDARD_VORLAGEN[name].betreff,
    text: eigen.text?.trim() ? eigen.text : STANDARD_VORLAGEN[name].text,
  };
}

export function ersetzePlatzhalter(text: string, werte: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (voll, name) => (name in werte ? werte[name] : voll));
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Absätze, **fett** und Zeilenumbrüche; der Platzhalter {button} wird als Knopf eingesetzt. */
export function textZuHtml(text: string, buttonHtml = ""): string {
  return text.replace(/\r\n/g, "\n").split(/\n{2,}/).map((absatz) => {
    const a = absatz.trim();
    if (a === "{button}") return buttonHtml;
    return `<p>${escapeHtml(a).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>")}</p>`;
  }).join("\n");
}

export function buttonHtml(url: string, label: string): string {
  return `<table cellpadding="0" cellspacing="0" border="0" style="margin:22px 0"><tr><td style="border-radius:8px;background:#681318">
<a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;color:#fff;font-weight:bold;font-size:15px;text-decoration:none;font-family:Arial,Helvetica,sans-serif">${escapeHtml(label)}</a>
</td></tr></table>
<p style="font-size:13px;color:#666">Falls der Knopf nicht funktioniert, kopieren Sie diesen Link in Ihren Browser:<br><a href="${url}">${url}</a></p>`;
}

export function mailRahmen(inhaltHtml: string, a: Anbieter, verkaeufer: string): string {
  const web = String(a.web ?? "").replace(/^https?:\/\//, "");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#2c2c2a;line-height:1.55">
${inhaltHtml}
<table cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border-top:1px solid #e2ddd6;padding-top:16px;font-family:Arial,Helvetica,sans-serif;">
  <tr><td style="padding:0 0 8px 0;"><a href="https://${web}" target="_blank" style="text-decoration:none;"><img src="${LOGO}" width="200" height="50" alt="${escapeHtml(a.name)}" style="display:block;border:0;"></a></td></tr>
  <tr><td style="font-size:13px;color:#2c2c2a;">
    <span style="font-weight:bold;color:#681318;">${escapeHtml(a.name)}</span><br>
    <span style="color:#666;font-size:12px;">${escapeHtml(verkaeufer)} · ${escapeHtml(a.strasse)}, ${escapeHtml(a.ort)}, ${escapeHtml(a.land)}</span><br>
    <span style="color:#681318;font-weight:bold;">T</span> ${escapeHtml(a.telefon ?? "")}
    &nbsp;·&nbsp; <span style="color:#681318;font-weight:bold;">M</span> <a href="mailto:${a.email ?? ""}" style="color:#2c2c2a;text-decoration:none;">${escapeHtml(a.email ?? "")}</a>
    &nbsp;·&nbsp; <a href="https://${web}" style="color:#681318;">${escapeHtml(web)}</a>
  </td></tr>
</table>
</div>`;
}

function betreffSicher(s: string): string {
  const ascii = s.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ß/g, "ss").replace(/[–—]/g, "-");
  if (/^[\x20-\x7E]*$/.test(ascii)) return ascii;
  return "=?UTF-8?B?" + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + "?=";
}

export function bytesZuBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface Anhang { dateiname: string; pdf: Uint8Array }

function smtpVerbindung(): { client: SMTPClient; from: string } | null {
  const pass = Deno.env.get("SMTP_PASS");
  if (!pass) return null;
  const user = Deno.env.get("SMTP_USER") ?? "info@mantinia-hills.com";
  const from = Deno.env.get("SMTP_FROM") ?? user;
  const client = new SMTPClient({
    connection: {
      hostname: Deno.env.get("SMTP_HOST") ?? "smtp.hostinger.com",
      port: parseInt(Deno.env.get("SMTP_PORT") ?? "465", 10),
      tls: true,
      auth: { username: user, password: pass },
    },
  });
  return { client, from };
}

/** Hauspostfach (Absender). */
export function hauspostfach(): string {
  return Deno.env.get("SMTP_FROM") ?? Deno.env.get("SMTP_USER") ?? "info@mantinia-hills.com";
}

async function senden(mail: Parameters<SMTPClient["send"]>[0], ms = 25_000): Promise<void> {
  const smtp = smtpVerbindung();
  if (!smtp) throw new Error("SMTP_PASS ist nicht gesetzt");
  try {
    await Promise.race([
      smtp.client.send({ ...mail, from: mail.from ?? smtp.from }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("SMTP-Zeitüberschreitung")), ms)),
    ]);
  } finally {
    try { await smtp.client.close(); } catch { /* schon geschlossen */ }
  }
}

/**
 * Mail an den Gast (Kopie ans Hauspostfach). Gibt true zurück, wenn sie raus ist.
 * Fehler werden protokolliert und nicht weitergeworfen.
 */
export async function gastMail(o: {
  an: string; vorlage: Vorlage; werte: Record<string, string>; anbieter: Anbieter; verkaeufer: string;
  button?: { url: string; label: string }; anhaenge?: Anhang[];
}): Promise<boolean> {
  try {
    const fromName = Deno.env.get("SMTP_FROM_NAME") ?? "Ferienhaus Mantinia Hills";
    const text = ersetzePlatzhalter(o.vorlage.text, o.werte);
    const html = mailRahmen(textZuHtml(text, o.button ? buttonHtml(o.button.url, o.button.label) : ""), o.anbieter, o.verkaeufer);
    await senden({
      from: `${fromName} <${hauspostfach()}>`,
      to: o.an,
      bcc: hauspostfach(),
      subject: betreffSicher(ersetzePlatzhalter(o.vorlage.betreff, o.werte)),
      content: "auto",
      html,
      attachments: (o.anhaenge ?? []).map((a) => ({
        filename: a.dateiname, encoding: "base64" as const, content: bytesZuBase64(a.pdf), contentType: "application/pdf",
      })),
    });
    return true;
  } catch (err) {
    console.error(`Mail an Gast fehlgeschlagen (${o.vorlage.betreff}):`, fehlerText(err));
    return false;
  }
}

/** Hinweis an den Betreiber (Einstellung benachrichtigung_email, sonst Hauspostfach). */
export async function betreiberMail(an: string | null | undefined, betreff: string, text: string): Promise<boolean> {
  try {
    await senden({
      from: `Mantinia Hills Buchungen <${hauspostfach()}>`,
      to: an?.trim() || hauspostfach(),
      subject: betreffSicher(betreff),
      content: text,
    }, 20_000);
    return true;
  } catch (err) {
    console.error(`Betreiber-Mail fehlgeschlagen (${betreff}):`, fehlerText(err));
    return false;
  }
}

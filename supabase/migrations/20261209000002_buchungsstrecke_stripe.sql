-- Umbauplan Phase 2 (08.12.2026), Teil 2: Buchungsstrecke mit Stripe Checkout.
--
-- Nur ergänzend: keine Buchung, kein Dokument und keine Rechnungsnummer wird
-- geändert oder gelöscht. Alte Spalten (Angebot, Transfer, Sprache …) bleiben
-- für das Archiv stehen. Der neue Status 'reserviert' wird hier bewusst nur
-- als Text verglichen (status::text), weil Teil 1 ihn erst angelegt hat.

-- ---------------------------------------------------------------------------
-- 1) Neue Spalten in buchungen
-- ---------------------------------------------------------------------------
alter table buchungen
  add column if not exists stripe_checkout_session_id text,   -- zuletzt erzeugte Checkout-Sitzung
  add column if not exists stripe_payment_intent_id text,     -- Zahlung der Anzahlung bzw. des Vollbetrags
  add column if not exists anzahlung_eur numeric(10,2),       -- bei Buchung fälliger Betrag (30 % oder 100 %)
  add column if not exists rest_eur numeric(10,2),            -- Restbetrag (0 bei Vollzahlung)
  add column if not exists rest_faellig_am date,              -- ab diesem Tag geht der Zahlungslink raus
  add column if not exists rest_link_gesendet_am timestamptz,
  add column if not exists rest_erinnert_am timestamptz,
  add column if not exists rest_warnung_am timestamptz,       -- Hinweis an Jan: Rest kurz vor Anreise offen
  add column if not exists erstattet_eur numeric(10,2) not null default 0,
  add column if not exists positionen jsonb,                  -- Preisaufstellung zum Buchungszeitpunkt
  add column if not exists agb_bestaetigt_am timestamptz,     -- Gast hat AGB und Storno bestätigt
  add column if not exists zahlungsart text,                  -- 'stripe' | 'ueberweisung'
  add column if not exists klaerung text;                     -- gesetzt = bitte prüfen (z. B. Zahlung trotz belegtem Zeitraum)

create index if not exists buchungen_stripe_session_idx on buchungen (stripe_checkout_session_id);
create index if not exists buchungen_rest_faellig_idx on buchungen (rest_faellig_am) where rest_faellig_am is not null;

-- ---------------------------------------------------------------------------
-- 2) Zahlungen: eine Zeile je Zahlungseingang (Stripe oder Überweisung).
--    Die eindeutige Checkout-Sitzung sorgt dafür, dass ein doppelt
--    zugestelltes Stripe-Ereignis nur EINE Rechnung erzeugt.
-- ---------------------------------------------------------------------------
create table if not exists zahlungen (
  id uuid primary key default gen_random_uuid(),
  buchung_id uuid not null references buchungen(id) on delete restrict,
  art text not null check (art in ('anzahlung', 'voll', 'rest')),
  methode text not null default 'stripe' check (methode in ('stripe', 'ueberweisung')),
  betrag numeric(10,2) not null check (betrag > 0),
  stripe_checkout_session_id text unique,
  stripe_payment_intent_id text,
  erstattet_eur numeric(10,2) not null default 0,
  dokument_id uuid references dokumente(id) on delete restrict,
  rechnung_lease_am timestamptz,            -- Sperre, solange eine Rechnung erzeugt wird
  eingegangen_am timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists zahlungen_buchung_idx on zahlungen (buchung_id);
create index if not exists zahlungen_pi_idx on zahlungen (stripe_payment_intent_id);

alter table zahlungen enable row level security;
drop policy if exists admin_alles on zahlungen;
create policy admin_alles on zahlungen for all to authenticated using (true) with check (true);

-- ---------------------------------------------------------------------------
-- 3) Stripe-Ereignisse: Protokoll + „nur einmal verarbeiten".
-- ---------------------------------------------------------------------------
create table if not exists stripe_ereignisse (
  id text primary key,                      -- evt_…
  typ text not null,
  buchung_id uuid,
  verarbeitet_am timestamptz,               -- null = noch nicht (erfolgreich) verarbeitet
  fehler text,
  created_at timestamptz not null default now()
);
alter table stripe_ereignisse enable row level security;
drop policy if exists admin_lesen on stripe_ereignisse;
create policy admin_lesen on stripe_ereignisse for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- 4) Sperrzeiten (Eigennutzung, Wartung). von = erster gesperrter Tag,
--    bis = Tag NACH dem letzten gesperrten Tag (wie Abreise / iCal DTEND).
-- ---------------------------------------------------------------------------
create table if not exists sperrzeiten (
  id uuid primary key default gen_random_uuid(),
  von date not null,
  bis date not null,
  grund text,
  created_at timestamptz not null default now(),
  constraint sperrzeiten_zeitraum check (bis > von)
);
alter table sperrzeiten enable row level security;
drop policy if exists admin_alles on sperrzeiten;
create policy admin_alles on sperrzeiten for all to authenticated using (true) with check (true);

-- ---------------------------------------------------------------------------
-- 5) Einstellungen (Regeln nur hier, nie im Code). Bestehende Werte
--    (anzahlung_prozent_default, storno_stufen …) bleiben unverändert.
-- ---------------------------------------------------------------------------
insert into einstellungen (key, value) values
  ('mindest_naechte', '5'::jsonb),
  ('vorlauf_tage', '1'::jsonb),
  ('restzahlung_tage_vorher', '14'::jsonb),
  ('reservierung_minuten', '30'::jsonb),
  ('max_personen', '6'::jsonb),
  ('rest_erinnerung_tage', '7'::jsonb),
  ('rest_hinweis_tage_vor_anreise', '3'::jsonb),
  -- Telefonbuchung mit Überweisung: so lange ist der Zeitraum bis zum Eingang der Anzahlung gehalten
  ('ueberweisung_frist_tage', '7'::jsonb),
  ('verkaeufer', '"Thomas und Christian Mayer"'::jsonb),
  ('agb_url', '"https://mantinia-hills.com/agb"'::jsonb),
  ('buchung_erfolg_url', '"https://mantinia-hills.com/buchung-erfolgreich"'::jsonb),
  ('buchung_abbruch_url', '"https://mantinia-hills.com/buchung-abgebrochen"'::jsonb),
  ('mail_texte', '{}'::jsonb),
  -- Empfänger der Hinweise an den Betreiber; leer = Hauspostfach (SMTP-Absender)
  ('benachrichtigung_email', '""'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 6) Verfügbarkeit an EINER Stelle.
--    Belegt: angezahlt/bezahlt/abgeschlossen, laufende Reservierungen
--    (reserviert_bis in der Zukunft), Alt-Status „bestaetigt" ohne Frist
--    (angenommene Angebote aus dem alten Ablauf), iCal-Blockierungen, Sperrzeiten.
--    Regel: zwischen zwei Belegungen bleibt mindestens ein Tag frei.
-- ---------------------------------------------------------------------------
create or replace function public.belegte_zeitraeume(p_ausser uuid default null)
returns table (von date, bis date, art text, buchung_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return query
    select b.anreise, b.abreise, 'buchung'::text, b.id
      from buchungen b
     where (p_ausser is null or b.id <> p_ausser)
       and (
         b.status::text in ('angezahlt', 'bezahlt', 'abgeschlossen')
         or (b.status::text = 'reserviert' and b.reserviert_bis > now())
         or (b.status::text = 'bestaetigt' and (b.reserviert_bis is null or b.reserviert_bis > now()))
       )
    union all
    select i.von, i.bis, ('extern:' || i.quelle)::text, null::uuid from ical_blockierungen i
    union all
    select s.von, s.bis, 'sperrzeit'::text, null::uuid from sperrzeiten s;
end $$;

create or replace function public.zeitraum_frei(p_anreise date, p_abreise date, p_ausser uuid default null)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return not exists (
    select 1 from public.belegte_zeitraeume(p_ausser) z
     where z.von <= p_abreise and z.bis >= p_anreise
  );
end $$;

-- Prüfen und Anlegen in einem Schritt (Sperre gegen zwei gleichzeitige Buchungen).
-- Gibt die neue Buchungs-ID zurück oder NULL, wenn der Zeitraum belegt ist.
create or replace function public.buchung_reservieren(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_anreise date := (p->>'anreise')::date;
  v_abreise date := (p->>'abreise')::date;
begin
  perform pg_advisory_xact_lock(hashtext('mantinia_buchung_reservieren'));
  if not public.zeitraum_frei(v_anreise, v_abreise) then
    return null;
  end if;
  insert into buchungen (
    status, quelle, sprache, vorname, nachname, email, telefon, personen, anreise, abreise,
    endreinigung_eur, uebernachtung_eur, gesamtpreis_eur, saison_aufschluesselung, positionen,
    anzahlung_eur, rest_eur, rest_faellig_am, reserviert_bis, agb_bestaetigt_am, zahlungsart,
    anfrage_zeitpunkt, seite, notizen, raw_payload
  ) values (
    (p->>'status')::buchung_status,
    coalesce(p->>'quelle', 'direktbuchung')::anfrage_quelle,
    'de',
    p->>'vorname', p->>'nachname', p->>'email', nullif(p->>'telefon', ''),
    (p->>'personen')::int, v_anreise, v_abreise,
    (p->>'endreinigung_eur')::numeric, (p->>'uebernachtung_eur')::numeric, (p->>'gesamtpreis_eur')::numeric,
    p->>'saison_aufschluesselung', p->'positionen',
    (p->>'anzahlung_eur')::numeric, (p->>'rest_eur')::numeric, (p->>'rest_faellig_am')::date,
    (p->>'reserviert_bis')::timestamptz, (p->>'agb_bestaetigt_am')::timestamptz, p->>'zahlungsart',
    coalesce((p->>'anfrage_zeitpunkt')::timestamptz, now()), p->>'seite', nullif(p->>'notizen', ''),
    p->'raw_payload'
  ) returning id into v_id;
  return v_id;
end $$;

revoke all on function public.belegte_zeitraeume(uuid) from public, anon;
revoke all on function public.zeitraum_frei(date, date, uuid) from public, anon;
revoke all on function public.buchung_reservieren(jsonb) from public, anon, authenticated;
grant execute on function public.belegte_zeitraeume(uuid) to authenticated, service_role;
grant execute on function public.zeitraum_frei(date, date, uuid) to authenticated, service_role;
grant execute on function public.buchung_reservieren(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 7) Cron-Jobs
-- ---------------------------------------------------------------------------
-- iCal-Abgleich alle 15 Minuten statt stündlich (neuer Job, alter wird entfernt).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'ical-sync-stuendlich') then
    perform cron.unschedule('ical-sync-stuendlich');
  end if;
  if exists (select 1 from cron.job where jobname = 'ical-sync-15min') then
    perform cron.unschedule('ical-sync-15min');
  end if;
end $$;
select cron.schedule(
  'ical-sync-15min',
  '*/15 * * * *',
  $cmd$ select net.http_post(
     url := 'https://fiicnznmxbahfnansckp.supabase.co/functions/v1/ical-sync?key=' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_key'),
     body := '{}'::jsonb
   ) $cmd$
);

-- Restzahlung: Zahlungslinks, Erinnerungen, Hinweis an Jan (täglich 7:15 UTC = 9:15/10:15 Uhr in Griechenland).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'restzahlung-taeglich') then
    perform cron.unschedule('restzahlung-taeglich');
  end if;
end $$;
select cron.schedule(
  'restzahlung-taeglich',
  '15 7 * * *',
  $cmd$ select net.http_post(
     url := 'https://fiicnznmxbahfnansckp.supabase.co/functions/v1/restzahlung?key=' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_key'),
     body := '{}'::jsonb
   ) $cmd$
);

-- Reservierungen ohne Zahlung freigeben (Sicherheitsnetz, falls das
-- Stripe-Ereignis „expired" ausbleibt). 10 Minuten Kulanz nach Fristende.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'reservierung-ablauf') then
    perform cron.unschedule('reservierung-ablauf');
  end if;
end $$;
select cron.schedule(
  'reservierung-ablauf',
  '*/5 * * * *',
  $cmd$ update buchungen
       set status = 'abgelehnt',
           ablehnungsgrund = case when status::text = 'reserviert' then 'zahlung_abgebrochen' else 'nicht_bezahlt' end,
           reserviert_bis = null
     where status::text in ('reserviert', 'bestaetigt')
       and reserviert_bis is not null
       and reserviert_bis < now() - interval '10 minutes' $cmd$
);

-- Nach der Abreise: bezahlte Buchungen automatisch abschließen.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'abschluss-taeglich') then
    perform cron.unschedule('abschluss-taeglich');
  end if;
end $$;
select cron.schedule(
  'abschluss-taeglich',
  '5 1 * * *',
  $cmd$ update buchungen set status = 'abgeschlossen'
     where status::text = 'bezahlt'
       and abreise < (now() at time zone 'Europe/Athens')::date $cmd$
);

-- Sofortangebot: Website-Anfragen bekommen automatisch ein Angebot (anfrage-webhook).
-- Schalter in den Einstellungen; false = Anfragen bleiben „neu" wie bisher.
insert into public.einstellungen (key, value)
values ('sofortangebot_aktiv', 'true'::jsonb)
on conflict (key) do nothing;

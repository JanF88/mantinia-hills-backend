-- Cron-Schlüssel aus dem (öffentlichen) Repo entfernen.
-- Der neue Schlüssel wird IN der Datenbank zufällig erzeugt und liegt nur in der
-- Supabase-Vault: niemand muss ihn kennen oder kopieren. Die Cron-Jobs lesen ihn
-- zur Laufzeit aus der Vault, die Edge Functions prüfen ihn per RPC cron_key_ok()
-- (nur service_role darf die Funktion ausführen).

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'cron_key') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
      'cron_key',
      'Schlüssel für Cron-Aufrufe der Edge Functions (angebot-ablauf, angebot-erinnerung, feedback-anfragen, ical-sync)'
    );
  end if;
end $$;

create or replace function public.cron_key_ok(p_key text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select coalesce(p_key, '') <> '' and exists (
    select 1 from vault.decrypted_secrets where name = 'cron_key' and decrypted_secret = p_key
  );
$$;

revoke all on function public.cron_key_ok(text) from public, anon, authenticated;
grant execute on function public.cron_key_ok(text) to service_role;

-- Cron-Jobs: Schlüssel zur Laufzeit aus der Vault statt fest im Befehl.
do $$
declare
  j record;
  fn text;
begin
  for j in select jobid, jobname from cron.job
           where jobname in ('ical-sync-stuendlich', 'feedback-anfragen-taeglich', 'angebot-erinnerung-taeglich', 'angebot-ablauf-taeglich')
  loop
    fn := case j.jobname
      when 'ical-sync-stuendlich' then 'ical-sync'
      when 'feedback-anfragen-taeglich' then 'feedback-anfragen'
      when 'angebot-erinnerung-taeglich' then 'angebot-erinnerung'
      when 'angebot-ablauf-taeglich' then 'angebot-ablauf'
    end;
    perform cron.alter_job(
      j.jobid,
      command := format(
        $cmd$ select net.http_post(
       url := 'https://fiicnznmxbahfnansckp.supabase.co/functions/v1/%s?key=' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_key'),
       body := '{}'::jsonb
     ) $cmd$, fn)
    );
  end loop;
end $$;

-- Feedback-Erinnerung (einmalig, 7 Tage nach der ersten Anfrage).
alter table buchungen add column if not exists feedback_erinnert_am timestamptz;

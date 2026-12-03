-- „Erst zahlen, dann gebucht": Direktbuchungen sind bis zur PayPal-Zahlung nur
-- befristet reserviert. reserviert_bis gesetzt = Reservierung wartet auf Zahlung.
alter table buchungen add column if not exists reserviert_bis timestamptz;

create index if not exists buchungen_reserviert_bis_idx
  on buchungen (reserviert_bis) where reserviert_bis is not null;

-- Unbezahlte Reservierungen alle 5 Minuten schließen (Termin wird wieder frei).
-- paypal-zahlung prüft die Frist selbst (+5 Min. Kulanz) VOR dem Capture,
-- daher wird für einen freigegebenen Termin nie Geld eingezogen.
select cron.schedule(
  'reservierung-ablauf',
  '*/5 * * * *',
  $$ update buchungen
       set status = 'abgelehnt', ablehnungsgrund = 'nicht_bezahlt', reserviert_bis = null
     where status = 'bestaetigt'
       and reserviert_bis is not null
       and reserviert_bis < now() - interval '10 minutes' $$
);

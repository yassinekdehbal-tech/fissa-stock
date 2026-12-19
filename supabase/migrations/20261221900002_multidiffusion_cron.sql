-- FISSA STOCK - multidiffusion : appel planifié
--
-- Toutes les 10 minutes, la base réveille la fonction Edge `marketplace-sync`,
-- qui importe les commandes eBay et rattrape les annonces à synchroniser.
-- `marketplace_sync_kick` ne fait rien tant que le canal eBay est inactif.
-- Migration propre à l'hébergement Supabase (pg_net, pg_cron) : elle n'est
-- pas jouée par les tests en mémoire.

create extension if not exists pg_net;
create extension if not exists pg_cron;

insert into public.internal_settings(key, value)
values ('functions_url', 'https://mkgxnnihcldspbedqwge.supabase.co/functions/v1')
on conflict (key) do update set value = excluded.value, updated_at = now();

select cron.unschedule(jobid) from cron.job where jobname = 'marketplace-sync';
select cron.schedule('marketplace-sync', '*/10 * * * *', $$select public.marketplace_sync_kick()$$);

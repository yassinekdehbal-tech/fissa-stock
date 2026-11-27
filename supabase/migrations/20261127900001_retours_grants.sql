-- Durcissement après le socle « retours » : deux fonctions créées par les
-- migrations 20261126900001 et 20261126900002 gardaient le droit d'exécution
-- par défaut (PUBLIC).
--   - assign_sale_number : fonction de trigger, jamais appelée directement ;
--   - norm_ref : utilitaire des RPC, sans intérêt pour un visiteur anonyme.
revoke execute on function public.assign_sale_number() from public, anon, authenticated;
revoke execute on function public.norm_ref(text) from public, anon;
grant execute on function public.norm_ref(text) to authenticated;

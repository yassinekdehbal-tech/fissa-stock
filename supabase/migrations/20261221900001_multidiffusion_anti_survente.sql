-- FISSA STOCK - multidiffusion : anti-survente réelle
--
-- Avant ce lot, seule une vente saisie sur un canal retirait les annonces des
-- autres canaux, et seulement en base : une pièce vendue au comptoir, posée à
-- l'atelier ou archivée restait en vente sur eBay.
--
--   1. Toute variation du stock, du prix ou de l'archivage d'une pièce en ligne
--      marque ses annonces « à synchroniser » (`publications.sync_pending`),
--      quel que soit le chemin (caisse, atelier, archivage, correction, retour).
--   2. La fonction Edge `marketplace-sync` traite ces annonces : retrait sur
--      eBay si la pièce n'est plus vendable, sinon mise à jour de la quantité
--      et du prix. Les canaux à dépôt manuel restent signalés « à retirer ».
--   3. Une vente en ligne baisse le stock de la quantité vendue (et non plus
--      de tout le stock).
--   4. Les réglages internes (adresse des fonctions, secret de l'appel
--      planifié) vivent dans une table fermée à l'application.

-- 1) Annonces à synchroniser ---------------------------------------
alter table public.publications
  add column sync_pending boolean not null default false,
  add column sync_requested_at timestamptz,
  add column sync_attempts integer not null default 0;
create index idx_publications_sync_pending on public.publications (org_id) where sync_pending;

-- 2) Réglages internes (jamais lus par l'application) --------------
create table public.internal_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.internal_settings enable row level security;
revoke all on public.internal_settings from public, anon, authenticated;

-- Secret de l'appel planifié : tiré au hasard ici, il ne sort jamais de la base.
insert into public.internal_settings(key, value)
values ('cron_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- Vérifie le secret présenté par un appel planifié (fonction Edge, clé de service).
create function public.internal_cron_check(p_secret text)
returns boolean language sql stable security definer set search_path to 'public'
as $function$
  select coalesce(length(p_secret), 0) >= 32
    and exists (select 1 from public.internal_settings where key = 'cron_secret' and value = p_secret);
$function$;
revoke execute on function public.internal_cron_check(text) from public, anon, authenticated;
grant execute on function public.internal_cron_check(text) to service_role;

-- Réveille la fonction Edge `marketplace-sync` (sans attendre sa réponse).
-- Sans canal eBay actif, sans pg_net ou sans réglage, ne fait rien. Ne lève
-- jamais d'erreur : une vente ne doit pas échouer parce qu'eBay est injoignable.
create function public.marketplace_sync_kick()
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from public.sales_channels where active and integration = 'api' and key = 'ebay') then return; end if;
  if to_regproc('net.http_post') is null then return; end if;
  select value into v_url from public.internal_settings where key = 'functions_url';
  select value into v_secret from public.internal_settings where key = 'cron_secret';
  if v_url is null or v_secret is null then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 60000)'
    using v_url || '/marketplace-sync',
          jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
          '{}'::jsonb;
exception when others then
  null;
end; $function$;
revoke execute on function public.marketplace_sync_kick() from public, anon, authenticated;

-- 3) La pièce bouge : ses annonces en ligne sont à synchroniser ----
create function public.trg_piece_publications_sync()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_n integer;
begin
  update public.publications
    set sync_pending = true, sync_requested_at = now(), sync_attempts = 0
    where piece_id = new.id and status = 'published';
  get diagnostics v_n = row_count;
  if v_n > 0 then perform public.marketplace_sync_kick(); end if;
  return null;
end; $function$;
create trigger trg_pieces_publications_sync after update of qty, price, archived on public.pieces
  for each row
  when (new.qty is distinct from old.qty or new.price is distinct from old.price or new.archived is distinct from old.archived)
  execute function public.trg_piece_publications_sync();
revoke execute on function public.trg_piece_publications_sync() from public, anon, authenticated;

-- 4) Vente sur un canal : le stock baisse de la quantité vendue -----
-- p_qty absent = tout le stock (ancien comportement, gardé pour compatibilité).
drop function public.mark_piece_sold(uuid, channel_key, numeric);
create function public.mark_piece_sold(
  p_piece uuid,
  p_channel channel_key default null::channel_key,
  p_prix numeric default null::numeric,
  p_qty integer default null
)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_piece public.pieces;
  v_sold integer;
begin
  select * into v_piece from public.pieces where id = p_piece for update;
  if not found then raise exception 'piece introuvable'; end if;
  if auth.uid() is not null and v_piece.org_id <> public.current_org_id() then
    raise exception 'not authorized';
  end if;
  v_sold := least(greatest(coalesce(p_qty, v_piece.qty), 0), greatest(v_piece.qty, 0));
  if v_sold > 0 then
    -- Le déclencheur de `pieces` marque les annonces encore en ligne à synchroniser
    update public.pieces set qty = qty - v_sold where id = p_piece;
    insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, channel, user_id, org_id)
    values (p_piece, v_piece.ref, v_piece.name, 'vente-marketplace', -v_sold, coalesce(p_prix, v_piece.price), p_channel, auth.uid(), v_piece.org_id);
  end if;
  -- Dernier exemplaire parti : l'annonce du canal vendeur est close par la
  -- plateforme, elle passe « vendue ». Les autres canaux restent « en ligne »
  -- et « à synchroniser » jusqu'à leur retrait effectif.
  if v_piece.qty - v_sold <= 0 and p_channel is not null then
    update public.publications pub
      set status = 'sold'::publication_status, sync_pending = false, updated_at = now()
    from public.sales_channels sc
    where pub.channel_id = sc.id and pub.piece_id = p_piece and sc.key = p_channel
      and pub.status = 'published';
  end if;
end; $function$;
revoke execute on function public.mark_piece_sold(uuid, channel_key, numeric, integer) from public, anon;
grant execute on function public.mark_piece_sold(uuid, channel_key, numeric, integer) to authenticated, service_role;

create or replace function public.record_marketplace_sale(
  p_piece uuid,
  p_channel channel_key,
  p_prix numeric default null,
  p_external_order_id text default null,
  p_external_line_item_id text default null,
  p_buyer_name text default '',
  p_buyer_address text default '',
  p_buyer_contact text default '',
  p_qty integer default 1,
  p_paid boolean default false,
  p_notes text default ''
)
returns uuid
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_piece public.pieces;
  v_channel public.sales_channels;
  v_order uuid;
  v_listing text;
  v_qty integer := greatest(coalesce(p_qty, 1), 1);
  v_notes text := coalesce(p_notes, '');
begin
  select * into v_piece from public.pieces where id = p_piece for update;
  if not found then raise exception 'piece introuvable'; end if;
  if auth.uid() is not null then
    if v_piece.org_id <> public.current_org_id() then raise exception 'not authorized'; end if;
    if not (public.is_admin() or public.has_perm('vendeur')) then raise exception 'not authorized'; end if;
  end if;

  select * into v_channel from public.sales_channels
    where org_id = v_piece.org_id and key = p_channel limit 1;

  -- Déjà enregistrée (webhook rejoué, synchro répétée) : on renvoie la commande.
  if p_external_order_id is not null then
    select id into v_order from public.marketplace_orders
      where org_id = v_piece.org_id
        and channel_id is not distinct from v_channel.id
        and external_order_id = p_external_order_id
        and external_line_item_id is not distinct from p_external_line_item_id;
    if v_order is not null then
      update public.marketplace_orders
        set payment_status = case when p_paid and payment_status = 'pending' then 'paid' else payment_status end,
            paid_at = case when p_paid and paid_at is null then now() else paid_at end
        where id = v_order;
      return v_order;
    end if;
  end if;

  select external_id into v_listing from public.publications
    where piece_id = p_piece and channel_id = v_channel.id;

  -- Vendue en ligne alors que le stock n'y est plus : la commande est gardée,
  -- avec une alerte, pour être annulée ou servie autrement.
  if v_piece.qty < v_qty then
    v_notes := concat_ws(E'\n', nullif(v_notes, ''),
      'SURVENTE : ' || v_qty || ' vendu(s) en ligne pour ' || greatest(v_piece.qty, 0) || ' en stock. À annuler sur la plateforme ou à servir autrement.');
  end if;

  perform public.mark_piece_sold(p_piece, p_channel, p_prix, v_qty);

  insert into public.marketplace_orders (
    org_id, piece_id, channel_id, external_order_id, external_line_item_id, external_listing_id,
    ref, name, qty, amount, buyer_name, buyer_address, buyer_contact,
    payment_status, paid_at, notes
  ) values (
    v_piece.org_id, p_piece, v_channel.id, p_external_order_id, p_external_line_item_id, v_listing,
    v_piece.ref, v_piece.name, v_qty,
    round(coalesce(p_prix, v_piece.price) * v_qty, 2),
    coalesce(p_buyer_name, ''), coalesce(p_buyer_address, ''), coalesce(p_buyer_contact, ''),
    case when p_paid then 'paid'::order_payment_status else 'pending'::order_payment_status end,
    case when p_paid then now() else null end,
    v_notes
  ) returning id into v_order;
  return v_order;
end; $function$;

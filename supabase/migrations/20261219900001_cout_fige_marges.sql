-- =============================================================
-- FISSA STOCK - coût figé à la vente et marges
--
-- À chaque sortie de pièce (ticket de caisse, pose à l'atelier, vente en
-- ligne), le coût de la pièce à cet instant est noté dans `sale_costs`. La
-- marge d'une vente ne bouge donc plus quand le prix d'achat change ensuite.
--
-- Coût retenu : le dernier prix d'achat connu (dernière réception qui porte
-- un prix). Sans prix connu, la ligne est notée « inconnu » : elle n'est
-- jamais comptée comme une marge de 100 %. Quand le prix est saisi plus
-- tard (rattrapage), les lignes restées sans coût sont complétées et
-- marquées « reconstitué ».
--
-- `sale_items` et `stock_movements` sont lus par toute l'équipe : le coût
-- est rangé à part, lu par l'administrateur et le responsable seulement.
-- Les prix de vente sont TTC, les coûts HT.
-- =============================================================

-- 1) Registre des coûts figés ------------------------------------
create table public.sale_costs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- comptoir : ligne d'un ticket ; chantier : pose à l'atelier ; marketplace : vente en ligne
  kind text not null check (kind in ('comptoir', 'chantier', 'marketplace')),
  sale_item_id uuid references public.sale_items(id) on delete cascade,
  intervention_id uuid references public.interventions(id) on delete cascade,
  intervention_part_id uuid references public.intervention_parts(id) on delete set null,
  movement_id uuid references public.stock_movements(id) on delete cascade,
  piece_id uuid references public.pieces(id) on delete set null,
  ref text not null default '',
  name text not null default '',
  -- Négatif : pose annulée à l'atelier
  qty integer not null check (qty <> 0),
  -- Prix de vente unitaire TTC, remise du ticket déduite
  unit_price numeric(10,2) not null default 0,
  -- Coût unitaire HT ; null = inconnu
  unit_cost numeric(10,2) check (unit_cost is null or unit_cost >= 0),
  cost_source text not null default 'inconnu' check (cost_source in ('reception', 'reconstitue', 'inconnu')),
  receipt_id uuid references public.stock_receipts(id) on delete set null,
  sold_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint sale_costs_link_check check (
    (kind = 'comptoir' and sale_item_id is not null)
    or (kind = 'chantier' and intervention_id is not null)
    or (kind = 'marketplace' and movement_id is not null)),
  constraint sale_costs_source_check check ((unit_cost is null) = (cost_source = 'inconnu'))
);
create unique index sale_costs_sale_item_key on public.sale_costs (sale_item_id) where sale_item_id is not null;
create unique index sale_costs_movement_key on public.sale_costs (movement_id) where movement_id is not null;
create index idx_sale_costs_org_sold on public.sale_costs (org_id, sold_at desc);
create index idx_sale_costs_piece on public.sale_costs (piece_id) where unit_cost is null;
create index idx_sale_costs_intervention on public.sale_costs (intervention_id) where intervention_id is not null;
create index idx_sale_costs_part on public.sale_costs (intervention_part_id) where intervention_part_id is not null;
alter table public.sale_costs enable row level security;

create function public.can_see_margins()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('responsable') $$;

-- Lecture : administrateur et responsable. Écriture : par les déclencheurs seulement.
create policy sale_costs_read on public.sale_costs for select to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins());
revoke all on public.sale_costs from anon;
revoke insert, update, delete, truncate on public.sale_costs from authenticated;

-- Réception d'une pièce commandée pour un chantier : elle n'entre pas en stock,
-- la réception est rattachée à la ligne du chantier.
alter table public.stock_receipts
  add column intervention_part_id uuid references public.intervention_parts(id) on delete set null;
create index idx_stock_receipts_part on public.stock_receipts (intervention_part_id) where intervention_part_id is not null;

-- 2) Écriture d'une ligne de coût (interne) ------------------------
-- Dernier prix d'achat connu : de la pièce du stock, sinon de la ligne de
-- chantier (pièce hors stock). `p_backfill` : reprise de l'existant.
create function public.sale_cost_add(
  p_org uuid, p_kind text, p_sale_item uuid, p_intervention uuid, p_part uuid, p_movement uuid,
  p_piece uuid, p_ref text, p_name text, p_qty integer, p_unit_price numeric, p_at timestamptz,
  p_backfill boolean default false)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_cost numeric;
  v_receipt uuid;
begin
  if p_qty is null or p_qty = 0 then return; end if;
  if p_piece is not null then
    select r.unit_cost, r.id into v_cost, v_receipt from public.stock_receipts r
      where r.piece_id = p_piece and r.org_id = p_org and r.unit_cost is not null
      order by r.received_at desc, r.id desc limit 1;
  elsif p_part is not null then
    select r.unit_cost, r.id into v_cost, v_receipt from public.stock_receipts r
      where r.intervention_part_id = p_part and r.org_id = p_org and r.unit_cost is not null
      order by r.received_at desc, r.id desc limit 1;
  end if;
  insert into public.sale_costs(org_id, kind, sale_item_id, intervention_id, intervention_part_id, movement_id,
      piece_id, ref, name, qty, unit_price, unit_cost, cost_source, receipt_id, sold_at)
    values (p_org, p_kind, p_sale_item, p_intervention, p_part, p_movement,
      p_piece, coalesce(p_ref, ''), coalesce(p_name, ''), p_qty, round(coalesce(p_unit_price, 0), 2), v_cost,
      case when v_cost is null then 'inconnu' when p_backfill then 'reconstitue' else 'reception' end,
      v_receipt, coalesce(p_at, now()));
end; $function$;

-- 3) Ticket de caisse : une ligne de coût par ligne de vente --------
create function public.trg_sale_item_cost()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_sale public.sales;
begin
  select * into v_sale from public.sales where id = new.sale_id;
  perform public.sale_cost_add(new.org_id, 'comptoir', new.id, null, null, null,
    new.piece_id, new.ref, new.name, new.qty,
    new.prix_unitaire * (1 - coalesce(v_sale.discount, 0) / 100), v_sale.created_at);
  return null;
end; $function$;
create trigger trg_sale_items_cost after insert on public.sale_items
  for each row execute function public.trg_sale_item_cost();

-- 4) Atelier : pose (qty_used augmente) ou pose annulée (qty_used diminue)
create function public.trg_intervention_part_cost()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_delta integer := new.qty_used - old.qty_used;
  v_last public.sale_costs;
begin
  if v_delta > 0 then
    perform public.sale_cost_add(new.org_id, 'chantier', null, new.intervention_id, new.id, null,
      new.piece_id, new.ref, new.name, v_delta, new.prix_unitaire, now());
  elsif v_delta < 0 then
    -- La pose annulée reprend le coût de la dernière pose de cette ligne.
    select * into v_last from public.sale_costs
      where intervention_part_id = new.id and qty > 0
      order by sold_at desc, created_at desc limit 1;
    insert into public.sale_costs(org_id, kind, intervention_id, intervention_part_id, piece_id, ref, name,
        qty, unit_price, unit_cost, cost_source, receipt_id, sold_at)
      values (new.org_id, 'chantier', new.intervention_id, new.id, new.piece_id, coalesce(new.ref, ''), coalesce(new.name, ''),
        v_delta, coalesce(v_last.unit_price, new.prix_unitaire, 0), v_last.unit_cost,
        coalesce(v_last.cost_source, 'inconnu'), v_last.receipt_id, now());
  end if;
  return null;
end; $function$;
create trigger trg_intervention_parts_cost after update of qty_used on public.intervention_parts
  for each row when (new.qty_used is distinct from old.qty_used)
  execute function public.trg_intervention_part_cost();

-- 5) Vente en ligne : le mouvement `vente-marketplace` porte la sortie
create function public.trg_movement_cost()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if new.qty_delta < 0 then
    perform public.sale_cost_add(new.org_id, 'marketplace', null, null, null, new.id,
      new.piece_id, new.ref, new.name, -new.qty_delta, new.prix, new.created_at);
  end if;
  return null;
end; $function$;
create trigger trg_stock_movements_cost after insert on public.stock_movements
  for each row when (new.type::text = 'vente-marketplace')
  execute function public.trg_movement_cost();

-- 6) Prix d'achat saisi après la vente : les lignes sans coût sont complétées
create function public.trg_receipt_fill_costs()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if new.unit_cost is null then return null; end if;
  update public.sale_costs set unit_cost = new.unit_cost, cost_source = 'reconstitue', receipt_id = new.id
    where org_id = new.org_id and unit_cost is null
      and ((new.piece_id is not null and piece_id = new.piece_id)
        or (new.intervention_part_id is not null and intervention_part_id = new.intervention_part_id));
  return null;
end; $function$;
create trigger trg_stock_receipts_fill_costs after insert or update of unit_cost on public.stock_receipts
  for each row execute function public.trg_receipt_fill_costs();

-- 7) Pièce hors stock reçue pour un chantier : le prix d'achat est demandé
drop function public.intervention_part_receive(uuid, integer);
create function public.intervention_part_receive(p_part uuid, p_qty integer, p_unit_cost numeric default null)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
  v_missing integer;
  v_supplier text;
begin
  select * into v_part from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  v := public.intervention_lock(v_part.intervention_id);
  select * into v_part from public.intervention_parts where id = p_part for update;
  if v.status::text not in ('todo', 'in_progress') then
    raise exception 'le chantier doit etre accepte et en cours';
  end if;
  if v_part.piece_id is not null then
    raise exception 'piece du stock : receptionnez-la sur sa fiche, puis reservez-la';
  end if;
  v_missing := v_part.qty - v_part.qty_reserved - v_part.qty_used;
  if p_qty is null or p_qty < 1 or p_qty > v_missing then
    raise exception 'quantite recue invalide (attendu % au plus)', v_missing;
  end if;
  if p_unit_cost is not null and p_unit_cost < 0 then raise exception 'prix d''achat invalide'; end if;
  update public.intervention_parts set
      qty_reserved = qty_reserved + p_qty,
      ordered_at = case when v_missing - p_qty <= 0 then null else ordered_at end,
      ordered_by = case when v_missing - p_qty <= 0 then null else ordered_by end
    where id = p_part;
  -- Trace de la réception, avec ou sans prix : le prix peut être complété plus tard.
  select name into v_supplier from public.suppliers where id = v_part.supplier_id;
  insert into public.stock_receipts(org_id, piece_id, ref, name, supplier_id, supplier_name, qty, unit_cost, doc_ref, user_id, intervention_part_id)
    values (v.org_id, null, coalesce(v_part.ref, ''), coalesce(v_part.name, ''), v_part.supplier_id, coalesce(v_supplier, ''),
            p_qty, round(p_unit_cost, 2), coalesce(v.quote_number, ''), auth.uid(), v_part.id);
  perform public.intervention_touch(v.id);
end; $function$;

-- 8) Reprise de l'existant ----------------------------------------
-- Les ventes passées reçoivent le dernier prix d'achat connu aujourd'hui,
-- marqué « reconstitué » ; sans prix connu, elles restent « inconnu ».
select public.sale_cost_add(si.org_id, 'comptoir', si.id, null, null, null, si.piece_id, si.ref, si.name, si.qty,
    si.prix_unitaire * (1 - coalesce(s.discount, 0) / 100), s.created_at, true)
  from public.sale_items si join public.sales s on s.id = si.sale_id
  where si.qty <> 0;

select public.sale_cost_add(ip.org_id, 'chantier', null, ip.intervention_id, ip.id, null, ip.piece_id, ip.ref, ip.name, ip.qty_used,
    ip.prix_unitaire, coalesce(i.date_done, ip.created_at), true)
  from public.intervention_parts ip join public.interventions i on i.id = ip.intervention_id
  where ip.qty_used > 0;

select public.sale_cost_add(m.org_id, 'marketplace', null, null, null, m.id, m.piece_id, m.ref, m.name, -m.qty_delta,
    m.prix, m.created_at, true)
  from public.stock_movements m
  where m.type::text = 'vente-marketplace' and m.qty_delta < 0;

-- 9) Lignes de marge : coût figé, retours client déduits -----------
-- Une ligne par sortie. `refund` : part du remboursement client (TTC) ;
-- `qty_back` : quantité revenue en stock ou repartie chez le fournisseur,
-- dont le coût est récupéré (une pièce mise au rebut reste une perte).
create function public.margin_lines(p_from timestamptz default null, p_to timestamptz default null)
returns table (
  id uuid, kind text, sold_at timestamptz, doc text, sale_id uuid, sale_item_id uuid, movement_id uuid, intervention_id uuid,
  piece_id uuid, ref text, name text, cat text, supplier text, condition text,
  qty integer, unit_price numeric, unit_cost numeric, cost_source text,
  refund numeric, qty_back integer)
language plpgsql stable security definer set search_path to 'public'
as $function$
#variable_conflict use_column
declare v_org uuid := public.current_org_id();
begin
  if auth.uid() is null or v_org is null or not public.can_see_margins() then
    raise exception 'not authorized';
  end if;
  return query
  with ret as (
    -- Remboursement réparti sur les lignes du retour, au prorata de leur valeur
    select l.sale_item_id,
           sum(case when t.total > 0 then r.refund_amount * (l.qty * l.unit_price) / t.total else 0 end) as refund,
           sum(case when coalesce(l.resolved_outcome, l.outcome) in ('restock', 'fournisseur') then l.qty else 0 end)::integer as qty_back
    from public.customer_return_lines l
    join public.customer_returns r on r.id = l.return_id and r.status = 'valide'
    join (select x.return_id, sum(x.qty * x.unit_price) as total from public.customer_return_lines x group by x.return_id) t
      on t.return_id = l.return_id
    where l.org_id = v_org and l.sale_item_id is not null
    group by l.sale_item_id
  )
  select c.id, c.kind, c.sold_at,
         coalesce(s.number, i.quote_number, m.channel::text, '') as doc,
         si.sale_id, c.sale_item_id, c.movement_id, c.intervention_id,
         c.piece_id, c.ref, c.name,
         coalesce(p.cat, '') as cat, coalesce(p.supplier, '') as supplier, coalesce(p.condition::text, '') as condition,
         c.qty, c.unit_price, c.unit_cost, c.cost_source,
         round(coalesce(ret.refund, 0), 2) as refund, coalesce(ret.qty_back, 0) as qty_back
  from public.sale_costs c
  left join public.sale_items si on si.id = c.sale_item_id
  left join public.sales s on s.id = si.sale_id
  left join public.interventions i on i.id = c.intervention_id
  left join public.stock_movements m on m.id = c.movement_id
  left join public.pieces p on p.id = c.piece_id
  left join ret on ret.sale_item_id = c.sale_item_id
  where c.org_id = v_org
    and (p_from is null or c.sold_at >= p_from)
    and (p_to is null or c.sold_at < p_to)
  order by c.sold_at desc, c.created_at desc;
end; $function$;

-- 10) Lignes de vente : lecture seule hors RPC ---------------------
-- Tout compte de l'équipe pouvait modifier ou supprimer une ligne de vente
-- passée. Les ventes s'écrivent par `checkout_sale` uniquement.
drop policy if exists saleitems_all on public.sale_items;
create policy saleitems_read on public.sale_items for select to authenticated
  using (org_id = public.current_org_id());

-- 11) Droits d'exécution ------------------------------------------
revoke execute on function public.sale_cost_add(uuid, text, uuid, uuid, uuid, uuid, uuid, text, text, integer, numeric, timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.trg_sale_item_cost() from public, anon, authenticated;
revoke execute on function public.trg_intervention_part_cost() from public, anon, authenticated;
revoke execute on function public.trg_movement_cost() from public, anon, authenticated;
revoke execute on function public.trg_receipt_fill_costs() from public, anon, authenticated;
revoke execute on function public.can_see_margins() from public, anon;
revoke execute on function public.intervention_part_receive(uuid, integer, numeric) from public, anon;
revoke execute on function public.margin_lines(timestamptz, timestamptz) from public, anon;
grant execute on function public.can_see_margins() to authenticated;
grant execute on function public.intervention_part_receive(uuid, integer, numeric) to authenticated;
grant execute on function public.margin_lines(timestamptz, timestamptz) to authenticated;

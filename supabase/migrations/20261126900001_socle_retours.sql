-- =============================================================
-- FISSA STOCK - socle commun aux retours et à l'atelier
--
-- Ce que les retours fournisseur, les retours client et les devis atelier
-- ont besoin de trouver en base, et qui n'existait pas :
--   1. permissions « responsable » (dérogations, pointage des avoirs) et
--      « livreur » (remise des retours au fournisseur) ;
--   2. réceptions (stock_receipts) : prix d'achat et n° de BL / facture de
--      chaque approvisionnement. Table à part, et non colonnes de `pieces`,
--      parce que `pieces` est lisible par le rôle anon (boutique, portail) :
--      un prix d'achat n'a rien à y faire ;
--   3. numérotation séquentielle par type de document (doc_counters) :
--      factures FACT-, devis DEV-, avoirs AV-, tickets de vente T-, bons de
--      retour BR- ;
--   4. numéro de ticket sur chaque vente comptoir (sales.number) ;
--   5. journal de caisse (cash_entries) : ventes, remboursements, acomptes.
--      La caisse ne sait aujourd'hui qu'additionner des ventes.
--   6. nouveaux types de mouvement de stock pour les retours fournisseur
--      (ajoutés ici car une valeur d'enum ne peut pas être utilisée dans la
--      transaction qui la crée).
-- =============================================================

-- 1) Permissions ----------------------------------------------
alter table public.profiles add column perm_responsable boolean not null default false;
alter table public.profiles add column perm_livreur boolean not null default false;
comment on column public.profiles.perm_responsable is 'Personne de confiance : dérogations (retours bloqués), pointage des avoirs fournisseur';
comment on column public.profiles.perm_livreur is 'Livreur : valide par scan la remise des retours au fournisseur';

create or replace function public.has_perm(p text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select exists(
    select 1 from public.profiles
    where id = auth.uid()
      and (role='admin'
        or (p='magasinier' and perm_magasinier)
        or (p='vendeur' and perm_vendeur)
        or (p='historique' and perm_historique)
        or (p='responsable' and perm_responsable)
        or (p='livreur' and perm_livreur))
  );
$function$;

create or replace function public.guard_profile_role()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    new.role := old.role;
    new.perm_magasinier := old.perm_magasinier;
    new.perm_vendeur := old.perm_vendeur;
    new.perm_historique := old.perm_historique;
    new.perm_responsable := old.perm_responsable;
    new.perm_livreur := old.perm_livreur;
  end if;
  -- le changement d'organisation est reserve au super-admin plateforme (plus tard)
  new.org_id := old.org_id;
  return new;
end; $function$;

-- 2) Types de mouvement des retours fournisseur ----------------
alter type public.movement_type add value if not exists 'retour-fournisseur';
alter type public.movement_type add value if not exists 'retour-fournisseur-annule';
alter type public.invoice_type add value if not exists 'avoir';

-- 3) Numérotation par type de document -------------------------
create table public.doc_counters (
  org_id uuid not null references public.organizations(id) on delete cascade,
  doc_type text not null,
  year integer not null,
  last_value integer not null default 0,
  primary key (org_id, doc_type, year)
);
alter table public.doc_counters enable row level security;
-- Aucune policy : la table n'est accessible que par next_doc_number.

-- Reprise des compteurs de factures déjà entamés (continuité de la série).
insert into public.doc_counters (org_id, doc_type, year, last_value)
select org_id, 'facture', year, last_value from public.invoice_counters;
drop table public.invoice_counters;

/**
 * Prochain numéro d'un type de document pour une organisation et une année :
 * « PREFIXE-AAAA-00042 ». Série continue, sans trou tant que la transaction
 * appelante aboutit (le compteur est verrouillé par l'upsert).
 */
create or replace function public.next_doc_number(p_org uuid, p_type text, p_prefix text, p_date timestamptz default now())
returns text
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_year integer := extract(year from coalesce(p_date, now()))::integer;
  v_next integer;
begin
  insert into public.doc_counters (org_id, doc_type, year, last_value)
  values (p_org, p_type, v_year, 1)
  on conflict (org_id, doc_type, year)
  do update set last_value = public.doc_counters.last_value + 1
  returning last_value into v_next;
  return p_prefix || '-' || v_year || '-' || lpad(v_next::text, 5, '0');
end; $function$;
-- Appelée uniquement par des triggers et des RPC security definer.
revoke execute on function public.next_doc_number(uuid, text, text, timestamptz) from public, anon, authenticated;

-- Factures, devis et avoirs : une série par type.
create or replace function public.assign_invoice_number()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_type text := new.type::text;
begin
  if new.number is null then
    new.number := public.next_doc_number(
      new.org_id,
      v_type,
      case v_type when 'devis' then 'DEV' when 'avoir' then 'AV' else 'FACT' end,
      new.date_issued);
  end if;
  return new;
end; $function$;

-- 4) Numéro de ticket sur les ventes comptoir -------------------
alter table public.sales add column number text;

-- Ventes déjà enregistrées : numérotées dans l'ordre chronologique.
with ranked as (
  select id, org_id, extract(year from created_at)::integer as y,
         row_number() over (partition by org_id, extract(year from created_at) order by created_at, id) as n
  from public.sales
)
update public.sales s
  set number = 'T-' || r.y || '-' || lpad(r.n::text, 5, '0')
  from ranked r where r.id = s.id;

insert into public.doc_counters (org_id, doc_type, year, last_value)
select org_id, 'ticket', extract(year from created_at)::integer, count(*)
from public.sales group by 1, 3;

create unique index sales_org_number_key on public.sales (org_id, number);

create or replace function public.assign_sale_number()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $function$
begin
  if new.number is null then
    new.number := public.next_doc_number(new.org_id, 'ticket', 'T', new.created_at);
  end if;
  return new;
end; $function$;
create trigger trg_sale_number before insert on public.sales
  for each row execute function public.assign_sale_number();

-- 5) Journal de caisse -----------------------------------------
-- Une ligne par encaissement ou décaissement. `amount` est signé :
-- positif = argent qui entre, négatif = argent qui sort.
create table public.cash_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  kind text not null check (kind in (
    'vente', 'remboursement-client', 'acompte', 'reglement',
    'remboursement-fournisseur', 'entree', 'sortie')),
  amount numeric(10,2) not null,
  payment public.payment_method,
  sale_id uuid references public.sales(id) on delete set null,
  label text not null default '',
  note text not null default '',
  user_id uuid,
  created_at timestamptz not null default now()
);
create index idx_cash_entries_org_date on public.cash_entries (org_id, created_at desc);
create index idx_cash_entries_sale on public.cash_entries (sale_id);
alter table public.cash_entries enable row level security;

create policy cash_read on public.cash_entries for select to authenticated
  using (org_id = public.current_org_id());
-- Écriture uniquement par les RPC security definer (vente, remboursement…).
create policy cash_delete on public.cash_entries for delete to authenticated
  using (org_id = public.current_org_id() and public.is_admin());

-- Ventes déjà enregistrées : reprises dans le journal.
insert into public.cash_entries (org_id, kind, amount, payment, sale_id, label, user_id, created_at)
select org_id, 'vente', total, payment, id, coalesce(number, ''), user_id, created_at
from public.sales;

alter publication supabase_realtime add table public.cash_entries;

-- La vente comptoir écrit désormais sa ligne de caisse (signature inchangée).
create or replace function public.checkout_sale(p_items jsonb, p_payment payment_method default null::payment_method, p_discount numeric default 0, p_client text default null::text)
returns uuid
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_sale uuid;
  v_number text;
  v_item jsonb;
  v_piece public.pieces;
  v_qty integer;
  v_prix numeric;
  v_total numeric := 0;
  v_org uuid;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  v_org := public.current_org_id();
  if v_org is null then raise exception 'not authorized'; end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'panier vide';
  end if;

  -- 1) Verifier tout le stock d'abord (echoue avant toute ecriture si insuffisant)
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_piece from public.pieces where id = (v_item->>'piece_id')::uuid for update;
    if not found then raise exception 'piece introuvable'; end if;
    if v_piece.org_id <> v_org then raise exception 'not authorized'; end if;
    v_qty := (v_item->>'qty')::integer;
    if v_qty is null or v_qty < 1 then raise exception 'quantite invalide pour %', v_piece.ref; end if;
    if v_piece.qty < v_qty then
      raise exception 'stock insuffisant pour % (dispo %, demande %)', v_piece.ref, v_piece.qty, v_qty;
    end if;
  end loop;

  insert into public.sales(payment, discount, client, user_id, total, org_id)
    values (p_payment, coalesce(p_discount, 0), p_client, auth.uid(), 0, v_org)
    returning id, number into v_sale, v_number;

  -- 2) Appliquer : lignes + decrement stock + mouvements
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_piece from public.pieces where id = (v_item->>'piece_id')::uuid for update;
    v_qty := (v_item->>'qty')::integer;
    v_prix := (v_item->>'prix')::numeric;
    update public.pieces set qty = qty - v_qty where id = v_piece.id;
    insert into public.sale_items(sale_id, piece_id, ref, name, qty, prix_unitaire, org_id)
      values (v_sale, v_piece.id, v_piece.ref, v_piece.name, v_qty, v_prix, v_org);
    insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, user_id, org_id, note)
      values (v_piece.id, v_piece.ref, v_piece.name, 'vente-comptoir', -v_qty, v_prix, auth.uid(), v_org, v_number);
    v_total := v_total + v_qty * v_prix;
  end loop;

  v_total := round(v_total * (1 - coalesce(p_discount, 0) / 100), 2);
  update public.sales set total = v_total where id = v_sale;

  -- 3) Encaissement au journal de caisse
  insert into public.cash_entries(org_id, kind, amount, payment, sale_id, label, user_id)
    values (v_org, 'vente', v_total, p_payment, v_sale, v_number, auth.uid());
  return v_sale;
end; $function$;

-- 6) Réceptions : prix d'achat et n° de BL / facture ------------
create table public.stock_receipts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  piece_id uuid references public.pieces(id) on delete set null,
  ref text not null default '',
  name text not null default '',
  supplier_id uuid references public.suppliers(id) on delete set null,
  supplier_name text not null default '',
  qty integer not null check (qty > 0),
  -- Prix d'achat unitaire HT ; null = non renseigné
  unit_cost numeric(10,2) check (unit_cost is null or unit_cost >= 0),
  -- N° du bon de livraison ou de la facture d'achat
  doc_ref text not null default '',
  user_id uuid default auth.uid(),
  received_at timestamptz not null default now()
);
create index idx_stock_receipts_piece on public.stock_receipts (piece_id, received_at desc);
create index idx_stock_receipts_org_doc on public.stock_receipts (org_id, doc_ref) where doc_ref <> '';
alter table public.stock_receipts enable row level security;

-- Les prix d'achat ne sont lus que par ceux qui gèrent le stock et les comptes.
create policy receipts_read on public.stock_receipts for select to authenticated
  using (org_id = public.current_org_id()
    and (public.is_admin() or public.has_perm('magasinier') or public.has_perm('responsable')));
create policy receipts_insert on public.stock_receipts for insert to authenticated
  with check (org_id = public.current_org_id()
    and (public.is_admin() or public.has_perm('magasinier')));
create policy receipts_update on public.stock_receipts for update to authenticated
  using (org_id = public.current_org_id() and (public.is_admin() or public.has_perm('magasinier')))
  with check (org_id = public.current_org_id() and (public.is_admin() or public.has_perm('magasinier')));
create policy receipts_delete on public.stock_receipts for delete to authenticated
  using (org_id = public.current_org_id() and public.is_admin());

/**
 * Réapprovisionnement d'une pièce déjà référencée : entrée en stock, mouvement
 * `ajout` et réception (prix d'achat, n° de BL) en une seule transaction.
 * Renvoie la nouvelle quantité en stock.
 */
create or replace function public.receive_stock(
  p_piece uuid,
  p_qty integer,
  p_unit_cost numeric default null,
  p_doc_ref text default '',
  p_supplier uuid default null
)
returns integer
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_piece public.pieces;
  v_supplier public.suppliers;
  v_qty integer;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not (public.is_admin() or public.has_perm('magasinier')) then raise exception 'not authorized'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'quantite invalide'; end if;
  if p_unit_cost is not null and p_unit_cost < 0 then raise exception 'prix d''achat invalide'; end if;

  select * into v_piece from public.pieces where id = p_piece for update;
  if not found then raise exception 'piece introuvable'; end if;
  if v_piece.org_id <> public.current_org_id() then raise exception 'not authorized'; end if;

  if p_supplier is not null then
    select * into v_supplier from public.suppliers where id = p_supplier and org_id = v_piece.org_id;
  else
    select * into v_supplier from public.suppliers
      where org_id = v_piece.org_id and lower(btrim(name)) = lower(btrim(coalesce(v_piece.supplier, '')))
      limit 1;
  end if;

  update public.pieces set qty = qty + p_qty, archived = false where id = p_piece
    returning qty into v_qty;
  insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, user_id, org_id, note)
    -- Pas de prix d'achat dans le mouvement : `stock_movements` est lu par toute l'équipe.
    values (p_piece, v_piece.ref, v_piece.name, 'ajout', p_qty, null, auth.uid(), v_piece.org_id,
            nullif(btrim(coalesce(p_doc_ref, '')), ''));
  insert into public.stock_receipts(org_id, piece_id, ref, name, supplier_id, supplier_name, qty, unit_cost, doc_ref, user_id)
    values (v_piece.org_id, p_piece, v_piece.ref, v_piece.name, v_supplier.id,
            coalesce(v_supplier.name, coalesce(v_piece.supplier, '')), p_qty, p_unit_cost,
            btrim(coalesce(p_doc_ref, '')), auth.uid());
  return v_qty;
end; $function$;
revoke execute on function public.receive_stock(uuid, integer, numeric, text, uuid) from public, anon;
grant execute on function public.receive_stock(uuid, integer, numeric, text, uuid) to authenticated;

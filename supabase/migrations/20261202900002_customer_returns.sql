-- =============================================================
-- FISSA STOCK - retours client
--
-- Une pièce vendue au comptoir revient. Le RETOUR CLIENT est rattaché au
-- ticket de vente (T-…) et décide de deux choses :
--
--   ce que devient la pièce   restock      remise en vente tout de suite ;
--                             controle     mise de côté, à trier plus tard ;
--                             fournisseur  renvoyée au fournisseur (ligne
--                                          « retour-client » d'un bon BR-…) ;
--                             rebut        ni revendable ni reprise.
--   ce que reçoit le client   un remboursement inscrit au journal de caisse
--                             (ligne négative « remboursement-client »).
--
-- Deux parcours : `commercial` (le client a changé d'avis, s'est trompé) et
-- `garantie` (la pièce est défectueuse). Seul le retour commercial peut être
-- bloqué par catégorie (pièces électriques) ; un responsable peut déroger, sa
-- dérogation est tracée.
--
-- La quantité reprise est plafonnée à ce qui a été vendu sur le ticket moins
-- ce qui est déjà revenu. Toutes les écritures passent par les RPC (atomiques).
-- =============================================================

-- 1) Catégories dont le retour commercial est bloqué -------------
alter table public.categories add column returns_blocked boolean not null default false;
comment on column public.categories.returns_blocked is 'Retour commercial refusé pour cette catégorie, sauf dérogation d''un responsable (la garantie reste due)';
update public.categories set returns_blocked = true where key = 'electronique';

-- 2) Tables ------------------------------------------------------
create table public.customer_returns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  number text not null,
  sale_id uuid references public.sales(id) on delete set null,
  -- N° du ticket, gardé même si la vente est supprimée
  sale_number text not null default '',
  kind text not null check (kind in ('commercial', 'garantie')),
  status text not null default 'valide' check (status in ('valide', 'annule')),
  client text not null default '',
  notes text not null default '',
  -- Valeur des pièces reprises (prix payé, remise déduite) et montant rendu
  refund_max numeric(10,2) not null default 0,
  refund_amount numeric(10,2) not null default 0 check (refund_amount >= 0),
  refund_payment public.payment_method,
  -- Dérogation à un blocage de catégorie
  override_by uuid,
  override_reason text not null default '',
  created_by uuid,
  created_at timestamptz not null default now(),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text not null default '',
  constraint customer_returns_org_number_key unique (org_id, number)
);
create index idx_customer_returns_org_date on public.customer_returns (org_id, created_at desc);
create index idx_customer_returns_sale on public.customer_returns (sale_id);
alter table public.customer_returns enable row level security;

create table public.customer_return_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  return_id uuid not null references public.customer_returns(id) on delete cascade,
  sale_item_id uuid references public.sale_items(id) on delete set null,
  piece_id uuid references public.pieces(id) on delete set null,
  ref text not null default '',
  name text not null default '',
  cat text not null default '',
  qty integer not null check (qty > 0),
  -- Prix payé à l'unité, remise du ticket déduite
  unit_price numeric(10,2) not null default 0,
  reason text not null check (reason in (
    'erreur-client', 'incompatible', 'plus-besoin', 'defectueuse', 'non-conforme', 'autre')),
  reason_note text not null default '',
  outcome text not null check (outcome in ('restock', 'controle', 'fournisseur', 'rebut')),
  -- Décision prise après contrôle (outcome = 'controle')
  resolved_outcome text check (resolved_outcome in ('restock', 'fournisseur', 'rebut')),
  resolved_by uuid,
  resolved_at timestamptz,
  -- Bon de retour fournisseur qui a repris la pièce
  supplier_return_id uuid references public.supplier_returns(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint customer_return_lines_resolved_check check (resolved_outcome is null or outcome = 'controle')
);
create index idx_customer_return_lines_return on public.customer_return_lines (return_id);
create index idx_customer_return_lines_item on public.customer_return_lines (sale_item_id);
create index idx_customer_return_lines_piece on public.customer_return_lines (piece_id);
alter table public.customer_return_lines enable row level security;

-- Lecture par toute l'équipe de l'organisation ; écriture par RPC uniquement.
create policy cr_read on public.customer_returns for select to authenticated
  using (org_id = public.current_org_id());
create policy crl_read on public.customer_return_lines for select to authenticated
  using (org_id = public.current_org_id());

-- Remboursement client : lien depuis le journal de caisse.
alter table public.cash_entries
  add column customer_return_id uuid references public.customer_returns(id) on delete set null;

alter publication supabase_realtime add table public.customer_returns;
alter publication supabase_realtime add table public.customer_return_lines;

-- 3) Droits : qui reprend, qui déroge, qui trie ------------------
create or replace function public.can_handle_customer_return()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('vendeur') or public.has_perm('responsable') $$;

create or replace function public.can_override_customer_return()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('responsable') $$;

-- Trier une pièce mise de côté, ou la renvoyer au fournisseur : ceux qui gèrent le stock.
create or replace function public.can_sort_customer_return()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('magasinier') or public.has_perm('responsable') $$;

/**
 * Applique le sort d'une pièce reprise (interne) :
 *   restock      entrée en stock, mouvement `retour-client` ;
 *   fournisseur  entrée en stock puis sortie vers le bon de retour du
 *                fournisseur (mouvements `retour-client` et `retour-fournisseur`) ;
 *   rebut        aucun mouvement.
 * Renvoie l'identifiant du bon de retour fournisseur, s'il y en a un.
 */
create or replace function public.customer_return_apply(
  p_line public.customer_return_lines, p_outcome text, p_number text, p_supplier uuid)
returns uuid
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_piece public.pieces;
  v_res jsonb;
begin
  if p_outcome = 'rebut' then return null; end if;
  if p_line.piece_id is null then
    raise exception 'piece % supprimee du stock : choisir « rebut »', p_line.ref;
  end if;
  select * into v_piece from public.pieces where id = p_line.piece_id for update;
  if not found or v_piece.org_id <> p_line.org_id then
    raise exception 'piece % supprimee du stock : choisir « rebut »', p_line.ref;
  end if;

  if p_outcome = 'restock' then
    update public.pieces set qty = qty + p_line.qty, archived = false where id = v_piece.id;
  else
    update public.pieces set qty = qty + p_line.qty where id = v_piece.id;
  end if;
  insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, user_id, org_id, note)
    values (v_piece.id, v_piece.ref, v_piece.name, 'retour-client', p_line.qty, p_line.unit_price,
            auth.uid(), p_line.org_id, p_number);

  if p_outcome = 'fournisseur' then
    v_res := public.supplier_return_add(p_supplier, null, v_piece.id, p_line.qty, 'retour-client', 'Retour client ' || p_number);
    return (v_res->>'return_id')::uuid;
  end if;
  return null;
end; $function$;
revoke execute on function public.customer_return_apply(public.customer_return_lines, text, text, uuid) from public, anon, authenticated;

-- -------------------------------------------------------------
-- customer_return_create : enregistre le retour d'un client sur un ticket.
--   p_lines : [{ sale_item_id, qty, reason, reason_note, outcome, supplier_id }]
--   p_refund : montant rendu ; null = valeur des pièces reprises.
--              0 = pas de remboursement (échange, geste refusé…).
--   p_payment : mode du remboursement ; null = celui de la vente.
--   p_override_reason : motif de la dérogation si une catégorie est bloquée.
-- -------------------------------------------------------------
create or replace function public.customer_return_create(
  p_sale uuid,
  p_kind text,
  p_lines jsonb,
  p_refund numeric default null,
  p_payment public.payment_method default null,
  p_notes text default '',
  p_override_reason text default ''
)
returns jsonb
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_org uuid := public.current_org_id();
  v_sale public.sales;
  v_ret public.customer_returns;
  v_item public.sale_items;
  v_line public.customer_return_lines;
  v_in jsonb;
  v_qty integer;
  v_done integer;
  v_reason text;
  v_outcome text;
  v_cat text;
  v_pid uuid;
  v_blocked text := null;
  v_price numeric;
  v_max numeric := 0;
  v_already numeric;
  v_sold integer;
  v_back integer;
  v_value numeric;
  v_refund numeric;
  v_payment public.payment_method;
  v_bon uuid;
begin
  if auth.uid() is null or v_org is null then raise exception 'not authorized'; end if;
  if not public.can_handle_customer_return() then raise exception 'not authorized'; end if;
  if p_kind is null or p_kind not in ('commercial', 'garantie') then raise exception 'type de retour invalide'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'aucune piece a reprendre';
  end if;

  -- Le ticket est verrouillé : deux retours simultanés ne dépassent pas le plafond.
  select * into v_sale from public.sales where id = p_sale for update;
  if not found or v_sale.org_id <> v_org then raise exception 'ticket introuvable'; end if;

  insert into public.customer_returns(org_id, number, sale_id, sale_number, kind, client, notes, created_by)
    values (v_org, public.next_doc_number(v_org, 'retour-client', 'RC'), v_sale.id, coalesce(v_sale.number, ''),
            p_kind, coalesce(v_sale.client, ''), btrim(coalesce(p_notes, '')), auth.uid())
    returning * into v_ret;

  for v_in in select * from jsonb_array_elements(p_lines) loop
    select * into v_item from public.sale_items where id = (v_in->>'sale_item_id')::uuid;
    if not found or v_item.sale_id <> v_sale.id then raise exception 'ligne absente de ce ticket'; end if;

    v_qty := (v_in->>'qty')::integer;
    if v_qty is null or v_qty < 1 then raise exception 'quantite invalide pour %', v_item.ref; end if;
    -- Déjà revenu sur cette ligne, retours annulés exclus, lignes de ce retour comprises
    select coalesce(sum(l.qty), 0) into v_done
      from public.customer_return_lines l
      join public.customer_returns r on r.id = l.return_id
      where l.sale_item_id = v_item.id and r.status = 'valide';
    if v_done + v_qty > v_item.qty then
      raise exception 'quantite trop elevee pour % (vendu %, deja revenu %)', v_item.ref, v_item.qty, v_done;
    end if;

    v_reason := coalesce(v_in->>'reason', 'autre');
    if v_reason not in ('erreur-client', 'incompatible', 'plus-besoin', 'defectueuse', 'non-conforme', 'autre') then
      raise exception 'motif de retour invalide';
    end if;
    v_outcome := v_in->>'outcome';
    if v_outcome is null or v_outcome not in ('restock', 'controle', 'fournisseur', 'rebut') then
      raise exception 'sort de la piece invalide';
    end if;
    if v_outcome = 'fournisseur' and not public.can_sort_customer_return() then
      raise exception 'renvoi au fournisseur : a decider par un magasinier ou un responsable (choisir « controle »)';
    end if;

    -- Catégorie actuelle de la pièce ; inconnue si la pièce a été supprimée
    select p.id, p.cat into v_pid, v_cat from public.pieces p where p.id = v_item.piece_id and p.org_id = v_org;
    if p_kind = 'commercial' and v_blocked is null and exists (
      select 1 from public.categories c where c.org_id = v_org and c.key = v_cat and c.returns_blocked
    ) then
      select c.label into v_blocked from public.categories c where c.org_id = v_org and c.key = v_cat;
    end if;

    v_price := round(v_item.prix_unitaire * (1 - coalesce(v_sale.discount, 0) / 100), 2);
    v_max := v_max + v_qty * v_price;

    insert into public.customer_return_lines(org_id, return_id, sale_item_id, piece_id, ref, name, cat, qty,
                                             unit_price, reason, reason_note, outcome)
      values (v_org, v_ret.id, v_item.id, v_pid, coalesce(v_item.ref, ''), coalesce(v_item.name, ''),
              coalesce(v_cat, ''), v_qty, v_price, v_reason, btrim(coalesce(v_in->>'reason_note', '')), v_outcome)
      returning * into v_line;

    if v_outcome <> 'controle' then
      v_bon := public.customer_return_apply(v_line, v_outcome, v_ret.number, nullif(v_in->>'supplier_id', '')::uuid);
      if v_bon is not null then
        update public.customer_return_lines set supplier_return_id = v_bon where id = v_line.id;
      end if;
    end if;
  end loop;

  -- Blocage par catégorie : seul un responsable déroge, et il dit pourquoi.
  if v_blocked is not null then
    if not public.can_override_customer_return() then
      raise exception 'retour bloque pour la categorie % : derogation d''un responsable requise', v_blocked;
    end if;
    if btrim(coalesce(p_override_reason, '')) = '' then
      raise exception 'motif de la derogation requis (categorie %)', v_blocked;
    end if;
  end if;

  -- Remboursement : jamais plus que ce que le client a payé, tous retours confondus.
  select coalesce(sum(refund_amount), 0) into v_already from public.customer_returns
    where sale_id = v_sale.id and status = 'valide' and id <> v_ret.id;
  -- Ticket entièrement repris : le centime d'arrondi de la remise est rendu avec la dernière pièce.
  select coalesce(sum(qty), 0) into v_sold from public.sale_items where sale_id = v_sale.id;
  select coalesce(sum(l.qty), 0), coalesce(sum(l.qty * l.unit_price), 0) into v_back, v_value
    from public.customer_return_lines l
    join public.customer_returns r on r.id = l.return_id
    where r.sale_id = v_sale.id and r.status = 'valide';
  if v_back >= v_sold then v_max := v_max + (v_sale.total - v_value); end if;
  v_max := greatest(0, least(v_max, v_sale.total - v_already));
  v_refund := coalesce(p_refund, v_max);
  if v_refund < 0 or v_refund > v_max then
    raise exception 'remboursement invalide (maximum %)', v_max;
  end if;
  v_payment := coalesce(p_payment, v_sale.payment);
  if v_refund > 0 and v_payment is null then raise exception 'mode de remboursement requis'; end if;

  update public.customer_returns set
      refund_max = v_max,
      refund_amount = v_refund,
      refund_payment = case when v_refund > 0 then v_payment end,
      override_by = case when v_blocked is not null then auth.uid() end,
      override_reason = case when v_blocked is not null then btrim(p_override_reason) else '' end
    where id = v_ret.id;

  if v_refund > 0 then
    insert into public.cash_entries(org_id, kind, amount, payment, sale_id, label, note, user_id, customer_return_id)
      values (v_org, 'remboursement-client', -v_refund, v_payment, v_sale.id, v_ret.number,
              coalesce(v_sale.number, ''), auth.uid(), v_ret.id);
  end if;

  return jsonb_build_object('id', v_ret.id, 'number', v_ret.number, 'refund', v_refund, 'refund_max', v_max);
end; $function$;

-- -------------------------------------------------------------
-- customer_return_resolve : décide du sort d'une pièce mise de côté.
-- -------------------------------------------------------------
create or replace function public.customer_return_resolve(p_line uuid, p_outcome text, p_supplier uuid default null)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_org uuid := public.current_org_id();
  v_line public.customer_return_lines;
  v_ret public.customer_returns;
  v_bon uuid;
begin
  if auth.uid() is null or v_org is null then raise exception 'not authorized'; end if;
  if not public.can_sort_customer_return() then raise exception 'not authorized'; end if;
  if p_outcome is null or p_outcome not in ('restock', 'fournisseur', 'rebut') then
    raise exception 'sort de la piece invalide';
  end if;

  select * into v_line from public.customer_return_lines where id = p_line for update;
  if not found or v_line.org_id <> v_org then raise exception 'ligne introuvable'; end if;
  select * into v_ret from public.customer_returns where id = v_line.return_id for update;
  if v_ret.status <> 'valide' then raise exception 'ce retour est annule'; end if;
  if v_line.outcome <> 'controle' or v_line.resolved_outcome is not null then
    raise exception 'cette piece n''est pas en attente de controle';
  end if;

  v_bon := public.customer_return_apply(v_line, p_outcome, v_ret.number, p_supplier);
  update public.customer_return_lines set
      resolved_outcome = p_outcome, resolved_by = auth.uid(), resolved_at = now(),
      supplier_return_id = v_bon
    where id = v_line.id;
end; $function$;

-- -------------------------------------------------------------
-- customer_return_cancel : annule un retour saisi à tort. Les pièces remises
-- en vente ressortent du stock, le remboursement est contre-passé en caisse.
-- Impossible si une pièce est déjà partie sur un bon de retour fournisseur.
-- -------------------------------------------------------------
create or replace function public.customer_return_cancel(p_return uuid, p_reason text)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_org uuid := public.current_org_id();
  v_ret public.customer_returns;
  v_line public.customer_return_lines;
  v_left integer;
begin
  if auth.uid() is null or v_org is null then raise exception 'not authorized'; end if;
  if not public.can_override_customer_return() then raise exception 'not authorized'; end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'motif de l''annulation requis'; end if;

  select * into v_ret from public.customer_returns where id = p_return for update;
  if not found or v_ret.org_id <> v_org then raise exception 'retour introuvable'; end if;
  if v_ret.status <> 'valide' then raise exception 'ce retour est deja annule'; end if;

  for v_line in select * from public.customer_return_lines where return_id = v_ret.id order by created_at for update loop
    if coalesce(v_line.resolved_outcome, v_line.outcome) = 'fournisseur' then
      raise exception 'annulation impossible : % est sur un bon de retour fournisseur', v_line.ref;
    end if;
    if coalesce(v_line.resolved_outcome, v_line.outcome) = 'restock' and v_line.piece_id is not null then
      update public.pieces set qty = qty - v_line.qty
        where id = v_line.piece_id and qty >= v_line.qty returning qty into v_left;
      if not found then
        raise exception 'annulation impossible : % a deja ete revendue ou sortie du stock', v_line.ref;
      end if;
      insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, user_id, org_id, note)
        values (v_line.piece_id, v_line.ref, v_line.name, 'retour-client-annule', -v_line.qty, null,
                auth.uid(), v_org, v_ret.number);
    end if;
  end loop;

  if v_ret.refund_amount > 0 then
    insert into public.cash_entries(org_id, kind, amount, payment, sale_id, label, note, user_id, customer_return_id)
      values (v_org, 'remboursement-client', v_ret.refund_amount, v_ret.refund_payment, v_ret.sale_id,
              v_ret.number, 'Annulation du retour', auth.uid(), v_ret.id);
  end if;

  update public.customer_returns set
      status = 'annule', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = btrim(p_reason)
    where id = v_ret.id;
end; $function$;

-- 4) Droits d'exécution ------------------------------------------
revoke execute on function public.can_handle_customer_return() from public, anon;
revoke execute on function public.can_override_customer_return() from public, anon;
revoke execute on function public.can_sort_customer_return() from public, anon;
revoke execute on function public.customer_return_create(uuid, text, jsonb, numeric, payment_method, text, text) from public, anon;
revoke execute on function public.customer_return_resolve(uuid, text, uuid) from public, anon;
revoke execute on function public.customer_return_cancel(uuid, text) from public, anon;
grant execute on function public.can_handle_customer_return() to authenticated;
grant execute on function public.can_override_customer_return() to authenticated;
grant execute on function public.can_sort_customer_return() to authenticated;
grant execute on function public.customer_return_create(uuid, text, jsonb, numeric, payment_method, text, text) to authenticated;
grant execute on function public.customer_return_resolve(uuid, text, uuid) to authenticated;
grant execute on function public.customer_return_cancel(uuid, text) to authenticated;

-- =============================================================
-- FISSA STOCK - retours fournisseur
--
-- Une pièce commandée par erreur (mauvaise pièce, mauvais modèle, défaut…)
-- repart chez le fournisseur, qui doit la déduire d'une facture ou la
-- rembourser. Le BON DE RETOUR suit ce trajet de bout en bout :
--
--   preparation  la pièce est sortie du stock vendable dès qu'on décide du
--                retour (mouvement `retour-fournisseur`) : elle ne peut plus
--                être vendue au comptoir ni en ligne ;
--   remis        le livreur a validé chaque pièce en scannant ou en tapant
--                sa référence, puis confirmé la remise au fournisseur ;
--   solde        l'avoir (ou le remboursement) est reçu et pointé ;
--   annule       retour abandonné avant la remise : pièces réintégrées.
--
-- Une pièce refusée par le fournisseur revient en stock (mouvement
-- `retour-fournisseur-annule`) ou passe en perte.
-- Toutes les écritures passent par les RPC ci-dessous (atomiques).
-- =============================================================

/** Référence normalisée : majuscules, séparateurs ignorés (« 5702.E2 » = « 5702E2 »). */
create or replace function public.norm_ref(p text)
returns text
language sql immutable
set search_path to 'public'
as $$ select regexp_replace(upper(coalesce(p, '')), '[^A-Z0-9]', '', 'g') $$;

create table public.supplier_returns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  number text not null,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  status text not null default 'preparation' check (status in ('preparation', 'remis', 'solde', 'annule')),
  notes text not null default '',
  -- N° d'accord de retour donné par le fournisseur
  rma_number text not null default '',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Remise au fournisseur
  handed_by uuid,
  handed_at timestamptz,
  receiver_name text not null default '',
  -- Photo du bon tamponné (bucket privé `documents`)
  proof_path text not null default '',
  -- Solde : avoir déduit d'une facture, remboursement, ou clôture sans avoir
  credit_kind text check (credit_kind in ('avoir', 'remboursement', 'aucun')),
  credit_number text not null default '',
  credit_amount numeric(10,2),
  credit_date date,
  deducted_invoice text not null default '',
  settled_by uuid,
  settled_at timestamptz,
  constraint supplier_returns_org_number_key unique (org_id, number)
);
create index idx_supplier_returns_org_status on public.supplier_returns (org_id, status, created_at desc);
create index idx_supplier_returns_supplier on public.supplier_returns (supplier_id);
alter table public.supplier_returns enable row level security;
create trigger trg_supplier_returns_updated before update on public.supplier_returns
  for each row execute function public.set_updated_at();

create table public.supplier_return_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  return_id uuid not null references public.supplier_returns(id) on delete cascade,
  piece_id uuid references public.pieces(id) on delete set null,
  -- Vrai si la ligne a sorti une pièce du stock (faux : pièce jamais référencée)
  from_stock boolean not null default true,
  ref text not null,
  supplier_ref text not null default '',
  ean text not null default '',
  name text not null default '',
  qty integer not null check (qty > 0),
  qty_scanned integer not null default 0,
  qty_refused integer not null default 0,
  refused_outcome text check (refused_outcome in ('restock', 'perte')),
  refused_note text not null default '',
  -- Prix d'achat unitaire HT attendu en avoir ; null = inconnu
  unit_cost numeric(10,2) check (unit_cost is null or unit_cost >= 0),
  -- N° du BL ou de la facture d'achat d'origine
  purchase_doc text not null default '',
  reason text not null check (reason in (
    'erreur-commande', 'erreur-modele', 'defectueuse', 'endommagee', 'surstock', 'retour-client', 'autre')),
  reason_note text not null default '',
  scanned_by uuid,
  scanned_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint supplier_return_lines_scanned_check check (qty_scanned between 0 and qty),
  constraint supplier_return_lines_refused_check check (qty_refused between 0 and qty)
);
create index idx_supplier_return_lines_return on public.supplier_return_lines (return_id);
create index idx_supplier_return_lines_piece on public.supplier_return_lines (piece_id);
alter table public.supplier_return_lines enable row level security;

-- Lecture par toute l'équipe de l'organisation ; écriture par RPC uniquement.
create policy sr_read on public.supplier_returns for select to authenticated
  using (org_id = public.current_org_id());
create policy srl_read on public.supplier_return_lines for select to authenticated
  using (org_id = public.current_org_id());

-- Remboursement fournisseur encaissé : lien depuis le journal de caisse.
alter table public.cash_entries
  add column supplier_return_id uuid references public.supplier_returns(id) on delete set null;

alter publication supabase_realtime add table public.supplier_returns;
alter publication supabase_realtime add table public.supplier_return_lines;

-- -------------------------------------------------------------
-- Droits : qui prépare, qui remet, qui solde.
-- -------------------------------------------------------------
create or replace function public.can_prepare_supplier_return()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('magasinier') or public.has_perm('responsable') $$;

create or replace function public.can_deliver_supplier_return()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.can_prepare_supplier_return() or public.has_perm('livreur') $$;

create or replace function public.can_settle_supplier_return()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('responsable') $$;

/** Réintègre en stock une quantité sortie pour un retour (interne). */
create or replace function public.supplier_return_restock(p_line public.supplier_return_lines, p_qty integer, p_number text)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
begin
  if p_qty < 1 or not p_line.from_stock or p_line.piece_id is null then return; end if;
  update public.pieces set qty = qty + p_qty where id = p_line.piece_id;
  if found then
    insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, user_id, org_id, note)
      values (p_line.piece_id, p_line.ref, p_line.name, 'retour-fournisseur-annule', p_qty, null,
              auth.uid(), p_line.org_id, p_number);
  end if;
end; $function$;
revoke execute on function public.supplier_return_restock(public.supplier_return_lines, integer, text) from public, anon, authenticated;

-- -------------------------------------------------------------
-- supplier_return_add : met une pièce en retour fournisseur.
--   - p_piece : pièce du stock (sortie immédiate du stock vendable) ;
--     sinon p_ref / p_name pour une pièce jamais référencée (ligne libre).
--   - p_return : bon existant en préparation ; sinon le bon en préparation
--     du fournisseur est réutilisé, ou un nouveau bon est créé.
--   - p_supplier : requis si la pièce n'a pas de fournisseur reconnu.
--   - prix d'achat et n° de BL repris de la dernière réception si non fournis.
-- -------------------------------------------------------------
create or replace function public.supplier_return_add(
  p_supplier uuid default null,
  p_return uuid default null,
  p_piece uuid default null,
  p_qty integer default 1,
  p_reason text default 'autre',
  p_reason_note text default '',
  p_unit_cost numeric default null,
  p_purchase_doc text default null,
  p_ref text default null,
  p_name text default null
)
returns jsonb
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_org uuid := public.current_org_id();
  v_piece public.pieces;
  v_supplier public.suppliers;
  v_ret public.supplier_returns;
  v_line uuid;
  v_cost numeric;
  v_doc text;
  v_left integer;
begin
  if auth.uid() is null or v_org is null then raise exception 'not authorized'; end if;
  if not public.can_prepare_supplier_return() then raise exception 'not authorized'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'quantite invalide'; end if;
  if p_reason is null or p_reason not in ('erreur-commande', 'erreur-modele', 'defectueuse', 'endommagee', 'surstock', 'retour-client', 'autre') then
    raise exception 'motif de retour invalide';
  end if;
  if p_unit_cost is not null and p_unit_cost < 0 then raise exception 'prix d''achat invalide'; end if;

  if p_piece is not null then
    select * into v_piece from public.pieces where id = p_piece for update;
    if not found then raise exception 'piece introuvable'; end if;
    if v_piece.org_id <> v_org then raise exception 'not authorized'; end if;
    if v_piece.qty < p_qty then
      raise exception 'stock insuffisant pour % (dispo %, demande %)', v_piece.ref, v_piece.qty, p_qty;
    end if;
  elsif btrim(coalesce(p_ref, '')) = '' then
    raise exception 'reference requise';
  end if;

  -- Bon de retour : celui demandé, sinon celui en préparation du fournisseur, sinon un nouveau
  if p_return is not null then
    select * into v_ret from public.supplier_returns where id = p_return for update;
    if not found or v_ret.org_id <> v_org then raise exception 'bon de retour introuvable'; end if;
    if v_ret.status <> 'preparation' then raise exception 'ce bon de retour n''est plus en preparation'; end if;
  else
    if p_supplier is not null then
      select * into v_supplier from public.suppliers where id = p_supplier and org_id = v_org;
    elsif p_piece is not null then
      select * into v_supplier from public.suppliers
        where org_id = v_org and lower(btrim(name)) = lower(btrim(coalesce(v_piece.supplier, '')))
        limit 1;
    end if;
    if v_supplier.id is null then raise exception 'fournisseur a preciser'; end if;

    select * into v_ret from public.supplier_returns
      where org_id = v_org and supplier_id = v_supplier.id and status = 'preparation'
      order by created_at desc limit 1 for update;
    if not found then
      insert into public.supplier_returns(org_id, number, supplier_id, created_by)
        values (v_org, public.next_doc_number(v_org, 'retour-fournisseur', 'BR'), v_supplier.id, auth.uid())
        returning * into v_ret;
    end if;
  end if;

  -- Prix d'achat et BL : valeurs fournies, sinon dernière réception de la pièce
  if p_piece is not null then
    select unit_cost, doc_ref into v_cost, v_doc from public.stock_receipts
      where piece_id = p_piece order by received_at desc limit 1;
  end if;
  v_cost := coalesce(p_unit_cost, v_cost);
  v_doc := coalesce(nullif(btrim(coalesce(p_purchase_doc, '')), ''), v_doc, '');

  if p_piece is not null then
    -- Sortie du stock vendable dès la décision de retour
    update public.pieces set qty = qty - p_qty where id = p_piece returning qty into v_left;
    insert into public.stock_movements(piece_id, ref, name, type, qty_delta, prix, user_id, org_id, note)
      values (p_piece, v_piece.ref, v_piece.name, 'retour-fournisseur', -p_qty, null, auth.uid(), v_org, v_ret.number);

    -- Même pièce, même motif, même prix, pas encore scannée : on cumule
    select id into v_line from public.supplier_return_lines
      where return_id = v_ret.id and piece_id = p_piece and reason = p_reason
        and unit_cost is not distinct from v_cost and qty_scanned = 0
      limit 1 for update;
    if v_line is not null then
      update public.supplier_return_lines set qty = qty + p_qty where id = v_line;
    else
      insert into public.supplier_return_lines(org_id, return_id, piece_id, from_stock, ref, supplier_ref, ean, name,
                                               qty, unit_cost, purchase_doc, reason, reason_note, created_by)
        values (v_org, v_ret.id, p_piece, true, v_piece.ref, coalesce(v_piece.supplier_ref, ''), coalesce(v_piece.ean, ''),
                v_piece.name, p_qty, v_cost, v_doc, p_reason, btrim(coalesce(p_reason_note, '')), auth.uid())
        returning id into v_line;
    end if;
  else
    insert into public.supplier_return_lines(org_id, return_id, piece_id, from_stock, ref, name,
                                             qty, unit_cost, purchase_doc, reason, reason_note, created_by)
      values (v_org, v_ret.id, null, false, btrim(p_ref), btrim(coalesce(p_name, '')),
              p_qty, v_cost, v_doc, p_reason, btrim(coalesce(p_reason_note, '')), auth.uid())
      returning id into v_line;
  end if;

  update public.supplier_returns set updated_at = now() where id = v_ret.id;
  return jsonb_build_object('return_id', v_ret.id, 'number', v_ret.number, 'line_id', v_line, 'piece_qty', v_left);
end; $function$;

-- Retire une ligne d'un bon en préparation : la pièce revient en stock.
create or replace function public.supplier_return_remove_line(p_line uuid)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_line public.supplier_return_lines;
  v_ret public.supplier_returns;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_prepare_supplier_return() then raise exception 'not authorized'; end if;
  select * into v_line from public.supplier_return_lines where id = p_line for update;
  if not found or v_line.org_id <> public.current_org_id() then raise exception 'ligne introuvable'; end if;
  select * into v_ret from public.supplier_returns where id = v_line.return_id for update;
  if v_ret.status <> 'preparation' then raise exception 'ce bon de retour n''est plus en preparation'; end if;
  perform public.supplier_return_restock(v_line, v_line.qty, v_ret.number);
  delete from public.supplier_return_lines where id = p_line;
  update public.supplier_returns set updated_at = now() where id = v_ret.id;
end; $function$;

-- Abandonne un bon en préparation : toutes les pièces reviennent en stock.
create or replace function public.supplier_return_cancel(p_return uuid)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_ret public.supplier_returns;
  v_line public.supplier_return_lines;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_prepare_supplier_return() then raise exception 'not authorized'; end if;
  select * into v_ret from public.supplier_returns where id = p_return for update;
  if not found or v_ret.org_id <> public.current_org_id() then raise exception 'bon de retour introuvable'; end if;
  if v_ret.status <> 'preparation' then raise exception 'ce bon de retour n''est plus en preparation'; end if;
  for v_line in select * from public.supplier_return_lines where return_id = p_return for update loop
    perform public.supplier_return_restock(v_line, v_line.qty, v_ret.number);
  end loop;
  update public.supplier_returns set status = 'annule' where id = p_return;
end; $function$;

-- -------------------------------------------------------------
-- supplier_return_scan : le livreur valide une pièce du bon en scannant ou
-- en tapant sa référence (référence interne, référence fournisseur, EAN,
-- n° OEM ou référence associée ; séparateurs ignorés).
-- -------------------------------------------------------------
create or replace function public.supplier_return_scan(p_return uuid, p_code text, p_qty integer default 1)
returns jsonb
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_ret public.supplier_returns;
  v_line public.supplier_return_lines;
  v_norm text := public.norm_ref(p_code);
  v_id uuid;
  v_left integer;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_deliver_supplier_return() then raise exception 'not authorized'; end if;
  select * into v_ret from public.supplier_returns where id = p_return for update;
  if not found or v_ret.org_id <> public.current_org_id() then raise exception 'bon de retour introuvable'; end if;
  if v_ret.status <> 'preparation' then raise exception 'ce bon de retour n''est plus en preparation'; end if;
  if v_norm = '' then raise exception 'reference vide'; end if;

  select l.id into v_id
  from public.supplier_return_lines l
  left join public.pieces p on p.id = l.piece_id
  where l.return_id = p_return
    and (public.norm_ref(l.ref) = v_norm
      or public.norm_ref(l.supplier_ref) = v_norm
      or public.norm_ref(l.ean) = v_norm
      or public.norm_ref(p.oem) = v_norm
      or exists (select 1 from unnest(coalesce(p.alt_refs, '{}'::text[])) a where public.norm_ref(a) = v_norm))
  order by (l.qty_scanned < l.qty) desc, l.created_at
  limit 1;
  if v_id is null then raise exception 'la reference % ne figure pas sur ce bon', btrim(p_code); end if;

  select * into v_line from public.supplier_return_lines where id = v_id for update;
  if v_line.qty_scanned >= v_line.qty then
    raise exception 'la reference % est deja validee', v_line.ref;
  end if;
  update public.supplier_return_lines
    set qty_scanned = least(qty, qty_scanned + greatest(coalesce(p_qty, 1), 1)),
        scanned_by = auth.uid(), scanned_at = now()
    where id = v_id
    returning * into v_line;

  select count(*) into v_left from public.supplier_return_lines
    where return_id = p_return and qty_scanned < qty;
  return jsonb_build_object('line_id', v_line.id, 'ref', v_line.ref, 'name', v_line.name,
                            'qty', v_line.qty, 'qty_scanned', v_line.qty_scanned, 'lines_left', v_left);
end; $function$;

-- Remise au fournisseur : toutes les pièces doivent avoir été validées.
create or replace function public.supplier_return_handover(
  p_return uuid,
  p_receiver_name text default '',
  p_rma text default '',
  p_proof_path text default ''
)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_ret public.supplier_returns;
  v_total integer;
  v_missing integer;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_deliver_supplier_return() then raise exception 'not authorized'; end if;
  select * into v_ret from public.supplier_returns where id = p_return for update;
  if not found or v_ret.org_id <> public.current_org_id() then raise exception 'bon de retour introuvable'; end if;
  if v_ret.status <> 'preparation' then raise exception 'ce bon de retour n''est plus en preparation'; end if;
  select count(*), count(*) filter (where qty_scanned < qty) into v_total, v_missing
    from public.supplier_return_lines where return_id = p_return;
  if v_total = 0 then raise exception 'ce bon de retour est vide'; end if;
  if v_missing > 0 then raise exception '% piece(s) du bon ne sont pas encore validees', v_missing; end if;
  update public.supplier_returns
    set status = 'remis', handed_by = auth.uid(), handed_at = now(),
        receiver_name = btrim(coalesce(p_receiver_name, '')),
        rma_number = coalesce(nullif(btrim(coalesce(p_rma, '')), ''), rma_number),
        proof_path = coalesce(nullif(btrim(coalesce(p_proof_path, '')), ''), proof_path)
    where id = p_return;
end; $function$;

-- Complète un bon (notes, n° d'accord, réceptionnaire, photo du bon tamponné).
-- Un paramètre null laisse la valeur inchangée.
create or replace function public.supplier_return_update(
  p_return uuid,
  p_notes text default null,
  p_rma text default null,
  p_receiver_name text default null,
  p_proof_path text default null
)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_ret public.supplier_returns;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_deliver_supplier_return() then raise exception 'not authorized'; end if;
  select * into v_ret from public.supplier_returns where id = p_return for update;
  if not found or v_ret.org_id <> public.current_org_id() then raise exception 'bon de retour introuvable'; end if;
  if v_ret.status not in ('preparation', 'remis') then raise exception 'ce bon de retour est clos'; end if;
  update public.supplier_returns
    set notes = coalesce(btrim(p_notes), notes),
        rma_number = coalesce(btrim(p_rma), rma_number),
        receiver_name = coalesce(btrim(p_receiver_name), receiver_name),
        proof_path = coalesce(btrim(p_proof_path), proof_path)
    where id = p_return;
end; $function$;

-- Pièce refusée par le fournisseur après la remise : retour en stock ou perte.
create or replace function public.supplier_return_refuse_line(
  p_line uuid,
  p_qty integer,
  p_outcome text,
  p_note text default ''
)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_line public.supplier_return_lines;
  v_ret public.supplier_returns;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_deliver_supplier_return() then raise exception 'not authorized'; end if;
  if p_outcome is null or p_outcome not in ('restock', 'perte') then raise exception 'issue du refus invalide'; end if;
  select * into v_line from public.supplier_return_lines where id = p_line for update;
  if not found or v_line.org_id <> public.current_org_id() then raise exception 'ligne introuvable'; end if;
  select * into v_ret from public.supplier_returns where id = v_line.return_id for update;
  if v_ret.status <> 'remis' then raise exception 'le refus se saisit apres la remise au fournisseur'; end if;
  if p_qty is null or p_qty < 1 or v_line.qty_refused + p_qty > v_line.qty then
    raise exception 'quantite refusee invalide';
  end if;
  if v_line.refused_outcome is not null and v_line.refused_outcome <> p_outcome then
    raise exception 'cette ligne a deja un refus d''une autre nature';
  end if;
  if p_outcome = 'restock' then
    perform public.supplier_return_restock(v_line, p_qty, v_ret.number);
  end if;
  update public.supplier_return_lines
    set qty_refused = qty_refused + p_qty, refused_outcome = p_outcome,
        refused_note = btrim(coalesce(p_note, ''))
    where id = p_line;
  update public.supplier_returns set updated_at = now() where id = v_ret.id;
end; $function$;

-- -------------------------------------------------------------
-- supplier_return_settle : l'avoir est reçu (déduit d'une facture), le
-- fournisseur a remboursé, ou le bon est clos sans avoir (tout refusé).
-- Un remboursement avec mode de paiement s'inscrit au journal de caisse.
-- -------------------------------------------------------------
create or replace function public.supplier_return_settle(
  p_return uuid,
  p_kind text,
  p_amount numeric,
  p_number text default '',
  p_date date default current_date,
  p_invoice text default '',
  p_payment payment_method default null
)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_ret public.supplier_returns;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_settle_supplier_return() then raise exception 'not authorized'; end if;
  if p_kind is null or p_kind not in ('avoir', 'remboursement', 'aucun') then raise exception 'type de solde invalide'; end if;
  if p_kind <> 'aucun' and (p_amount is null or p_amount < 0) then raise exception 'montant invalide'; end if;
  select * into v_ret from public.supplier_returns where id = p_return for update;
  if not found or v_ret.org_id <> public.current_org_id() then raise exception 'bon de retour introuvable'; end if;
  if v_ret.status <> 'remis' then raise exception 'ce bon de retour n''est pas en attente d''avoir'; end if;

  update public.supplier_returns
    set status = 'solde', credit_kind = p_kind,
        credit_amount = case when p_kind = 'aucun' then 0 else round(p_amount, 2) end,
        credit_number = btrim(coalesce(p_number, '')),
        credit_date = coalesce(p_date, current_date),
        deducted_invoice = btrim(coalesce(p_invoice, '')),
        settled_by = auth.uid(), settled_at = now()
    where id = p_return;

  if p_kind = 'remboursement' and p_payment is not null and p_amount > 0 then
    insert into public.cash_entries(org_id, kind, amount, payment, supplier_return_id, label, user_id)
      values (v_ret.org_id, 'remboursement-fournisseur', round(p_amount, 2), p_payment, p_return, v_ret.number, auth.uid());
  end if;
end; $function$;

-- Correction d'un solde saisi par erreur : le bon repasse en attente d'avoir.
create or replace function public.supplier_return_reopen(p_return uuid)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_ret public.supplier_returns;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if not public.can_settle_supplier_return() then raise exception 'not authorized'; end if;
  select * into v_ret from public.supplier_returns where id = p_return for update;
  if not found or v_ret.org_id <> public.current_org_id() then raise exception 'bon de retour introuvable'; end if;
  if v_ret.status <> 'solde' then raise exception 'ce bon de retour n''est pas solde'; end if;
  delete from public.cash_entries where supplier_return_id = p_return and kind = 'remboursement-fournisseur';
  update public.supplier_returns
    set status = 'remis', credit_kind = null, credit_amount = null, credit_number = '',
        credit_date = null, deducted_invoice = '', settled_by = null, settled_at = null
    where id = p_return;
end; $function$;

-- Les RPC ne sont pas appelables sans session.
revoke execute on function public.can_prepare_supplier_return() from public, anon;
revoke execute on function public.can_deliver_supplier_return() from public, anon;
revoke execute on function public.can_settle_supplier_return() from public, anon;
revoke execute on function public.supplier_return_add(uuid, uuid, uuid, integer, text, text, numeric, text, text, text) from public, anon;
revoke execute on function public.supplier_return_remove_line(uuid) from public, anon;
revoke execute on function public.supplier_return_cancel(uuid) from public, anon;
revoke execute on function public.supplier_return_scan(uuid, text, integer) from public, anon;
revoke execute on function public.supplier_return_handover(uuid, text, text, text) from public, anon;
revoke execute on function public.supplier_return_update(uuid, text, text, text, text) from public, anon;
revoke execute on function public.supplier_return_refuse_line(uuid, integer, text, text) from public, anon;
revoke execute on function public.supplier_return_settle(uuid, text, numeric, text, date, text, payment_method) from public, anon;
revoke execute on function public.supplier_return_reopen(uuid) from public, anon;
grant execute on function public.can_prepare_supplier_return() to authenticated;
grant execute on function public.can_deliver_supplier_return() to authenticated;
grant execute on function public.can_settle_supplier_return() to authenticated;
grant execute on function public.supplier_return_add(uuid, uuid, uuid, integer, text, text, numeric, text, text, text) to authenticated;
grant execute on function public.supplier_return_remove_line(uuid) to authenticated;
grant execute on function public.supplier_return_cancel(uuid) to authenticated;
grant execute on function public.supplier_return_scan(uuid, text, integer) to authenticated;
grant execute on function public.supplier_return_handover(uuid, text, text, text) to authenticated;
grant execute on function public.supplier_return_update(uuid, text, text, text, text) to authenticated;
grant execute on function public.supplier_return_refuse_line(uuid, integer, text, text) to authenticated;
grant execute on function public.supplier_return_settle(uuid, text, numeric, text, date, text, payment_method) to authenticated;
grant execute on function public.supplier_return_reopen(uuid) to authenticated;

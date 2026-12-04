-- =============================================================
-- FISSA STOCK - devis atelier, réservation, pièces à commander
--
-- Un chantier commence par un DEVIS (`DEV-…`). Tant qu'il est en préparation,
-- il ne bloque aucune pièce. Quand le client l'accepte :
--
--   réservée   la pièce quitte le stock vendable (`pieces.qty`) et reste sur
--              l'étagère, comptée dans `pieces.reserved` ;
--   à commander  ce que le stock ne couvre pas : quantité de la ligne moins
--              réservé moins utilisé ;
--   utilisée   le mécanicien la pose : elle quitte l'étagère (`sortie-chantier`).
--
-- Un devis refusé ou un chantier annulé libère tout. Un acompte, facultatif,
-- et le règlement s'inscrivent au journal de caisse.
--
-- Remplace la règle du 22/07/2026 (pièce décomptée dès l'ajout au chantier).
-- `pieces.qty` reste « ce qui est vendable » : comptoir, boutique et retours
-- fournisseur n'ont rien à changer. Toutes les écritures passent par les RPC.
-- =============================================================

-- 1) Colonnes ----------------------------------------------------
alter table public.pieces add column reserved integer not null default 0 check (reserved >= 0);
comment on column public.pieces.reserved is 'Quantité sur l''étagère mais réservée à un chantier (hors du vendable `qty`)';

alter table public.stock_movements add column reserved_delta integer not null default 0;
comment on column public.stock_movements.reserved_delta is 'Variation du réservé atelier ; `qty_delta` reste la variation du vendable';

alter table public.interventions
  add column quote_number text,
  -- Main d'œuvre du devis : [{ "label": "...", "qty": 1.5, "prix": 60 }], prix TTC
  add column labor jsonb not null default '[]'::jsonb,
  add column paid_total numeric(10,2) not null default 0,
  add column accepted_at timestamptz,
  add column accepted_by uuid,
  add column cancelled_at timestamptz,
  add column cancelled_by uuid,
  add column cancel_reason text not null default '';
alter table public.interventions alter column status set default 'devis';
create unique index interventions_org_quote_number_key on public.interventions (org_id, quote_number) where quote_number is not null;

alter table public.intervention_parts
  add column qty_reserved integer not null default 0,
  add column qty_used integer not null default 0,
  -- Fournisseur d'une pièce hors stock, pour la liste « à commander »
  add column supplier_id uuid references public.suppliers(id) on delete set null,
  add column ordered_at timestamptz,
  add column ordered_by uuid;
-- Reprise : sous l'ancienne règle, une pièce ajoutée était déjà sortie du stock.
update public.intervention_parts set qty_used = qty;
alter table public.intervention_parts add constraint intervention_parts_state_check
  check (qty_reserved >= 0 and qty_used >= 0 and qty_reserved + qty_used <= qty);

alter table public.cash_entries add column intervention_id uuid references public.interventions(id) on delete set null;
create index idx_cash_entries_intervention on public.cash_entries (intervention_id) where intervention_id is not null;

-- 2) Lignes de chantier : lecture seule hors RPC ------------------
drop policy if exists iparts_all on public.intervention_parts;
create policy iparts_read on public.intervention_parts for select to authenticated
  using (org_id = public.current_org_id());

-- 3) Droits ------------------------------------------------------
create function public.can_manage_workshop()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('magasinier') or public.has_perm('responsable') $$;

create function public.can_override_workshop()
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.is_admin() or public.has_perm('responsable') $$;

-- 4) Total et garde-fous du chantier ------------------------------
create function public.intervention_labor_total(p_labor jsonb)
returns numeric language sql immutable set search_path to 'public'
as $$
  select coalesce(round(sum(coalesce((e->>'qty')::numeric, 1) * coalesce((e->>'prix')::numeric, 0)), 2), 0)
  from jsonb_array_elements(case when jsonb_typeof(p_labor) = 'array' then p_labor else '[]'::jsonb end) e
$$;

-- Écritures directes de l'application : seules les informations du chantier,
-- la main d'œuvre et les allers-retours « à faire / en cours » passent. Le
-- reste (acceptation, annulation, clôture, paiements) appartient aux RPC, qui
-- lèvent le drapeau `fissa.atelier_rpc` le temps de leur transaction.
create function public.guard_intervention()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_rpc boolean := coalesce(current_setting('fissa.atelier_rpc', true), '') = '1';
  v_e jsonb;
begin
  if tg_op = 'INSERT' then
    if new.status::text not in ('devis', 'todo') then
      raise exception 'un chantier commence par un devis';
    end if;
    new.quote_number := public.next_doc_number(new.org_id, 'devis', 'DEV', now());
    new.paid_total := 0;
    new.invoice_id := null;
    new.cancelled_at := null; new.cancelled_by := null; new.cancel_reason := '';
    if new.status::text = 'todo' then
      new.accepted_at := now(); new.accepted_by := auth.uid();
    else
      new.accepted_at := null; new.accepted_by := null;
    end if;
  else
    if not v_rpc then
      if new.status is distinct from old.status and not (
           (old.status::text = 'todo' and new.status::text = 'in_progress')
        or (old.status::text = 'in_progress' and new.status::text = 'todo')
        or (old.status::text = 'done' and new.status::text = 'in_progress')
        or (old.status::text = 'in_progress' and new.status::text = 'done'
            and not exists (select 1 from public.intervention_parts
                            where intervention_id = old.id and qty_used < qty))) then
        raise exception 'changement d''etat reserve aux actions du chantier';
      end if;
      new.org_id := old.org_id;
      new.quote_number := old.quote_number;
      new.paid_total := old.paid_total;
      new.accepted_at := old.accepted_at; new.accepted_by := old.accepted_by;
      new.cancelled_at := old.cancelled_at; new.cancelled_by := old.cancelled_by;
      new.cancel_reason := old.cancel_reason;
    end if;
    if old.status::text = 'done' and new.status::text = 'in_progress' then new.date_done := null; end if;
  end if;

  if tg_op = 'INSERT' or new.labor is distinct from old.labor then
    if tg_op = 'UPDATE' and (old.status::text = 'annule' or old.invoice_id is not null) then
      raise exception 'chantier facture ou annule : la main d''oeuvre ne se modifie plus';
    end if;
    if jsonb_typeof(new.labor) <> 'array' or jsonb_array_length(new.labor) > 40 then
      raise exception 'main d''oeuvre invalide';
    end if;
    for v_e in select * from jsonb_array_elements(new.labor) loop
      if jsonb_typeof(v_e) <> 'object' or btrim(coalesce(v_e->>'label', '')) = ''
         or coalesce((v_e->>'qty')::numeric, 0) <= 0 or coalesce((v_e->>'prix')::numeric, -1) < 0 then
        raise exception 'ligne de main d''oeuvre invalide';
      end if;
    end loop;
  end if;

  new.estimated_total := coalesce((select sum(qty * prix_unitaire) from public.intervention_parts
                                   where intervention_id = new.id), 0)
                         + public.intervention_labor_total(new.labor);
  return new;
end; $function$;

create trigger trg_interventions_guard before insert or update on public.interventions
  for each row execute function public.guard_intervention();

create function public.guard_intervention_delete()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if old.paid_total <> 0 then
    raise exception 'suppression impossible : un paiement est enregistre sur ce chantier';
  end if;
  if old.invoice_id is not null then
    raise exception 'suppression impossible : une facture est emise pour ce chantier';
  end if;
  if exists (select 1 from public.intervention_parts
             where intervention_id = old.id and (qty_reserved > 0 or qty_used > 0)) then
    raise exception 'suppression impossible : des pieces sont reservees ou utilisees';
  end if;
  return old;
end; $function$;

create trigger trg_interventions_guard_delete before delete on public.interventions
  for each row execute function public.guard_intervention_delete();

-- 5) Fonctions internes (non exposées) ----------------------------

-- Verrouille le chantier, contrôle les droits, lève le drapeau des RPC.
create function public.intervention_lock(p_intervention uuid)
returns public.interventions language plpgsql security definer set search_path to 'public'
as $function$
declare v public.interventions;
begin
  if auth.uid() is null or not public.can_manage_workshop() then raise exception 'not authorized'; end if;
  select * into v from public.interventions where id = p_intervention for update;
  if not found then raise exception 'chantier introuvable'; end if;
  if v.org_id is distinct from public.current_org_id() then raise exception 'not authorized'; end if;
  perform set_config('fissa.atelier_rpc', '1', true);
  return v;
end; $function$;

-- Recalcule le total (le trigger s'en charge à chaque écriture).
create function public.intervention_touch(p_intervention uuid)
returns void language sql security definer set search_path to 'public'
as $$ update public.interventions set updated_at = now() where id = p_intervention $$;

-- Réserve sur le stock ce qui manque à la ligne ; renvoie la quantité réservée.
create function public.intervention_part_reserve(p_part uuid, p_note text)
returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_part public.intervention_parts;
  v_piece public.pieces;
  v_n integer;
begin
  select * into v_part from public.intervention_parts where id = p_part for update;
  if not found or v_part.piece_id is null then return 0; end if;
  v_n := v_part.qty - v_part.qty_reserved - v_part.qty_used;
  if v_n <= 0 then return 0; end if;
  select * into v_piece from public.pieces where id = v_part.piece_id for update;
  if not found then return 0; end if;
  v_n := least(v_n, greatest(v_piece.qty, 0));
  if v_n <= 0 then return 0; end if;

  update public.pieces set qty = qty - v_n, reserved = reserved + v_n where id = v_piece.id;
  update public.intervention_parts set
      qty_reserved = qty_reserved + v_n,
      ordered_at = case when qty - qty_reserved - qty_used - v_n <= 0 then null else ordered_at end,
      ordered_by = case when qty - qty_reserved - qty_used - v_n <= 0 then null else ordered_by end
    where id = p_part;
  insert into public.stock_movements(piece_id, ref, name, type, qty_delta, reserved_delta, prix, intervention_id, user_id, org_id, note)
    values (v_piece.id, v_part.ref, v_part.name, 'reservation-atelier', -v_n, v_n, v_part.prix_unitaire,
            v_part.intervention_id, auth.uid(), v_part.org_id, p_note);
  return v_n;
end; $function$;

-- Lève une réservation : la pièce du stock redevient vendable.
create function public.intervention_part_release(p_part uuid, p_qty integer, p_note text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_part public.intervention_parts;
  v_n integer;
begin
  select * into v_part from public.intervention_parts where id = p_part for update;
  if not found then return; end if;
  v_n := least(coalesce(p_qty, 0), v_part.qty_reserved);
  if v_n <= 0 then return; end if;
  if v_part.piece_id is not null then
    update public.pieces set qty = qty + v_n, reserved = greatest(reserved - v_n, 0) where id = v_part.piece_id;
    if found then
      insert into public.stock_movements(piece_id, ref, name, type, qty_delta, reserved_delta, prix, intervention_id, user_id, org_id, note)
        values (v_part.piece_id, v_part.ref, v_part.name, 'reservation-atelier-annulee', v_n, -v_n, null,
                v_part.intervention_id, auth.uid(), v_part.org_id, p_note);
    end if;
  end if;
  update public.intervention_parts set qty_reserved = qty_reserved - v_n where id = p_part;
end; $function$;

-- Pose : la pièce réservée quitte l'étagère.
create function public.intervention_part_consume(p_part uuid, p_qty integer, p_note text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_part public.intervention_parts;
begin
  update public.intervention_parts set qty_used = qty_used + p_qty, qty_reserved = qty_reserved - p_qty
    where id = p_part returning * into v_part;
  if v_part.piece_id is not null then
    update public.pieces set reserved = greatest(reserved - p_qty, 0) where id = v_part.piece_id;
  end if;
  insert into public.stock_movements(piece_id, ref, name, type, qty_delta, reserved_delta, prix, intervention_id, user_id, org_id, note)
    values (v_part.piece_id, v_part.ref, v_part.name, 'sortie-chantier', 0, -p_qty, v_part.prix_unitaire,
            v_part.intervention_id, auth.uid(), v_part.org_id, p_note);
end; $function$;

-- 6) Lignes du devis ---------------------------------------------

-- Ajoute une pièce du stock (p_piece) ou une pièce hors stock (désignation,
-- référence et fournisseur libres). Sur un chantier accepté, la réserve aussitôt.
create function public.intervention_part_add(
  p_intervention uuid, p_piece uuid, p_qty integer, p_prix numeric default null,
  p_ref text default '', p_name text default '', p_supplier uuid default null)
returns uuid language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_piece public.pieces;
  v_part uuid;
  v_ref text; v_name text; v_prix numeric;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text not in ('devis', 'todo', 'in_progress') then
    raise exception 'chantier termine ou annule : les pieces ne se modifient plus';
  end if;
  if p_qty is null or p_qty < 1 then raise exception 'quantite invalide'; end if;

  if p_piece is not null then
    select * into v_piece from public.pieces where id = p_piece;
    if not found then raise exception 'piece introuvable'; end if;
    if v_piece.org_id <> v.org_id then raise exception 'not authorized'; end if;
    if exists (select 1 from public.intervention_parts where intervention_id = v.id and piece_id = p_piece) then
      raise exception 'piece deja sur ce chantier : %', v_piece.ref;
    end if;
    v_ref := v_piece.ref; v_name := v_piece.name; v_prix := coalesce(p_prix, v_piece.price);
    p_supplier := null;
  else
    if btrim(coalesce(p_name, '')) = '' then
      raise exception 'designation obligatoire pour une piece hors stock';
    end if;
    if p_supplier is not null and not exists (select 1 from public.suppliers where id = p_supplier and org_id = v.org_id) then
      raise exception 'fournisseur introuvable';
    end if;
    v_ref := btrim(coalesce(p_ref, '')); v_name := btrim(p_name); v_prix := coalesce(p_prix, 0);
  end if;
  if v_prix < 0 then raise exception 'prix invalide'; end if;

  insert into public.intervention_parts(intervention_id, piece_id, ref, name, qty, prix_unitaire, supplier_id, org_id)
    values (v.id, p_piece, v_ref, v_name, p_qty, v_prix, p_supplier, v.org_id)
    returning id into v_part;
  if v.status::text in ('todo', 'in_progress') then
    perform public.intervention_part_reserve(v_part, v.quote_number);
  end if;
  perform public.intervention_touch(v.id);
  return v_part;
end; $function$;

create function public.intervention_part_set_qty(p_part uuid, p_qty integer)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
begin
  select * into v_part from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  v := public.intervention_lock(v_part.intervention_id);
  select * into v_part from public.intervention_parts where id = p_part for update;
  if v.status::text not in ('devis', 'todo', 'in_progress') then
    raise exception 'chantier termine ou annule : les pieces ne se modifient plus';
  end if;
  if p_qty is null or p_qty < 1 then raise exception 'quantite invalide'; end if;
  if p_qty < v_part.qty_used then
    raise exception 'quantite inferieure a ce qui est deja utilise (%)', v_part.qty_used;
  end if;
  if p_qty < v_part.qty_reserved + v_part.qty_used then
    perform public.intervention_part_release(p_part, v_part.qty_reserved + v_part.qty_used - p_qty, v.quote_number);
  end if;
  update public.intervention_parts set qty = p_qty where id = p_part;
  if p_qty > v_part.qty and v.status::text in ('todo', 'in_progress') then
    perform public.intervention_part_reserve(p_part, v.quote_number);
  end if;
  perform public.intervention_touch(v.id);
end; $function$;

create function public.intervention_part_set_price(p_part uuid, p_prix numeric)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
begin
  select * into v_part from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  v := public.intervention_lock(v_part.intervention_id);
  if v.status::text not in ('devis', 'todo', 'in_progress') then
    raise exception 'chantier termine ou annule : les pieces ne se modifient plus';
  end if;
  if p_prix is null or p_prix < 0 then raise exception 'prix invalide'; end if;
  update public.intervention_parts set prix_unitaire = round(p_prix, 2) where id = p_part;
  perform public.intervention_touch(v.id);
end; $function$;

create function public.intervention_part_remove(p_part uuid)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
begin
  select * into v_part from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  v := public.intervention_lock(v_part.intervention_id);
  select * into v_part from public.intervention_parts where id = p_part for update;
  if v.status::text not in ('devis', 'todo', 'in_progress') then
    raise exception 'chantier termine ou annule : les pieces ne se modifient plus';
  end if;
  if v_part.qty_used > 0 then
    raise exception 'piece deja utilisee : annulez d''abord son utilisation';
  end if;
  perform public.intervention_part_release(p_part, v_part.qty_reserved, v.quote_number);
  delete from public.intervention_parts where id = p_part;
  perform public.intervention_touch(v.id);
end; $function$;

-- Pose (p_delta > 0) ou annulation d'une pose saisie par erreur (p_delta < 0).
create function public.intervention_part_use(p_part uuid, p_delta integer)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
begin
  select * into v_part from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  v := public.intervention_lock(v_part.intervention_id);
  select * into v_part from public.intervention_parts where id = p_part for update;
  if v.status::text = 'devis' then
    raise exception 'le devis doit etre accepte avant d''utiliser une piece';
  end if;
  if v.status::text not in ('todo', 'in_progress') then
    raise exception 'chantier termine ou annule : les pieces ne se modifient plus';
  end if;
  if p_delta is null or p_delta = 0 then return; end if;

  if p_delta > 0 then
    if v_part.qty_reserved < p_delta then
      raise exception 'piece non reservee : % (reserve %, demande %)', coalesce(nullif(v_part.ref, ''), v_part.name), v_part.qty_reserved, p_delta;
    end if;
    perform public.intervention_part_consume(p_part, p_delta, v.quote_number);
  else
    if v_part.qty_used < -p_delta then
      raise exception 'quantite utilisee insuffisante pour % (utilise %)', coalesce(nullif(v_part.ref, ''), v_part.name), v_part.qty_used;
    end if;
    update public.intervention_parts set qty_used = qty_used + p_delta, qty_reserved = qty_reserved - p_delta where id = p_part;
    if v_part.piece_id is not null then
      update public.pieces set reserved = reserved - p_delta where id = v_part.piece_id;
    end if;
    insert into public.stock_movements(piece_id, ref, name, type, qty_delta, reserved_delta, prix, intervention_id, user_id, org_id, note)
      values (v_part.piece_id, v_part.ref, v_part.name, 'retour-chantier', 0, -p_delta, v_part.prix_unitaire,
              v.id, auth.uid(), v.org_id, v.quote_number);
  end if;
  perform public.intervention_touch(v.id);
end; $function$;

-- Pièce hors stock arrivée : elle est tenue pour le chantier sans entrer en stock.
create function public.intervention_part_receive(p_part uuid, p_qty integer)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
  v_missing integer;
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
  update public.intervention_parts set
      qty_reserved = qty_reserved + p_qty,
      ordered_at = case when v_missing - p_qty <= 0 then null else ordered_at end,
      ordered_by = case when v_missing - p_qty <= 0 then null else ordered_by end
    where id = p_part;
  perform public.intervention_touch(v.id);
end; $function$;

-- Coche « commandée » sur une ligne de la liste « à commander ».
create function public.intervention_part_order(p_part uuid, p_ordered boolean)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part public.intervention_parts;
begin
  select * into v_part from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  v := public.intervention_lock(v_part.intervention_id);
  if v.status::text not in ('todo', 'in_progress') then
    raise exception 'le chantier doit etre accepte et en cours';
  end if;
  update public.intervention_parts set
      ordered_at = case when coalesce(p_ordered, false) then now() else null end,
      ordered_by = case when coalesce(p_ordered, false) then auth.uid() else null end
    where id = p_part;
end; $function$;

-- 7) Vie du chantier ---------------------------------------------

-- Réserve tout ce que le stock couvre désormais (après une réception).
create function public.intervention_reserve(p_intervention uuid)
returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part record;
  v_total integer := 0;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text not in ('todo', 'in_progress') then
    raise exception 'le chantier doit etre accepte et en cours';
  end if;
  for v_part in select id from public.intervention_parts
                where intervention_id = v.id and piece_id is not null order by created_at, id loop
    v_total := v_total + public.intervention_part_reserve(v_part.id, v.quote_number);
  end loop;
  perform public.intervention_touch(v.id);
  return v_total;
end; $function$;

-- Encaissement (acompte tant que le chantier n'est pas terminé, règlement
-- ensuite) ou remboursement (montant négatif, réservé à un responsable).
create function public.intervention_pay(
  p_intervention uuid, p_amount numeric, p_payment public.payment_method, p_note text default '')
returns numeric language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_amount numeric := round(coalesce(p_amount, 0), 2);
  v_paid numeric;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text = 'devis' then raise exception 'le devis doit etre accepte avant tout encaissement'; end if;
  if v_amount = 0 then raise exception 'montant invalide'; end if;
  if p_payment is null then raise exception 'mode de paiement obligatoire'; end if;
  if v_amount > 0 then
    if v.status::text = 'annule' then raise exception 'chantier annule : aucun encaissement possible'; end if;
    if v.paid_total + v_amount > v.estimated_total + 0.005 then
      raise exception 'encaissement superieur au reste a payer (%)', v.estimated_total - v.paid_total;
    end if;
  else
    if not public.can_override_workshop() then
      raise exception 'remboursement reserve a un responsable';
    end if;
    if v.paid_total + v_amount < -0.005 then
      raise exception 'remboursement superieur a ce qui a ete encaisse (%)', v.paid_total;
    end if;
  end if;

  insert into public.cash_entries(org_id, kind, amount, payment, label, note, user_id, intervention_id)
    values (v.org_id, case when v.status::text = 'done' then 'reglement' else 'acompte' end, v_amount, p_payment,
            v.quote_number, coalesce(nullif(btrim(coalesce(p_note, '')), ''), v.client_name, ''), auth.uid(), v.id);
  update public.interventions set paid_total = paid_total + v_amount where id = v.id
    returning paid_total into v_paid;
  return v_paid;
end; $function$;

-- Le client accepte : le devis devient un chantier « à faire », ses pièces
-- sont réservées, l'acompte éventuel est encaissé.
create function public.intervention_accept(
  p_intervention uuid, p_deposit numeric default 0, p_payment public.payment_method default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part record;
  v_reserved integer := 0;
  v_missing integer;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text <> 'devis' then raise exception 'ce devis est deja accepte ou annule'; end if;
  if not exists (select 1 from public.intervention_parts where intervention_id = v.id)
     and jsonb_array_length(v.labor) = 0 then
    raise exception 'devis vide : ajoutez une piece ou de la main d''oeuvre';
  end if;
  if coalesce(p_deposit, 0) < 0 then raise exception 'acompte invalide'; end if;

  update public.interventions set status = 'todo', accepted_at = now(), accepted_by = auth.uid() where id = v.id;
  for v_part in select id from public.intervention_parts
                where intervention_id = v.id and piece_id is not null order by created_at, id loop
    v_reserved := v_reserved + public.intervention_part_reserve(v_part.id, v.quote_number);
  end loop;
  if coalesce(p_deposit, 0) > 0 then
    perform public.intervention_pay(v.id, p_deposit, p_payment, '');
  end if;
  select coalesce(sum(qty - qty_reserved - qty_used), 0) into v_missing
    from public.intervention_parts where intervention_id = v.id;
  return jsonb_build_object('number', v.quote_number, 'reserved', v_reserved, 'missing', v_missing);
end; $function$;

-- Fin du chantier. Les pièces encore réservées sont soit posées (`use`), soit
-- remises en vente (`release`) ; rien ne doit rester à commander.
create function public.intervention_close(p_intervention uuid, p_unused text default 'use')
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part record;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text not in ('todo', 'in_progress') then
    raise exception 'ce chantier n''est pas en cours';
  end if;
  if p_unused is null or p_unused not in ('use', 'release') then raise exception 'choix invalide pour les pieces reservees'; end if;
  if exists (select 1 from public.intervention_parts
             where intervention_id = v.id and qty - qty_reserved - qty_used > 0) then
    raise exception 'il reste des pieces a commander ou a recevoir : retirez-les ou receptionnez-les avant de terminer';
  end if;
  for v_part in select * from public.intervention_parts
                where intervention_id = v.id and qty_reserved > 0 order by created_at, id loop
    if p_unused = 'use' then
      perform public.intervention_part_consume(v_part.id, v_part.qty_reserved, v.quote_number);
    else
      perform public.intervention_part_release(v_part.id, v_part.qty_reserved, v.quote_number);
      if v_part.qty_used = 0 then
        delete from public.intervention_parts where id = v_part.id;
      else
        update public.intervention_parts set qty = qty_used where id = v_part.id;
      end if;
    end if;
  end loop;
  update public.interventions set status = 'done', date_done = now() where id = v.id;
end; $function$;

-- Devis refusé ou chantier annulé : toutes les réservations sont levées.
-- L'acompte déjà versé reste dû au client : il se rembourse par `intervention_pay`.
create function public.intervention_cancel(p_intervention uuid, p_reason text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v public.interventions;
  v_part record;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text not in ('devis', 'todo', 'in_progress') then
    raise exception 'chantier termine ou deja annule';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'motif obligatoire'; end if;
  if exists (select 1 from public.intervention_parts where intervention_id = v.id and qty_used > 0) then
    raise exception 'des pieces ont deja ete utilisees : annulez leur utilisation avant d''annuler le chantier';
  end if;
  for v_part in select * from public.intervention_parts
                where intervention_id = v.id and qty_reserved > 0 order by created_at, id loop
    perform public.intervention_part_release(v_part.id, v_part.qty_reserved, v.quote_number);
  end loop;
  update public.intervention_parts set ordered_at = null, ordered_by = null where intervention_id = v.id;
  update public.interventions set
      status = 'annule', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason)
    where id = v.id;
end; $function$;

-- Le client revient sur son refus : le chantier annulé redevient un devis.
create function public.intervention_reopen(p_intervention uuid)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v public.interventions;
begin
  v := public.intervention_lock(p_intervention);
  if v.status::text <> 'annule' then raise exception 'seul un chantier annule se rouvre'; end if;
  update public.interventions set
      status = 'devis', accepted_at = null, accepted_by = null,
      cancelled_at = null, cancelled_by = null, cancel_reason = ''
    where id = v.id;
end; $function$;

-- 8) Anciennes fonctions : mêmes noms, nouvelle règle --------------
-- L'application déployée avant cette migration continue de fonctionner : ses
-- appels réservent au lieu de décompter.
create or replace function public.add_intervention_part(p_intervention uuid, p_piece uuid, p_qty integer, p_prix numeric default null)
returns uuid language plpgsql security definer set search_path to 'public'
as $function$
begin
  return public.intervention_part_add(p_intervention, p_piece, p_qty, p_prix);
end; $function$;

create or replace function public.remove_intervention_part(p_part uuid)
returns void language plpgsql security definer set search_path to 'public'
as $function$
begin
  perform public.intervention_part_remove(p_part);
end; $function$;

create or replace function public.adjust_intervention_part(p_part uuid, p_delta integer)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_qty integer;
begin
  if coalesce(p_delta, 0) = 0 then return; end if;
  select qty into v_qty from public.intervention_parts where id = p_part;
  if not found then raise exception 'ligne introuvable'; end if;
  if v_qty + p_delta < 1 then
    perform public.intervention_part_remove(p_part);
  else
    perform public.intervention_part_set_qty(p_part, v_qty + p_delta);
  end if;
end; $function$;

-- 9) Facture : la main d'œuvre du devis est reprise ----------------
create or replace function public.create_invoice_for_intervention(p_intervention uuid, p_labor jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_interv public.interventions;
  v_inv public.invoices;
  v_part record;
  v_line jsonb;
  v_labor jsonb;
  v_total_ttc numeric := 0;
  v_total_ht numeric;
  v_qty numeric;
  v_prix numeric;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select * into v_interv from public.interventions where id = p_intervention for update;
  if not found then raise exception 'intervention introuvable'; end if;
  if v_interv.org_id <> public.current_org_id() then raise exception 'not authorized'; end if;

  -- deja facturee : renvoyer la facture existante (pas de doublon)
  if v_interv.invoice_id is not null then
    select * into v_inv from public.invoices where id = v_interv.invoice_id;
    if found then
      return jsonb_build_object(
        'id', v_inv.id, 'number', v_inv.number, 'date_issued', v_inv.date_issued,
        'total_ht', v_inv.total_ht, 'total_tva', v_inv.total_tva, 'total_ttc', v_inv.total_ttc,
        'existing', true);
    end if;
  end if;

  if v_interv.status::text in ('devis', 'annule') then
    raise exception 'pas de facture pour un devis non accepte ou un chantier annule';
  end if;

  insert into public.invoices (type, status, intervention_id, client_name, client_phone, client_email, created_by, org_id)
  values ('facture', 'envoye', p_intervention, coalesce(v_interv.client_name,''), coalesce(v_interv.client_phone,''), coalesce(v_interv.client_email,''), auth.uid(), v_interv.org_id)
  returning * into v_inv;

  -- lignes pieces (prix stockes TTC -> HT = TTC / 1.20)
  for v_part in
    select * from public.intervention_parts where intervention_id = p_intervention
  loop
    insert into public.invoice_lines (invoice_id, label, kind, piece_id, qty, unit_price_ht, tva_rate, org_id)
    values (v_inv.id, btrim(coalesce(v_part.ref,'') || ' ' || coalesce(v_part.name,'')), 'piece', v_part.piece_id,
            v_part.qty, round(v_part.prix_unitaire / 1.20, 4), 20.00, v_interv.org_id);
    v_total_ttc := v_total_ttc + v_part.qty * v_part.prix_unitaire;
  end loop;

  -- lignes main d'oeuvre : celles du devis, sauf si l'appel en fournit d'autres
  v_labor := case when jsonb_array_length(coalesce(p_labor, '[]'::jsonb)) > 0 then p_labor else v_interv.labor end;
  for v_line in select * from jsonb_array_elements(coalesce(v_labor, '[]'::jsonb)) loop
    v_qty := coalesce((v_line->>'qty')::numeric, 1);
    v_prix := coalesce((v_line->>'prix')::numeric, (v_line->>'prix_ttc')::numeric, 0);
    if v_prix > 0 then
      insert into public.invoice_lines (invoice_id, label, kind, qty, unit_price_ht, tva_rate, org_id)
      values (v_inv.id, coalesce(v_line->>'label', 'Main d''oeuvre'), 'main-oeuvre', v_qty, round(v_prix / 1.20, 4), 20.00, v_interv.org_id);
      v_total_ttc := v_total_ttc + v_qty * v_prix;
    end if;
  end loop;

  v_total_ttc := round(v_total_ttc, 2);
  v_total_ht := round(v_total_ttc / 1.20, 2);

  update public.invoices
    set total_ttc = v_total_ttc,
        total_ht = v_total_ht,
        total_tva = v_total_ttc - v_total_ht,
        tva_rate = 20.00
    where id = v_inv.id
    returning * into v_inv;

  update public.interventions set invoice_id = v_inv.id where id = p_intervention;

  return jsonb_build_object(
    'id', v_inv.id, 'number', v_inv.number, 'date_issued', v_inv.date_issued,
    'total_ht', v_inv.total_ht, 'total_tva', v_inv.total_tva, 'total_ttc', v_inv.total_ttc,
    'existing', false);
end; $function$;

-- 10) Droits d'exécution -----------------------------------------
-- Fonctions internes : appelées par les RPC seulement.
revoke execute on function public.intervention_labor_total(jsonb) from public, anon;
revoke execute on function public.guard_intervention() from public, anon, authenticated;
revoke execute on function public.guard_intervention_delete() from public, anon, authenticated;
revoke execute on function public.intervention_lock(uuid) from public, anon, authenticated;
revoke execute on function public.intervention_touch(uuid) from public, anon, authenticated;
revoke execute on function public.intervention_part_reserve(uuid, text) from public, anon, authenticated;
revoke execute on function public.intervention_part_release(uuid, integer, text) from public, anon, authenticated;
revoke execute on function public.intervention_part_consume(uuid, integer, text) from public, anon, authenticated;

revoke execute on function public.can_manage_workshop() from public, anon;
revoke execute on function public.can_override_workshop() from public, anon;
revoke execute on function public.intervention_part_add(uuid, uuid, integer, numeric, text, text, uuid) from public, anon;
revoke execute on function public.intervention_part_set_qty(uuid, integer) from public, anon;
revoke execute on function public.intervention_part_set_price(uuid, numeric) from public, anon;
revoke execute on function public.intervention_part_remove(uuid) from public, anon;
revoke execute on function public.intervention_part_use(uuid, integer) from public, anon;
revoke execute on function public.intervention_part_receive(uuid, integer) from public, anon;
revoke execute on function public.intervention_part_order(uuid, boolean) from public, anon;
revoke execute on function public.intervention_reserve(uuid) from public, anon;
revoke execute on function public.intervention_pay(uuid, numeric, payment_method, text) from public, anon;
revoke execute on function public.intervention_accept(uuid, numeric, payment_method) from public, anon;
revoke execute on function public.intervention_close(uuid, text) from public, anon;
revoke execute on function public.intervention_cancel(uuid, text) from public, anon;
revoke execute on function public.intervention_reopen(uuid) from public, anon;
grant execute on function public.intervention_labor_total(jsonb) to authenticated;
grant execute on function public.can_manage_workshop() to authenticated;
grant execute on function public.can_override_workshop() to authenticated;
grant execute on function public.intervention_part_add(uuid, uuid, integer, numeric, text, text, uuid) to authenticated;
grant execute on function public.intervention_part_set_qty(uuid, integer) to authenticated;
grant execute on function public.intervention_part_set_price(uuid, numeric) to authenticated;
grant execute on function public.intervention_part_remove(uuid) to authenticated;
grant execute on function public.intervention_part_use(uuid, integer) to authenticated;
grant execute on function public.intervention_part_receive(uuid, integer) to authenticated;
grant execute on function public.intervention_part_order(uuid, boolean) to authenticated;
grant execute on function public.intervention_reserve(uuid) to authenticated;
grant execute on function public.intervention_pay(uuid, numeric, payment_method, text) to authenticated;
grant execute on function public.intervention_accept(uuid, numeric, payment_method) to authenticated;
grant execute on function public.intervention_close(uuid, text) to authenticated;
grant execute on function public.intervention_cancel(uuid, text) to authenticated;
grant execute on function public.intervention_reopen(uuid) to authenticated;

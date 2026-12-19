-- FISSA STOCK - véhicules démontés et rentabilité par véhicule
--
-- Une partie des pièces d'occasion vient du démontage de véhicules achetés
-- entiers. Le coût est porté par le véhicule, pas par la pièce : on suit ce
-- que le véhicule a coûté et ce que ses pièces ont rapporté, quelle que soit
-- la durée de vente de chacune.
--
--   - donor_vehicles       : la fiche du véhicule (prix d'achat, frais, revente
--                            de la carcasse ; montants hors taxes, TVA à 20 %)
--   - donor_vehicle_pieces : le rattachement d'une pièce d'occasion à son véhicule
--                            (une pièce, un seul véhicule)
--
-- Le lien vit dans sa propre table et non sur `pieces` : cette table est lue
-- par la boutique publique, alors que tout ce qui touche au coût est réservé
-- à l'administrateur et au responsable (`can_see_margins`).
-- Les ventes se lisent dans `margin_lines` (coût figé et retours déduits).

-- 1) Fiche véhicule ------------------------------------------------
create table public.donor_vehicles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  label text not null,
  plate text not null default '',
  vin text not null default '',
  seller text not null default '',
  doc_ref text not null default '',
  purchase_date date not null default current_date,
  -- Prix d'achat hors taxes (TVA comptée à 20 %)
  purchase_price numeric(10,2) not null default 0 check (purchase_price >= 0),
  -- Frais en plus de l'achat (transport, dépollution…)
  fees numeric(10,2) not null default 0 check (fees >= 0),
  -- Ce que la carcasse a rapporté une fois démontée
  carcass_resale numeric(10,2) not null default 0 check (carcass_resale >= 0),
  notes text not null default '',
  closed_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint donor_vehicles_label_check check (length(btrim(label)) between 1 and 120)
);
create index idx_donor_vehicles_org on public.donor_vehicles (org_id, purchase_date desc);
create unique index donor_vehicles_org_plate_key on public.donor_vehicles (org_id, upper(plate)) where plate <> '';
alter table public.donor_vehicles enable row level security;

create policy donor_vehicles_read on public.donor_vehicles for select to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins());
create policy donor_vehicles_insert on public.donor_vehicles for insert to authenticated
  with check (org_id = public.current_org_id() and public.can_see_margins());
create policy donor_vehicles_update on public.donor_vehicles for update to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins())
  with check (org_id = public.current_org_id() and public.can_see_margins());
create policy donor_vehicles_delete on public.donor_vehicles for delete to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins());
revoke all on public.donor_vehicles from anon;
revoke truncate, references, trigger on public.donor_vehicles from authenticated;

create function public.trg_donor_vehicle_touch()
returns trigger language plpgsql set search_path to 'public'
as $function$
begin
  new.updated_at := now();
  new.org_id := old.org_id;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  return new;
end; $function$;
create trigger trg_donor_vehicles_touch before update on public.donor_vehicles
  for each row execute function public.trg_donor_vehicle_touch();

-- 2) Rattachement des pièces ---------------------------------------
create table public.donor_vehicle_pieces (
  piece_id uuid primary key references public.pieces(id) on delete cascade,
  vehicle_id uuid not null references public.donor_vehicles(id) on delete cascade,
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  added_by uuid default auth.uid(),
  added_at timestamptz not null default now()
);
create index idx_donor_vehicle_pieces_vehicle on public.donor_vehicle_pieces (vehicle_id);
alter table public.donor_vehicle_pieces enable row level security;

create policy donor_vehicle_pieces_read on public.donor_vehicle_pieces for select to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins());
create policy donor_vehicle_pieces_insert on public.donor_vehicle_pieces for insert to authenticated
  with check (org_id = public.current_org_id() and public.can_see_margins());
create policy donor_vehicle_pieces_update on public.donor_vehicle_pieces for update to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins())
  with check (org_id = public.current_org_id() and public.can_see_margins());
create policy donor_vehicle_pieces_delete on public.donor_vehicle_pieces for delete to authenticated
  using (org_id = public.current_org_id() and public.can_see_margins());
revoke all on public.donor_vehicle_pieces from anon;
revoke truncate, references, trigger on public.donor_vehicle_pieces from authenticated;

-- La pièce et le véhicule sont de la même organisation ; seule une pièce
-- d'occasion se rattache (le coût d'une pièce neuve vient de sa réception).
create function public.trg_donor_vehicle_piece_check()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_org uuid;
  v_piece public.pieces;
begin
  select org_id into v_org from public.donor_vehicles where id = new.vehicle_id;
  if v_org is null then raise exception 'vehicule introuvable'; end if;
  select * into v_piece from public.pieces where id = new.piece_id;
  if not found then raise exception 'piece introuvable'; end if;
  if v_piece.org_id <> v_org then raise exception 'piece et vehicule de deux organisations differentes'; end if;
  if coalesce(v_piece.condition::text, 'occasion') <> 'occasion' then
    raise exception 'piece neuve : seule une piece d''occasion se rattache a un vehicule';
  end if;
  new.org_id := v_org;
  return new;
end; $function$;
create trigger trg_donor_vehicle_pieces_check before insert or update on public.donor_vehicle_pieces
  for each row execute function public.trg_donor_vehicle_piece_check();

revoke execute on function public.trg_donor_vehicle_touch() from public, anon, authenticated;
revoke execute on function public.trg_donor_vehicle_piece_check() from public, anon, authenticated;

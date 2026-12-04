-- Réplique minimale du schéma de production (colonnes relevées dans
-- information_schema le 26/11/2026), pour tester les migrations hors prod.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create publication supabase_realtime;

create type public.user_role as enum ('admin', 'user');
create type public.movement_type as enum ('ajout', 'vente-comptoir', 'sortie-chantier', 'retour-chantier', 'vente-marketplace', 'ajustement', 'archivage');
create type public.invoice_type as enum ('devis', 'facture');
create type public.invoice_status as enum ('brouillon', 'envoye', 'paye', 'annule');
create type public.payment_method as enum ('especes', 'carte', 'virement', 'cheque');
create type public.piece_state as enum ('Neuf', 'Bon état', 'Très bon état', 'État moyen', 'Pour pièces');
create type public.barcode_format as enum ('CODE128', 'CODE39');
create type public.channel_key as enum ('leboncoin', 'ebay', 'ovoko', 'autre');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null, slug text not null unique,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key,
  username text, name text,
  role public.user_role not null default 'user',
  perm_magasinier boolean not null default false,
  perm_vendeur boolean not null default false,
  perm_historique boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  org_id uuid not null references public.organizations(id)
);
alter table public.profiles enable row level security;

create function public.current_org_id() returns uuid language sql stable security definer set search_path to 'public'
as $$ select org_id from public.profiles where id = auth.uid() $$;
create function public.is_admin() returns boolean language sql stable security definer set search_path to 'public'
as $$ select exists(select 1 from public.profiles where id = auth.uid() and role='admin') $$;
create function public.has_perm(p text) returns boolean language sql stable security definer set search_path to 'public'
as $$
  select exists(
    select 1 from public.profiles
    where id = auth.uid()
      and (role='admin'
        or (p='magasinier' and perm_magasinier)
        or (p='vendeur' and perm_vendeur)
        or (p='historique' and perm_historique))
  );
$$;
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end; $$;

create function public.guard_profile_role() returns trigger language plpgsql security definer set search_path to 'public'
as $$
begin
  if not public.is_admin() then
    new.role := old.role;
    new.perm_magasinier := old.perm_magasinier;
    new.perm_vendeur := old.perm_vendeur;
    new.perm_historique := old.perm_historique;
  end if;
  new.org_id := old.org_id;
  return new;
end; $$;
create trigger trg_guard_profile_role before update on public.profiles for each row execute function public.guard_profile_role();
create policy profiles_select_self_or_admin on public.profiles for select using ((id = auth.uid()) or (public.is_admin() and org_id = public.current_org_id()));
create policy profiles_update_self on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_admin_all on public.profiles for all using (public.is_admin() and org_id = public.current_org_id()) with check (public.is_admin() and org_id = public.current_org_id());

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  name text not null,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.suppliers enable row level security;
create policy suppliers_read on public.suppliers for select to authenticated using (org_id = public.current_org_id());

create table public.pieces (
  id uuid primary key default gen_random_uuid(),
  ref text not null,
  name text not null,
  cat text,
  oem text default '',
  supplier text default '',
  qty integer not null default 1,
  price numeric not null default 0,
  cost_price numeric default 0,
  publishable boolean not null default false,
  archived boolean not null default false,
  added timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id),
  supplier_ref text not null default '',
  ean text not null default '',
  alt_refs text[] not null default '{}'
);
alter table public.pieces enable row level security;
create policy pieces_read_auth on public.pieces for select to authenticated using (org_id = public.current_org_id());
create policy pieces_read_public on public.pieces for select to anon using (publishable and not archived and qty > 0);
create policy pieces_update on public.pieces for update to authenticated using (org_id = public.current_org_id()) with check (org_id = public.current_org_id());

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  piece_id uuid, ref text, name text,
  type public.movement_type not null,
  qty_delta integer not null,
  prix numeric, intervention_id uuid, channel public.channel_key,
  user_id uuid, note text,
  created_at timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id)
);
alter table public.stock_movements enable row level security;
create policy mov_read on public.stock_movements for select to authenticated using (org_id = public.current_org_id());

create table public.sales (
  id uuid primary key default gen_random_uuid(),
  total numeric not null default 0,
  discount numeric not null default 0,
  payment public.payment_method,
  client text default '',
  user_id uuid,
  created_at timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id)
);
alter table public.sales enable row level security;
create policy sales_read on public.sales for select to authenticated using (org_id = public.current_org_id());
create policy sales_insert on public.sales for insert to authenticated with check (org_id = public.current_org_id());

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  piece_id uuid, ref text, name text,
  qty integer not null default 1,
  prix_unitaire numeric not null default 0,
  created_at timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id)
);
alter table public.sale_items enable row level security;

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  number text,
  type public.invoice_type not null default 'facture',
  status public.invoice_status not null default 'brouillon',
  total_ttc numeric not null default 0,
  date_issued timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id),
  constraint invoices_org_number_key unique (org_id, number)
);
alter table public.invoices enable row level security;

create table public.invoice_counters (
  org_id uuid not null references public.organizations(id) on delete cascade,
  year integer not null,
  last_value integer not null default 0,
  primary key (org_id, year)
);
alter table public.invoice_counters enable row level security;

create function public.assign_invoice_number() returns trigger language plpgsql security definer set search_path to 'public'
as $$
declare v_year integer; v_next integer;
begin
  if new.number is null then
    v_year := extract(year from coalesce(new.date_issued, now()))::integer;
    insert into public.invoice_counters (org_id, year, last_value) values (new.org_id, v_year, 1)
    on conflict (org_id, year) do update set last_value = public.invoice_counters.last_value + 1
    returning last_value into v_next;
    new.number := 'FACT-' || v_year || '-' || lpad(v_next::text, 5, '0');
  end if;
  return new;
end; $$;
create trigger trg_invoice_number before insert on public.invoices for each row execute function public.assign_invoice_number();

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.current_org_id() references public.organizations(id) on delete cascade,
  key text not null,
  label text not null,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, key)
);
alter table public.categories enable row level security;
create policy categories_read on public.categories for select to authenticated using (org_id = public.current_org_id());

-- Atelier (colonnes relevées en production le 02/12/2026) -----------
create type public.intervention_status as enum ('todo', 'in_progress', 'done');

alter table public.invoices
  add column intervention_id uuid,
  add column client_name text default '',
  add column client_address text default '',
  add column client_phone text default '',
  add column client_email text default '',
  add column total_ht numeric not null default 0,
  add column tva_rate numeric not null default 20,
  add column total_tva numeric not null default 0,
  add column notes text default '',
  add column created_by uuid,
  add column updated_at timestamptz not null default now();

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  label text not null default '',
  kind text not null default 'piece',
  piece_id uuid,
  qty numeric not null default 1,
  unit_price_ht numeric not null default 0,
  tva_rate numeric not null default 20,
  org_id uuid not null default public.current_org_id() references public.organizations(id)
);
alter table public.invoice_lines enable row level security;

create table public.interventions (
  id uuid primary key default gen_random_uuid(),
  client_name text, client_phone text, client_email text,
  vehicle_make text, vehicle_model text, vehicle_plate text,
  description text, notes text,
  status public.intervention_status not null default 'todo',
  estimated_total numeric not null default 0,
  date_scheduled timestamptz,
  date_created timestamptz not null default now(),
  date_done timestamptz,
  invoice_id uuid,
  created_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id)
);
alter table public.interventions enable row level security;
create policy interv_read on public.interventions for select to authenticated using (org_id = public.current_org_id());
create policy interv_insert on public.interventions for insert to authenticated with check (org_id = public.current_org_id());
create policy interv_update on public.interventions for update to authenticated using (org_id = public.current_org_id()) with check (org_id = public.current_org_id());
create policy interv_delete on public.interventions for delete to authenticated using (public.is_admin() and org_id = public.current_org_id());
create trigger trg_interventions_updated before update on public.interventions for each row execute function public.set_updated_at();

create table public.intervention_parts (
  id uuid primary key default gen_random_uuid(),
  intervention_id uuid not null references public.interventions(id) on delete cascade,
  piece_id uuid references public.pieces(id) on delete set null,
  ref text, name text,
  qty integer not null default 1 check (qty > 0),
  prix_unitaire numeric not null default 0,
  created_at timestamptz not null default now(),
  org_id uuid not null default public.current_org_id() references public.organizations(id)
);
alter table public.intervention_parts enable row level security;
create policy iparts_all on public.intervention_parts for all to authenticated using (org_id = public.current_org_id()) with check (org_id = public.current_org_id());

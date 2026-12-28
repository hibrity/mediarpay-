create extension if not exists pgcrypto;

create or replace function public.current_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.tenants where owner_id = auth.uid() limit 1
$$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.tenants (owner_id, brand_name)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'brand_name', ''), 'Minha Marca')
  );
  return new;
end;
$$;

create or replace function public.create_tenant_gateway_secret(p_provider text, p_secret text)
returns uuid
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  tenant_id uuid;
  secret_id uuid;
begin
  tenant_id := public.current_tenant_id();
  if tenant_id is null then
    raise exception 'Tenant not found';
  end if;
  insert into vault.secrets (name, secret)
  values (p_provider || ':' || tenant_id::text || ':' || gen_random_uuid()::text, p_secret)
  returning id into secret_id;
  return secret_id;
end;
$$;

create table if not exists public.tenants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  brand_name text not null,
  primary_color text not null default '#2563eb',
  fee_percentage numeric(5,2) not null default 5 check (fee_percentage >= 0 and fee_percentage <= 100),
  fineract_account_id text,
  pix_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tenant_gateways (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null,
  external_merchant_id text,
  external_account_id text,
  ledger_id text,
  vault_secret_id uuid,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, provider)
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  idempotency_key text not null unique,
  external_payment_id text,
  merchant_id text,
  amount numeric(18,2) not null check (amount > 0),
  currency char(3) not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'succeeded', 'failed', 'reversed')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ledger_splits (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source text not null,
  destination text not null,
  amount numeric(18,2) not null,
  asset text not null,
  status text not null default 'posted',
  created_at timestamptz not null default now()
);

create table if not exists public.payout_queue (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  transaction_id uuid references public.transactions(id) on delete cascade,
  merchant_id text,
  destination text,
  amount numeric(18,2) not null check (amount > 0),
  currency char(3) not null,
  provider text not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'paid', 'failed')),
  reference text,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz
);

create table if not exists public.dead_letter_queue (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete set null,
  transaction_id uuid references public.transactions(id) on delete set null,
  source_table text not null,
  payload jsonb not null default '{}'::jsonb,
  error text not null,
  created_at timestamptz not null default now()
);

create index if not exists tenant_gateways_tenant_idx on public.tenant_gateways (tenant_id);
create index if not exists transactions_tenant_idx on public.transactions (tenant_id);
create index if not exists transactions_status_idx on public.transactions (status);
create index if not exists ledger_splits_transaction_idx on public.ledger_splits (transaction_id);
create index if not exists payout_queue_status_idx on public.payout_queue (status);
create index if not exists payout_queue_tenant_idx on public.payout_queue (tenant_id);
create index if not exists dead_letter_queue_created_idx on public.dead_letter_queue (created_at);

drop trigger if exists tenants_set_updated_at on public.tenants;
create trigger tenants_set_updated_at
before update on public.tenants
for each row execute function public.set_updated_at();

drop trigger if exists tenant_gateways_set_updated_at on public.tenant_gateways;
create trigger tenant_gateways_set_updated_at
before update on public.tenant_gateways
for each row execute function public.set_updated_at();

drop trigger if exists transactions_set_updated_at on public.transactions;
create trigger transactions_set_updated_at
before update on public.transactions
for each row execute function public.set_updated_at();

drop trigger if exists payout_queue_set_updated_at on public.payout_queue;
create trigger payout_queue_set_updated_at
before update on public.payout_queue
for each row execute function public.set_updated_at();

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

alter table public.tenants enable row level security;
alter table public.tenant_gateways enable row level security;
alter table public.transactions enable row level security;
alter table public.ledger_splits enable row level security;
alter table public.payout_queue enable row level security;
alter table public.dead_letter_queue enable row level security;

drop policy if exists tenants_select_own on public.tenants;
create policy tenants_select_own on public.tenants
for select to authenticated
using (id = public.current_tenant_id());

drop policy if exists tenants_update_own on public.tenants;
create policy tenants_update_own on public.tenants
for update to authenticated
using (id = public.current_tenant_id())
with check (id = public.current_tenant_id());

drop policy if exists tenant_gateways_select_own on public.tenant_gateways;
create policy tenant_gateways_select_own on public.tenant_gateways
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists tenant_gateways_insert_own on public.tenant_gateways;
create policy tenant_gateways_insert_own on public.tenant_gateways
for insert to authenticated
with check (tenant_id = public.current_tenant_id());

drop policy if exists tenant_gateways_update_own on public.tenant_gateways;
create policy tenant_gateways_update_own on public.tenant_gateways
for update to authenticated
using (tenant_id = public.current_tenant_id())
with check (tenant_id = public.current_tenant_id());

drop policy if exists transactions_select_own on public.transactions;
create policy transactions_select_own on public.transactions
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists transactions_insert_own on public.transactions;
create policy transactions_insert_own on public.transactions
for insert to authenticated
with check (tenant_id = public.current_tenant_id());

drop policy if exists ledger_splits_select_own on public.ledger_splits;
create policy ledger_splits_select_own on public.ledger_splits
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists payout_queue_select_own on public.payout_queue;
create policy payout_queue_select_own on public.payout_queue
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists payout_queue_insert_own on public.payout_queue;
create policy payout_queue_insert_own on public.payout_queue
for insert to authenticated
with check (tenant_id = public.current_tenant_id());

drop policy if exists dead_letter_queue_select_own on public.dead_letter_queue;
create policy dead_letter_queue_select_own on public.dead_letter_queue
for select to authenticated
using (tenant_id = public.current_tenant_id());

revoke all on function public.current_tenant_id() from public;
grant execute on function public.current_tenant_id() to authenticated, service_role;
revoke all on function public.create_tenant_gateway_secret(text, text) from public;
grant execute on function public.create_tenant_gateway_secret(text, text) to authenticated;

grant select, update on public.tenants to authenticated;
grant select, insert, update on public.tenant_gateways to authenticated;
grant select, insert on public.transactions to authenticated;
grant select on public.ledger_splits to authenticated;
grant select, insert on public.payout_queue to authenticated;
grant select on public.dead_letter_queue to authenticated;

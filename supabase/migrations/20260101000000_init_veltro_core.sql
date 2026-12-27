create extension if not exists pgcrypto;

create or replace function public.current_tenant_id()
returns uuid
language sql
stable
as $$
  select nullif(auth.jwt() ->> 'tenant_id', '')::uuid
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

create table if not exists public.tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  status text not null default 'active' check (status in ('active', 'suspended')),
  metadata jsonb not null default '{}'::jsonb,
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
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  merchant_id text,
  destination text,
  amount numeric(18,2) not null check (amount > 0),
  currency char(3) not null,
  provider text not null,
  status text not null default 'queued' check (status in ('queued', 'processing', 'sent', 'failed', 'cancelled')),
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

drop policy if exists dead_letter_queue_select_own on public.dead_letter_queue;
create policy dead_letter_queue_select_own on public.dead_letter_queue
for select to authenticated
using (tenant_id = public.current_tenant_id());

grant select, update on public.tenants to authenticated;
grant select on public.tenant_gateways to authenticated;
grant select, insert on public.transactions to authenticated;
grant select on public.ledger_splits to authenticated;
grant select on public.payout_queue to authenticated;
grant select on public.dead_letter_queue to authenticated;

create extension if not exists pgcrypto;

create table if not exists public.tenants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  brand_name text not null,
  primary_color text not null default '#2563eb',
  pix_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tenant_gateways (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null,
  role text not null check (role in ('primary', 'secondary')),
  external_merchant_id text,
  vault_secret_id uuid,
  config jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, provider, role)
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  idempotency_key text not null unique,
  external_payment_id text,
  merchant_id text,
  amount numeric(18,2) not null check (amount > 0),
  currency char(3) not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'processing', 'succeeded', 'failed', 'reversed')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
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

create table if not exists public.wallets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null unique references public.tenants(id) on delete cascade,
  available_balance numeric(18,2) not null default 0 check (available_balance >= 0),
  pending_balance numeric(18,2) not null default 0 check (pending_balance >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid references public.transactions(id) on delete cascade,
  payout_id uuid references public.payout_queue(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  entry_type text not null check (entry_type in ('debit', 'credit')),
  account text not null,
  amount numeric(18,2) not null check (amount >= 0),
  asset text not null,
  description text,
  created_at timestamptz not null default now()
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
create index if not exists payout_queue_status_idx on public.payout_queue (status);
create index if not exists payout_queue_tenant_idx on public.payout_queue (tenant_id);
create index if not exists ledger_entries_transaction_idx on public.ledger_entries (transaction_id);
create index if not exists ledger_entries_payout_idx on public.ledger_entries (payout_id);
create index if not exists ledger_entries_tenant_idx on public.ledger_entries (tenant_id);
create index if not exists dead_letter_queue_created_idx on public.dead_letter_queue (created_at);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.current_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.tenants where owner_id = auth.uid() limit 1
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

create or replace function public.create_wallet_for_tenant()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.wallets (tenant_id) values (new.id);
  return new;
end;
$$;

create or replace function public.apply_ledger_entry_to_wallet()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.account like '@merchant:%:available' then
    update public.wallets
    set available_balance = available_balance + case when new.entry_type = 'credit' then new.amount else -new.amount end,
        updated_at = now()
    where tenant_id = new.tenant_id;
  elsif new.account like '@merchant:%:pending' then
    update public.wallets
    set pending_balance = pending_balance + case when new.entry_type = 'credit' then new.amount else -new.amount end,
        updated_at = now()
    where tenant_id = new.tenant_id;
  end if;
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

create or replace function public.get_tenant_gateway_secret(p_gateway_id uuid)
returns text
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  gateway_row public.tenant_gateways%rowtype;
  secret_text text;
begin
  if auth.jwt() ->> 'role' is distinct from 'service_role' then
    raise exception 'Forbidden';
  end if;
  select * into gateway_row from public.tenant_gateways where id = p_gateway_id;
  if not found then
    raise exception 'Gateway not found';
  end if;
  if gateway_row.vault_secret_id is null then
    raise exception 'Gateway secret not configured';
  end if;
  select decrypted_secret into secret_text from vault.decrypted_secrets where id = gateway_row.vault_secret_id;
  return secret_text;
end;
$$;

create or replace function public.split_payment(p_transaction_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  transaction_row public.transactions%rowtype;
  merchant_amount numeric(18,2);
  marketplace_amount numeric(18,2);
  mediarpay_amount numeric(18,2);
begin
  select * into transaction_row from public.transactions where id = p_transaction_id for update;
  if not found then
    raise exception 'Transaction not found';
  end if;
  if transaction_row.status <> 'approved' then
    raise exception 'Transaction is not approved';
  end if;

  merchant_amount := round(transaction_row.amount * 0.85, 2);
  marketplace_amount := round(transaction_row.amount * 0.10, 2);
  mediarpay_amount := transaction_row.amount - merchant_amount - marketplace_amount;

  insert into public.ledger_entries (transaction_id, tenant_id, entry_type, account, amount, asset, description) values
    (transaction_row.id, transaction_row.tenant_id, 'debit', '@payment:' || transaction_row.id || ':clearing', transaction_row.amount, transaction_row.currency, 'payment clearing'),
    (transaction_row.id, transaction_row.tenant_id, 'credit', '@merchant:' || transaction_row.tenant_id || ':available', merchant_amount, transaction_row.currency, 'merchant share'),
    (transaction_row.id, transaction_row.tenant_id, 'credit', '@marketplace:' || transaction_row.tenant_id || ':fee', marketplace_amount, transaction_row.currency, 'marketplace fee'),
    (transaction_row.id, transaction_row.tenant_id, 'credit', '@mediarpay:revenue', mediarpay_amount, transaction_row.currency, 'mediarpay fee');

  update public.transactions set status = 'succeeded', updated_at = now() where id = transaction_row.id;

  return jsonb_build_object(
    'transaction_id', transaction_row.id,
    'merchant', merchant_amount,
    'marketplace', marketplace_amount,
    'mediarpay', mediarpay_amount
  );
end;
$$;

create or replace function public.request_payout(p_amount numeric, p_currency text, p_destination text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  tenant_id uuid;
  wallet_row public.wallets%rowtype;
  payout_id uuid;
  payout_provider text;
begin
  tenant_id := public.current_tenant_id();
  if tenant_id is null then
    raise exception 'Tenant not found';
  end if;
  if p_amount <= 0 then
    raise exception 'Amount must be greater than zero';
  end if;

  select * into wallet_row from public.wallets where tenant_id = tenant_id for update;
  if not found then
    raise exception 'Wallet not found';
  end if;
  if wallet_row.available_balance < p_amount then
    raise exception 'Insufficient available balance';
  end if;

  payout_provider := case when p_currency = 'BRL' then 'pix' else 'ach' end;
  insert into public.payout_queue (tenant_id, transaction_id, destination, amount, currency, provider, status)
  values (tenant_id, null, p_destination, p_amount, p_currency, payout_provider, 'pending')
  returning id into payout_id;

  insert into public.ledger_entries (payout_id, tenant_id, entry_type, account, amount, asset, description) values
    (payout_id, tenant_id, 'debit', '@merchant:' || tenant_id || ':available', p_amount, p_currency, 'payout available debit'),
    (payout_id, tenant_id, 'credit', '@merchant:' || tenant_id || ':pending', p_amount, p_currency, 'payout pending credit');

  return payout_id;
end;
$$;

create or replace function public.settle_payout(p_payout_id uuid, p_reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  payout_row public.payout_queue%rowtype;
begin
  select * into payout_row from public.payout_queue where id = p_payout_id for update;
  if not found then
    raise exception 'Payout not found';
  end if;
  if payout_row.status <> 'processing' then
    raise exception 'Payout is not processing';
  end if;

  insert into public.ledger_entries (payout_id, tenant_id, entry_type, account, amount, asset, description) values
    (payout_row.id, payout_row.tenant_id, 'debit', '@merchant:' || payout_row.tenant_id || ':pending', payout_row.amount, payout_row.currency, 'payout pending debit'),
    (payout_row.id, payout_row.tenant_id, 'credit', '@payout:' || payout_row.id || ':settled', payout_row.amount, payout_row.currency, 'payout settled credit');

  update public.payout_queue
  set status = 'paid', reference = p_reference, processed_at = now(), updated_at = now()
  where id = payout_row.id;
end;
$$;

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

drop trigger if exists wallets_set_updated_at on public.wallets;
create trigger wallets_set_updated_at
before update on public.wallets
for each row execute function public.set_updated_at();

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

drop trigger if exists create_wallet_for_tenant on public.tenants;
create trigger create_wallet_for_tenant
after insert on public.tenants
for each row execute function public.create_wallet_for_tenant();

drop trigger if exists apply_ledger_entry_to_wallet on public.ledger_entries;
create trigger apply_ledger_entry_to_wallet
after insert on public.ledger_entries
for each row execute function public.apply_ledger_entry_to_wallet();

alter table public.tenants enable row level security;
alter table public.tenant_gateways enable row level security;
alter table public.transactions enable row level security;
alter table public.payout_queue enable row level security;
alter table public.wallets enable row level security;
alter table public.ledger_entries enable row level security;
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

drop policy if exists payout_queue_select_own on public.payout_queue;
create policy payout_queue_select_own on public.payout_queue
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists payout_queue_insert_own on public.payout_queue;
create policy payout_queue_insert_own on public.payout_queue
for insert to authenticated
with check (tenant_id = public.current_tenant_id());

drop policy if exists wallets_select_own on public.wallets;
create policy wallets_select_own on public.wallets
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists ledger_entries_select_own on public.ledger_entries;
create policy ledger_entries_select_own on public.ledger_entries
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists dead_letter_queue_select_own on public.dead_letter_queue;
create policy dead_letter_queue_select_own on public.dead_letter_queue
for select to authenticated
using (tenant_id = public.current_tenant_id());

revoke all on function public.current_tenant_id() from public;
grant execute on function public.current_tenant_id() to authenticated, service_role;
revoke all on function public.create_tenant_gateway_secret(text, text) from public;
grant execute on function public.create_tenant_gateway_secret(text, text) to authenticated;
revoke all on function public.get_tenant_gateway_secret(uuid) from public;
grant execute on function public.get_tenant_gateway_secret(uuid) to service_role;
revoke all on function public.split_payment(uuid) from public;
grant execute on function public.split_payment(uuid) to service_role;
revoke all on function public.request_payout(numeric, text, text) from public;
grant execute on function public.request_payout(numeric, text, text) to authenticated;
revoke all on function public.settle_payout(uuid, text) from public;
grant execute on function public.settle_payout(uuid, text) to service_role;

grant select, update on public.tenants to authenticated;
grant select, insert, update on public.tenant_gateways to authenticated;
grant select, insert on public.transactions to authenticated;
grant select, insert on public.payout_queue to authenticated;
grant select on public.wallets to authenticated;
grant select on public.ledger_entries to authenticated;
grant select on public.dead_letter_queue to authenticated;

alter table public.tenants add column if not exists crypto_enabled boolean not null default false;
alter table public.tenants add column if not exists crypto_api_key_hash text;
alter table public.tenants add column if not exists crypto_api_key_prefix text;
alter table public.tenants add column if not exists crypto_webhook_secret text;
alter table public.tenants add column if not exists crypto_webhook_url text;
alter table public.ledger_entries alter column amount type numeric(36,18);

create table if not exists public.crypto_wallets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  asset text not null,
  network text not null,
  address text not null,
  label text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, asset, network, address)
);

create table if not exists public.crypto_charges (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  crypto_wallet_id uuid not null references public.crypto_wallets(id) on delete cascade,
  amount numeric(18,2) not null check (amount > 0),
  currency char(3) not null default 'BRL',
  asset text not null,
  network text not null,
  crypto_amount numeric(36,18) not null check (crypto_amount > 0),
  quote_rate numeric(36,18) not null check (quote_rate > 0),
  quote_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'expired', 'failed')),
  payment_tx_id text,
  confirmed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists crypto_wallets_tenant_idx on public.crypto_wallets (tenant_id);
create index if not exists crypto_charges_tenant_idx on public.crypto_charges (tenant_id);
create index if not exists crypto_charges_status_idx on public.crypto_charges (status);

drop trigger if exists crypto_wallets_set_updated_at on public.crypto_wallets;
create trigger crypto_wallets_set_updated_at
before update on public.crypto_wallets
for each row execute function public.set_updated_at();

drop trigger if exists crypto_charges_set_updated_at on public.crypto_charges;
create trigger crypto_charges_set_updated_at
before update on public.crypto_charges
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.tenants (owner_id, brand_name, crypto_enabled)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'brand_name', ''), 'Minha Marca'),
    coalesce(nullif(new.raw_user_meta_data ->> 'crypto_enabled', '')::boolean, false)
  );
  return new;
end;
$$;

create or replace function public.rotate_crypto_api_key()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  tenant_id uuid;
  api_key text;
  webhook_secret text;
  key_hash text;
  key_prefix text;
begin
  tenant_id := public.current_tenant_id();
  if tenant_id is null then
    raise exception 'Tenant not found';
  end if;

  api_key := 'med_' || encode(gen_random_bytes(32), 'hex');
  webhook_secret := encode(gen_random_bytes(32), 'hex');
  key_hash := encode(digest(api_key, 'sha256'), 'hex');
  key_prefix := left(api_key, 12);

  update public.tenants
  set crypto_api_key_hash = key_hash,
      crypto_api_key_prefix = key_prefix,
      crypto_webhook_secret = webhook_secret,
      crypto_enabled = true,
      updated_at = now()
  where id = tenant_id;

  return jsonb_build_object(
    'api_key', api_key,
    'webhook_secret', webhook_secret,
    'prefix', key_prefix
  );
end;
$$;

create or replace function public.get_crypto_charge(p_charge_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', c.id,
    'asset', c.asset,
    'network', c.network,
    'wallet_address', w.address,
    'crypto_amount', c.crypto_amount,
    'quote_rate', c.quote_rate,
    'quote_at', c.quote_at,
    'expires_at', c.expires_at,
    'status', c.status,
    'payment_tx_id', c.payment_tx_id,
    'created_at', c.created_at
  )
  from public.crypto_charges c
  join public.crypto_wallets w on w.id = c.crypto_wallet_id
  where c.id = p_charge_id;
$$;

alter table public.crypto_wallets enable row level security;
alter table public.crypto_charges enable row level security;

drop policy if exists crypto_wallets_select_own on public.crypto_wallets;
create policy crypto_wallets_select_own on public.crypto_wallets
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists crypto_wallets_insert_own on public.crypto_wallets;
create policy crypto_wallets_insert_own on public.crypto_wallets
for insert to authenticated
with check (tenant_id = public.current_tenant_id());

drop policy if exists crypto_wallets_update_own on public.crypto_wallets;
create policy crypto_wallets_update_own on public.crypto_wallets
for update to authenticated
using (tenant_id = public.current_tenant_id())
with check (tenant_id = public.current_tenant_id());

drop policy if exists crypto_charges_select_own on public.crypto_charges;
create policy crypto_charges_select_own on public.crypto_charges
for select to authenticated
using (tenant_id = public.current_tenant_id());

drop policy if exists crypto_charges_insert_own on public.crypto_charges;
create policy crypto_charges_insert_own on public.crypto_charges
for insert to authenticated
with check (tenant_id = public.current_tenant_id());

drop policy if exists crypto_charges_update_own on public.crypto_charges;
create policy crypto_charges_update_own on public.crypto_charges
for update to authenticated
using (tenant_id = public.current_tenant_id())
with check (tenant_id = public.current_tenant_id());

revoke all on function public.rotate_crypto_api_key() from public;
grant execute on function public.rotate_crypto_api_key() to authenticated;
revoke all on function public.get_crypto_charge(uuid) from public;
grant execute on function public.get_crypto_charge(uuid) to anon, authenticated;

grant select, insert, update on public.crypto_wallets to authenticated;
grant select, insert, update on public.crypto_charges to authenticated;

alter table public.tenants add column if not exists crypto_mode text not null default 'direct' check (crypto_mode in ('direct', 'dedicated'));
alter table public.crypto_charges add column if not exists provider text not null default 'native';
alter table public.crypto_charges add column if not exists external_charge_id text;
alter table public.crypto_charges alter column crypto_wallet_id drop not null;
create unique index if not exists crypto_charges_external_idx on public.crypto_charges (provider, external_charge_id) where external_charge_id is not null;

create table if not exists public.secured_user_investment_coin_holds (
  transaction_hash text primary key check (transaction_hash ~ '^0x[0-9a-fA-F]{64}$'),
  wallet_address text not null references public.secured_users (wallet_address) on delete cascade,
  hold_until timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists secured_user_investment_coin_holds_wallet_until_idx
  on public.secured_user_investment_coin_holds (wallet_address, hold_until desc);

alter table public.secured_user_investment_coin_holds enable row level security;
revoke all on table public.secured_user_investment_coin_holds from anon, authenticated;
grant all on table public.secured_user_investment_coin_holds to service_role;

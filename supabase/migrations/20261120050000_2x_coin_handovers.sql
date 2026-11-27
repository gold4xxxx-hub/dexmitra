create table if not exists public.secured_user_coin_handovers (
  wallet_address text primary key references public.secured_users (wallet_address) on delete cascade,
  authorized_by text not null,
  authorized_at timestamptz not null default now(),
  gold_quantity integer,
  gold_weight_grams numeric(18, 3),
  silver_quantity integer,
  silver_weight_grams numeric(18, 3),
  recipient_name text,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  constraint secured_user_coin_handovers_gold_check check (
    (gold_quantity is null and gold_weight_grams is null)
    or (
      gold_quantity is not null
      and gold_quantity > 0
      and gold_weight_grams is not null
      and gold_weight_grams > 0
    )
  ),
  constraint secured_user_coin_handovers_silver_check check (
    (silver_quantity is null and silver_weight_grams is null)
    or (
      silver_quantity is not null
      and silver_quantity > 0
      and silver_weight_grams is not null
      and silver_weight_grams > 0
    )
  ),
  constraint secured_user_coin_handovers_coins_check check (
    gold_quantity is not null or silver_quantity is not null
  ),
  constraint secured_user_coin_handovers_receipt_check check (
    (recipient_name is null and received_at is null)
    or (
      recipient_name is not null
      and length(trim(recipient_name)) between 2 and 100
      and received_at is not null
    )
  )
);

alter table public.secured_user_coin_handovers enable row level security;
revoke all on table public.secured_user_coin_handovers from anon, authenticated;
grant all on table public.secured_user_coin_handovers to service_role;

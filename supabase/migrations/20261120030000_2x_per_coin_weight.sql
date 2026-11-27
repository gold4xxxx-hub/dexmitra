alter table public.secured_users
  add column if not exists gold_weight_per_coin_grams numeric(18, 3),
  add column if not exists silver_weight_per_coin_grams numeric(18, 3);

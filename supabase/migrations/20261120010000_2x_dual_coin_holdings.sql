alter table public.secured_users
  add column if not exists gold_quantity integer,
  add column if not exists gold_weight_grams numeric(18, 3),
  add column if not exists gold_price numeric(20, 6),
  add column if not exists silver_quantity integer,
  add column if not exists silver_weight_grams numeric(18, 3),
  add column if not exists silver_price numeric(20, 6);

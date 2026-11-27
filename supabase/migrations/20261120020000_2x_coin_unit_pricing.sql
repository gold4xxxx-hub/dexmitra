alter table public.secured_users
  add column if not exists gold_unit_price numeric(20, 6),
  add column if not exists gold_total_price numeric(20, 6),
  add column if not exists silver_unit_price numeric(20, 6),
  add column if not exists silver_total_price numeric(20, 6);

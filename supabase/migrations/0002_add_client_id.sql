
alter table public.transactions
  add column if not exists client_id uuid;

create unique index if not exists transactions_user_id_client_id_key
  on public.transactions (user_id, client_id);

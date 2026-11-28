
alter table public.transactions
  add column if not exists type text not null default 'expense'
    check (type in ('expense', 'income'));

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'transactions_amount_nonnegative'
  ) then
    alter table public.transactions
      add constraint transactions_amount_nonnegative check (amount >= 0);
  end if;
end $$;

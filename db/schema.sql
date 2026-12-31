-- Khadamati P0 schema (Postgres / Neon)
-- Safe to run more than once.

create extension if not exists pgcrypto;

create table if not exists orders (
  id              uuid primary key default gen_random_uuid(),
  public_id       text unique not null,
  pi_uid          text not null,
  pi_username     text not null,
  service_name    text not null check (service_name in (
                    'سباكة','كهرباء','تكييف','أجهزة كهربائية',
                    'نجارة','بناء وترميم','دهان','ألمنيوم وزجاج','حدادة',
                    'كاميرات مراقبة','إنترفون','شبكات وإنترنت',
                    'تنظيف','نقل وتركيب أثاث')),
  area            text not null,
  customer_name   text not null,
  phone           text not null,
  details         text not null default '',
  status          text not null default 'WAITING_QUOTE'
                  check (status in ('WAITING_QUOTE','WAITING_PI_PAYMENT',
                                    'HALF_PI_PAID_PENDING_CASH','DEPOSIT_PAID','WAITING_BALANCE_PI_PAYMENT','COMPLETED',
                                    'CANCELLED','EXPIRED')),
  total_pi        numeric(18,7),
  half_pi         numeric(18,7),
  cash_amount_dzd numeric(12,2) not null default 0,
  quote_notes     text not null default '',
  payment_id      text unique,
  txid            text unique,
  balance_payment_id text unique,
  balance_txid    text unique,
  balance_paid_at timestamptz,
  rating          smallint check (rating between 1 and 5),
  idempotency_key text unique not null,
  version         int not null default 1,
  created_at      timestamptz not null default now(),
  quoted_at       timestamptz,
  paid_at         timestamptz,
  completed_at    timestamptz,
  updated_at      timestamptz not null default now()
);

-- Keep the service catalog current on databases created with an older schema.
alter table orders drop constraint if exists orders_service_name_check;
alter table orders add constraint orders_service_name_check check (service_name in (
  'سباكة','كهرباء','تكييف','أجهزة كهربائية',
  'نجارة','بناء وترميم','دهان','ألمنيوم وزجاج','حدادة',
  'كاميرات مراقبة','إنترفون','شبكات وإنترنت',
  'تنظيف','نقل وتركيب أثاث'));

-- Pi-only two-stage payments on existing databases (deposit + balance, both in Pi).
alter table orders add column if not exists balance_payment_id text unique;
alter table orders add column if not exists balance_txid text unique;
alter table orders add column if not exists balance_paid_at timestamptz;
alter table orders alter column cash_amount_dzd set default 0;
update orders set cash_amount_dzd = 0 where cash_amount_dzd is null;
alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check check (status in ('WAITING_QUOTE','WAITING_PI_PAYMENT','HALF_PI_PAID_PENDING_CASH','DEPOSIT_PAID','WAITING_BALANCE_PI_PAYMENT','COMPLETED','CANCELLED','EXPIRED'));

create index if not exists orders_pi_uid_idx on orders (pi_uid, created_at desc);
create index if not exists orders_status_idx on orders (status, created_at desc);

create table if not exists admin_sessions (
  token_hash text primary key,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists rate_limits (
  key          text primary key,
  window_start timestamptz not null default now(),
  count        int not null default 0
);

create table if not exists audit_log (
  id         bigserial primary key,
  order_id   text,
  actor      text not null,
  action     text not null,
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_order_idx on audit_log (order_id, created_at desc);

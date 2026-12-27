-- Account system: users, sessions, TOTP 2FA, passkeys.
-- All objects use the penta_ prefix in the shared eallion database.

create table if not exists public.penta_users (
  id uuid primary key,
  username text not null unique,
  password_hash text not null,
  role text not null default 'admin',
  totp_secret text,
  totp_enabled boolean not null default false,
  totp_last_counter bigint,
  totp_confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists public.penta_recovery_codes (
  id uuid primary key,
  user_id uuid not null references public.penta_users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.penta_passkeys (
  id uuid primary key,
  user_id uuid not null references public.penta_users(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null default 0,
  transports json,
  name text not null default 'Passkey',
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table if not exists public.penta_sessions (
  id uuid primary key,
  user_id uuid not null references public.penta_users(id) on delete cascade,
  token_hash text not null unique,
  auth_method text not null default 'password',
  user_agent text,
  ip text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists public.penta_login_challenges (
  id uuid primary key,
  user_id uuid not null references public.penta_users(id) on delete cascade,
  token_hash text not null unique,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.penta_webauthn_challenges (
  id uuid primary key,
  user_id uuid references public.penta_users(id) on delete cascade,
  challenge text not null,
  type text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists penta_recovery_codes_user_id_idx on public.penta_recovery_codes (user_id);
create index if not exists penta_passkeys_user_id_idx on public.penta_passkeys (user_id);
create index if not exists penta_sessions_user_id_idx on public.penta_sessions (user_id);
create index if not exists penta_sessions_expires_at_idx on public.penta_sessions (expires_at);
create index if not exists penta_login_challenges_user_id_idx on public.penta_login_challenges (user_id);
create index if not exists penta_webauthn_challenges_user_id_idx on public.penta_webauthn_challenges (user_id);

alter table public.penta_users enable row level security;
alter table public.penta_recovery_codes enable row level security;
alter table public.penta_passkeys enable row level security;
alter table public.penta_sessions enable row level security;
alter table public.penta_login_challenges enable row level security;
alter table public.penta_webauthn_challenges enable row level security;

grant select, insert, update, delete on table public.penta_users to service_role;
grant select, insert, update, delete on table public.penta_recovery_codes to service_role;
grant select, insert, update, delete on table public.penta_passkeys to service_role;
grant select, insert, update, delete on table public.penta_sessions to service_role;
grant select, insert, update, delete on table public.penta_login_challenges to service_role;
grant select, insert, update, delete on table public.penta_webauthn_challenges to service_role;

-- Existing single-admin credentials are seeded from penta_settings.admin by the
-- one-time account migration script; fresh installs use POST /api/auth/setup.

-- Tokens issued before a password change are rejected (see requireAdmin).
alter table admin_users add column if not exists password_changed_at timestamptz;
create index if not exists admin_users_cafe_idx on admin_users (cafe_id);

-- Multi-tenant schema: every business table carries cafe_id, and composite foreign keys
-- (cafe_id, id) make it impossible for a row of one cafe to point at another cafe's row.
create table if not exists cafes (
  id serial primary key,
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  name text not null,
  gstin text,
  gst_rate_bp int not null default 500 check (gst_rate_bp in (0, 500, 1200, 1800)),
  invoice_prefix text not null check (invoice_prefix ~ '^[A-Z0-9]{2,3}$'),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists cafe_branding (
  cafe_id int primary key references cafes(id) on delete cascade,
  tagline text not null default '',
  welcome_message text not null default '',
  logo_url text,
  primary_color text not null default '#1F3D36' check (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color text not null default '#B84F1C' check (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  layout text not null default 'list' check (layout in ('list', 'grid', 'compact'))
);
create table if not exists admin_users (
  id serial primary key,
  cafe_id int not null references cafes(id) on delete cascade,
  email text not null unique,
  password_hash text not null,
  role text not null default 'owner' check (role in ('owner', 'staff')),
  created_at timestamptz not null default now()
);
create table if not exists dining_tables (
  id serial primary key,
  cafe_id int not null references cafes(id) on delete cascade,
  label text not null,
  qr_token text not null unique,
  active boolean not null default true,
  unique (cafe_id, label),
  unique (cafe_id, id)
);
create table if not exists categories (
  id serial primary key,
  cafe_id int not null references cafes(id) on delete cascade,
  name text not null,
  sort int not null default 0,
  unique (cafe_id, name),
  unique (cafe_id, id)
);
create table if not exists menu_items (
  id serial primary key,
  cafe_id int not null references cafes(id) on delete cascade,
  category_id int not null,
  name text not null,
  description text not null default '',
  price_paise int not null check (price_paise > 0),
  is_veg boolean not null default true,
  available boolean not null default true,
  sort int not null default 0,
  unique (cafe_id, id),
  foreign key (cafe_id, category_id) references categories (cafe_id, id) on delete cascade
);
create table if not exists orders (
  id serial primary key,
  cafe_id int not null references cafes(id),
  table_id int not null,
  public_id text not null unique,
  status text not null default 'new' check (status in ('new', 'preparing', 'ready', 'served', 'cancelled')),
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'failed')),
  note text not null default '',
  subtotal_paise int not null,
  cgst_paise int not null,
  sgst_paise int not null,
  total_paise int not null,
  gst_rate_bp int not null,
  invoice_no text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (cafe_id, id),
  unique (cafe_id, invoice_no),
  foreign key (cafe_id, table_id) references dining_tables (cafe_id, id)
);
create table if not exists order_items (
  id serial primary key,
  order_id int not null,
  cafe_id int not null,
  menu_item_id int not null,
  name text not null,
  price_paise int not null,
  qty int not null check (qty between 1 and 20),
  foreign key (cafe_id, order_id) references orders (cafe_id, id) on delete cascade,
  foreign key (cafe_id, menu_item_id) references menu_items (cafe_id, id)
);
create table if not exists invoice_counters (
  cafe_id int not null references cafes(id) on delete cascade,
  fy text not null,
  last int not null default 0,
  primary key (cafe_id, fy)
);
create index if not exists orders_cafe_status_idx on orders (cafe_id, payment_status, status, created_at);
create index if not exists orders_table_idx on orders (table_id, created_at);
create index if not exists order_items_order_idx on order_items (order_id);
create index if not exists menu_items_cafe_idx on menu_items (cafe_id, category_id, sort);

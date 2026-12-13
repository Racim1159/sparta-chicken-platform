-- Sparta Chicken — schéma initial D1 (SQLite)
-- Conventions :
--   * identifiants TEXT (UUID générés par le Worker) ;
--   * dates = INTEGER, millisecondes epoch UTC ; dates locales de service = TEXT 'YYYY-MM-DD' / 'HH:MM' (America/Montreal) ;
--   * montants = INTEGER en cents CAD ; coûts unitaires d'ingrédients = INTEGER en micro-dollars ;
--   * suppression logique (deleted_at / status) pour les données métier : aucune donnée n'est supprimée par une migration.

PRAGMA foreign_keys = ON;

-- ============================================================ Identité, rôles, permissions
CREATE TABLE roles (
  id          TEXT PRIMARY KEY,               -- owner, admin, manager, staff, kitchen, delivery_manager, driver
  name_fr     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  rank        INTEGER NOT NULL                -- plus élevé = plus de pouvoir (un rôle ne peut gérer qu'un rang inférieur)
);

CREATE TABLE permissions (
  id          TEXT PRIMARY KEY,               -- ex. orders.read
  description TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_id       TEXT NOT NULL REFERENCES roles(id),
  permission_id TEXT NOT NULL REFERENCES permissions(id),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
  id                    TEXT PRIMARY KEY,
  email                 TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash         TEXT,
  first_name            TEXT NOT NULL DEFAULT '',
  last_name             TEXT NOT NULL DEFAULT '',
  phone                 TEXT,
  locale                TEXT NOT NULL DEFAULT 'fr' CHECK (locale IN ('fr','en','ar')),
  kind                  TEXT NOT NULL CHECK (kind IN ('customer','staff')),
  status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','deleted')),
  email_verified_at     INTEGER,
  deletion_requested_at INTEGER,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,             -- SHA-256 du jeton (le jeton brut n'est jamais stocké)
  user_id       TEXT NOT NULL REFERENCES users(id),
  csrf_token    TEXT NOT NULL,
  ip            TEXT,
  user_agent    TEXT,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  revoked_at    INTEGER
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX idx_password_resets_user ON password_resets(user_id);

CREATE TABLE rate_limits (
  key           TEXT NOT NULL,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);

CREATE TABLE idempotency_keys (
  key         TEXT PRIMARY KEY,               -- portée + clé fournie par le client
  response    TEXT NOT NULL,
  status      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE customers (
  user_id                 TEXT PRIMARY KEY REFERENCES users(id),
  birthday                TEXT,               -- 'MM-DD' (l'année n'est pas nécessaire)
  marketing_email_consent INTEGER NOT NULL DEFAULT 0,
  marketing_sms_consent   INTEGER NOT NULL DEFAULT 0,
  consent_updated_at      INTEGER,
  preferences             TEXT NOT NULL DEFAULT '{}',
  notes                   TEXT
);

CREATE TABLE customer_addresses (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id),
  label          TEXT,
  street_number  TEXT NOT NULL,
  street         TEXT NOT NULL,
  apartment      TEXT,
  city           TEXT NOT NULL,
  postal_code    TEXT NOT NULL,
  instructions   TEXT,
  lat            REAL,
  lng            REAL,
  is_default     INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  deleted_at     INTEGER
);
CREATE INDEX idx_customer_addresses_user ON customer_addresses(user_id);

CREATE TABLE staff (
  user_id         TEXT PRIMARY KEY REFERENCES users(id),
  role_id         TEXT NOT NULL REFERENCES roles(id),
  display_name    TEXT NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1,
  gps_consent_at  INTEGER,                    -- consentement explicite du livreur au partage de position
  hired_at        TEXT,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_staff_role ON staff(role_id);

-- ============================================================ Paramètres et horaires
CREATE TABLE store_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,                  -- JSON
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT REFERENCES users(id)
);

CREATE TABLE opening_hours (
  id        TEXT PRIMARY KEY,
  service   TEXT NOT NULL CHECK (service IN ('restaurant','pickup','delivery')),
  weekday   INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),   -- 0 = dimanche
  opens     TEXT NOT NULL,                    -- 'HH:MM' heure locale
  closes    TEXT NOT NULL                     -- 'HH:MM' ; si closes <= opens, la plage se termine le lendemain
);
CREATE INDEX idx_opening_hours ON opening_hours(service, weekday);

CREATE TABLE schedule_exceptions (
  id          TEXT PRIMARY KEY,
  local_date  TEXT NOT NULL,                  -- 'YYYY-MM-DD'
  service     TEXT NOT NULL CHECK (service IN ('all','restaurant','pickup','delivery')),
  closed      INTEGER NOT NULL DEFAULT 1,
  opens       TEXT,
  closes      TEXT,
  reason      TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_schedule_exceptions_date ON schedule_exceptions(local_date);

-- ============================================================ Menu
CREATE TABLE categories (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  name_fr         TEXT NOT NULL,
  name_en         TEXT NOT NULL DEFAULT '',
  name_ar         TEXT NOT NULL DEFAULT '',
  description_fr  TEXT NOT NULL DEFAULT '',
  description_en  TEXT NOT NULL DEFAULT '',
  description_ar  TEXT NOT NULL DEFAULT '',
  image_key       TEXT,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);

CREATE TABLE products (
  id                TEXT PRIMARY KEY,
  category_id       TEXT NOT NULL REFERENCES categories(id),
  slug              TEXT NOT NULL UNIQUE,
  name_fr           TEXT NOT NULL,
  name_en           TEXT NOT NULL DEFAULT '',
  name_ar           TEXT NOT NULL DEFAULT '',
  description_fr    TEXT NOT NULL DEFAULT '',
  description_en    TEXT NOT NULL DEFAULT '',
  description_ar    TEXT NOT NULL DEFAULT '',
  image_key         TEXT,
  price_cents       INTEGER NOT NULL CHECK (price_cents >= 0),
  cost_cents        INTEGER CHECK (cost_cents IS NULL OR cost_cents >= 0),
  available         INTEGER NOT NULL DEFAULT 1,
  available_from    INTEGER,                  -- disponibilité programmée (epoch ms)
  available_until   INTEGER,
  prep_minutes      INTEGER NOT NULL DEFAULT 10 CHECK (prep_minutes >= 0),
  stock_status      TEXT NOT NULL DEFAULT 'in_stock' CHECK (stock_status IN ('in_stock','sold_out')),
  max_quantity      INTEGER NOT NULL DEFAULT 20 CHECK (max_quantity > 0),
  is_halal          INTEGER NOT NULL DEFAULT 1,
  taxable           INTEGER NOT NULL DEFAULT 1,
  is_signature      INTEGER NOT NULL DEFAULT 0,   -- « Les incontournables Sparta »
  is_new            INTEGER NOT NULL DEFAULT 0,
  is_family         INTEGER NOT NULL DEFAULT 0,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  deleted_at        INTEGER
);
CREATE INDEX idx_products_category ON products(category_id, sort_order);

CREATE TABLE product_options (
  id          TEXT PRIMARY KEY,
  product_id  TEXT NOT NULL REFERENCES products(id),
  kind        TEXT NOT NULL CHECK (kind IN ('size','portion','bread','sauce','spice','cheese','topping','extra','side','drink','other')),
  name_fr     TEXT NOT NULL,
  name_en     TEXT NOT NULL DEFAULT '',
  name_ar     TEXT NOT NULL DEFAULT '',
  min_select  INTEGER NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select  INTEGER NOT NULL DEFAULT 1 CHECK (max_select >= 1),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  deleted_at  INTEGER,
  CHECK (max_select >= min_select)
);
CREATE INDEX idx_product_options_product ON product_options(product_id, sort_order);

CREATE TABLE product_option_values (
  id                 TEXT PRIMARY KEY,
  option_id          TEXT NOT NULL REFERENCES product_options(id),
  name_fr            TEXT NOT NULL,
  name_en            TEXT NOT NULL DEFAULT '',
  name_ar            TEXT NOT NULL DEFAULT '',
  price_delta_cents  INTEGER NOT NULL DEFAULT 0,
  cost_delta_cents   INTEGER,
  is_default         INTEGER NOT NULL DEFAULT 0,
  available          INTEGER NOT NULL DEFAULT 1,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  deleted_at         INTEGER
);
CREATE INDEX idx_option_values_option ON product_option_values(option_id, sort_order);

-- Valeurs nutritionnelles : soit d'un produit (portion de base), soit d'une valeur d'option (delta ajouté).
CREATE TABLE nutrition_facts (
  id               TEXT PRIMARY KEY,
  product_id       TEXT UNIQUE REFERENCES products(id),
  option_value_id  TEXT UNIQUE REFERENCES product_option_values(id),
  calories         REAL,
  protein_g        REAL,
  carbs_g          REAL,
  fat_g            REAL,
  fiber_g          REAL,
  sodium_mg        REAL,
  is_estimate      INTEGER NOT NULL DEFAULT 1,
  source           TEXT,                      -- recette validée, fournisseur, estimation…
  validated_at     INTEGER,
  updated_at       INTEGER NOT NULL,
  CHECK ((product_id IS NULL) <> (option_value_id IS NULL))
);

CREATE TABLE allergens (
  id       TEXT PRIMARY KEY,
  name_fr  TEXT NOT NULL,
  name_en  TEXT NOT NULL,
  name_ar  TEXT NOT NULL
);

CREATE TABLE product_allergens (
  product_id   TEXT NOT NULL REFERENCES products(id),
  allergen_id  TEXT NOT NULL REFERENCES allergens(id),
  level        TEXT NOT NULL DEFAULT 'contains' CHECK (level IN ('contains','may_contain')),
  PRIMARY KEY (product_id, allergen_id)
);

CREATE TABLE option_value_allergens (
  option_value_id  TEXT NOT NULL REFERENCES product_option_values(id),
  allergen_id      TEXT NOT NULL REFERENCES allergens(id),
  level            TEXT NOT NULL DEFAULT 'contains' CHECK (level IN ('contains','may_contain')),
  PRIMARY KEY (option_value_id, allergen_id)
);

-- ============================================================ Stocks
CREATE TABLE suppliers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  contact     TEXT,
  phone       TEXT,
  email       TEXT,
  notes       TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE ingredients (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  unit              TEXT NOT NULL CHECK (unit IN ('g','kg','ml','l','unit')),
  unit_cost_micros  INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_micros >= 0),
  supplier_id       TEXT REFERENCES suppliers(id),
  min_threshold     REAL NOT NULL DEFAULT 0,
  track_stock       INTEGER NOT NULL DEFAULT 1,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE inventory (
  ingredient_id  TEXT PRIMARY KEY REFERENCES ingredients(id),
  quantity       REAL NOT NULL DEFAULT 0 CHECK (quantity >= 0),   -- empêche toute vente impossible
  last_received_at INTEGER,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE recipes (
  id               TEXT PRIMARY KEY,
  product_id       TEXT REFERENCES products(id),
  option_value_id  TEXT REFERENCES product_option_values(id),
  ingredient_id    TEXT NOT NULL REFERENCES ingredients(id),
  quantity         REAL NOT NULL CHECK (quantity > 0),
  CHECK ((product_id IS NULL) <> (option_value_id IS NULL))
);
CREATE INDEX idx_recipes_product ON recipes(product_id);
CREATE INDEX idx_recipes_option ON recipes(option_value_id);

CREATE TABLE inventory_movements (
  id                TEXT PRIMARY KEY,
  ingredient_id     TEXT NOT NULL REFERENCES ingredients(id),
  kind              TEXT NOT NULL CHECK (kind IN ('in','out','loss','count','adjustment','order','order_reversal')),
  quantity_delta    REAL NOT NULL,
  unit_cost_micros  INTEGER,
  order_id          TEXT,
  reason            TEXT,
  actor_user_id     TEXT REFERENCES users(id),
  created_at        INTEGER NOT NULL
);
CREATE INDEX idx_inventory_movements_ingredient ON inventory_movements(ingredient_id, created_at);
CREATE UNIQUE INDEX idx_inventory_movements_order_once
  ON inventory_movements(order_id, ingredient_id, kind) WHERE order_id IS NOT NULL;

-- ============================================================ Livraison
CREATE TABLE delivery_zones (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  center_lat       REAL NOT NULL,
  center_lng       REAL NOT NULL,
  radius_m         INTEGER NOT NULL CHECK (radius_m > 0),
  fee_cents        INTEGER NOT NULL CHECK (fee_cents >= 0),
  min_order_cents  INTEGER NOT NULL DEFAULT 0,
  free_over_cents  INTEGER,
  active           INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

-- Capacité réservée par créneau (date/heure locales Montréal).
CREATE TABLE delivery_slots (
  id           TEXT PRIMARY KEY,
  local_date   TEXT NOT NULL,
  local_time   TEXT NOT NULL,
  fulfillment  TEXT NOT NULL CHECK (fulfillment IN ('delivery','pickup')),
  starts_at    INTEGER NOT NULL,              -- instant UTC du début de créneau
  capacity     INTEGER NOT NULL CHECK (capacity >= 0),
  reserved     INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  UNIQUE (local_date, local_time, fulfillment),
  CHECK (reserved <= capacity)
);

-- ============================================================ Paniers et commandes
CREATE TABLE carts (
  id               TEXT PRIMARY KEY,
  user_id          TEXT UNIQUE REFERENCES users(id),
  guest_token_hash TEXT UNIQUE,
  items            TEXT NOT NULL DEFAULT '[]', -- JSON : [{productId, quantity, optionValueIds, instructions}]
  coupon_code      TEXT,
  updated_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL
);

CREATE TABLE favorites (
  user_id     TEXT NOT NULL REFERENCES users(id),
  product_id  TEXT NOT NULL REFERENCES products(id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE coupons (
  id                    TEXT PRIMARY KEY,
  code                  TEXT NOT NULL COLLATE NOCASE UNIQUE,
  description           TEXT,
  kind                  TEXT NOT NULL CHECK (kind IN ('percent','fixed','free_delivery')),
  value                 INTEGER NOT NULL DEFAULT 0, -- percent: points de base (1000 = 10 %) ; fixed: cents
  starts_at             INTEGER,
  ends_at               INTEGER,
  max_redemptions       INTEGER,
  per_customer_limit    INTEGER,
  min_subtotal_cents    INTEGER NOT NULL DEFAULT 0,
  user_id               TEXT REFERENCES users(id),   -- coupon personnel
  source                TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','loyalty','birthday','welcome','campaign','gift')),
  campaign_id           TEXT,
  active                INTEGER NOT NULL DEFAULT 1,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);

CREATE TABLE coupon_products (
  coupon_id   TEXT NOT NULL REFERENCES coupons(id),
  product_id  TEXT NOT NULL REFERENCES products(id),
  PRIMARY KEY (coupon_id, product_id)
);

CREATE TABLE orders (
  id                   TEXT PRIMARY KEY,
  number               INTEGER NOT NULL UNIQUE,
  user_id              TEXT REFERENCES users(id),
  customer_name        TEXT NOT NULL,
  customer_email       TEXT NOT NULL,
  customer_phone       TEXT NOT NULL,
  locale               TEXT NOT NULL DEFAULT 'fr',
  fulfillment          TEXT NOT NULL CHECK (fulfillment IN ('delivery','pickup')),
  timing               TEXT NOT NULL CHECK (timing IN ('asap','scheduled')),
  status               TEXT NOT NULL CHECK (status IN ('received','payment_confirmed','accepted','preparing','ready','driver_assigned','picked_up','en_route','delivered','completed','cancelled','rejected')),
  payment_method       TEXT NOT NULL CHECK (payment_method IN ('card','cash_on_delivery','pay_at_pickup')),
  payment_status       TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','pending','paid','failed','refunded','partially_refunded')),
  subtotal_cents       INTEGER NOT NULL,
  discount_cents       INTEGER NOT NULL DEFAULT 0,
  delivery_fee_cents   INTEGER NOT NULL DEFAULT 0,
  tps_cents            INTEGER NOT NULL DEFAULT 0,
  tvq_cents            INTEGER NOT NULL DEFAULT 0,
  tip_cents            INTEGER NOT NULL DEFAULT 0,
  total_cents          INTEGER NOT NULL,
  coupon_id            TEXT REFERENCES coupons(id),
  address_line         TEXT,
  apartment            TEXT,
  city                 TEXT,
  postal_code          TEXT,
  delivery_lat         REAL,
  delivery_lng         REAL,
  delivery_zone_id     TEXT REFERENCES delivery_zones(id),
  delivery_distance_m  INTEGER,               -- usage interne, jamais affiché au client
  travel_minutes       INTEGER,
  delivery_instructions TEXT,
  notes                TEXT,
  total_calories       REAL,
  nutrition_incomplete INTEGER NOT NULL DEFAULT 0,
  requested_for        INTEGER,               -- heure souhaitée (UTC) pour une commande programmée
  promised_at          INTEGER,               -- heure promise au client
  slot_id              TEXT REFERENCES delivery_slots(id),
  idempotency_key      TEXT NOT NULL UNIQUE,
  tracking_token_hash  TEXT NOT NULL UNIQUE,
  reject_reason        TEXT,
  cancel_reason        TEXT,
  stock_deducted_at    INTEGER,
  loyalty_awarded_at   INTEGER,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  accepted_at          INTEGER,
  ready_at             INTEGER,
  completed_at         INTEGER,
  cancelled_at         INTEGER,
  version              INTEGER NOT NULL DEFAULT 1   -- verrou optimiste pour les transitions de statut
);
CREATE INDEX idx_orders_user ON orders(user_id, created_at);
CREATE INDEX idx_orders_status ON orders(status, created_at);
CREATE INDEX idx_orders_created ON orders(created_at);
CREATE INDEX idx_orders_updated ON orders(updated_at);

CREATE TABLE order_items (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL REFERENCES orders(id),
  product_id        TEXT NOT NULL REFERENCES products(id),
  name              TEXT NOT NULL,            -- copie au moment de la commande
  unit_price_cents  INTEGER NOT NULL,         -- prix de base + options
  unit_cost_cents   INTEGER,
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  line_total_cents  INTEGER NOT NULL,
  calories          REAL,                     -- par unité, options incluses
  protein_g         REAL,
  carbs_g           REAL,
  fat_g             REAL,
  instructions      TEXT
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);

CREATE TABLE order_item_options (
  id                 TEXT PRIMARY KEY,
  order_item_id      TEXT NOT NULL REFERENCES order_items(id),
  option_value_id    TEXT NOT NULL REFERENCES product_option_values(id),
  option_name        TEXT NOT NULL,
  value_name         TEXT NOT NULL,
  price_delta_cents  INTEGER NOT NULL,
  calories           REAL
);
CREATE INDEX idx_order_item_options_item ON order_item_options(order_item_id);

CREATE TABLE order_events (
  id             TEXT PRIMARY KEY,
  order_id       TEXT NOT NULL REFERENCES orders(id),
  from_status    TEXT,
  to_status      TEXT NOT NULL,
  actor_user_id  TEXT REFERENCES users(id),
  note           TEXT,
  internal       INTEGER NOT NULL DEFAULT 0,  -- note interne non visible par le client
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_order_events_order ON order_events(order_id, created_at);
CREATE INDEX idx_order_events_created ON order_events(created_at);

CREATE TABLE scheduled_orders (
  order_id          TEXT PRIMARY KEY REFERENCES orders(id),
  local_date        TEXT NOT NULL,
  local_time        TEXT NOT NULL,
  scheduled_for     INTEGER NOT NULL,         -- instant UTC de remise au client
  release_at        INTEGER NOT NULL,         -- instant UTC d'envoi en cuisine
  reminder_at       INTEGER,
  reminder_sent_at  INTEGER,
  released_at       INTEGER,
  created_at        INTEGER NOT NULL
);
CREATE INDEX idx_scheduled_orders_release ON scheduled_orders(released_at, release_at);
CREATE INDEX idx_scheduled_orders_date ON scheduled_orders(local_date);

CREATE TABLE coupon_redemptions (
  id            TEXT PRIMARY KEY,
  coupon_id     TEXT NOT NULL REFERENCES coupons(id),
  order_id      TEXT NOT NULL UNIQUE REFERENCES orders(id),
  user_id       TEXT REFERENCES users(id),
  customer_email TEXT NOT NULL COLLATE NOCASE,
  amount_cents  INTEGER NOT NULL,
  voided_at     INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_coupon_redemptions_coupon ON coupon_redemptions(coupon_id);

-- ============================================================ Livreurs
CREATE TABLE delivery_assignments (
  id              TEXT PRIMARY KEY,
  order_id        TEXT NOT NULL REFERENCES orders(id),
  driver_user_id  TEXT REFERENCES users(id),  -- NULL = proposée à tous les livreurs
  status          TEXT NOT NULL CHECK (status IN ('open','assigned','accepted','picked_up','en_route','arrived','delivered','problem','cancelled')),
  problem_note    TEXT,
  assigned_by     TEXT REFERENCES users(id),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_delivery_assignments_active
  ON delivery_assignments(order_id) WHERE status NOT IN ('cancelled','delivered');
CREATE INDEX idx_delivery_assignments_driver ON delivery_assignments(driver_user_id, status);

CREATE TABLE delivery_events (
  id             TEXT PRIMARY KEY,
  assignment_id  TEXT NOT NULL REFERENCES delivery_assignments(id),
  status         TEXT NOT NULL,
  lat            REAL,                        -- uniquement avec consentement GPS du livreur
  lng            REAL,
  note           TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_delivery_events_assignment ON delivery_events(assignment_id, created_at);

-- ============================================================ Réservations, groupes
CREATE TABLE tables (
  id          TEXT PRIMARY KEY,
  label       TEXT NOT NULL UNIQUE,
  seats       INTEGER NOT NULL CHECK (seats > 0),
  zone        TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE reservations (
  id              TEXT PRIMARY KEY,
  user_id         TEXT REFERENCES users(id),
  kind            TEXT NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard','special')),
  name            TEXT NOT NULL,
  phone           TEXT NOT NULL,
  email           TEXT NOT NULL,
  party_size      INTEGER NOT NULL CHECK (party_size > 0),
  local_date      TEXT NOT NULL,
  local_time      TEXT NOT NULL,
  starts_at       INTEGER NOT NULL,
  duration_min    INTEGER NOT NULL DEFAULT 90,
  table_id        TEXT REFERENCES tables(id),
  status          TEXT NOT NULL CHECK (status IN ('pending','confirmed','waitlist','seated','completed','cancelled','no_show','late')),
  special_request TEXT,
  locale          TEXT NOT NULL DEFAULT 'fr',
  token_hash      TEXT NOT NULL UNIQUE,
  reminder_sent_at INTEGER,
  idempotency_key TEXT UNIQUE,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_reservations_date ON reservations(local_date, local_time);
CREATE INDEX idx_reservations_user ON reservations(user_id);

CREATE TABLE group_requests (
  id            TEXT PRIMARY KEY,
  user_id       TEXT REFERENCES users(id),
  event_type    TEXT NOT NULL CHECK (event_type IN ('birthday','corporate','meeting','family','event','bulk')),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT NOT NULL,
  company       TEXT,
  event_date    TEXT NOT NULL,
  event_time    TEXT,
  guests        INTEGER NOT NULL CHECK (guests > 0),
  fulfillment   TEXT NOT NULL CHECK (fulfillment IN ('delivery','pickup','on_site')),
  details       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','quoted','accepted','declined','converted','cancelled')),
  quote_cents   INTEGER,
  quote_message TEXT,
  order_id      TEXT REFERENCES orders(id),
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE recurring_orders (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id),
  source_order_id   TEXT NOT NULL REFERENCES orders(id),
  frequency         TEXT NOT NULL CHECK (frequency IN ('weekly','monthly')),
  weekday           INTEGER,
  day_of_month      INTEGER,
  local_time        TEXT NOT NULL,
  next_run_date     TEXT NOT NULL,
  active            INTEGER NOT NULL DEFAULT 1,
  last_order_id     TEXT REFERENCES orders(id),
  last_error        TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

-- ============================================================ Avis
CREATE TABLE reviews (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL UNIQUE REFERENCES orders(id),
  user_id           TEXT REFERENCES users(id),
  author_name       TEXT NOT NULL,
  rating            INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  food_rating       INTEGER CHECK (food_rating BETWEEN 1 AND 5),
  delivery_rating   INTEGER CHECK (delivery_rating BETWEEN 1 AND 5),
  comment           TEXT,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','hidden')),
  verified          INTEGER NOT NULL DEFAULT 0,
  reply             TEXT,
  replied_at        INTEGER,
  flagged_count     INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX idx_reviews_status ON reviews(status, created_at);

CREATE TABLE review_items (
  review_id   TEXT NOT NULL REFERENCES reviews(id),
  product_id  TEXT NOT NULL REFERENCES products(id),
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  PRIMARY KEY (review_id, product_id)
);

CREATE TABLE review_photos (
  id          TEXT PRIMARY KEY,
  review_id   TEXT NOT NULL REFERENCES reviews(id),
  r2_key      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE review_flags (
  review_id   TEXT NOT NULL REFERENCES reviews(id),
  reporter    TEXT NOT NULL,                  -- user id ou empreinte IP
  reason      TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (review_id, reporter)
);

-- ============================================================ Fidélité
CREATE TABLE loyalty_accounts (
  user_id          TEXT PRIMARY KEY REFERENCES users(id),
  points_balance   INTEGER NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  lifetime_points  INTEGER NOT NULL DEFAULT 0,
  orders_count     INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE loyalty_transactions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  order_id    TEXT REFERENCES orders(id),
  kind        TEXT NOT NULL CHECK (kind IN ('earn','redeem','reversal','adjust','welcome','birthday','milestone')),
  points      INTEGER NOT NULL,
  reference   TEXT,                           -- clé d'unicité (ex. birthday:2026)
  note        TEXT,
  actor_user_id TEXT REFERENCES users(id),
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_loyalty_once ON loyalty_transactions(user_id, kind, reference) WHERE reference IS NOT NULL;
CREATE INDEX idx_loyalty_user ON loyalty_transactions(user_id, created_at);

CREATE TABLE loyalty_rewards (
  id           TEXT PRIMARY KEY,
  name_fr      TEXT NOT NULL,
  name_en      TEXT NOT NULL DEFAULT '',
  name_ar      TEXT NOT NULL DEFAULT '',
  points_cost  INTEGER NOT NULL CHECK (points_cost > 0),
  reward_kind  TEXT NOT NULL CHECK (reward_kind IN ('fixed','percent','free_delivery')),
  value        INTEGER NOT NULL DEFAULT 0,
  valid_days   INTEGER NOT NULL DEFAULT 30,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL
);

CREATE TABLE gift_cards (
  id              TEXT PRIMARY KEY,
  code_hash       TEXT NOT NULL UNIQUE,
  last4           TEXT NOT NULL,
  initial_cents   INTEGER NOT NULL CHECK (initial_cents > 0),
  balance_cents   INTEGER NOT NULL CHECK (balance_cents >= 0),
  purchaser_email TEXT,
  recipient_email TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disabled')),
  expires_at      INTEGER,
  created_at      INTEGER NOT NULL
);

CREATE TABLE gift_card_transactions (
  id            TEXT PRIMARY KEY,
  gift_card_id  TEXT NOT NULL REFERENCES gift_cards(id),
  order_id      TEXT REFERENCES orders(id),
  amount_cents  INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE campaigns (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  channel       TEXT NOT NULL CHECK (channel IN ('email','sms','site')),
  subject       TEXT,
  body          TEXT NOT NULL,
  coupon_id     TEXT REFERENCES coupons(id),
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','sent','cancelled')),
  scheduled_at  INTEGER,
  sent_count    INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- ============================================================ Paiements
CREATE TABLE payments (
  id             TEXT PRIMARY KEY,
  order_id       TEXT NOT NULL REFERENCES orders(id),
  provider       TEXT NOT NULL CHECK (provider IN ('stripe','cash')),
  provider_ref   TEXT UNIQUE,                 -- PaymentIntent Stripe
  amount_cents   INTEGER NOT NULL,
  fee_cents      INTEGER,
  currency       TEXT NOT NULL DEFAULT 'cad',
  status         TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed','cancelled','refunded','partially_refunded')),
  failure_reason TEXT,
  receipt_url    TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX idx_payments_order ON payments(order_id);

CREATE TABLE refunds (
  id             TEXT PRIMARY KEY,
  payment_id     TEXT NOT NULL REFERENCES payments(id),
  order_id       TEXT NOT NULL REFERENCES orders(id),
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  reason         TEXT NOT NULL,
  provider_ref   TEXT UNIQUE,
  status         TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  actor_user_id  TEXT REFERENCES users(id),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX idx_refunds_order ON refunds(order_id);

CREATE TABLE webhook_events (
  id            TEXT PRIMARY KEY,             -- identifiant d'événement du fournisseur
  provider      TEXT NOT NULL,
  type          TEXT NOT NULL,
  received_at   INTEGER NOT NULL,
  processed_at  INTEGER,
  error         TEXT
);

-- ============================================================ Finances
CREATE TABLE expenses (
  id             TEXT PRIMARY KEY,
  category       TEXT NOT NULL CHECK (category IN ('rent','salaries','electricity','supplies','ingredients','packaging','delivery','advertising','maintenance','other')),
  amount_cents   INTEGER NOT NULL CHECK (amount_cents >= 0),   -- montant avant taxes
  tps_cents      INTEGER NOT NULL DEFAULT 0,
  tvq_cents      INTEGER NOT NULL DEFAULT 0,
  supplier_id    TEXT REFERENCES suppliers(id),
  description    TEXT,
  incurred_on    TEXT NOT NULL,               -- 'YYYY-MM-DD'
  receipt_key    TEXT,
  actor_user_id  TEXT REFERENCES users(id),
  created_at     INTEGER NOT NULL,
  deleted_at     INTEGER
);
CREATE INDEX idx_expenses_date ON expenses(incurred_on);

-- ============================================================ Notifications
CREATE TABLE notifications (
  id               TEXT PRIMARY KEY,
  user_id          TEXT REFERENCES users(id),
  audience         TEXT NOT NULL CHECK (audience IN ('customer','staff')),
  channel          TEXT NOT NULL CHECK (channel IN ('email','sms','internal')),
  recipient        TEXT,                      -- courriel ou téléphone
  template         TEXT NOT NULL,
  payload          TEXT NOT NULL DEFAULT '{}',
  marketing        INTEGER NOT NULL DEFAULT 0,
  dedupe_key       TEXT UNIQUE,
  status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','skipped')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER,
  read_at          INTEGER,
  last_error       TEXT,
  created_at       INTEGER NOT NULL,
  sent_at          INTEGER
);
CREATE INDEX idx_notifications_status ON notifications(status, next_attempt_at);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at);

CREATE TABLE notification_logs (
  id               TEXT PRIMARY KEY,
  notification_id  TEXT NOT NULL REFERENCES notifications(id),
  attempt          INTEGER NOT NULL,
  status           TEXT NOT NULL,
  provider_ref     TEXT,
  error            TEXT,
  created_at       INTEGER NOT NULL
);

-- ============================================================ Médias, intégrations, assistant, journal
CREATE TABLE media (
  key           TEXT PRIMARY KEY,             -- clé R2
  kind          TEXT NOT NULL CHECK (kind IN ('logo','product','category','hero','review','receipt','document','other')),
  content_type  TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  uploaded_by   TEXT REFERENCES users(id),
  created_at    INTEGER NOT NULL
);

CREATE TABLE integration_checks (
  id            TEXT PRIMARY KEY,             -- d1, r2, stripe, resend, twilio, maps, turnstile, ai
  status        TEXT NOT NULL CHECK (status IN ('not_configured','configured','tested','operational','error')),
  message       TEXT,
  checked_at    INTEGER NOT NULL,
  checked_by    TEXT REFERENCES users(id)
);

CREATE TABLE assistant_conversations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','handoff','closed')),
  messages      TEXT NOT NULL DEFAULT '[]',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE contact_messages (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL,
  phone       TEXT,
  subject     TEXT NOT NULL,
  message     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','answered','archived')),
  created_at  INTEGER NOT NULL
);

CREATE TABLE content_pages (
  slug        TEXT PRIMARY KEY,               -- about, faq, privacy, terms, refunds, delivery-info, allergens
  title_fr    TEXT NOT NULL,
  title_en    TEXT NOT NULL DEFAULT '',
  title_ar    TEXT NOT NULL DEFAULT '',
  body_fr     TEXT NOT NULL DEFAULT '',
  body_en     TEXT NOT NULL DEFAULT '',
  body_ar     TEXT NOT NULL DEFAULT '',
  published   INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT REFERENCES users(id)
);

CREATE TABLE audit_logs (
  id             TEXT PRIMARY KEY,
  actor_user_id  TEXT REFERENCES users(id),
  action         TEXT NOT NULL,
  entity         TEXT,
  entity_id      TEXT,
  details        TEXT NOT NULL DEFAULT '{}',
  ip             TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at);
CREATE INDEX idx_audit_logs_entity ON audit_logs(entity, entity_id);

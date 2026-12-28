-- ODDLY canonical Cloudflare D1 schema
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT 'ODDLY',
  category TEXT NOT NULL DEFAULT 'Одежда',
  image TEXT,
  source_price TEXT,
  retail_price REAL NOT NULL,
  currency TEXT,
  seller TEXT,
  rating REAL,
  reviews_count INTEGER,
  sold_count INTEGER,
  description TEXT,
  sizes TEXT NOT NULL DEFAULT '[]',
  imported_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT,
  address TEXT NOT NULL,
  delivery_method TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  comment TEXT,
  items TEXT NOT NULL,
  total REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'Новый',
  personal_data_consent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

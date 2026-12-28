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
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

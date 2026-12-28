import express from "express";
import cors from "cors";
import Database from "better-sqlite3";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";

dotenv.config();

const app = express();
const port = Number(process.env.PORT || 3000);
const apiKey = process.env.RAPIDAPI_KEY;
const apiHost = process.env.RAPIDAPI_HOST || "aliexpress-api2.p.rapidapi.com";
const adminToken = process.env.ADMIN_TOKEN;
const allowedOrigins = (process.env.ALLOWED_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);

if (!apiKey) console.warn("RAPIDAPI_KEY is not configured. AliExpress requests will fail.");
if (!adminToken) console.warn("ADMIN_TOKEN is not configured. Admin endpoints are disabled.");

app.use(cors({
  origin(origin, callback) {
    if (!origin || !allowedOrigins.length || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed"));
  }
}));
app.use(express.json({ limit: "1mb" }));

const dbPath = path.resolve(process.env.DATABASE_PATH || "./data/oddly.sqlite");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.exec(`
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
  )
`);
const columns = db.prepare("PRAGMA table_info(products)").all();
if (!columns.some(column => column.name === "sizes")) {
  db.exec("ALTER TABLE products ADD COLUMN sizes TEXT NOT NULL DEFAULT '[]'");
}

const insertProduct = db.prepare(`
  INSERT INTO products
  (source_url,title,brand,category,image,source_price,retail_price,currency,seller,rating,reviews_count,sold_count,description,sizes)
  VALUES
  (@source_url,@title,@brand,@category,@image,@source_price,@retail_price,@currency,@seller,@rating,@reviews_count,@sold_count,@description,@sizes)
  ON CONFLICT(source_url) DO UPDATE SET
    title=excluded.title, brand=excluded.brand, category=excluded.category,
    image=excluded.image, source_price=excluded.source_price,
    retail_price=excluded.retail_price, currency=excluded.currency,
    seller=excluded.seller, rating=excluded.rating,
    reviews_count=excluded.reviews_count, sold_count=excluded.sold_count,
    description=excluded.description, sizes=excluded.sizes
`);

function requireAdmin(req, res, next) {
  if (!adminToken || req.get("x-admin-token") !== adminToken) {
    return res.status(401).json({ error: "Нет доступа. Проверь ADMIN_TOKEN." });
  }
  next();
}
function rapidHeaders() {
  return { "x-rapidapi-host": apiHost, "x-rapidapi-key": apiKey };
}
async function rapidGet(endpoint) {
  if (!apiKey) throw new Error("На сервере не задан RAPIDAPI_KEY.");
  const response = await fetch(`https://${apiHost}${endpoint}`, {
    headers: rapidHeaders(),
    signal: AbortSignal.timeout(25000)
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("RapidAPI вернул не JSON."); }
  if (!response.ok) throw new Error(data.message || `RapidAPI HTTP ${response.status}`);
  return data;
}
function safeImage(value) {
  if (typeof value !== "string") return "";
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) ? u.href : "";
  } catch { return ""; }
}
function parsePrice(value) {
  if (value == null) return { amount: null, currency: "" };
  const text = String(value).trim();
  const match = text.replace(/\s/g, "").match(/[0-9]+(?:[.,][0-9]+)?/);
  const amount = match ? Number(match[0].replace(",", ".")) : null;
  const currency = (text.match(/[A-Za-zА-Яа-я₽€$¥]+/) || [""])[0];
  return { amount: Number.isFinite(amount) ? amount : null, currency };
}
function normalizeSearch(data) {
  const list = data?.body?.products || data?.products || [];
  return list.map((p, index) => {
    const price = parsePrice(p?.price?.current ?? p?.price);
    return {
      key: String(p?.url || p?.productId || index),
      title: String(p?.title || "Без названия"),
      url: String(p?.url || ""),
      image: safeImage(p?.image || p?.images?.[0]),
      sourcePrice: p?.price?.current ?? p?.price ?? "",
      amount: price.amount,
      currency: price.currency,
      seller: p?.sellerInformation?.storeName || "",
      soldCount: p?.soldCount ?? null
    };
  }).filter(p => p.url.startsWith("http"));
}
function normalizeProduct(data, fallbackUrl) {
  const b = data?.body || data;
  const price = parsePrice(b?.price?.current ?? b?.price);
  const images = b?.description?.detailedImages || b?.images || [];
  return {
    source_url: String(data?.url || fallbackUrl),
    title: String(b?.title || "Товар AliExpress"),
    image: safeImage(images[0] || b?.image),
    source_price: String(b?.price?.current ?? ""),
    currency: price.currency,
    seller: String(b?.sellerInformation?.storeName || ""),
    rating: Number(b?.customerReview?.average) || null,
    reviews_count: Number(b?.customerReview?.reviewsCount) || null,
    sold_count: Number(b?.soldCount) || null,
    description: ""
  };
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "oddly-importer" }));

app.get("/api/search", requireAdmin, async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (q.length < 2) return res.status(400).json({ error: "Введите минимум 2 символа." });
  try {
    const data = await rapidGet(`/search?SearchText=${encodeURIComponent(q)}`);
    res.json({ products: normalizeSearch(data), status: data?.pc_status ?? null });
  } catch (error) {
    res.status(502).json({ error: error.message || "Не удалось выполнить поиск." });
  }
});

app.get("/api/product", requireAdmin, async (req, res) => {
  const url = String(req.query.url || "");
  if (!/^https?:\/\/(www\.)?aliexpress\.com\/item\//i.test(url) &&
      !/^https?:\/\/[^/]*aliexpress\.[^/]+\/item\//i.test(url)) {
    return res.status(400).json({ error: "Укажи корректную ссылку на товар AliExpress." });
  }
  try {
    const data = await rapidGet(`/product?url=${encodeURIComponent(url)}`);
    res.json({ product: normalizeProduct(data, url) });
  } catch (error) {
    res.status(502).json({ error: error.message || "Не удалось получить товар." });
  }
});


app.get("/api/catalog", (_req, res) => {
  const products = db.prepare(`
    SELECT id,title,brand,category,image,retail_price,sizes
    FROM products ORDER BY imported_at DESC
  `).all().map(p => ({
    id: 100000 + p.id,
    name: p.title,
    brand: p.brand,
    cat: p.category,
    img: p.image || "",
    price: p.retail_price,
    sizes: (() => { try { return JSON.parse(p.sizes || "[]"); } catch { return []; } })()
  }));
  res.set("Cache-Control", "no-store");
  res.json({ products });
});

app.post("/api/import", requireAdmin, (req, res) => {
  const p = req.body || {};
  const title = String(p.title || "").trim().slice(0, 240);
  const sourceUrl = String(p.source_url || "");
  const retailPrice = Number(p.retail_price);
  if (!title || !sourceUrl.startsWith("https://") || !Number.isFinite(retailPrice) || retailPrice <= 0) {
    return res.status(400).json({ error: "Нужны название, ссылка и цена больше нуля." });
  }
  try {
    insertProduct.run({
      source_url: sourceUrl,
      title,
      brand: String(p.brand || "ODDLY").slice(0, 100),
      category: String(p.category || "Одежда").slice(0, 100),
      image: safeImage(p.image),
      source_price: String(p.source_price || "").slice(0, 80),
      retail_price: retailPrice,
      currency: String(p.currency || "").slice(0, 12),
      seller: String(p.seller || "").slice(0, 160),
      rating: Number(p.rating) || null,
      reviews_count: Number(p.reviews_count) || null,
      sold_count: Number(p.sold_count) || null,
      description: String(p.description || "").slice(0, 5000),
      sizes: JSON.stringify(Array.isArray(p.sizes) ? p.sizes.map(x => String(x).trim()).filter(Boolean).slice(0, 20) : [])
    });
    res.json({ ok: true, message: "Товар сохранён в базе импортёра." });
  } catch (error) {
    res.status(500).json({ error: error.message || "Не удалось сохранить товар." });
  }
});

app.get("/api/imported", requireAdmin, (_req, res) => {
  const products = db.prepare("SELECT * FROM products ORDER BY imported_at DESC").all();
  res.json({ products });
});

app.listen(port, () => console.log(`ODDLY importer listening on :${port}`));

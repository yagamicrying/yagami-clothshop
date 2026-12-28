const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

const corsHeaders = (origin, env) => {
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);
  if (!origin || !allowed.length || allowed.includes(origin)) {
    return { "access-control-allow-origin": origin || "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type,x-admin-token", "vary": "origin" };
  }
  return {};
};

function withCors(response, origin, env) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(origin, env))) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

function requireAdmin(request, env) {
  return Boolean(env.ADMIN_TOKEN) && request.headers.get("x-admin-token") === env.ADMIN_TOKEN;
}

function dbReady(env) {
  return env.DB && typeof env.DB.prepare === "function";
}

async function rapidGet(path, env) {
  if (!env.RAPIDAPI_KEY) throw new Error("На Worker не задан секрет RAPIDAPI_KEY.");
  const host = env.RAPIDAPI_HOST || "aliexpress-api2.p.rapidapi.com";
  const response = await fetch("https://" + host + path, {
    headers: { "x-rapidapi-host": host, "x-rapidapi-key": env.RAPIDAPI_KEY }
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("RapidAPI вернул некорректный ответ."); }
  if (!response.ok) throw new Error(data.message || "RapidAPI HTTP " + response.status);
  return data;
}

function safeImage(value) {
  try {
    const url = new URL(String(value || ""));
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}

function parsePrice(value) {
  const text = String(value ?? "").trim();
  const match = text.replace(/\\s/g, "").match(/[0-9]+(?:[.,][0-9]+)?/);
  return { amount: match ? Number(match[0].replace(",", ".")) : null, currency: (text.match(/[A-Za-zА-Яа-я₽€$¥]+/) || [""])[0] };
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
  }).filter(p => /^https?:\\/\\//i.test(p.url));
}

function normalizeProduct(data, fallbackUrl) {
  const p = data?.body || data;
  const price = parsePrice(p?.price?.current ?? p?.price);
  const images = p?.description?.detailedImages || p?.images || [];
  return {
    source_url: String(data?.url || fallbackUrl),
    title: String(p?.title || "Товар AliExpress"),
    image: safeImage(images[0] || p?.image),
    source_price: String(p?.price?.current ?? ""),
    currency: price.currency,
    seller: String(p?.sellerInformation?.storeName || ""),
    rating: Number(p?.customerReview?.average) || null,
    reviews_count: Number(p?.customerReview?.reviewsCount) || null,
    sold_count: Number(p?.soldCount) || null,
    description: ""
  };
}

async function api(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (path === "/health") return json({ ok: true, service: "oddly-worker" });

  if (path === "/api/catalog" && request.method === "GET") {
    if (!dbReady(env)) return json({ products: [], setup_required: "D1 binding DB is not configured." });
    const { results = [] } = await env.DB.prepare(
      "SELECT id,title,brand,category,image,retail_price,sizes FROM products ORDER BY imported_at DESC"
    ).all();
    return json({ products: results.map(p => ({
      id: 100000 + p.id, name: p.title, brand: p.brand, cat: p.category,
      img: p.image || "", price: p.retail_price,
      sizes: (() => { try { return JSON.parse(p.sizes || "[]"); } catch { return []; } })()
    })) });
  }

  if (path === "/api/search" && request.method === "GET") {
    if (!requireAdmin(request, env)) return json({ error: "Нет доступа. Проверь ADMIN_TOKEN." }, 401);
    const q = (url.searchParams.get("q") || "").trim();
    if (q.length < 2) return json({ error: "Введите минимум 2 символа." }, 400);
    try {
      const data = await rapidGet("/search?SearchText=" + encodeURIComponent(q), env);
      return json({ products: normalizeSearch(data), status: data?.pc_status ?? null });
    } catch (error) { return json({ error: error.message || "Ошибка поиска." }, 502); }
  }

  if (path === "/api/product" && request.method === "GET") {
    if (!requireAdmin(request, env)) return json({ error: "Нет доступа. Проверь ADMIN_TOKEN." }, 401);
    const sourceUrl = url.searchParams.get("url") || "";
    if (!/^https?:\\/\\/(www\\.)?aliexpress\\.[^/]+\\/item\\//i.test(sourceUrl)) {
      return json({ error: "Укажи корректную ссылку на товар AliExpress." }, 400);
    }
    try {
      const data = await rapidGet("/product?url=" + encodeURIComponent(sourceUrl), env);
      return json({ product: normalizeProduct(data, sourceUrl) });
    } catch (error) { return json({ error: error.message || "Не удалось получить товар." }, 502); }
  }

  if (path === "/api/import" && request.method === "POST") {
    if (!requireAdmin(request, env)) return json({ error: "Нет доступа. Проверь ADMIN_TOKEN." }, 401);
    if (!dbReady(env)) return json({ error: "Не настроена база Cloudflare D1 (binding DB)." }, 503);
    let p;
    try { p = await request.json(); } catch { return json({ error: "Некорректный JSON." }, 400); }
    const title = String(p.title || "").trim().slice(0, 240);
    const sourceUrl = String(p.source_url || "");
    const retailPrice = Number(p.retail_price);
    if (!title || !/^https:\\/\\//i.test(sourceUrl) || !Number.isFinite(retailPrice) || retailPrice <= 0) {
      return json({ error: "Нужны название, HTTPS-ссылка и цена больше нуля." }, 400);
    }
    const sizes = Array.isArray(p.sizes) ? p.sizes.map(x => String(x).trim()).filter(Boolean).slice(0, 20) : [];
    try {
      await env.DB.prepare(`INSERT INTO products
        (source_url,title,brand,category,image,source_price,retail_price,currency,seller,rating,reviews_count,sold_count,description,sizes)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(source_url) DO UPDATE SET title=excluded.title,brand=excluded.brand,category=excluded.category,
        image=excluded.image,source_price=excluded.source_price,retail_price=excluded.retail_price,
        currency=excluded.currency,seller=excluded.seller,rating=excluded.rating,reviews_count=excluded.reviews_count,
        sold_count=excluded.sold_count,description=excluded.description,sizes=excluded.sizes`)
        .bind(sourceUrl,title,String(p.brand || "ODDLY").slice(0,100),String(p.category || "Одежда").slice(0,100),
          safeImage(p.image),String(p.source_price || "").slice(0,80),retailPrice,String(p.currency || "").slice(0,12),
          String(p.seller || "").slice(0,160),Number(p.rating) || null,Number(p.reviews_count) || null,
          Number(p.sold_count) || null,String(p.description || "").slice(0,5000),JSON.stringify(sizes)).run();
      return json({ ok: true, message: "Товар сохранён в каталоге ODDLY." });
    } catch (error) { return json({ error: error.message || "Не удалось сохранить товар." }, 500); }
  }

  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" || url.pathname.startsWith("/api/") || request.method === "OPTIONS") {
      return withCors(await api(request, env), request.headers.get("origin"), env);
    }
    if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/admin-import.html") return env.ASSETS.fetch(request);
    return json({ error: "Not found" }, 404);
  }
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

const corsHeaders = (origin, env) => {
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);
  if (!origin || !allowed.length || allowed.includes(origin)) {
    return { "access-control-allow-origin": origin || "*", "access-control-allow-methods": "GET,POST,PATCH,OPTIONS", "access-control-allow-headers": "content-type,x-admin-token", "vary": "origin" };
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

async function ensureProductsTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS products (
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
  )`).run();
}

async function ensureTicketsTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY,
    customer_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT,
    address TEXT NOT NULL,
    delivery_method TEXT NOT NULL,
    payment_method TEXT NOT NULL,
    comment TEXT,
    items TEXT NOT NULL,
    total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'Новый',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
}

async function cdekRequest(request, env) {
  const url = new URL(request.url);
  let requestBody = {};
  if (request.method === "POST") {
    try { requestBody = await request.clone().json(); } catch {}
  }
  const action = url.searchParams.get("action") || requestBody.action;
  if (!["offices", "calculate", "byCoordinate"].includes(action || "")) {
    return json({ message: "Unknown or missing action" }, 400);
  }
  if (!env.CDEK_ACCOUNT || !env.CDEK_PASSWORD) {
    return json({ message: "CDEK integration credentials are not configured on the Worker." }, 503);
  }
  try {
    const tokenResponse = await fetch("https://api.cdek.ru/v2/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "accept": "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: env.CDEK_ACCOUNT,
        client_secret: env.CDEK_PASSWORD
      })
    });
    const tokenText = await tokenResponse.text();
    let tokenData;
    try { tokenData = JSON.parse(tokenText); } catch { return json({ message: "CDEK authorization returned invalid JSON." }, 502); }
    if (!tokenResponse.ok || !tokenData.access_token) {
      return json({ message: "CDEK authorization failed.", details: tokenData }, 502);
    }

    const upstreamUrl = new URL("https://api.cdek.ru/v2/" + (
      action === "offices" ? "deliverypoints" :
      action === "calculate" ? "calculator/tarifflist" : "deliverypoints/byPolygons"
    ));
    const params = new URLSearchParams(url.searchParams);
    params.delete("action");
    let body;
    const headers = { accept: "application/json", authorization: "Bearer " + tokenData.access_token,
      "X-App-Name": "widget_pvz", "X-App-Version": "4.0.0", "User-Agent": "ODDLY-CDEK-Widget/4.0" };
    const method = action === "calculate" ? "POST" : "GET";
    const init = { method, headers };
    if (method === "GET") {
      upstreamUrl.search = params.toString();
    } else {
      const payload = { ...requestBody };
      delete payload.action;
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(payload);
    }
    const upstream = await fetch(upstreamUrl, init);
    const responseHeaders = new Headers({
      "content-type": upstream.headers.get("content-type") || "application/json",
      "cache-control": "no-store",
      "X-Service-Version": "4.0.0"
    });
    for (const [key, value] of upstream.headers) {
      if (key.toLowerCase().startsWith("x-")) responseHeaders.set(key, value);
    }
    return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: responseHeaders });
  } catch (error) {
    return json({ message: "CDEK service request failed.", details: String(error?.message || error) }, 502);
  }
}

async function rapidGet(path, env) {
  if (!env.RAPIDAPI_KEY) throw new Error("На Worker не задан секрет RAPIDAPI_KEY.");
  const host = env.RAPIDAPI_HOST || "aliexpress-datahub.p.rapidapi.com";
  const response = await fetch("https://" + host + path, {
    headers: { "x-rapidapi-host": host, "x-rapidapi-key": env.RAPIDAPI_KEY }
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("RapidAPI вернул некорректный ответ."); }
  if (!response.ok) throw new Error(data?.message || data?.error || "RapidAPI HTTP " + response.status);
  if (data?.success === false) throw new Error(data?.message || data?.error || "DataHub не выполнил запрос.");
  return data;
}

function firstValue(...values) {
  return values.find(v => v !== undefined && v !== null && v !== "");
}

function productList(data) {
  const candidates = [
    data?.result?.resultList, data?.resultList,
    data?.data?.products, data?.data?.items, data?.products, data?.items,
    data?.result?.products, data?.result?.items, data?.data?.result?.products,
    data?.data?.result?.items
  ];
  const list = candidates.find(Array.isArray) || [];
  return list.map(entry => entry?.item && typeof entry.item === "object" ? entry.item : entry);
}

function safeImage(value) {
  try {
    const url = new URL(String(value || ""));
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}

function parsePrice(value) {
  const text = String(value ?? "").trim();
  const match = text.replace(/\s/g, "").match(/[0-9]+(?:[.,][0-9]+)?/);
  return { amount: match ? Number(match[0].replace(",", ".")) : null, currency: (text.match(/[A-Za-zА-Яа-я₽€$¥]+/) || [""])[0] };
}

function normalizeSearch(data) {
  return productList(data).map((p, index) => {
    let url = String(firstValue(p?.productUrl, p?.product_url, p?.itemUrl, p?.item_url, p?.url, p?.productLink, p?.link) || "");
    if (url.startsWith("//")) url = "https:" + url;
    const id = firstValue(p?.itemId, p?.item_id, p?.productId, p?.product_id, p?.id, url.match(/(?:item|i)\/(\d+)/i)?.[1]);
    const rawPrice = firstValue(p?.price?.current, p?.promotionPrice, p?.promotion_price, p?.salePrice, p?.sale_price, p?.price, p?.targetSalePrice, p?.minPrice, "");
    const price = parsePrice(rawPrice);
    return {
      key: String(id || url || index),
      itemId: String(id || ""),
      title: String(firstValue(p?.title, p?.productTitle, p?.product_title, p?.name, "Без названия")),
      url: url || (id ? "https://www.aliexpress.com/item/" + id + ".html" : ""),
      image: safeImage(firstValue(p?.image, p?.imageUrl, p?.image_url, p?.productImage, p?.product_image, p?.images?.[0])) || (String(firstValue(p?.image, "")).startsWith("//") ? "https:" + p.image : ""),
      sourcePrice: rawPrice,
      amount: price.amount,
      currency: String(firstValue(p?.currency, price.currency, "")),
      seller: String(firstValue(p?.seller?.name, p?.sellerName, p?.seller_name, p?.storeName, "")),
      soldCount: firstValue(p?.soldCount, p?.sold_count, p?.sales, p?.orders, null),
      rating: firstValue(p?.rating, p?.averageStarRate, p?.average_star_rate, null)
    };
  }).filter(p => p.url && /^https?:\/\//i.test(p.url));
}

function extractItem(data) {
  const candidates = [
    data?.data?.item, data?.data?.product, data?.item, data?.product,
    data?.result?.item, data?.result?.product, data?.data, data?.result, data
  ];
  return candidates.find(v => v && typeof v === "object" && !Array.isArray(v)) || {};
}

function normalizeProduct(data, fallbackUrl) {
  const p = extractItem(data);
  const sku = p?.sku || p?.skuInfo || p?.sku_info || {};
  const rawPrice = firstValue(p?.price?.current, p?.salePrice, p?.sale_price, p?.price, sku?.def?.price, sku?.price, "");
  const price = parsePrice(rawPrice);
  const images = firstValue(p?.images, p?.imageList, p?.image_list, p?.gallery, []);
  const image = Array.isArray(images) ? images[0] : images;
  const itemId = firstValue(p?.itemId, p?.item_id, p?.productId, p?.product_id, fallbackUrl.match(/(?:item|i)\/(\d+)/i)?.[1], "");
  return {
    source_url: String(firstValue(p?.url, p?.productUrl, fallbackUrl)),
    title: String(firstValue(p?.title, p?.productTitle, p?.product_title, p?.name, "Товар AliExpress")),
    image: safeImage(firstValue(image?.url, image, p?.image, p?.imageUrl)),
    source_price: String(rawPrice),
    currency: String(firstValue(p?.currency, price.currency, "")),
    seller: String(firstValue(p?.seller?.name, p?.sellerName, p?.seller_name, p?.storeName, "")),
    rating: Number(firstValue(p?.rating, p?.averageRating, p?.average_rating)) || null,
    reviews_count: Number(firstValue(p?.reviewCount, p?.review_count, p?.reviewsCount, p?.reviews_count)) || null,
    sold_count: Number(firstValue(p?.soldCount, p?.sold_count, p?.orders)) || null,
    description: String(firstValue(p?.description, p?.descriptionText, p?.description_text, "")).slice(0, 5000),
    item_id: String(itemId)
  };
}

async function api(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (path === "/health") return json({ ok: true, service: "oddly-worker" });
  if (path === "/api/config" && request.method === "GET") {
    return json({
      cdekEnabled: Boolean(env.CDEK_ACCOUNT && env.CDEK_PASSWORD),
      yandexMapsApiKey: env.YANDEX_MAPS_API_KEY || "",
      fromCity: env.CDEK_FROM_CITY || ""
    });
  }
  if (path === "/cdek-service" && (request.method === "GET" || request.method === "POST")) {
    return cdekRequest(request, env);
  }


  if (path === "/api/catalog" && request.method === "GET") {
    if (!dbReady(env)) return json({ products: [], setup_required: "D1 binding DB is not configured." });
    await ensureProductsTable(env);
    const { results = [] } = await env.DB.prepare(
      "SELECT id,title,brand,category,image,retail_price,sizes,source_url,description FROM products ORDER BY imported_at DESC"
    ).all();
    return json({ products: results.map(p => ({
      id: 100000 + p.id, name: p.title, brand: p.brand, cat: p.category,
      img: p.image || "", price: p.retail_price,
      sizes: (() => { try { return JSON.parse(p.sizes || "[]"); } catch { return []; } })(), source_url: p.source_url || "", description: p.description || ""
    })) });
  }

  if (path === "/api/orders" && request.method === "POST") {
    if (!dbReady(env)) return json({ error: "База заказов не подключена." }, 503);
    let body;
    try { body = await request.json(); } catch { return json({ error: "Некорректный JSON." }, 400); }
    const name = String(body.customer_name || "Покупатель").trim().slice(0,120);
    const phone = String(body.phone || "").trim().slice(0,40);
    const email = String(body.email || "").trim().slice(0,160);
    const address = String(body.pickup_point || body.address || "").trim().slice(0,1000);
    const delivery = String(body.delivery_method || "").trim();
    const payment = String(body.payment_method || "").trim();
    const comment = String(body.comment || "").trim().slice(0,1000);
    const allowedDelivery = ["СДЭК","Почта России","Wildberries"];
    const allowedPayment = ["Оплата после подтверждения заказа"];
    const rawItems = Array.isArray(body.items) ? body.items.slice(0,30) : [];
    const items = rawItems.map(i => {
      const qty = Number(i.qty);
      const price = Number(i.price);
      return {
        name:String(i.name || "").trim().slice(0,240), brand:String(i.brand || "ODDLY").slice(0,100),
        size:String(i.size || "").slice(0,40), qty,
        price, image:safeImage(i.img), source_url:String(i.source_url || "").slice(0,1000)
      };
    });
    if (!name || !address || !allowedDelivery.includes(delivery) ||
        !allowedPayment.includes(payment) || !items.length ||
        items.some(i => !i.name || !Number.isInteger(i.qty) || i.qty < 1 || i.qty > 99 || !Number.isFinite(i.price) || i.price <= 0)) {
      return json({ error: "Выбери службу доставки и точку получения на карте. Проверь состав корзины." }, 400);
    }
    const total = items.reduce((sum,i)=>sum+i.price*i.qty,0);
    if (!Number.isFinite(total) || total <= 0) return json({ error: "Не удалось рассчитать сумму заказа." }, 400);
    const id = crypto.randomUUID();
    try {
      await ensureTicketsTable(env);
      await env.DB.prepare("INSERT INTO tickets (id,customer_name,phone,email,address,delivery_method,payment_method,comment,items,total) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(id,name,phone,email,address,delivery,payment,comment,JSON.stringify(items),total).run();
      return json({ ok:true, ticket_id:id, message:"Заявка сохранена. Мы свяжемся с вами для подтверждения доставки и оплаты. Номер: "+id.slice(0,8).toUpperCase() },201);
    } catch(error) { return json({ error:error.message || "Не удалось сохранить заказ." },500); }
  }

  if (path === "/api/tickets" && request.method === "GET") {
    if (!requireAdmin(request, env)) return json({ error:"Нет доступа. Проверь ADMIN_TOKEN." },401);
    if (!dbReady(env)) return json({ error:"База D1 не подключена." },503);
    try {
      await ensureTicketsTable(env);
      const {results=[]}=await env.DB.prepare("SELECT * FROM tickets ORDER BY created_at DESC").all();
      return json({ tickets:results.map(t=>({...t,items:(()=>{try{return JSON.parse(t.items||'[]')}catch{return []}})()})) });
    } catch(error) { return json({error:error.message || "Не удалось загрузить тикеты."},500); }
  }

  if (path.startsWith("/api/tickets/") && request.method === "PATCH") {
    if (!requireAdmin(request, env)) return json({ error:"Нет доступа. Проверь ADMIN_TOKEN." },401);
    if (!dbReady(env)) return json({ error:"База D1 не подключена." },503);
    const id=decodeURIComponent(path.slice("/api/tickets/".length));
    let body; try { body=await request.json(); } catch { return json({error:"Некорректный JSON."},400); }
    const allowed=["Новый","Закупка","Заказан у поставщика","Отправлен","Доставлен","Отменён"];
    if (!allowed.includes(body.status)) return json({error:"Недопустимый статус."},400);
    try {
      await ensureTicketsTable(env);
      const result=await env.DB.prepare("UPDATE tickets SET status=? WHERE id=?").bind(body.status,id).run();
      if (!result.meta?.changes) return json({error:"Тикет не найден."},404);
      return json({ok:true});
    } catch(error) { return json({error:error.message || "Не удалось обновить статус."},500); }
  }

  if (path === "/api/search" && request.method === "GET") {
    if (!requireAdmin(request, env)) return json({ error: "Нет доступа. Проверь ADMIN_TOKEN." }, 401);
    const q = (url.searchParams.get("q") || "").trim();
    if (q.length < 2) return json({ error: "Введите минимум 2 символа." }, 400);
    try {
      const data = await rapidGet("/item_search_2?q=" + encodeURIComponent(q) + "&page=1&sort=default", env);
      return json({ products: normalizeSearch(data), status: data?.pc_status ?? null });
    } catch (error) { return json({ error: error.message || "Ошибка поиска." }, 502); }
  }

  if (path === "/api/product" && request.method === "GET") {
    if (!requireAdmin(request, env)) return json({ error: "Нет доступа. Проверь ADMIN_TOKEN." }, 401);
    const sourceUrl = url.searchParams.get("url") || "";
    if (!/^https?:\/\/(www\.)?aliexpress\.[^/]+\/item\//i.test(sourceUrl)) {
      return json({ error: "Укажи корректную ссылку на товар AliExpress." }, 400);
    }
    try {
      const itemId = sourceUrl.match(/(?:item|i)\/(\d+)/i)?.[1];
      if (!itemId) return json({ error: "Не удалось извлечь ID товара из ссылки." }, 400);
      const data = await rapidGet("/item_detail?itemId=" + encodeURIComponent(itemId) + "&currency=USD&region=US&locale=en_US", env);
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
    if (!title || !/^https:\/\//i.test(sourceUrl) || !Number.isFinite(retailPrice) || retailPrice <= 0) {
      return json({ error: "Нужны название, HTTPS-ссылка и цена больше нуля." }, 400);
    }
    const sizes = Array.isArray(p.sizes) ? p.sizes.map(x => String(x).trim()).filter(Boolean).slice(0, 20) : [];
    try {
      await ensureProductsTable(env);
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
    if (url.pathname === "/health" || url.pathname.startsWith("/api/") || url.pathname === "/cdek-service" || request.method === "OPTIONS") {
      return withCors(await api(request, env), request.headers.get("origin"), env);
    }
    if (url.pathname === "/admin" || url.pathname === "/admin/" || url.pathname === "/admin-import" || url.pathname === "/admin-import/") {
      const assetUrl = new URL("/admin-import.html", request.url);
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }
    if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/admin-import.html") {
      return env.ASSETS.fetch(request);
    }
    return json({ error: "Not found" }, 404);
  }
};

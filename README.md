# ODDLY

Магазин ODDLY работает на Cloudflare Workers + Cloudflare D1. Статические файлы находятся в `public/`; Worker и D1-схема остаются вне публичной директории.

## Структура

- `worker.js` — API Worker.
- `public/index.html`, `public/styles.css`, `public/app.js` — витрина.
- `public/admin-import.html`, `public/admin.css`, `public/admin.js` — админка.
- `migrations/0001_init.sql` — схема D1.
- `wrangler.jsonc` — конфигурация Cloudflare.

## Локальный запуск

Требуется Node.js 20+.

```bash
npm install
npm run dev
```

Витрина: `http://localhost:8787/`. Админка: `http://localhost:8787/admin`.

## Миграции и публикация

```bash
npm run db:migrate:local
npm run dev
```

Для production D1 и деплоя:

```bash
npm run db:migrate:remote
npm run deploy
```

## Bindings и secrets

- D1 binding: `DB`.
- Secret `ADMIN_TOKEN` — доступ к административным маршрутам.
- Secret `RAPIDAPI_KEY` — поиск и получение карточек поставщика.
- Variable `RAPIDAPI_HOST` — необязательный hostname RapidAPI.
- Variable `ALLOWED_ORIGIN` — необязательный allowlist origin.

Секреты добавляются через Cloudflare Dashboard или `npx wrangler secret put ADMIN_TOKEN` и `npx wrangler secret put RAPIDAPI_KEY`. Не добавляй их в файлы репозитория.

## API

- `GET /health`
- `GET /api/catalog` — каталог D1.
- `POST /api/orders` — создание заявки. Worker сверяет товары, размеры и цены с D1.
- `GET /api/tickets`, `PATCH /api/tickets/:id` — администрирование заявок.
- `GET /api/search`, `GET /api/product`, `POST /api/import` — импорт поставщика.

Витрина читает каталог только с `/api/catalog` текущего домена. При создании заказа браузер передаёт ID товара, количество и размер. Название, бренд, изображение и цена берутся Worker-ом из D1. Подмена цены в браузере не меняет сумму заказа.

## Доставка и персональные данные

Имя, телефон, адрес ПВЗ и согласие на обработку персональных данных обязательны. Поиск пунктов использует OpenStreetMap/Nominatim, это не официальный реестр СДЭК. Адрес можно ввести вручную. Срок и стоимость подтверждаются после оформления заявки.

Онлайн-оплата и автоматическое создание отправлений СДЭК пока не подключены. Закупка и отправка выполняются вручную.

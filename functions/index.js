// GET / — головна сторінка.
// Раніше index.html був статичним файлом у public/, а лічильники
// ("X товарів", ціни, кількість по категоріях) та блок "Про нас"/
// "Контакти" підвантажувались клієнтським JS через /api/categories
// і /api/site-info після першого рендеру — звідси помітне "миготіння"
// нулів/дефолтних значень при відкритті сторінки.
//
// Тепер ці ж дані читаються напряму з D1 і вставляються в HTML на
// сервері (Pages Function за адресою "/" перекриває статичний
// public/index.html — Cloudflare Pages віддає перевагу Function,
// якщо шлях збігається). /api/categories і /api/site-info лишаються
// в коді як самостійні ендпоінти — раптом знадобляться десь ще.

const CATEGORY_META = {
  kanctovary:   { icon: "\u270f\ufe0f", desc: "Зошити, ручки, папір, шкільне приладдя" },
  gospodarchi:  { icon: "\ud83e\uddfa", desc: "Все для дому, побуту та порядку" },
  igrashky:     { icon: "\ud83e\uddf8", desc: "Для дітей будь-якого віку" },
  odyah:        { icon: "\ud83d\udc55", desc: "Дитячий одяг за розміром і статтю" },
  himiya:       { icon: "\ud83e\uddf4", desc: "Побутова хімія та засоби для чистоти" },
  bizhuteriya:  { icon: "\ud83d\udc8d", desc: "Прикраси, аксесуари, дрібнички" },
  vzuttya:      { icon: "\ud83d\udc5f", desc: "Дитяче взуття — галоші та шльопанці" },
};
const DEFAULT_META = { icon: "\ud83d\uded2", desc: "" };

import { getCatalogStats } from "./_lib/catalog-stats.js";

const PUBLIC_SITE_KEYS = ["store_phone", "store_address", "about_text", "contacts_text", "holiday_notice"];

const DEFAULT_ABOUT =
  "Ощадний Кошик — інтернет-магазин канцтоварів, господарчих товарів, іграшок, одягу, хімії, біжутерії та взуття. Частина мережі магазинів, до якої входить також Агроном.";

// Кеш головної сторінки через Cache API: без цього кожне відкриття "/"
// виконує 3 важкі D1-запити (заголовок s-maxage сам по собі кеш не вмикає,
// бо Pages Function виконується перед кешем).
const HOME_CACHE_TTL = 3600; // секунд (було 600: підрахунок категорій сканує всю таблицю products, ≈2,5 тис. рядків × 2 запити)
// Версія розмітки головної. Входить у ключ кешу, тому після деплою зі зміненою
// версією старий кеш ігнорується й сторінка одразу будується заново.
// ЗМІНЮЙТЕ це значення щоразу, коли правите HTML/CSS головної (напр. "2026-11-15-ny2").
const HOME_CACHE_VERSION = "2026-12-28-hero";

// Кеш через Cache API + захист від збоїв D1.
// Pages Function виконується ПЕРЕД CDN-кешем, тому самого Cache-Control недостатньо.
//  - успішна відповідь кешується (TTL із заголовка) і ще раз як "запасна копія" на 7 днів;
//  - якщо D1 недоступна (виняток, 5xx або мітка x-degraded) — віддаємо запасну копію
//    (X-Cache: STALE, без кешування), а якщо її немає — чесний 503 + Retry-After;
//  - помилки та деградовані відповіді в кеш не потрапляють.
// opts: skipCache (не читати/не писати кеш), serveDegraded (за відсутності запасної копії
// віддати деградовану відповідь як є), errorBody/errorType (тіло 503).
async function cached(context, render, opts = {}) {
  const { request } = context;
  if (request.method !== 'GET') return render(context);
  const url = new URL(request.url);
  const cache = caches.default;
  const key = new Request(url.origin + '/__v' + HOME_CACHE_VERSION + url.pathname);
  const staleKey = new Request(url.origin + '/__stale' + url.pathname);
  const useCache = !opts.skipCache;

  if (useCache) {
    const hit = await cache.match(key);
    if (hit) {
      const r = new Response(hit.body, hit);
      r.headers.set('X-Cache', 'HIT');
      return r;
    }
  }

  let res = null;
  try { res = await render(context); } catch (e) { res = null; }
  const failed = !res || res.status >= 500 || res.headers.has('x-degraded');

  if (!failed) {
    const store = useCache && res.status === 200;
    if (store) {
      context.waitUntil(cache.put(key, res.clone()));
      const copy = res.clone();
      const h = new Headers(copy.headers);
      h.set('cache-control', 'public, max-age=604800'); // запасна копія живе 7 днів
      context.waitUntil(cache.put(staleKey, new Response(copy.body, { status: 200, headers: h })));
    }
    res.headers.set('X-Cache', store ? 'MISS' : 'BYPASS');
    return res;
  }

  if (useCache) {
    const stale = await cache.match(staleKey);
    if (stale) {
      const r = new Response(stale.body, stale);
      r.headers.set('cache-control', 'no-store');
      r.headers.set('X-Cache', 'STALE');
      return r;
    }
  }
  if (res && res.status < 500 && opts.serveDegraded) {
    res.headers.delete('x-degraded');
    res.headers.set('cache-control', 'no-store');
    res.headers.set('X-Cache', 'BYPASS');
    return res;
  }
  return new Response(opts.errorBody || 'Сервіс тимчасово недоступний. Спробуйте за кілька хвилин.', {
    status: 503,
    headers: {
      'content-type': opts.errorType || 'text/plain; charset=utf-8',
      'retry-after': '300',
      'cache-control': 'no-store',
      'X-Cache': 'ERROR'
    }
  });
}

export async function onRequestGet(context) {
  return cached(context, renderHome, { errorBody: `<!DOCTYPE html><html lang="uk"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Тимчасово недоступно — Ощадний Кошик</title></head><body style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 20px"><h1>Сайт тимчасово недоступний</h1><p>Ми вже працюємо над цим. Спробуйте оновити сторінку за кілька хвилин.</p></body></html>`, errorType: 'text/html; charset=utf-8' });
}

async function renderHome(context) {
  const { env } = context;
  const db = env.koshyk_db;

  const NEW_ARRIVALS_LIMIT = 8;
  const NEW_ARRIVALS_MAX_PER_CATEGORY = 2;

  // Новорічна добірка: товари в наявності з «новорічн» у назві (name_lower — бо LIKE не розпізнає регістр кирилиці).
  // Запит лише в сезон; результат кешується разом із головною (HOME_CACHE_TTL).
  const nyPicksPromise = isNewYearSeason()
    ? db
        .prepare(
          `SELECT p.name, p.slug, p.price, p.has_real_photo, p.image_url,
                  c.slug AS category_slug, c.name_uk AS category_name
             FROM products p JOIN categories c ON c.id = p.category_id
            WHERE p.in_stock = 1 AND p.name_lower LIKE ?
            ORDER BY p.has_real_photo DESC, p.id DESC
            LIMIT 8`
        )
        .bind("%новорічн%")
        .all()
        .catch(() => ({ results: [] }))
    : Promise.resolve({ results: [] });

  const [stats, siteRows, { results: newArrivals }, { results: nyPicks }] = await Promise.all([
    getCatalogStats(db),
    db
      .prepare(
        `SELECT key, value FROM site_settings WHERE key IN (${PUBLIC_SITE_KEYS.map(() => "?").join(",")})`
      )
      .bind(...PUBLIC_SITE_KEYS)
      .all(),
    // "Новинки" на головній: нещодавно додані товари в наявності.
    // Немає даних про реальні продажі під рукою (потрібен був би join з
    // order_items) — простий і чесний критерій замість вигаданої
    // "популярності". Серед свіжих пріоритет товарам з реальним фото,
    // щоб блок одразу виглядав презентабельно, а не плейсхолдерами.
    // MAX_PER_CATEGORY: без цього обмеження блок міг випадково
    // заповнитись товарами лише з однієї категорії (якщо саме туди
    // недавно залили партію фото) — обмежуємо, щоб "Новинки" відображали
    // різноманітність каталогу, а не один випадковий імпорт.
    // ВАЖЛИВО: запит розрахований на індекс idx_products_cat_stock_photo
    // (category_id, in_stock, has_real_photo DESC, id DESC) — з ним читає ~40 рядків
    // замість ~10 000 (віконна функція по всій таблиці). Без індексу він повільніший!
    db
      .prepare(
        `SELECT p.name, p.slug, p.price, p.has_real_photo, p.image_url,
                c.slug AS category_slug, c.name_uk AS category_name
         FROM categories c
         JOIN products p ON p.id IN (
           SELECT id FROM products
            WHERE category_id = c.id AND in_stock = 1
            ORDER BY has_real_photo DESC, id DESC
            LIMIT ?)
         ORDER BY p.has_real_photo DESC, p.id DESC
         LIMIT ?`
      )
      .bind(NEW_ARRIVALS_MAX_PER_CATEGORY, NEW_ARRIVALS_LIMIT)
      .all(),
    nyPicksPromise,
  ]);

  const categories = stats.categories;
  const totalsRow = stats.totals;
  const siteValues = {};
  (siteRows.results || []).forEach((r) => { siteValues[r.key] = r.value; });

  return new Response(renderPage({ categories, totals: totalsRow || {}, site: siteValues, newArrivals, nyPicks }), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Короткий edge-кеш: дані каталогу не змінюються щосекунди,
      // а D1-запит на кожен відкритий таб зайвий.
      "Cache-Control": `public, max-age=0, s-maxage=${HOME_CACHE_TTL}`,
    },
  });
}

// Новорічний банер показується з 15 листопада до 20 січня (серверно, без JS).
function isNewYearSeason() {
  const d = new Date();
  const m = d.getUTCMonth(); // 0 = січень
  const day = d.getUTCDate();
  return (m === 10 && day >= 15) || m === 11 || (m === 0 && day <= 20);
}

function renderPage({ categories, totals, site, newArrivals, nyPicks }) {
  const fmt = (n) => Number(n || 0).toLocaleString("uk-UA");
  const price = (n) => (n == null ? "0.00" : Number(n).toFixed(2));

  const totalInStock = totals.total_in_stock || 0;

  // Категорії з дуже малим асортиментом (наприклад, щойно заведена
  // категорія на 2-3 товари) не показуємо окремою карткою на головній —
  // виглядає непереконливо поруч із категоріями на сотні позицій.
  // Товари лишаються доступними через каталог і пошук, просто без
  // картки в топ-блоці. Поріг можна підняти/опустити тут в одному місці.
  const MIN_CATEGORY_DISPLAY_COUNT = 10;
  const visibleCategories = categories.filter((c) => c.in_stock_count >= MIN_CATEGORY_DISPLAY_COUNT);
  const categoryCount = visibleCategories.length;

  const catCardsHtml = visibleCategories
    .map((c) => {
      const meta = CATEGORY_META[c.slug] || DEFAULT_META;
      return `
      <a class="cat-card" href="/catalog/${escapeHtml(c.slug)}" data-slug="${escapeHtml(c.slug)}">
        <div class="cat-top">
          <div class="cat-icon">${meta.icon}</div>
          <div class="cat-count" data-slug="${escapeHtml(c.slug)}">${fmt(c.in_stock_count)}</div>
        </div>
        <div class="cat-name">${escapeHtml(c.name_uk)}</div>
        <div class="cat-desc">${escapeHtml(meta.desc)}</div>
      </a>`;
    })
    .join("\n");

  const aboutText = site.about_text || DEFAULT_ABOUT;

  const cardHtml = (p) => {
      const meta = CATEGORY_META[p.category_slug] || DEFAULT_META;
      const thumb = (p.has_real_photo && p.image_url)
        ? `<img src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" loading="lazy">`
        : meta.icon;
      return `
      <a class="new-card" href="/product/${escapeHtml(p.slug)}">
        <div class="new-thumb">${thumb}</div>
        <div class="new-name">${escapeHtml(p.name)}</div>
        <div class="new-meta">${escapeHtml(p.category_name)}</div>
        <div class="new-price">${price(p.price)} \u20b4</div>
      </a>`;
  };
  const newArrivalsHtml = (newArrivals || []).map(cardHtml).join("\n");
  const nyPicksHtml = (nyPicks || []).map(cardHtml).join("\n");
  const holidayNotice = String(site.holiday_notice || "").trim();

  const contactLines = [];
  if (site.store_phone) {
    contactLines.push(`<span class="contact-line"><b>Телефон:</b> ${escapeHtml(site.store_phone)}</span>`);
  }
  if (site.store_address) {
    contactLines.push(`<span class="contact-line"><b>Адреса самовивозу:</b> ${escapeHtml(site.store_address)}</span>`);
  }

  const siteUrl = "https://koshyk.pp.ua/";

  // Structured data (Schema.org) для Google: Store (контакти/адреса),
  // WebSite (search box у видачі), ItemList (категорії в результатах).
  // Дані ті самі, що вже рендеряться в HTML — просто в машинному вигляді.
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "Store",
      name: "Ощадний Кошик",
      url: siteUrl,
      description: aboutText,
      ...(site.store_phone ? { telephone: site.store_phone } : {}),
      ...(site.store_address ? { address: { "@type": "PostalAddress", streetAddress: site.store_address, addressCountry: "UA" } } : {}),
      priceRange: totals.min_price != null && totals.max_price != null
        ? `${price(totals.min_price)}–${price(totals.max_price)} UAH`
        : undefined,
    },
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Ощадний Кошик",
      url: siteUrl,
      potentialAction: {
        "@type": "SearchAction",
        target: `${siteUrl}search?q={search_term_string}`,
        "query-input": "required name=search_term_string",
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "ItemList",
      itemListElement: visibleCategories.map((c, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: c.name_uk,
        url: `${siteUrl}catalog/${c.slug}`,
      })),
    },
  ];

  return `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<script>(function(){try{if(localStorage.getItem("koshykTheme")==="light")document.documentElement.setAttribute("data-theme","light");}catch(e){}})();</script>
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Ощадний Кошик — все для дому за копійки</title>
<meta name="description" content="Канцтовари, господарчі товари, іграшки, одяг, хімія, біжутерія та взуття за найощадливішими цінами.">
<link rel="canonical" href="${siteUrl}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Ощадний Кошик">
<meta property="og:title" content="Ощадний Кошик — все для дому за копійки">
<meta property="og:description" content="Канцтовари, господарчі товари, іграшки, одяг, хімія, біжутерія та взуття за найощадливішими цінами.">
<meta property="og:url" content="${siteUrl}">
<meta property="og:image" content="${siteUrl}og-share.png">
<meta name="twitter:image" content="${siteUrl}og-share.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Ощадний Кошик — все для дому за копійки">
<meta name="twitter:description" content="Канцтовари, господарчі товари, іграшки, одяг, хімія, біжутерія та взуття за найощадливішими цінами.">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#1E202E">
<link rel="icon" type="image/png" href="/icon-192.png">
<style>${css()}</style>
${jsonLd.map((obj) => `<script type="application/ld+json">${safeJsonLd(obj)}</script>`).join("\n")}
</head>
<body class="home">

<header>
  <div class="header-row">
    <a class="logo" href="/">
      <span class="logo-mark">К</span>
      Ощадний Кошик
    </a>
    <form class="header-search" action="/search" method="get">
      <input type="text" name="q" placeholder="Пошук товарів…">
      <button type="submit">\ud83d\udd0d</button>
    </form>
    <nav>
      <a href="/#categories">Категорії</a>
      <a href="/#about">Про нас</a>
      <a href="/#contacts">Контакти</a>
      <button type="button" id="themeToggle" class="theme-toggle" aria-label="Перемкнути тему">
        <span class="theme-icon-dark">\ud83c\udf19</span>
        <span class="theme-icon-light">\u2600\ufe0f</span>
      </button>
      <a class="cart-link" href="/cart.html">\ud83d\uded2 Кошик <span id="cartBadge" class="cart-badge"></span></a>
    </nav>
  </div>
</header>

${holidayNotice ? `<div class="holiday-notice" role="note"><div class="wrap">\ud83d\udcc5 ${escapeHtml(holidayNotice)}</div></div>` : ""}

<section class="intro">
  <div class="wrap">
    <div class="hero">
      <h1>Все для дому, дітей і побуту — в одному кошику</h1>
      <form class="header-search hero-search" action="/search" method="get">
        <input type="text" name="q" placeholder="Пошук товарів…" aria-label="Пошук товарів">
        <button type="submit" aria-label="Знайти">\ud83d\udd0d</button>
      </form>
      <div class="hero-actions">
        <a class="hero-btn hero-btn-main" href="/katalog">Повний каталог</a>
        ${newArrivals && newArrivals.length ? `<a class="hero-btn" href="#new-arrivals">Новинки</a>` : ""}
      </div>
      <p><b id="heroCount">${fmt(totalInStock)} товарів</b> в наявності просто зараз · ${categoryCount} категорій · ціни від <b>${price(totals.min_price)} \u20b4</b> · без прихованих націнок</p>
    </div>
  </div>
</section>

${isNewYearSeason() ? `<section class="ny-section">
  <div class="wrap">
    <a class="ny-banner" href="${nyPicksHtml ? "#ny-picks" : "/search?q=%D0%BD%D0%BE%D0%B2%D0%BE%D1%80%D1%96%D1%87%D0%BD"}">
      <span class="ny-emoji" aria-hidden="true">🎄</span>
      <span class="ny-text">
        <strong>Новорічні іграшки та прикраси</strong>
        <small>Ялинкові кульки, гірлянди, декор — встигніть до свят</small>
      </span>
      <span class="ny-cta">Дивитись →</span>
    </a>
  </div>
</section>` : ""}

<section class="categories" id="categories">
  <div class="wrap">
    <h2 class="section-title">Каталог</h2>
    <div class="cat-grid">
${catCardsHtml}
    </div>
  </div>
</section>

${nyPicksHtml ? `<section class="new-arrivals" id="ny-picks">
  <div class="wrap">
    <h2>\ud83c\udf84 Новорічна добірка</h2>
    <div class="new-grid">
${nyPicksHtml}
    </div>
    <p class="ny-all"><a href="/search?q=%D0%BD%D0%BE%D0%B2%D0%BE%D1%80%D1%96%D1%87%D0%BD">Усі новорічні товари →</a></p>
  </div>
</section>` : ""}

${newArrivals && newArrivals.length ? `<section class="new-arrivals" id="new-arrivals">
  <div class="wrap">
    <h2>\ud83c\udd95 Новинки каталогу</h2>
    <div class="new-grid">
${newArrivalsHtml}
    </div>
  </div>
</section>` : ""}

<div class="strip">
  <div class="wrap">
    <span>\ud83d\udce6 <b id="stripTotal">${fmt(totalInStock)}</b> товарних позицій у каталозі</span>
    <span>\ud83c\udff7\ufe0f Ціни від <b id="stripMinPrice">${price(totals.min_price)} \u20b4</b> до <b id="stripMaxPrice">${price(totals.max_price)} \u20b4</b></span>
    <span>\ud83c\uddfa\ud83c\udde6 Працюємо для покупців по всій Україні</span>
  </div>
</div>

<footer>
  <div class="wrap">
    <div class="footer-content">
      <div class="footer-col" id="about">
        <h3>Про нас</h3>
        <p id="aboutText">${escapeHtml(aboutText)}</p>
      </div>
      <div class="footer-col" id="contacts">
        <h3>Контакти</h3>
        <p id="contactsLines">${contactLines.join("")}</p>
        <p id="contactsText">${site.contacts_text ? escapeHtml(site.contacts_text) : ""}</p>
      </div>
    </div>
    <div class="foot-row">
      <span>© 2026 Ощадний Кошик · koshyk.pp.ua</span>
      <span><a href="/katalog">Повний каталог товарів</a> · Частина мережі магазинів, до якої входить також Агроном</span>
    </div>
  </div>
</footer>

<script src="/cart.js"></script>
<script src="/theme.js"></script>
<script src="/search-autocomplete.js"></script>

<script defer src="/santa.js" data-shop="Ощадний Кошик" data-wish="затишку, тепла й радості в домі"></script>
</body>
</html>`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// JSON.stringify всередині <script>, з екрануванням "</" — щоб текст
// з БД (наприклад about_text) не міг передчасно закрити тег <script>.
function safeJsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c");
}

function css() {
  return `/* Локальні шрифти замість Google Fonts CDN — прибирає зовнішній запит,
   пришвидшує перший рендер (немає блокуючого stylesheet-запиту),
   не залежить від доступності fonts.googleapis.com */

/* ---- Nunito (текст) ---- */
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("/fonts/nunito-latin-400-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-400-normal.woff2") format("woff2");
  unicode-range: U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-ext-400-normal.woff2") format("woff2");
  unicode-range: U+0460-052F,U+1C80-1C88,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 600;
  font-display: swap;
  src: url("/fonts/nunito-latin-600-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 600;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-600-normal.woff2") format("woff2");
  unicode-range: U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 600;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-ext-600-normal.woff2") format("woff2");
  unicode-range: U+0460-052F,U+1C80-1C88,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 700;
  font-display: swap;
  src: url("/fonts/nunito-latin-700-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 700;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-700-normal.woff2") format("woff2");
  unicode-range: U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 700;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-ext-700-normal.woff2") format("woff2");
  unicode-range: U+0460-052F,U+1C80-1C88,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 800;
  font-display: swap;
  src: url("/fonts/nunito-latin-800-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 800;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-800-normal.woff2") format("woff2");
  unicode-range: U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 800;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-ext-800-normal.woff2") format("woff2");
  unicode-range: U+0460-052F,U+1C80-1C88,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 900;
  font-display: swap;
  src: url("/fonts/nunito-latin-900-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 900;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-900-normal.woff2") format("woff2");
  unicode-range: U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;
}
@font-face {
  font-family: 'Nunito';
  font-style: normal;
  font-weight: 900;
  font-display: swap;
  src: url("/fonts/nunito-cyrillic-ext-900-normal.woff2") format("woff2");
  unicode-range: U+0460-052F,U+1C80-1C88,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F;
}

/* ---- Baloo 2 (заголовки; кирилиця в шрифті відсутня) ---- */
@font-face {
  font-family: 'Baloo 2';
  font-style: normal;
  font-weight: 500;
  font-display: swap;
  src: url("/fonts/baloo-2-latin-500-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Baloo 2';
  font-style: normal;
  font-weight: 600;
  font-display: swap;
  src: url("/fonts/baloo-2-latin-600-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Baloo 2';
  font-style: normal;
  font-weight: 700;
  font-display: swap;
  src: url("/fonts/baloo-2-latin-700-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}
@font-face {
  font-family: 'Baloo 2';
  font-style: normal;
  font-weight: 800;
  font-display: swap;
  src: url("/fonts/baloo-2-latin-800-normal.woff2") format("woff2");
  unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;
}


  :root {
    --bg: #14151F;
    --card: #1E202E;
    --ink: #F5F6FA;
    --ink-soft: #9A9DB0;
    --line: rgba(245, 246, 250, 0.12);
    --coral: #FF3D71;
    --coral-deep: #FF6B93;
    --teal: #00E5C7;
    --teal-deep: #4DFFEA;
    --yellow: #FFE600;
    --blue: #2ED1FF;
    --pink: #FF3D9A;
    --purple: #B94FFF;
    --green: #39FF6A;
    --radius: 20px;
    --radius-lg: 28px;
  }
  html[data-theme="light"] {
    --bg: #F4F5FA;
    --card: #FFFFFF;
    --ink: #14151F;
    --ink-soft: #6B6E85;
    --line: rgba(20, 21, 31, 0.12);
    --coral: #E8265D;
    --coral-deep: #C71C4D;
    --teal: #00A98C;
    --teal-deep: #00806A;
    --yellow: #E6B800;
    --blue: #0092C7;
    --pink: #E62E86;
    --purple: #8A2BE0;
    --green: #1FAE4D;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html { scroll-behavior: smooth; }
  body {
    background: var(--bg);
    color: var(--ink);
    font-family: 'Nunito', system-ui, sans-serif;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    transition: background 0.2s ease, color 0.2s ease;
  }
  a { color: inherit; text-decoration: none; }
  .wrap { max-width: 1180px; margin: 0 auto; padding: 0 24px; }
  h1, h2, h3, .heading-font { font-family: 'Baloo 2', sans-serif; }

  /* ---------- HEADER ---------- */
  header { padding: 18px 0; background: var(--card); border-bottom: 2px solid var(--teal); box-shadow: 0 0 20px -4px var(--teal); position: sticky; top: 0; z-index: 20; }
  .header-row { display: flex; align-items: center; gap: 18px; max-width: 1180px; margin: 0 auto; padding: 0 24px; }
  .logo { font-family: 'Baloo 2', sans-serif; font-weight: 800; font-size: 1.3rem; display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
  .logo-mark {
    width: 38px; height: 38px; border-radius: 12px;
    background: linear-gradient(135deg, var(--coral), var(--purple));
    color: #fff; display: flex; align-items: center; justify-content: center;
    font-size: 1.2rem; font-weight: 800; transform: rotate(-6deg);
    box-shadow: 0 0 16px -2px var(--coral);
  }
  .header-search { flex: 1; max-width: 440px; display: flex; }
  .header-search input {
    flex: 1; padding: 11px 16px; border: 2px solid var(--teal); border-right: none;
    border-radius: 100px 0 0 100px; font-family: 'Nunito', sans-serif; font-size: 0.94rem;
    background: var(--bg); color: var(--ink);
  }
  .header-search input::placeholder { color: var(--ink-soft); }
  .header-search input:focus { outline: none; box-shadow: 0 0 0 3px rgba(0,229,199,0.25); }
  .header-search button {
    padding: 0 18px; border: 2px solid var(--teal); background: var(--yellow); color: #14151F;
    border-radius: 0 100px 100px 0; font-size: 1rem; cursor: pointer; font-weight: 800;
    box-shadow: 0 0 14px -2px var(--yellow);
  }
  .header-search button:hover { background: var(--coral); color: #fff; }
  nav { display: flex; align-items: center; gap: 18px; font-weight: 700; font-size: 0.92rem; flex-shrink: 0; }
  nav a { color: var(--ink-soft); }
  nav a:hover { color: var(--ink); }
  .theme-toggle {
    background: var(--bg); border: 2px solid var(--line); width: 38px; height: 38px;
    border-radius: 100px; display: flex; align-items: center; justify-content: center;
    font-size: 1rem; cursor: pointer; flex-shrink: 0; transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .theme-toggle:hover { border-color: var(--teal); box-shadow: 0 0 14px -3px var(--teal); }
  .theme-icon-light { display: none; }
  html[data-theme="light"] .theme-icon-dark { display: none; }
  html[data-theme="light"] .theme-icon-light { display: inline; }
  .cart-link { position: relative; display: flex; align-items: center; gap: 6px; background: linear-gradient(135deg, var(--purple), var(--coral)); color: #fff !important; padding: 9px 16px; border-radius: 100px; box-shadow: 0 0 16px -3px var(--purple); }
  .cart-link:hover { box-shadow: 0 0 22px -2px var(--coral); }
  .cart-badge {
    display: none; align-items: center; justify-content: center;
    background: var(--yellow); color: var(--ink); font-size: 0.72rem; font-weight: 800;
    min-width: 19px; height: 19px; border-radius: 100px; padding: 0 4px;
  }

  /* ---------- INTRO ---------- */
  .intro { padding: 20px 0 6px; }
  .hero { background: var(--card); border: 2px solid var(--line); border-radius: var(--radius-lg); padding: 32px 16px; text-align: center; }
  .intro h1 { font-size: clamp(1.4rem, 4.5vw, 2.1rem); font-weight: 700; line-height: 1.25; max-width: 720px; margin: 0 auto 18px; }
  .hero-search { max-width: 640px; margin: 0 auto 14px; text-align: left; }
  .hero-search .sa-wrap { flex: 1; min-width: 0; display: flex; }
  .hero-search input { min-width: 0; width: 100%; padding: 14px 18px; font-size: 1rem; }
  .hero-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-bottom: 14px; }
  .hero-btn { padding: 11px 20px; border: 2px solid var(--teal); border-radius: 100px; font-weight: 800; }
  .hero-btn-main { background: var(--teal); color: #14151F; }
  .intro p { color: var(--ink-soft); font-size: 0.94rem; font-weight: 600; }
  .intro p b { color: var(--coral-deep); }
  /* на головній пошук великий, по центру — дубль у шапці не потрібен */
  .home header .header-search { display: none; }
  .home header nav { margin-left: auto; }
  .section-title { font-size: 1.3rem; font-weight: 700; margin-bottom: 14px; }

  /* ---------- CATEGORY GRID ---------- */
  .categories { padding: 16px 0 50px; }
  .cat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
  .cat-card {
    background: var(--card); border: 2px solid var(--line); border-radius: var(--radius);
    padding: 20px; display: flex; flex-direction: column; gap: 10px;
    transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
  }
  .cat-card:hover { transform: translateY(-4px); }
  .cat-card:active { transform: translateY(-1px); }
  .cat-top { display: flex; align-items: center; justify-content: space-between; }
  .cat-icon {
    width: 54px; height: 54px; border-radius: 16px; display: flex; align-items: center; justify-content: center;
    font-size: 1.7rem; flex-shrink: 0;
  }
  .cat-count {
    font-family: 'Baloo 2', sans-serif; font-size: 0.8rem; font-weight: 700; color: var(--ink);
    background: var(--bg); border: 1.5px solid var(--line); padding: 3px 10px; border-radius: 100px;
  }
  .cat-name { font-family: 'Baloo 2', sans-serif; font-weight: 700; font-size: 1.15rem; color: var(--ink); }
  .cat-desc { font-size: 0.84rem; color: var(--ink-soft); font-weight: 600; }

  .cat-card[data-slug="kanctovary"] .cat-icon { background: rgba(0,229,199,0.16); }
  .cat-card[data-slug="kanctovary"]:hover { border-color: var(--teal); box-shadow: 0 0 24px -4px var(--teal); }
  .cat-card[data-slug="gospodarchi"] .cat-icon { background: rgba(255,230,0,0.16); }
  .cat-card[data-slug="gospodarchi"]:hover { border-color: var(--yellow); box-shadow: 0 0 24px -4px var(--yellow); }
  .cat-card[data-slug="igrashky"] .cat-icon { background: rgba(255,61,113,0.16); }
  .cat-card[data-slug="igrashky"]:hover { border-color: var(--coral); box-shadow: 0 0 24px -4px var(--coral); }
  .cat-card[data-slug="odyah"] .cat-icon { background: rgba(46,209,255,0.16); }
  .cat-card[data-slug="odyah"]:hover { border-color: var(--blue); box-shadow: 0 0 24px -4px var(--blue); }
  .cat-card[data-slug="himiya"] .cat-icon { background: rgba(57,255,106,0.16); }
  .cat-card[data-slug="himiya"]:hover { border-color: var(--green); box-shadow: 0 0 24px -4px var(--green); }
  .cat-card[data-slug="bizhuteriya"] .cat-icon { background: rgba(185,79,255,0.18); }
  .cat-card[data-slug="bizhuteriya"]:hover { border-color: var(--purple); box-shadow: 0 0 24px -4px var(--purple); }
  .cat-card[data-slug="vzuttya"] .cat-icon { background: rgba(255,61,154,0.16); }
  .cat-card[data-slug="vzuttya"]:hover { border-color: var(--pink); box-shadow: 0 0 24px -4px var(--pink); }
  .cat-card[data-slug="vzuttya"] { grid-column: span 1; }

  /* ---------- NEW ARRIVALS ---------- */
  .new-arrivals { padding: 0 0 50px; }
  .new-arrivals h2 { font-size: 1.3rem; font-weight: 700; margin-bottom: 16px; }
  .new-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
  .new-card {
    background: var(--card); border: 2px solid var(--line); border-radius: var(--radius);
    padding: 14px; display: flex; flex-direction: column; gap: 8px;
    transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
  }
  .new-card:hover { transform: translateY(-4px); border-color: var(--teal); box-shadow: 0 0 24px -6px var(--teal); }
  .new-thumb {
    aspect-ratio: 1; border-radius: 14px; background: var(--bg); border: 1px solid var(--line);
    display: flex; align-items: center; justify-content: center; font-size: 2.2rem; overflow: hidden; position: relative;
  }
  .new-thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; }
  .new-name {
    font-size: 0.88rem; font-weight: 700; color: var(--ink); line-height: 1.3;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
  .new-meta { font-size: 0.76rem; color: var(--ink-soft); font-weight: 600; }
  .new-price { font-family: 'Baloo 2', sans-serif; font-weight: 800; color: var(--coral-deep); font-size: 1.02rem; margin-top: auto; }

  /* ---------- STRIP ---------- */
  .strip { background: linear-gradient(90deg, #1a0b2e, #2e0b3a); border-top: 1px solid var(--purple); border-bottom: 1px solid var(--purple); padding: 14px 0; font-size: 0.86rem; font-weight: 700; color: #fff; }
  .strip .wrap { display: flex; justify-content: center; gap: 34px; flex-wrap: wrap; }
  .strip b { color: var(--yellow); text-shadow: 0 0 10px rgba(255,230,0,0.5); }

  /* ---------- FOOTER ---------- */
  footer { padding: 40px 0 30px; background: var(--card); }
  .footer-content { display: grid; grid-template-columns: 1fr 1fr; gap: 30px; padding-bottom: 26px; margin-bottom: 20px; border-bottom: 2px solid var(--line); }
  .footer-col h3 { font-size: 1.05rem; font-weight: 700; margin-bottom: 10px; color: var(--teal); }
  .footer-col p { font-size: 0.88rem; color: var(--ink-soft); white-space: pre-line; line-height: 1.6; font-weight: 600; }
  .footer-col .contact-line { margin-bottom: 4px; display: block; }
  .footer-col .contact-line b { color: var(--ink); }
  .foot-row { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 0.84rem; color: var(--ink-soft); font-weight: 600; }

  /* ---------- NEW YEAR BANNER ---------- */
  .holiday-notice { background: #fff4d6; color: #5c4400; font-weight: 700; font-size: 0.92rem; padding: 9px 0; text-align: center; border-bottom: 1px solid #f0d98a; }
  .ny-all { margin-top: 14px; text-align: center; font-weight: 800; }
  .ny-all a { color: var(--teal); }
  .ny-section { padding: 4px 0 8px; }
  .ny-banner {
    display: flex; align-items: center; gap: 16px; padding: 18px 24px;
    border-radius: var(--radius-lg); color: #fff;
    background: linear-gradient(135deg, var(--purple), var(--coral));
    box-shadow: 0 0 28px -6px var(--purple);
    transition: transform 0.15s ease, box-shadow 0.15s ease;
  }
  .ny-banner:hover { transform: translateY(-3px); box-shadow: 0 0 36px -4px var(--coral); }
  .ny-emoji { font-size: 2.4rem; line-height: 1; }
  .ny-text { flex: 1; display: flex; flex-direction: column; gap: 2px; }
  .ny-text strong { font-family: 'Baloo 2', sans-serif; font-size: 1.25rem; font-weight: 800; }
  .ny-text small { font-size: 0.9rem; font-weight: 600; opacity: 0.92; }
  .ny-cta { font-weight: 800; white-space: nowrap; background: rgba(255,255,255,0.2); padding: 8px 16px; border-radius: 100px; }

  @media (max-width: 880px) {
    .header-row { flex-wrap: nowrap; }
    nav a:not(.cart-link) { display: none; }
    .header-search { margin: 0 8px; }
    .ny-banner { padding: 14px 16px; gap: 12px; }
    .ny-emoji { font-size: 1.9rem; }
    .ny-text strong { font-size: 1.05rem; }
    .ny-text small { display: none; }
    .ny-cta { padding: 6px 12px; }
    .cat-grid { grid-template-columns: repeat(2, 1fr); }
    .new-grid { grid-template-columns: repeat(2, 1fr); }
    .footer-content { grid-template-columns: 1fr; }
    .strip .wrap { gap: 14px; }
    .hero-search { margin: 0 auto 14px; }
    .home .header-row { gap: 10px; padding: 0 12px; }
    .home header nav { gap: 8px; }
    .home .logo { font-size: 1.05rem; gap: 8px; }
  }
`;
}

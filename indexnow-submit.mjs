const HOST = "koshyk.pp.ua";
const KEY = "b44ef418b58f4375a2b7f4d6501b75b7";
const BASE = `https://${HOST}`;

async function getLocs(url) {
  const xml = await (await fetch(url)).text();
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1]);
  if (xml.includes("<sitemapindex")) {
    const nested = await Promise.all(locs.map(getLocs));
    return nested.flat();
  }
  return locs;
}

const all = [...new Set(await getLocs(`${BASE}/sitemap.xml`))]
  .filter(u => u.startsWith(BASE));
console.log(`Знайдено URL: ${all.length}`);

for (let i = 0; i < all.length; i += 1000) {
  const batch = all.slice(i, i + 1000);
  const res = await fetch("https://api.indexnow.org/IndexNow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: HOST,
      key: KEY,
      keyLocation: `${BASE}/${KEY}.txt`,
      urlList: batch,
    }),
  });
  console.log(`Пачка ${i / 1000 + 1} (${batch.length} URL): HTTP ${res.status}`);
}

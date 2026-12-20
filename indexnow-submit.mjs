const HOST = "koshyk.pp.ua";
const KEY = "b44ef418b58f4375a2b7f4d6501b75b7";
const BASE = `https://${HOST}`;

const i = process.argv.indexOf("--days");
const DAYS = i > -1 ? Number(process.argv[i + 1]) : null;

async function getEntries(url) {
  const xml = await (await fetch(url)).text();
  if (xml.includes("<sitemapindex")) {
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1]);
    return (await Promise.all(locs.map(getEntries))).flat();
  }
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(m => ({
    loc: /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(m[1])?.[1],
    lastmod: /<lastmod>\s*([^<\s]+)\s*<\/lastmod>/.exec(m[1])?.[1],
  })).filter(e => e.loc);
}

let entries = await getEntries(`${BASE}/sitemap.xml`);
if (DAYS !== null) {
  const cutoff = new Date(Date.now() - DAYS * 86400000).toISOString().slice(0, 10);
  entries = entries.filter(e => e.lastmod && e.lastmod.slice(0, 10) >= cutoff);
}
const all = [...new Set(entries.map(e => e.loc))].filter(u => u.startsWith(BASE));
console.log(`Знайдено URL: ${all.length}` + (DAYS !== null ? ` (змінені за ${DAYS} дн.)` : ""));
if (!all.length) process.exit(0);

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
